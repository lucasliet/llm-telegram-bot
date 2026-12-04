import { describe, expect, test } from 'vitest';
import type { ToolExecutionResult } from '@/service/openai/agent/AgentLoopConfig.ts';
import { ResponsesAPIStreamProcessor } from '@/service/openai/stream/ResponsesAPIStream.ts';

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
const added = (index: number, item: Record<string, unknown>) => sse({ type: 'response.output_item.added', output_index: index, item });
const delta = (index: number, d?: string) => sse({ type: 'response.function_call_arguments.delta', output_index: index, delta: d });
const done = (index: number, args?: string) => sse({ type: 'response.function_call_arguments.done', output_index: index, arguments: args });

describe('ResponsesAPIStreamProcessor.processStream', () => {
	test('Given text deltas When processed Then content accumulates and chunks are forwarded unchanged', async () => {
		const { enqueued, controller } = sink();
		const chunks = [
			sse({ type: 'response.output_text.delta', delta: 'Oi ' }),
			sse({ type: 'response.output_text.delta', delta: 'mundo' }),
			sse({ type: 'response.output_text.delta' }),
			'data: [DONE]\n',
		];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result).toEqual({ toolCalls: [], hasAssistantContent: true, rawContent: 'Oi mundo' });
		expect(enqueued.map((u) => new TextDecoder().decode(u))).toEqual(chunks);
	});

	test('Given function call lifecycle When processed Then completed call uses final arguments', async () => {
		const { controller } = sink();
		const chunks = [added(0, { type: 'function_call', call_id: 'call_1', name: 'search' }), delta(0, '{"q"'), delta(0, ':1}'), done(0, '{"q":1}')];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result).toEqual({
			toolCalls: [{ id: 'call_1', name: 'search', arguments: '{"q":1}' }],
			hasAssistantContent: false,
			rawContent: '',
		});
	});

	test('Given done event without arguments When processed Then accumulated delta arguments are kept', async () => {
		const { controller } = sink();
		const chunks = [added(1, { type: 'function_call', call_id: 'c', name: 'n' }), delta(1, 'AB'), delta(1), done(1)];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.toolCalls).toEqual([{ id: 'c', name: 'n', arguments: 'AB' }]);
	});

	test('Given function_call item without call_id or name When processed Then empty strings are used', async () => {
		const { controller } = sink();
		const chunks = [added(0, { type: 'function_call' }), done(0, '{}')];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.toolCalls).toEqual([{ id: '', name: '', arguments: '{}' }]);
	});

	test('Given multiple calls with interleaved events When processed Then they complete in done order', async () => {
		const { controller } = sink();
		const chunks = [
			added(0, { type: 'function_call', call_id: 'a', name: 'fa' }),
			added(1, { type: 'function_call', call_id: 'b', name: 'fb' }),
			delta(1, '{"b":1}'),
			delta(0, '{"a":1}'),
			done(1),
			done(0),
		];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.toolCalls).toEqual([
			{ id: 'b', name: 'fb', arguments: '{"b":1}' },
			{ id: 'a', name: 'fa', arguments: '{"a":1}' },
		]);
	});

	test('Given a call that never receives done When processed Then it is not returned', async () => {
		const { controller } = sink();
		const chunks = [added(0, { type: 'function_call', call_id: 'a', name: 'fa' }), delta(0, '{}')];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.toolCalls).toEqual([]);
	});

	test('Given a done event repeated for the same index When processed Then it completes only once', async () => {
		const { controller } = sink();
		const chunks = [added(0, { type: 'function_call', call_id: 'a', name: 'fa' }), done(0, '{}'), done(0, '{"again":1}')];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result.toolCalls).toEqual([{ id: 'a', name: 'fa', arguments: '{}' }]);
	});

	test('Given events for unknown index or non function_call items When processed Then they are ignored', async () => {
		const { controller } = sink();
		const chunks = [
			added(0, { type: 'message' }),
			sse({ type: 'response.output_item.added', output_index: 3 }),
			delta(9, 'zzz'),
			done(9, '{}'),
			sse({ type: 'response.completed' }),
		];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result).toEqual({ toolCalls: [], hasAssistantContent: false, rawContent: '' });
	});

	test('Given lines without prefix, blank, empty data and invalid JSON When processed Then handled safely', async () => {
		const { controller } = sink();
		const chunks = [`${JSON.stringify({ type: 'response.output_text.delta', delta: 'raw' })}\n`, '\n', 'data:\n', 'data: {broken\n'];

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf(chunks), controller);

		expect(result).toEqual({ toolCalls: [], hasAssistantContent: true, rawContent: 'raw' });
	});

	test('Given a line and multibyte char split across chunks When processed Then it is reassembled', async () => {
		const { controller } = sink();
		const bytes = new TextEncoder().encode(sse({ type: 'response.output_text.delta', delta: 'ção' }));
		const cut = bytes.indexOf(0xc3) + 1;

		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf([bytes.slice(0, cut), bytes.slice(cut)]), controller);

		expect(result.rawContent).toBe('ção');
	});

	test('Given empty stream When processed Then result is empty', async () => {
		const { controller } = sink();
		const result = await new ResponsesAPIStreamProcessor().processStream(readerOf([]), controller);

		expect(result).toEqual({ toolCalls: [], hasAssistantContent: false, rawContent: '' });
	});
});

describe('ResponsesAPIStreamProcessor.formatToolResultsForNextCall', () => {
	test('Given results When formatted Then each yields function_call followed by function_call_output', () => {
		const results: ToolExecutionResult[] = [
			{ toolCallId: 'c1', toolName: 'a', arguments: '{"x":1}', result: { ok: true }, executionTimeMs: 1 },
			{ toolCallId: 'c2', toolName: 'b', arguments: '{}', result: 'text', executionTimeMs: 2 },
		];

		const items = new ResponsesAPIStreamProcessor().formatToolResultsForNextCall(results);

		expect(items).toEqual([
			{ type: 'function_call', call_id: 'c1', name: 'a', arguments: '{"x":1}' },
			{ type: 'function_call_output', call_id: 'c1', output: '{"ok":true}' },
			{ type: 'function_call', call_id: 'c2', name: 'b', arguments: '{}' },
			{ type: 'function_call_output', call_id: 'c2', output: '"text"' },
		]);
	});

	test('Given no results When formatted Then empty list', () => {
		expect(new ResponsesAPIStreamProcessor().formatToolResultsForNextCall([])).toEqual([]);
	});
});
