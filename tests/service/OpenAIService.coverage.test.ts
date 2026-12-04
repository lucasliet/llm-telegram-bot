import { afterEach, describe, expect, test, vi } from 'vitest';
import { openAIModels } from '@/config/models.ts';
import { getChatHistory } from '@/repository/ChatRepository.ts';
import { ContextCompressorService } from '@/service/ContextCompressorService.ts';
import OpenAiService, { executeToolCalls, getImageBase64String, responseMap, responsesResponseMap } from '@/service/openai/OpenAIService.ts';
import ToolService from '@/service/ToolService.ts';

const enc = new TextEncoder();

function streamOf(...lines: string[]): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(c) {
			for (const l of lines) c.enqueue(enc.encode(l));
			c.close();
		},
	});
}

function readerOf(...lines: string[]): ReadableStreamDefaultReader<Uint8Array> {
	return streamOf(...lines).getReader();
}

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
	const dec = new TextDecoder();
	let out = '';
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		out += dec.decode(value);
	}
	return out;
}

const chatLine = (content: string) => `${JSON.stringify({ choices: [{ delta: { content } }] })}\n`;

function fakeOpenAi(chatLines: string[] = [chatLine('ola')], respLines: string[] = []) {
	return {
		chat: { completions: { create: vi.fn(() => Promise.resolve({ toReadableStream: () => streamOf(...chatLines) })) } },
		responses: { create: vi.fn(() => Promise.resolve({ toReadableStream: () => streamOf(...respLines) })) },
		images: { generate: vi.fn() },
		audio: { transcriptions: { create: vi.fn() } },
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('OpenAiService constructor', () => {
	test('merges agentConfig overrides into the defaults', () => {
		const service = new OpenAiService(fakeOpenAi() as any, 'm', false, 1000, { maxIterations: 2 } as any) as any;
		expect(service.model).toBe('m');
		expect(service.supportTools).toBe(false);
		expect(service.maxTokens).toBe(1000);
		expect(service.agentConfig.maxIterations).toBe(2);
	});
});

describe('OpenAiService.generateTextFromImage', () => {
	test('sends photo urls and quote in a streaming completion and persists history on complete', async () => {
		const openai = fakeOpenAi([chatLine('x')]);
		const service = new OpenAiService(openai as any, 'gpt-x', true, 500);

		const res = await service.generateTextFromImage('user:img1', 'q', [Promise.resolve('http://a/1.png'), Promise.resolve('http://a/2.png')], 'describe');

		const params = (openai.chat.completions.create.mock.calls[0] as any)[0];
		expect(params.model).toBe('gpt-x');
		expect(params.max_tokens).toBe(500);
		expect(params.stream).toBe(true);
		expect(params.messages[0].role).toBe('system');
		expect(params.messages.at(-1)).toEqual({
			role: 'user',
			content: [
				{ type: 'text', text: 'quote: "q"\n\ndescribe' },
				{ type: 'image_url', image_url: { url: 'http://a/1.png' } },
				{ type: 'image_url', image_url: { url: 'http://a/2.png' } },
			],
		});
		expect(await drain(res.reader)).toBe(chatLine('x'));
		await res.onComplete!('resp');
		const history = await getChatHistory('user:img1');
		expect(history.slice(-2)).toEqual([
			{ role: 'user', content: 'quote: "q"\n\ndescribe' },
			{ role: 'assistant', content: 'resp' },
		]);
		expect(res.responseMap).toBe(responseMap);
	});

	test('without quote uses prompt as-is and base64 inlines the photos when requested', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
		const openai = fakeOpenAi();
		const service = new OpenAiService(openai as any);

		await service.generateTextFromImage('user:img2', '', [Promise.resolve('http://a/p.png')], 'p', true);

		const params = (openai.chat.completions.create.mock.calls[0] as any)[0];
		expect(params.messages.at(-1).content).toEqual([
			{ type: 'text', text: 'p' },
			{ type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
		]);
	});
});

describe('OpenAiService.generateText', () => {
	test('uses chat completions with tools, reasoning effort and history', async () => {
		const openai = fakeOpenAi([chatLine('hi')]);
		const service = new OpenAiService(openai as any, 'gpt-5-mini', true, 777);

		const res = await service.generateText('user:gt1', 'qq', 'pergunta');

		expect(openai.responses.create).not.toHaveBeenCalled();
		const params = (openai.chat.completions.create.mock.calls[0] as any)[0];
		expect(params).toMatchObject({
			model: 'gpt-5-mini',
			max_tokens: 777,
			stream: true,
			reasoning_effort: 'low',
			tool_choice: 'auto',
			tools: ToolService.schemas,
		});
		expect(params.messages.at(-1)).toEqual({ role: 'user', content: 'quote: "qq"\n\npergunta' });
		expect(res.isCompressed).toBe(false);
		expect(res.responseMap).toBe(responseMap);
		expect(await drain(res.reader)).toContain('hi');
		await res.onComplete!('answer');
		expect((await getChatHistory('user:gt1')).slice(-2)).toEqual([
			{ role: 'user', content: 'quote: "qq"\n\npergunta' },
			{ role: 'assistant', content: 'answer' },
		]);
	});

	test('omits tools when supportTools is false', async () => {
		const openai = fakeOpenAi();
		await new OpenAiService(openai as any, 'gpt-5-mini', false).generateText('user:gt2', '', 'p');
		const params = (openai.chat.completions.create.mock.calls[0] as any)[0];
		expect(params.tools).toBeUndefined();
		expect(params.tool_choice).toBeUndefined();
	});

	test('overwrites history with compressed one when compression happens', async () => {
		const compressed = [{ role: 'user', content: 'resumo' }] as any;
		vi.spyOn(ContextCompressorService, 'compressIfNeeded').mockResolvedValue({ history: compressed, didCompress: true });
		const openai = fakeOpenAi();
		const service = new OpenAiService(openai as any, 'gpt-5-mini', false);

		const res = await service.generateText('user:gt3', '', 'p');

		expect(res.isCompressed).toBe(true);
		expect(await getChatHistory('user:gt3')).toEqual(compressed);
		const params = (openai.chat.completions.create.mock.calls[0] as any)[0];
		expect(params.messages.slice(1)).toEqual([...compressed, { role: 'user', content: 'p' }]);
	});

	test('delegates to the Responses API for configured models', async () => {
		const respLine = `${JSON.stringify({ type: 'response.output_text.delta', delta: 'r' })}\n`;
		const openai = fakeOpenAi([], [respLine]);
		const model = (await import('@/config/models.ts')).MODELS_USING_RESPONSES_API[0];
		const service = new OpenAiService(openai as any, model, true, 900);

		const res = await service.generateText('user:gt4', 'qt', 'p');

		expect(openai.chat.completions.create).not.toHaveBeenCalled();
		const params = (openai.responses.create.mock.calls[0] as any)[0];
		expect(params).toMatchObject({ model, stream: true, max_output_tokens: 900, tools: ToolService.responsesSchemas });
		expect(params.input.at(-1)).toEqual({ role: 'user', content: 'quote: "qt"\n\np' });
		expect(res.responseMap).toBe(responsesResponseMap);
		expect(await drain(res.reader)).toContain('r');
	});
});

describe('OpenAiService.generateTextWithResponses', () => {
	test('compresses history, omits tools when unsupported and reports isCompressed', async () => {
		const compressed = [{ role: 'user', content: 'resumo' }] as any;
		vi.spyOn(ContextCompressorService, 'compressIfNeeded').mockResolvedValue({ history: compressed, didCompress: true });
		const openai = fakeOpenAi();
		const service = new OpenAiService(openai as any, 'm', false);

		const res = await service.generateTextWithResponses('user:resp1', '', 'p');

		expect(res.isCompressed).toBe(true);
		expect(await getChatHistory('user:resp1')).toEqual(compressed);
		const params = (openai.responses.create.mock.calls[0] as any)[0];
		expect(params.tools).toBeUndefined();
		expect(params.input.slice(1)).toEqual([...compressed, { role: 'user', content: 'p' }]);
		await res.onComplete!('a');
		expect((await getChatHistory('user:resp1')).slice(-2)).toEqual([
			{ role: 'user', content: 'p' },
			{ role: 'assistant', content: 'a' },
		]);
	});
});

describe('OpenAiService.generateImage', () => {
	test('requests a 1024 url image and returns the urls', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const openai = fakeOpenAi();
		openai.images.generate.mockResolvedValue({ data: [{ url: 'http://img/1' }, { url: 'http://img/2' }] });

		const urls = await new OpenAiService(openai as any).generateImage('u1', 'gato', 'natural');

		expect(urls).toEqual(['http://img/1', 'http://img/2']);
		expect(openai.images.generate).toHaveBeenCalledWith({
			model: openAIModels.imageModel,
			prompt: 'gato',
			quality: 'standard',
			size: '1024x1024',
			n: 1,
			response_format: 'url',
			user: 'u1',
			style: 'natural',
		});
	});

	test('defaults to vivid style', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const openai = fakeOpenAi();
		openai.images.generate.mockResolvedValue({ data: [{ url: 'u' }] });
		await new OpenAiService(openai as any).generateImage('u1', 'x');
		expect((openai.images.generate.mock.calls[0] as any)[0].style).toBe('vivid');
	});

	test.each([[{ data: [] }], [{}]])('throws when no images are generated (%j)', async (response) => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const openai = fakeOpenAi();
		openai.images.generate.mockResolvedValue(response);
		await expect(new OpenAiService(openai as any).generateImage('u1', 'x')).rejects.toThrow('No images generated.');
	});
});

