import { afterEach, describe, expect, test, vi } from 'vitest';

const executeToolCallsMock = vi.hoisted(() => vi.fn());
const responseMapMock = vi.hoisted(() => vi.fn((body: string) => `mapped:${body}`));

vi.mock('../../src/service/openai/OpenAIService.ts', () => ({
	executeToolCalls: executeToolCallsMock,
	responseMap: responseMapMock,
}));

import ToolUsageAdapter, { ToolUsageAdapter as AdapterClass } from '../../src/adapter/ToolUsageAdapter.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function readerFromChunks(chunks: string[]): ReadableStreamDefaultReader<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const c of chunks) controller.enqueue(encoder.encode(c));
			controller.close();
		},
	}).getReader();
}

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string[]> {
	const out: string[] = [];
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		out.push(decoder.decode(value));
	}
	return out;
}

const adapter = new AdapterClass() as any;

afterEach(() => {
	vi.restoreAllMocks();
	executeToolCallsMock.mockReset();
	responseMapMock.mockClear();
});

describe('_generateToolsInfoString / modifyMessagesWithToolInfo', () => {
	test('returns empty string without tools or functions', () => {
		expect(adapter._generateToolsInfoString(undefined)).toBe('');
		expect(adapter._generateToolsInfoString({})).toBe('');
		expect(adapter._generateToolsInfoString({ tools: [], functions: [] })).toBe('');
	});

	test('lists tools, functions and fallbacks for unknown tools', () => {
		const info = adapter._generateToolsInfoString({
			tools: [
				{ type: 'function', function: { name: 'a', description: 'desc a', parameters: { type: 'object' } } },
				{ type: 'other' },
				{ type: 'function', function: { name: 'nodesc' } },
			],
			functions: [{ name: 'f', description: 'func desc', parameters: { x: 1 } }, { name: 'g' }],
		});
		expect(info).toContain('\nTOOLS:\n1. a: desc a\n   Parameters: {\n  "type": "object"\n}\n');
		expect(info).toContain('2. unknown_tool: \n');
		expect(info).toContain('3. nodesc: \n');
		expect(info).toContain('\nFUNCTIONS:\n1. f: func desc\n   Parameters: {\n  "x": 1\n}\n');
		expect(info).toContain('2. g: \n');
		expect(info).toContain('```function\n');
		expect(info).toContain('The very last part of your response must be the tool call block.');
	});

	test('handles tool_choice variants', () => {
		const tools = [{ type: 'function', function: { name: 'a' } }];
		expect(adapter._generateToolsInfoString({ tools, tool_choice: 'none' })).toContain('Do not use any tools unless absolutely necessary.');
		expect(adapter._generateToolsInfoString({ tools, tool_choice: { type: 'function', function: { name: 'a' } } })).toContain(
			'You must use the tool "a" to answer this query.',
		);
		const auto = adapter._generateToolsInfoString({ tools, tool_choice: 'auto' });
		expect(auto).not.toContain('Do not use');
		expect(auto).not.toContain('You must use');
	});

	test('handles legacy function_call variants when tool_choice is absent', () => {
		const functions = [{ name: 'f' }];
		expect(adapter._generateToolsInfoString({ functions, function_call: 'none' })).toContain('Do not use any functions unless absolutely necessary.');
		expect(adapter._generateToolsInfoString({ functions, function_call: { name: 'f' } })).toContain('You must use the function "f" to answer this query.');
		const auto = adapter._generateToolsInfoString({ functions, function_call: 'auto' });
		expect(auto).not.toContain('Do not use');
		expect(auto).not.toContain('You must use');
	});

	test('tool_choice takes precedence over function_call', () => {
		const info = adapter._generateToolsInfoString({ functions: [{ name: 'f' }], tool_choice: 'none', function_call: { name: 'f' } });
		expect(info).toContain('Do not use any tools unless absolutely necessary.');
		expect(info).not.toContain('You must use the function');
	});

	test('appends info to last user message with array content, keeping only text parts', () => {
		const messages = [
			{ role: 'user', content: 'first' },
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'a' },
					{ type: 'image_url', image_url: { url: 'x' } },
					{ type: 'text', text: 'b' },
				],
			},
		];
		const result = ToolUsageAdapter.modifyMessagesWithToolInfo(messages as any, { functions: [{ name: 'f' }] });
		expect(result[0]).toEqual({ role: 'user', content: 'first' });
		expect((result[1] as any).content.startsWith('ab\n\nYou have access to the following tools:')).toBe(true);
		expect((messages[1] as any).content).toHaveLength(3);
	});

	test('uses empty original content when content is neither string nor array', () => {
		const result = ToolUsageAdapter.modifyMessagesWithToolInfo([{ role: 'user', content: null }] as any, { functions: [{ name: 'f' }] });
		expect((result[0] as any).content.startsWith('\n\nYou have access')).toBe(true);
	});

	test('leaves messages untouched without user message or without tools', () => {
		const noUser = [{ role: 'assistant', content: 'x' }];
		expect(ToolUsageAdapter.modifyMessagesWithToolInfo(noUser as any, { functions: [{ name: 'f' }] })).toEqual(noUser);
		const withUser = [{ role: 'user', content: 'x' }];
		expect(ToolUsageAdapter.modifyMessagesWithToolInfo(withUser as any)).toEqual(withUser);
	});

	test('converts tool role messages to assistant messages with JSON-encoded result', () => {
		const result = ToolUsageAdapter.modifyMessagesWithToolInfo([{ role: 'tool', content: 'res', tool_call_id: 'abc' }] as any);
		expect(result).toEqual([
			{
				role: 'assistant',
				content: 'This was the result of the tool call with ID abc, I will use it to formulate my next response: ```json\n"res"\n```',
			},
		]);
	});
});

