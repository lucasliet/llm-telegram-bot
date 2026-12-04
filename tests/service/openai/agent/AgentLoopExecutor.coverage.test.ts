import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AgentLoopConfig, ToolExecutionResult } from '@/service/openai/agent/AgentLoopConfig.ts';
import { AgentLoopExecutor } from '@/service/openai/agent/AgentLoopExecutor.ts';
import type { ExtractedToolCall, StreamProcessingResult, StreamProcessor } from '@/service/openai/stream/StreamProcessor.ts';
import ToolService from '@/service/ToolService.ts';

function readerOf(text = 'x'): ReadableStreamDefaultReader<Uint8Array> {
	const enc = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(c) {
			c.enqueue(enc.encode(text));
			c.close();
		},
	}).getReader();
}

async function collect(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
	const decoder = new TextDecoder();
	let out = '';
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		out += decoder.decode(value);
	}
	return out;
}

function processorWith(callsPerIteration: ExtractedToolCall[][]): StreamProcessor & { formatted: ToolExecutionResult[][] } {
	let i = 0;
	const formatted: ToolExecutionResult[][] = [];
	return {
		formatted,
		async processStream(reader): Promise<StreamProcessingResult> {
			while (!(await reader.read()).done) {}
			return { toolCalls: callsPerIteration[i++] ?? [], hasAssistantContent: false, rawContent: '' };
		},
		formatToolResultsForNextCall(results: ToolExecutionResult[]) {
			formatted.push(results);
			return results.map((r) => ({ id: r.toolCallId, result: r.result }));
		},
	};
}

function build(
	processor: StreamProcessor,
	opts: { openai?: any; config?: Partial<AgentLoopConfig>; maxTokens?: number; asOpenAI?: boolean; generate?: () => Promise<any> } = {},
) {
	const generate = opts.generate ?? (() => Promise.resolve(readerOf('next')));
	return new AgentLoopExecutor<any, any[]>(
		processor,
		generate,
		opts.openai ?? { chat: { completions: { create: vi.fn() } } },
		'model-x',
		opts.maxTokens ?? 128000,
		'user question',
		opts.config,
		opts.asOpenAI ?? true,
	);
}

const registered: string[] = [];
function tool(name: string, fn: (a: any) => unknown) {
	ToolService.tools.set(name, { schema: {} as any, fn });
	registered.push(name);
}

