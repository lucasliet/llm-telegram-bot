import process from 'node:process';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type AgentLoopConfig, DEFAULT_AGENT_CONFIG, type ToolExecutionResult } from '@/service/openai/agent/AgentLoopConfig.ts';
import { AgentLoopExecutor } from '@/service/openai/agent/AgentLoopExecutor.ts';
import type { ExtractedToolCall, StreamProcessingResult, StreamProcessor } from '@/service/openai/stream/StreamProcessor.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';
import { INJECTION_WARNING } from '@/service/systemone/ToolResultFilter.ts';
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

async function collect(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
	while (!(await reader.read()).done) {}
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

function build(processor: StreamProcessor, opts: { create?: ReturnType<typeof vi.fn>; config?: Partial<AgentLoopConfig>; maxTokens?: number } = {}) {
	const create = opts.create ?? vi.fn().mockResolvedValue({ choices: [{ message: { content: 'resumo llm' } }] });
	const executor = new AgentLoopExecutor<any, any[]>(
		processor,
		() => Promise.resolve(readerOf('next')),
		{ chat: { completions: { create } } } as any,
		'model-x',
		opts.maxTokens ?? 128000,
		'user question',
		opts.config,
		true,
	);
	return { executor, create };
}

const undo: (() => void)[] = [];

function tool(name: string, fn: (args: any) => unknown): void {
	const original = ToolService.tools.get(name);
	ToolService.tools.set(name, { schema: {} as any, fn: fn as any });
	undo.push(() => (original ? ToolService.tools.set(name, original) : ToolService.tools.delete(name)));
}

interface Scores {
	relevant?: number;
	injection?: number;
}

function install(scores: Scores, snippets: string[] = []) {
	const run = vi.fn(async (_model: string, inputs: Record<string, unknown>) => {
		if (inputs.fields) {
			return {
				model: 'clairic',
				answers: { snippets: { type: 'list', value: snippets, confidences: snippets.map(() => 0.9) } },
				truncated: false,
				usage: { input_tokens: 1, output_tokens: 0, passes: 1 },
			};
		}
		const answers: Record<string, unknown> = {};
		for (const id of Object.keys(inputs.questions as Record<string, unknown>)) answers[id] = { type: 'noul', noul: scores[id as keyof Scores] ?? 0.5 };
		return { model: 'clef', answers, usage: { input_tokens: 5, output_tokens: 1 } };
	});
	setSystemOneBinding({ run });
	return run;
}

const clefCalls = (run: ReturnType<typeof vi.fn>) => run.mock.calls.filter((c) => (c[1] as any).questions);

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	setSystemOneBinding(null);
	for (const fn of undo.splice(0)) fn();
	vi.restoreAllMocks();
	delete process.env.SYSTEM_ONE_ENABLED;
	delete process.env.SYSTEM_ONE_DISABLED_FEATURES;
});

describe('config', () => {
	test('the default config enables the System One filter and keeps the tool timeout', () => {
		expect(DEFAULT_AGENT_CONFIG.enableSystemOneToolFilter).toBe(true);
		expect(DEFAULT_AGENT_CONFIG.toolExecutionTimeout).toBe(30000);
		expect(DEFAULT_AGENT_CONFIG.enableToolResultSummarization).toBe(true);
	});
});