describe('_isValidFunctionCall / _extractToolCalls', () => {
	test('validates function call shape', () => {
		expect(adapter._isValidFunctionCall({ name: 'a', arguments: {} })).toBe(true);
		expect(adapter._isValidFunctionCall({ name: '', arguments: {} })).toBe(false);
		expect(adapter._isValidFunctionCall({ name: 'a', arguments: null })).toBe(false);
		expect(adapter._isValidFunctionCall({ name: 'a', arguments: [] })).toBe(false);
		expect(adapter._isValidFunctionCall({ name: 'a', arguments: 'x' })).toBe(false);
		expect(adapter._isValidFunctionCall({ name: 1, arguments: {} })).toBe(false);
		expect(adapter._isValidFunctionCall('str')).toBe(false);
	});

	test('extracts valid blocks and removes them from content', () => {
		vi.spyOn(crypto, 'randomUUID')
			.mockReturnValueOnce('uuid-1' as any)
			.mockReturnValueOnce('uuid-2' as any);
		const content = 'Intro\n```function\n{"name":"a","arguments":{"x":1}}\n```\nmid\n```json\n{"name":"b","arguments":{}}\n```\nend';
		const { toolCalls, cleanedContent } = adapter._extractToolCalls(content);
		expect(toolCalls).toEqual([
			{ id: 'uuid-1', type: 'function', function: { name: 'a', arguments: '{"x":1}' } },
			{ id: 'uuid-2', type: 'function', function: { name: 'b', arguments: '{}' } },
		]);
		expect(cleanedContent).toBe('Intro\n\nmid\n\nend');
	});

	test('warns and keeps block when object invalid or JSON malformed', () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const bad = '```function\n{"name":"a","arguments":[]}\n```';
		const malformed = '```function\n{not json\n```';
		const r1 = adapter._extractToolCalls(bad);
		expect(r1.toolCalls).toBeNull();
		expect(r1.cleanedContent).toBe(bad);
		const r2 = adapter._extractToolCalls(malformed);
		expect(r2.toolCalls).toBeNull();
		expect(r2.cleanedContent).toBe(malformed);
		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn.mock.calls[0][0]).toBe('Parsed function object is not valid:');
		expect(warn.mock.calls[1][0]).toBe('Failed to parse potential function call JSON:');
		expect(warn.mock.calls[1][1]).toBe('{not json');
	});
});

