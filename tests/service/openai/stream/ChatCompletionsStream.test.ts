import { describe, expect, test } from 'vitest';
import type { ToolExecutionResult } from '@/service/openai/agent/AgentLoopConfig.ts';
import { ChatCompletionsStreamProcessor } from '@/service/openai/stream/ChatCompletionsStream.ts';

function readerOf(chunks: (string | Uint8Array)[]): ReadableStreamDefaultReader<Uint8Array> {
	const enc = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(c) {
			for (const ch of chunks) c.enqueue(typeof ch === 'string' ? enc.encode(ch) : ch);
			c.close();
		},
	}).getReader();
}

function sink() {
	const enqueued: Uint8Array[] = [];
	const controller = { enqueue: (v: Uint8Array) => enqueued.push(v) } as unknown as ReadableStreamDefaultController<Uint8Array>;
	return { enqueued, controller };
}

const sse = (obj: unknown) => `data: ${JSON.stringify(obj)}\n`;

describe('ChatCompletionsStreamProcessor.processStream', () => {
	test('Given content deltas When processed Then content is concatenated and chunks are forwarded unchanged', async () => {
		const { enqueued, controller } = sink();
		const chunks = [sse({ choices: [{ delta: { content: 'Hel' } }] }), sse({ choices: [{ delta: { content: 'lo' } }] }), 'data: [DONE]\n'];

		const result = await new ChatCompletionsStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result).toEqual({ toolCalls: [], hasAssistantContent: true, rawContent: 'Hello' });
		expect(enqueued.map((u) => new TextDecoder().decode(u))).toEqual(chunks);
	});

	test('Given empty stream When processed Then result is empty', async () => {
		const { enqueued, controller } = sink();
		const result = await new ChatCompletionsStreamProcessor().processStream(readerOf([]), controller);

		expect(result).toEqual({ toolCalls: [], hasAssistantContent: false, rawContent: '' });
		expect(enqueued).toHaveLength(0);
	});

	test('Given tool call split across deltas When processed Then arguments are accumulated per index', async () => {
		const { controller } = sink();
		const chunks = [
			sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'search', arguments: '{"q":' } }] } }] }),
			sse({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_b', function: { name: 'time', arguments: '{}' } }] } }] }),
			sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] } }] }),
		];

		const result = await new ChatCompletionsStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.hasAssistantContent).toBe(false);
		expect(result.toolCalls).toEqual([
			{ id: 'call_a', name: 'search', arguments: '{"q":"x"}' },
			{ id: 'call_b', name: 'time', arguments: '{}' },
		]);
	});

	test('Given id and name arriving after the first delta When processed Then they are filled in later', async () => {
		const { controller } = sink();
		const chunks = [
			sse({ choices: [{ delta: { tool_calls: [{ index: 2, function: { arguments: '{' } }] } }] }),
			sse({ choices: [{ delta: { tool_calls: [{ index: 2, id: 'late', function: { name: 'fn', arguments: '}' } }] } }] }),
		];

		const result = await new ChatCompletionsStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.toolCalls).toEqual([{ id: 'late', name: 'fn', arguments: '{}' }]);
	});

	test('Given tool call without index When processed Then index defaults to 0', async () => {
		const { controller } = sink();
		const chunks = [
			sse({ choices: [{ delta: { tool_calls: [{ id: 'c', function: { name: 'f', arguments: '1' } }] } }] }),
			sse({ choices: [{ delta: { tool_calls: [{ function: { arguments: '2' } }] } }] }),
		];

		const result = await new ChatCompletionsStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.toolCalls).toEqual([{ id: 'c', name: 'f', arguments: '12' }]);
	});

	test('Given incomplete tool calls (no id or no name) When processed Then they are filtered out', async () => {
		const { controller } = sink();
		const chunks = [
			sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'only_id' }] } }] }),
			sse({ choices: [{ delta: { tool_calls: [{ index: 1, function: { name: 'only_name' } }] } }] }),
			sse({ choices: [{ delta: { tool_calls: [{ index: 2, id: 'ok', function: { name: 'good' } }] } }] }),
		];

		const result = await new ChatCompletionsStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.toolCalls).toEqual([{ id: 'ok', name: 'good', arguments: '' }]);
	});

	test('Given lines without data prefix, blank lines, invalid JSON and odd shapes When processed Then they are skipped safely', async () => {
		const { controller } = sink();
		const chunks = [
			`${JSON.stringify({ choices: [{ delta: { content: 'raw' } }] })}\n`,
			'\n',
			'data:\n',
			'data: {not json}\n',
			'data: null\n',
			sse({ choices: [] }),
			sse({ choices: [{ delta: { content: '' } }] }),
			sse({}),
		];

		const result = await new ChatCompletionsStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result).toEqual({ toolCalls: [], hasAssistantContent: true, rawContent: 'raw' });
	});

	test('Given a line split across chunks and a multibyte char split across bytes When processed Then it is reassembled', async () => {
		const { controller } = sink();
		const bytes = new TextEncoder().encode(sse({ choices: [{ delta: { content: 'olá' } }] }));
		const cut = bytes.indexOf(0xc3) + 1; // split the 2-byte "á"
		const result = await new ChatCompletionsStreamProcessor().processStream(readerOf([bytes.slice(0, cut), bytes.slice(cut)]), controller);

		expect(result.rawContent).toBe('olá');
	});

	test('Given trailing data without newline When processed Then it is ignored', async () => {
		const { controller } = sink();
		const result = await new ChatCompletionsStreamProcessor().processStream(
			readerOf([`data: ${JSON.stringify({ choices: [{ delta: { content: 'x' } }] })}`]),
			controller,
		);

		expect(result).toEqual({ toolCalls: [], hasAssistantContent: false, rawContent: '' });
	});
});

describe('ChatCompletionsStreamProcessor.formatToolResultsForNextCall', () => {
	test('Given results When formatted Then one assistant message with all tool_calls followed by tool messages', () => {
		const results: ToolExecutionResult[] = [
			{ toolCallId: 'c1', toolName: 'a', arguments: '{"x":1}', result: { ok: true }, executionTimeMs: 1 },
			{ toolCallId: 'c2', toolName: 'b', arguments: '{}', result: 'text', executionTimeMs: 2 },
		];

		const messages = new ChatCompletionsStreamProcessor().formatToolResultsForNextCall(results);

		expect(messages).toEqual([
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{ id: 'c1', type: 'function', function: { name: 'a', arguments: '{"x":1}' } },
					{ id: 'c2', type: 'function', function: { name: 'b', arguments: '{}' } },
				],
			},
			{ role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
			{ role: 'tool', tool_call_id: 'c2', content: '"text"' },
		]);
	});

	test('Given no results When formatted Then only an empty assistant message is produced', () => {
		expect(new ChatCompletionsStreamProcessor().formatToolResultsForNextCall([])).toEqual([{ role: 'assistant', content: null, tool_calls: [] }]);
	});
});