describe('OpenAiService.transcribeAudio', () => {
	test('sends the audio file with the stt model and returns the text', async () => {
		const openai = fakeOpenAi();
		openai.audio.transcriptions.create.mockResolvedValue({ text: 'transcrito' });

		const text = await new OpenAiService(openai as any).transcribeAudio(Promise.resolve(new Uint8Array([1, 2])), 'http://x/voice.ogg');

		expect(text).toBe('transcrito');
		const args = (openai.audio.transcriptions.create.mock.calls[0] as any)[0];
		expect(args.model).toBe(openAIModels.sttModel);
		expect(args.file).toBeInstanceOf(File);
		expect(new Uint8Array(await args.file.arrayBuffer())).toEqual(new Uint8Array([1, 2]));
	});
});

describe('response maps', () => {
	test('responseMap extracts delta content, falling back to empty', () => {
		expect(responseMap(JSON.stringify({ choices: [{ delta: { content: 'a' } }] }))).toBe('a');
		expect(responseMap(JSON.stringify({ choices: [{ delta: {} }] }))).toBe('');
		expect(responseMap(JSON.stringify({ choices: [] }))).toBe('');
		expect(responseMap('not json')).toBe('');
	});

	test('responsesResponseMap only extracts output_text deltas', () => {
		expect(responsesResponseMap(JSON.stringify({ type: 'response.output_text.delta', delta: 'z' }))).toBe('z');
		expect(responsesResponseMap(JSON.stringify({ type: 'response.output_text.delta' }))).toBe('');
		expect(responsesResponseMap(JSON.stringify({ type: 'response.completed', delta: 'z' }))).toBe('');
		expect(responsesResponseMap('nope')).toBe('');
	});
});