describe('mapResponse', () => {
	test('applies map fn, skips empty mapped chunks', async () => {
		const reader = ToolUsageAdapter.mapResponse(readerFromChunks(['a', 'skip', 'b']), false, (s: string) => (s === 'skip' ? '' : s.toUpperCase()));
		expect(await drain(reader)).toEqual(['A', 'B']);
	});

	test('passes through raw text without map fn', async () => {
		expect(await drain(ToolUsageAdapter.mapResponse(readerFromChunks(['x', 'y'])))).toEqual(['x', 'y']);
	});

	test('formats chunks as OpenAI chunks, empty text becoming a stop chunk', async () => {
		const out = await drain(ToolUsageAdapter.mapResponse(readerFromChunks(['hi', '']), true));
		expect(out).toEqual([
			JSON.stringify({ choices: [{ delta: { content: 'hi' }, finish_reason: null }] }),
			JSON.stringify({ choices: [{ delta: { content: '' }, finish_reason: 'stop' }] }),
		]);
	});

	test('errors the output stream and logs when source read fails', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		const boom = new Error('boom');
		const source = {
			read: vi.fn().mockRejectedValue(boom),
			releaseLock: vi.fn(),
		} as any;
		const reader = ToolUsageAdapter.mapResponse(source);
		await expect(reader.read()).rejects.toBe(boom);
		expect(err).toHaveBeenCalledWith('Error in mapResponse stream:', boom);
	});
});

describe('_processAdapterToolCallChunk', () => {
	test('ignores plain text', () => {
		expect(adapter._processAdapterToolCallChunk('hello')).toEqual({ processed: false, toolCalls: null, formattedChunks: [] });
	});

	test('ignores JSON that mentions function_call but has no tool calls', () => {
		const result = adapter._processAdapterToolCallChunk('{"foo":"function_call"}');
		expect(result).toEqual({ processed: false, toolCalls: null, formattedChunks: [] });
		expect(adapter._processAdapterToolCallChunk('{"output":[{"type":"message"}],"x":"function_call"}').processed).toBe(false);
	});

	test('formats adapter key tool calls with function passthrough', () => {
		const calls = [{ id: 'c1', type: 'function', function: { name: 'a', arguments: '{}' } }];
		const result = adapter._processAdapterToolCallChunk(JSON.stringify({ __adapter_tool_calls: calls }));
		expect(result.processed).toBe(true);
		expect(result.toolCalls).toEqual([{ index: 0, id: 'c1', type: 'function', function: { name: 'a', arguments: '{}' } }]);
		expect(result.formattedChunks).toEqual([
			{ choices: [{ delta: { content: null, tool_calls: [result.toolCalls[0]] }, finish_reason: null }] },
			{ choices: [{ delta: { content: null }, finish_reason: 'tool_calls' }] },
		]);
	});

	test('formats Responses-style function_call output items', () => {
		const body = {
			output: [
				{ type: 'message' },
				{ type: 'function_call', id: 'f1', name: 'n1', arguments: '{"a":1}' },
				{ type: 'function_call', id: 'f2', name: 'n2', arguments: { b: 2 } },
				{ type: 'function_call', id: 'f3', name: 'n3' },
			],
		};
		const result = adapter._processAdapterToolCallChunk(JSON.stringify(body));
		expect(result.processed).toBe(true);
		expect(result.toolCalls).toEqual([
			{ index: 0, id: 'f1', type: 'function_call', function: { name: 'n1', arguments: '{"a":1}' } },
			{ index: 1, id: 'f2', type: 'function_call', function: { name: 'n2', arguments: '{"b":2}' } },
			{ index: 2, id: 'f3', type: 'function_call', function: { name: 'n3', arguments: '{}' } },
		]);
		expect(result.formattedChunks).toHaveLength(4);
	});

	test('logs and returns unprocessed on invalid JSON', () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		const chunk = 'text with function_call but not json';
		expect(adapter._processAdapterToolCallChunk(chunk)).toEqual({ processed: false, toolCalls: null, formattedChunks: [] });
		expect(err).toHaveBeenCalledTimes(1);
		expect(err.mock.calls[0][0]).toBe('Error processing adapter tool call chunk:');
		expect(err.mock.calls[0][3]).toBe(chunk);
	});

	test('empty adapter tool call list is still flagged processed', () => {
		expect(adapter._processAdapterToolCallChunk('{"__adapter_tool_calls":[]}').processed).toBe(true);
	});
});