describe('guarded tools under budget', () => {
	test('an irrelevant fetch result is replaced by the irrelevant outcome, with the raw JSON arguments and the user question sent to Clef', async () => {
		const content = 'p'.repeat(2000);
		tool('fetch', () => ({ content }));
		const run = install({ relevant: 0.05, injection: 0.1 });
		const proc = processorWith([[{ id: 'c1', name: 'fetch', arguments: '{"url":"https://a.test"}' }], []]);

		await collect(build(proc).executor.execute(readerOf(), []));

		const calls = clefCalls(run);
		expect(calls).toHaveLength(1);
		const body = calls[0][1] as any;
		expect(body.state.user_question).toBe('user question');
		expect(body.state.tool).toBe('fetch');
		expect(body.state.tool_arguments).toBe('{"url":"https://a.test"}');
		expect(Object.keys(body.questions).sort()).toEqual(['injection', 'relevant']);
		const result = proc.formatted[0][0].result as any;
		expect(result._system_one).toBe('irrelevant');
		expect(result.preview).toBe(JSON.stringify({ content }).slice(0, 500));
		expect(result._original_size).toBe(JSON.stringify({ content }).length);
	});

	test('an injection is reduced to verbatim snippets with the warning', async () => {
		const text = `{"content":"${'a'.repeat(600)} dado util ${'b'.repeat(600)}"}`;
		tool('search_searx', () => JSON.parse(text));
		install({ relevant: 0.9, injection: 0.95 }, ['dado util']);
		const proc = processorWith([[{ id: 'c1', name: 'search_searx', arguments: '{"query":"x"}' }], []]);

		await collect(build(proc).executor.execute(readerOf(), []));

		expect(proc.formatted[0][0].result).toEqual({
			_system_one: 'snippets',
			snippets: ['dado util'],
			_original_size: text.length,
			_warning: INJECTION_WARNING,
		});
	});

	test('an injection without snippets flags the content', async () => {
		tool('fetch', () => ({ content: 'q'.repeat(1500) }));
		install({ relevant: 0.9, injection: 0.95 }, []);
		const proc = processorWith([[{ id: 'c1', name: 'fetch', arguments: '{}' }], []]);

		await collect(build(proc).executor.execute(readerOf(), []));

		const result = proc.formatted[0][0].result as any;
		expect(result._system_one).toBe('flagged');
		expect(result._warning).toBe(INJECTION_WARNING);
	});

	test('a relevant guarded result is kept unchanged', async () => {
		tool('fetch', () => ({ content: 'ok'.repeat(500) }));
		install({ relevant: 0.9, injection: 0.1 });
		const proc = processorWith([[{ id: 'c1', name: 'fetch', arguments: '{}' }], []]);

		await collect(build(proc).executor.execute(readerOf(), []));

		expect(proc.formatted[0][0].result).toEqual({ content: 'ok'.repeat(500) });
	});

	test('an unguarded tool under budget never calls System One', async () => {
		tool('t_plain', () => ({ data: 'n'.repeat(3000) }));
		const run = install({ relevant: 0.01 });
		const proc = processorWith([[{ id: 'c1', name: 't_plain', arguments: '{}' }], []]);

		await collect(build(proc).executor.execute(readerOf(), []));

		expect(run).not.toHaveBeenCalled();
		expect(proc.formatted[0][0].result).toEqual({ data: 'n'.repeat(3000) });
	});

	test('a tool returning undefined does not break the filter path', async () => {
		tool('fetch', () => undefined);
		const run = install({});
		const proc = processorWith([[{ id: 'c1', name: 'fetch', arguments: '{}' }], []]);

		await collect(build(proc).executor.execute(readerOf(), []));

		expect(run).not.toHaveBeenCalled();
		expect(proc.formatted[0][0].result).toBeUndefined();
	});
});