describe('getImageBase64String', () => {
	test('encodes fetched images with mime type from extension (jpg and extensionless map to jpeg)', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(new Uint8Array([1, 2, 3]))));

		const out = await getImageBase64String([Promise.resolve('http://a/x.JPG'), Promise.resolve('http://a/x.webp'), Promise.resolve('http://a/x')]);

		expect(out).toEqual(['data:image/jpeg;base64,AQID', 'data:image/webp;base64,AQID', 'data:image/jpeg;base64,AQID']);
	});

	test('returns the original url when the response is not ok', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('no', { status: 404, statusText: 'Not Found' }));

		const out = await getImageBase64String([Promise.resolve('http://a/x.png')]);

		expect(out).toEqual(['http://a/x.png']);
		expect(warn).toHaveBeenCalledOnce();
	});

	test('returns the original url when fetch throws', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('boom'));

		const out = await getImageBase64String([Promise.resolve('http://a/x.png')]);

		expect(out).toEqual(['http://a/x.png']);
		expect(err).toHaveBeenCalledOnce();
	});
});

describe('executeToolCalls', () => {
	const toolCallLine = (index: number, extra: Record<string, unknown>) =>
		`${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index, ...extra }] } }] })}\n`;

	afterEach(() => {
		ToolService.tools.delete('t_echo');
	});

	test('runs the tool with merged streamed arguments and forwards the follow-up stream', async () => {
		const fn = vi.fn((args: any) => ({ got: args.q }));
		ToolService.tools.set('t_echo', { schema: {} as any, fn } as any);
		const initial = readerOf(
			toolCallLine(0, { id: '1', type: 'function', function: { name: 't_echo', arguments: '{"q":' } }),
			toolCallLine(0, { function: { arguments: '"z"}' } }),
			toolCallLine(0, {}),
		);
		const messages: any[] = [];
		const generate = vi.fn(() => Promise.resolve(readerOf(chatLine('final'))));

		const out = await drain(executeToolCalls(generate as any, initial, messages, 'extra'));

		expect(fn).toHaveBeenCalledWith({ q: 'z' });
		expect(generate).toHaveBeenCalledWith(messages, 'extra');
		expect(messages).toEqual([
			{ role: 'assistant', name: 't_echo', content: '', function_call: { name: 't_echo', arguments: '{"q":"z"}' } },
			{ role: 'function', name: 't_echo', content: JSON.stringify({ got: 'z' }) },
		]);
		expect(out.endsWith(chatLine('final'))).toBe(true);
	});

	test('does not call the follow-up when there are no tool calls and tolerates invalid lines', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const generate = vi.fn();

		const out = await drain(executeToolCalls(generate, readerOf('garbage\n\n', chatLine('plain')), []));

		expect(out).toBe(`garbage\n\n${chatLine('plain')}`);
		expect(generate).not.toHaveBeenCalled();
	});

	test('skips tool calls with invalid arguments or unknown functions but still asks for the follow-up', async () => {
		const err = vi.spyOn(console, 'error').mockImplementation(() => {});
		const initial = readerOf(
			toolCallLine(0, { id: '1', type: 'function', function: { name: 't_echo', arguments: '{bad' } }),
			toolCallLine(1, { id: '2', type: 'function', function: { name: 'nope_fn', arguments: '{}' } }),
		);
		const messages: any[] = [];
		const generate = vi.fn(() => Promise.resolve(readerOf(chatLine('f'))));

		await drain(executeToolCalls(generate as any, initial, messages));

		expect(messages).toEqual([]);
		expect(generate).toHaveBeenCalledOnce();
		expect(err).toHaveBeenCalledWith('Function nope_fn not found.');
		expect(err.mock.calls[0][0]).toBe('Error parsing function arguments:');
	});

	test('emits an error chunk when the initial stream fails', async () => {
		const failing = new ReadableStream<Uint8Array>({
			pull() {
				throw new Error('stream down');
			},
		}).getReader();

		const out = await drain(executeToolCalls(vi.fn(), failing, []));

		expect(responseMap(out)).toBe('Eita, algo deu errado: stream down');
	});

	test('reports non-Error failures by their value', async () => {
		const failing = new ReadableStream<Uint8Array>({
			pull() {
				throw 'plain-string';
			},
		}).getReader();

		const out = await drain(executeToolCalls(vi.fn(), failing, []));

		expect(responseMap(out)).toBe('Eita, algo deu errado: plain-string');
	});

	test('reports failures from the follow-up generation', async () => {
		ToolService.tools.set('t_echo', { schema: {} as any, fn: () => 1 } as any);
		const initial = readerOf(toolCallLine(0, { id: '1', type: 'function', function: { name: 't_echo', arguments: '{}' } }));

		const out = await drain(executeToolCalls(() => Promise.reject(new Error('followup failed')), initial, []));

		expect(responseMap(out.slice(out.indexOf('{"choices":[{"delta":{"content":"Eita')))).toBe('Eita, algo deu errado: followup failed');
	});
});