afterEach(() => {
	for (const n of registered.splice(0)) ToolService.tools.delete(n);
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('AgentLoopExecutor coverage', () => {
	test('Given formatAsOpenAI=false When max iterations reached Then warning is plain text', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		tool('t_plain', () => ({ ok: 1 }));
		const proc = processorWith([[{ id: 'c1', name: 't_plain', arguments: '{}' }], [{ id: 'c2', name: 't_plain', arguments: '{}' }]]);
		const exec = build(proc, { asOpenAI: false, config: { maxIterations: 1, enableToolResultSummarization: false } });

		const out = await collect(exec.execute(readerOf(), []));

		expect(out).toBe('⚠️ Atingi o limite de 1 iterações.');
	});

	test('Given formatAsOpenAI=true When max iterations reached Then warning is OpenAI delta JSON', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		tool('t_json', () => ({ ok: 1 }));
		const proc = processorWith([[{ id: 'c1', name: 't_json', arguments: '{}' }], [{ id: 'c2', name: 't_json', arguments: '{}' }]]);
		const exec = build(proc, { config: { maxIterations: 1, enableToolResultSummarization: false } });

		const out = await collect(exec.execute(readerOf(), []));

		expect(JSON.parse(out)).toEqual({ choices: [{ delta: { content: '⚠️ Atingi o limite de 1 iterações.' } }] });
	});

	test('Given formatAsOpenAI=false When processing fails Then error is plain text', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const proc: StreamProcessor = {
			processStream: () => Promise.reject(new Error('boom')),
			formatToolResultsForNextCall: () => [],
		};
		const out = await collect(build(proc, { asOpenAI: false }).execute(readerOf(), []));

		expect(out).toBe('Erro: boom');
	});

	test('Given a non-Error rejection When processing Then it is stringified in the error chunk', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const proc: StreamProcessor = {
			processStream: () => Promise.reject('plain string failure'),
			formatToolResultsForNextCall: () => [],
		};
		const out = await collect(build(proc).execute(readerOf(), []));

		expect(JSON.parse(out)).toEqual({ choices: [{ delta: { content: 'Erro: plain string failure' } }] });
	});

	test('Given a tool that throws a non-Error When executed Then the result carries the stringified error', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		tool('t_throw', () => {
			throw 'raw failure';
		});
		const proc = processorWith([[{ id: 'c1', name: 't_throw', arguments: '{}' }], []]);

		await collect(build(proc, { config: { enableToolResultSummarization: false } }).execute(readerOf(), []));

		expect(proc.formatted[0][0]).toMatchObject({ toolCallId: 'c1', toolName: 't_throw', result: { error: 'raw failure' } });
	});

	test('Given invalid JSON arguments When tool executed Then the parse error is reported as tool result', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const fn = vi.fn();
		tool('t_badargs', fn);
		const proc = processorWith([[{ id: 'c1', name: 't_badargs', arguments: '{not json' }], []]);

		await collect(build(proc, { config: { enableToolResultSummarization: false } }).execute(readerOf(), []));

		expect(fn).not.toHaveBeenCalled();
		expect((proc.formatted[0][0].result as { error: string }).error).toMatch(/JSON/i);
	});

	test('Given unknown tool When executed Then result says function not found and tool is not called', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const proc = processorWith([[{ id: 'c1', name: 'nope_tool', arguments: '{}' }], []]);

		await collect(build(proc, { config: { enableToolResultSummarization: false } }).execute(readerOf(), []));

		expect(proc.formatted[0][0].result).toEqual({ error: 'Function nope_tool not found' });
	});

	test('Given summarization disabled When context is huge Then LLM is not called and results are kept', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const big = 'y'.repeat(50000);
		tool('t_big', () => ({ data: big }));
		const create = vi.fn();
		const proc = processorWith([[{ id: 'c1', name: 't_big', arguments: '{}' }], []]);

		await collect(
			build(proc, { openai: { chat: { completions: { create } } }, maxTokens: 1000, config: { enableToolResultSummarization: false } }).execute(readerOf(), []),
		);

		expect(create).not.toHaveBeenCalled();
		expect(proc.formatted[0][0].result).toEqual({ data: big });
	});

	test('Given over-limit context When summarizing Then LLM gets prompt and result is replaced with summary', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const big = 'z'.repeat(50000);
		tool('t_sum', () => ({ data: big }));
		const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: 'short summary' } }] });
		const proc = processorWith([[{ id: 'c1', name: 't_sum', arguments: '{"q":1}' }], []]);

		await collect(build(proc, { openai: { chat: { completions: { create } } }, maxTokens: 1000 }).execute(readerOf(), []));

		expect(create).toHaveBeenCalledTimes(1);
		const req = create.mock.calls[0][0];
		expect(req).toMatchObject({ model: 'model-x', max_tokens: 1000, temperature: 0 });
		expect(req.messages[0].role).toBe('user');
		expect(req.messages[0].content).toContain("User's original question: user question");
		expect(req.messages[0].content).toContain('Tool that was called: t_sum');
		expect(req.messages[0].content).toContain('Tool arguments: {"q":1}');
		// result truncated to 15000 chars in prompt
		expect(req.messages[0].content).not.toContain('z'.repeat(15001));
		expect(req.messages[0].content).toContain('z'.repeat(15000 - 9));
		expect(proc.formatted[0][0].result).toEqual({ summary: 'short summary', _original_size: JSON.stringify({ data: big }).length });
	});

	test('Given LLM returns empty content When summarizing Then first 4000 chars of the result are used', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const big = 'w'.repeat(50000);
		tool('t_empty', () => ({ data: big }));
		const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: '' } }] });
		const proc = processorWith([[{ id: 'c1', name: 't_empty', arguments: '{}' }], []]);

		await collect(build(proc, { openai: { chat: { completions: { create } } }, maxTokens: 1000 }).execute(readerOf(), []));

		const summary = (proc.formatted[0][0].result as { summary: string }).summary;
		expect(summary).toBe(JSON.stringify({ data: big }).substring(0, 4000));
	});

	test('Given LLM returns no choices When summarizing Then fallback to truncated result', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		tool('t_nochoice', () => ({ data: 'q'.repeat(50000) }));
		const create = vi.fn().mockResolvedValue({ choices: [] });
		const proc = processorWith([[{ id: 'c1', name: 't_nochoice', arguments: '{}' }], []]);

		await collect(build(proc, { openai: { chat: { completions: { create } } }, maxTokens: 1000 }).execute(readerOf(), []));

		const summary = (proc.formatted[0][0].result as { summary: string }).summary;
		expect(summary).toHaveLength(4000);
		expect(summary.startsWith('{"data":"qqq')).toBe(true);
	});

	test('Given summarization throws When summarizing Then result is truncated and flagged', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const big = 'v'.repeat(50000);
		tool('t_fail', () => ({ data: big }));
		const create = vi.fn().mockRejectedValue(new Error('llm down'));
		const proc = processorWith([[{ id: 'c1', name: 't_fail', arguments: '{}' }], []]);

		await collect(build(proc, { openai: { chat: { completions: { create } } }, maxTokens: 1000 }).execute(readerOf(), []));

		const full = JSON.stringify({ data: big });
		expect(proc.formatted[0][0].result).toEqual({ truncated: full.substring(0, 4000), _original_size: full.length, _summarization_failed: true });
		expect(errSpy).toHaveBeenCalledWith('Failed to summarize result for t_fail:', expect.any(Error));
	});

	test('Given generateFn args When looping Then messages are appended and args are forwarded', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		tool('t_args', () => 'plain');
		const generate = vi.fn().mockResolvedValue(readerOf('next'));
		const proc = processorWith([[{ id: 'c1', name: 't_args', arguments: '{}' }], []]);
		const exec = new AgentLoopExecutor<any, [string, number]>(proc, generate, {} as any, 'm', 128000, 'q', { enableToolResultSummarization: false });
		const messages: any[] = [{ role: 'user' }];

		await collect(exec.execute(readerOf(), messages, 'extra', 7));

		expect(messages).toEqual([{ role: 'user' }, { id: 'c1', result: 'plain' }]);
		expect(generate).toHaveBeenCalledWith(messages, 'extra', 7);
	});

	test('Given tool exceeding timeout When executed Then error result is "Tool execution timeout"', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.useFakeTimers();
		tool('t_slow', () => new Promise(() => {}));
		const proc = processorWith([[{ id: 'c1', name: 't_slow', arguments: '{}' }], []]);
		const reader = build(proc, { config: { toolExecutionTimeout: 50, enableToolResultSummarization: false } }).execute(readerOf(), []);

		const pending = collect(reader);
		await vi.advanceTimersByTimeAsync(60);
		await pending;

		expect(proc.formatted[0][0].result).toEqual({ error: 'Tool execution timeout' });
	});
});