describe('over the context budget', () => {
	const needle = 'trecho importante';
	const big = `${'z'.repeat(20000)} ${needle} ${'y'.repeat(20000)}`;

	test('System One snippets replace the LLM summarization for any tool', async () => {
		tool('t_big', () => ({ data: big }));
		const run = install({ relevant: 0.9 }, [needle]);
		const proc = processorWith([[{ id: 'c1', name: 't_big', arguments: '{}' }], []]);
		const { executor, create } = build(proc, { maxTokens: 1000 });

		await collect(executor.execute(readerOf(), []));

		expect(create).not.toHaveBeenCalled();
		expect(clefCalls(run)).toHaveLength(1);
		expect(proc.formatted[0][0].result).toEqual({ _system_one: 'snippets', snippets: [needle], _original_size: JSON.stringify({ data: big }).length });
	});

	test('when System One is unavailable the LLM summarization runs as before', async () => {
		tool('t_big2', () => ({ data: big }));
		const proc = processorWith([[{ id: 'c1', name: 't_big2', arguments: '{"a":1}' }], []]);
		const { executor, create } = build(proc, { maxTokens: 1000 });

		await collect(executor.execute(readerOf(), []));

		expect(create).toHaveBeenCalledTimes(1);
		expect(proc.formatted[0][0].result).toEqual({ summary: 'resumo llm', _original_size: JSON.stringify({ data: big }).length });
	});

	test('when System One returns no snippets the summarization failure still truncates', async () => {
		tool('t_big3', () => ({ data: big }));
		install({ relevant: 0.9 }, []);
		const proc = processorWith([[{ id: 'c1', name: 't_big3', arguments: '{}' }], []]);
		const { executor } = build(proc, { maxTokens: 1000, create: vi.fn().mockRejectedValue(new Error('llm down')) });

		await collect(executor.execute(readerOf(), []));

		const full = JSON.stringify({ data: big });
		expect(proc.formatted[0][0].result).toEqual({ truncated: full.substring(0, 4000), _original_size: full.length, _summarization_failed: true });
	});

	test('with the filter disabled behaviour is exactly the legacy summarization and no System One call is made', async () => {
		tool('fetch', () => ({ data: big }));
		const run = install({ relevant: 0.01, injection: 0.99 }, [needle]);
		const proc = processorWith([[{ id: 'c1', name: 'fetch', arguments: '{}' }], []]);
		const { executor, create } = build(proc, { maxTokens: 1000, config: { enableSystemOneToolFilter: false } });

		await collect(executor.execute(readerOf(), []));

		expect(run).not.toHaveBeenCalled();
		expect(create).toHaveBeenCalledTimes(1);
		expect((proc.formatted[0][0].result as any).summary).toBe('resumo llm');
	});
});

describe('flag combinations', () => {
	test('both features disabled keeps the results untouched without estimating', async () => {
		tool('fetch', () => ({ content: 'k'.repeat(2000) }));
		const run = install({ relevant: 0.01 });
		const proc = processorWith([[{ id: 'c1', name: 'fetch', arguments: '{}' }], []]);
		const { executor, create } = build(proc, { config: { enableSystemOneToolFilter: false, enableToolResultSummarization: false } });

		await collect(executor.execute(readerOf(), []));

		expect(run).not.toHaveBeenCalled();
		expect(create).not.toHaveBeenCalled();
		expect(proc.formatted[0][0].result).toEqual({ content: 'k'.repeat(2000) });
	});

	test('summarization disabled but filter enabled still filters guarded tools and skips the LLM for unguarded ones over budget', async () => {
		tool('fetch', () => ({ content: 'k'.repeat(2000) }));
		tool('t_huge', () => ({ data: 'h'.repeat(50000) }));
		const run = install({ relevant: 0.05, injection: 0.1 });
		const proc = processorWith([
			[
				{ id: 'c1', name: 'fetch', arguments: '{}' },
				{ id: 'c2', name: 't_huge', arguments: '{}' },
			],
			[],
		]);
		const { executor, create } = build(proc, { maxTokens: 1000, config: { enableToolResultSummarization: false } });

		await collect(executor.execute(readerOf(), []));

		expect(create).not.toHaveBeenCalled();
		expect(run).toHaveBeenCalled();
		const [fetchResult, hugeResult] = proc.formatted[0];
		expect(clefCalls(run).map((c) => (c[1] as any).state.tool)).toEqual(['fetch', 't_huge']);
		expect(fetchResult.result).toEqual({ content: 'k'.repeat(2000) });
		expect(hugeResult.result).toEqual({ data: 'h'.repeat(50000) });
	});

	test('the toolResults and guardrail features can be switched off through the environment so results stay unchanged', async () => {
		process.env.SYSTEM_ONE_DISABLED_FEATURES = 'toolResults,guardrail';
		tool('fetch', () => ({ content: 'k'.repeat(2000) }));
		const run = install({ relevant: 0.01 });
		const proc = processorWith([[{ id: 'c1', name: 'fetch', arguments: '{}' }], []]);

		await collect(build(proc).executor.execute(readerOf(), []));

		expect(run).not.toHaveBeenCalled();
		expect(proc.formatted[0][0].result).toEqual({ content: 'k'.repeat(2000) });
	});
});