describe('_formatStreamToOpenAIInterface', () => {
	test('wraps text chunks and appends final stop chunk', async () => {
		const out = await drain(adapter._formatStreamToOpenAIInterface(readerFromChunks(['a', 'b'])));
		expect(out.map((o) => JSON.parse(o))).toEqual([
			{ choices: [{ delta: { content: 'a' }, finish_reason: null }] },
			{ choices: [{ delta: { content: 'b' }, finish_reason: null }] },
			{ choices: [{ delta: { content: '' }, finish_reason: 'stop' }] },
		]);
	});

	test('emits tool call chunks and no stop chunk when tool calls detected', async () => {
		const payload = JSON.stringify({ __adapter_tool_calls: [{ id: 'i', type: 'function', function: { name: 'n', arguments: '{}' } }] });
		const out = (await drain(adapter._formatStreamToOpenAIInterface(readerFromChunks(['txt', payload])))).map((o) => JSON.parse(o));
		expect(out).toHaveLength(3);
		expect(out[1].choices[0].delta.tool_calls[0]).toEqual({ index: 0, id: 'i', type: 'function', function: { name: 'n', arguments: '{}' } });
		expect(out[2].choices[0].finish_reason).toBe('tool_calls');
	});

	test('errors output when source fails', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		const boom = new Error('fail');
		const source = { read: vi.fn().mockRejectedValue(boom), releaseLock: vi.fn() } as any;
		await expect(adapter._formatStreamToOpenAIInterface(source).read()).rejects.toBe(boom);
		expect(err).toHaveBeenCalledWith('Error in _formatStreamToOpenAIInterface:', boom);
	});
});

describe('_extractToolCallsFromStream', () => {
	const call = '{"name":"a","arguments":{"x":1}}';

	async function run(chunks: string[], mapFn?: (s: string) => string) {
		return (await drain(adapter._extractToolCallsFromStream(readerFromChunks(chunks), mapFn))).join('');
	}

	test('passes plain text through', async () => {
		expect(await run(['hello ', 'world'])).toBe('hello world');
	});

	test('extracts a tool block, keeping text before and after', async () => {
		vi.spyOn(crypto, 'randomUUID').mockReturnValue('u1' as any);
		const out = await run(['Before\n```function\n', `${call}\n`, '```\nAfter']);
		expect(out).toBe(
			`Before\n${JSON.stringify({ __adapter_tool_calls: [{ id: 'u1', type: 'function', function: { name: 'a', arguments: '{"x":1}' } }] })}\nAfter`,
		);
	});

	test('holds back a possible fence start until it resolves to plain text', async () => {
		expect(await run(['text ``', '`', ' more'])).toBe('text ``` more');
	});

	test('applies responseChunkMapFn to each chunk', async () => {
		expect(await run(['ab', 'cd'], (s) => s.toUpperCase())).toBe('ABCD');
	});

	test('emits cleaned text of block when contents are not a valid call', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await run(['```json\n{"foo":1}\n```'])).toBe('```json\n{"foo":1}\n```');
	});

	test('processes incomplete tool block at end of stream', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const out = await run(['hi ```function\n{"name":"a"']);
		expect(out).toBe('hi ```function\n{"name":"a"');
		expect(warn).toHaveBeenCalledWith('Stream ended while inside a tool block. Processing incomplete block.');
	});

	test('errors output when source fails', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		const boom = new Error('x');
		const source = { read: vi.fn().mockRejectedValue(boom), releaseLock: vi.fn() } as any;
		await expect(adapter._extractToolCallsFromStream(source).read()).rejects.toBe(boom);
		expect(err).toHaveBeenCalledWith('Error in _extractToolCallsFromStream:', boom);
	});
});

describe('processModelResponse', () => {
	test('pipes extraction and formatting into executeToolCalls then maps with OpenAI response map', async () => {
		const generate = vi.fn();
		const messages = [{ role: 'user', content: 'q' }] as any;
		let received: string[] = [];
		// executeToolCalls here is synchronous in signature; emulate by returning a reader built from a drained stream
		executeToolCallsMock.mockImplementation((_gen: unknown, reader: ReadableStreamDefaultReader<Uint8Array>) => {
			void drain(reader).then((r) => {
				received = r;
			});
			return readerFromChunks(['final']);
		});
		const out = adapter.processModelResponse(generate, readerFromChunks(['hello']), messages, undefined, 'extra1', 2);
		expect(await drain(out)).toEqual(['mapped:final']);
		expect(executeToolCallsMock).toHaveBeenCalledTimes(1);
		const args = executeToolCallsMock.mock.calls[0];
		expect(args[0]).toBe(generate);
		expect(args[2]).toBe(messages);
		expect(args.slice(3)).toEqual(['extra1', 2]);
		expect(responseMapMock).toHaveBeenCalledWith('final');
		await vi.waitFor(() =>
			expect(received.map((r) => JSON.parse(r))).toEqual([
				{ choices: [{ delta: { content: 'hello' }, finish_reason: null }] },
				{ choices: [{ delta: { content: '' }, finish_reason: 'stop' }] },
			]),
		);
	});
});
