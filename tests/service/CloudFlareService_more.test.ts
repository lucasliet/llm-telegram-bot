import type OpenAi from 'openai';
import { afterAll, describe, expect, test } from 'vitest';
import { cloudflareModels } from '@/config/models.ts';
import { setWorkersAi, type WorkersAiBinding } from '@/config/WorkersAi.ts';
import CloudFlareService from '@/service/openai/CloudFlareService.ts';

interface RunCall {
	model: string;
	inputs: Record<string, any>;
}

/**
 * Register a fake Workers AI binding that records every call.
 * @param runResult - Value (or factory) returned by `run`
 * @param conversions - Value returned by `toMarkdown`
 * @returns Calls received by `run`
 */
function useFakeWorkersAi(runResult: unknown | (() => unknown), conversions: Awaited<ReturnType<WorkersAiBinding['toMarkdown']>> = []): RunCall[] {
	const calls: RunCall[] = [];
	setWorkersAi({
		run: (model, inputs) => {
			calls.push({ model, inputs });
			return Promise.resolve(typeof runResult === 'function' ? runResult() : runResult);
		},
		toMarkdown: () => Promise.resolve(conversions),
	});
	return calls;
}

/**
 * Build the SSE body the binding returns for a streamed chat completion.
 * @param contents - Text deltas, one per chunk
 * @returns SSE stream
 */
function chatCompletionStream(contents: string[]): ReadableStream<Uint8Array> {
	const events = contents.map((content) => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`);
	return new Response([...events, 'data: [DONE]\n\n'].join('')).body!;
}

/**
 * Read a streamed reply and join the text of every chunk.
 * @param reader - Reader returned by the service
 * @param responseMap - Maps a raw chunk line to its text
 * @returns Full reply text
 */
async function readReply(reader: ReadableStreamDefaultReader<Uint8Array>, responseMap: (body: string) => string): Promise<string> {
	const decoder = new TextDecoder();
	let raw = '';
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		raw += decoder.decode(value, { stream: true });
	}
	return raw.split('\n').filter(Boolean).map(responseMap).join('');
}

describe('CloudFlareService', () => {
	afterAll(() => {
		setWorkersAi(null);
	});

	test('generateText envia o chat completion pelo binding e devolve o stream', async () => {
		// Given
		const calls = useFakeWorkersAi(() => chatCompletionStream(['ol', 'á']));

		// When
		const { reader, responseMap } = await new CloudFlareService().generateText('user:cf-text', '', 'oi');
		const reply = await readReply(reader, responseMap!);

		// Then
		expect(reply).toBe('olá');
		expect(calls[0].model).toEqual(cloudflareModels.textModel);
		expect(calls[0].inputs.stream).toBe(true);
		expect(calls[0].inputs.model).toBe(undefined);
		expect(calls[0].inputs.messages.at(-1)).toEqual({ role: 'user', content: 'oi' });
	});

	test('generateText propaga a mensagem de erro do binding', async () => {
		// Given
		useFakeWorkersAi(() => {
			throw new Error('5028: model deprecated');
		});

		// When / Then
		await expect(new CloudFlareService().generateText('user:cf-error', '', 'oi')).rejects.toThrow('5028: model deprecated');
	});

	test('generateImageBinary envia o prompt como multipart e decodifica a imagem', async () => {
		// Given
		const calls = useFakeWorkersAi({ image: btoa('png') });

		// When
		const bytes = await new CloudFlareService().generateImageBinary('a tree');

		// Then
		const { body, contentType } = calls[0].inputs.multipart;
		const form = await new Response(body, { headers: { 'content-type': contentType } }).formData();
		expect(calls[0].model).toEqual(cloudflareModels.imageModel);
		expect(form.get('prompt')).toBe('a tree');
		expect(new TextDecoder().decode(bytes)).toBe('png');
	});

	test('generateImageBinary falha quando o modelo não devolve imagem', async () => {
		// Given
		useFakeWorkersAi({});

		// When / Then
		await expect(new CloudFlareService().generateImageBinary('a tree')).rejects.toThrow('não retornou nenhuma imagem');
	});

	test('chat completion sem stream devolve o JSON do binding', async () => {
		// Given
		const completion = { choices: [{ index: 0, message: { role: 'assistant', content: 'resumo' } }] };
		const calls = useFakeWorkersAi(completion);
		const service = new CloudFlareService() as unknown as { openai: OpenAi };

		// When
		const response = await service.openai.chat.completions.create({
			model: cloudflareModels.textModel,
			messages: [{ role: 'user', content: 'resuma' }],
		});

		// Then
		expect(response.choices[0].message.content).toBe('resumo');
		expect(calls[0].inputs.stream).toBe(undefined);
	});

	test('generateTextFromImage envia as fotos em base64 em vez da URL do Telegram', async () => {
		// Given
		const calls = useFakeWorkersAi(() => chatCompletionStream(['uma foto']));
		const originalFetch = globalThis.fetch;
		globalThis.fetch = () => Promise.resolve(new Response(new Uint8Array([1, 2])));

		try {
			// When
			const photoUrl = Promise.resolve('https://api.telegram.org/file/bot123:test/photos/a.jpg');
			await new CloudFlareService().generateTextFromImage('user:cf-vision', '', [photoUrl], 'descreva');

			// Then
			const [text, image] = calls[0].inputs.messages.at(-1).content;
			expect(text).toEqual({ type: 'text', text: 'descreva' });
			expect(image).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AQI=' } });
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	test('transcribeAudio envia o áudio em base64 e devolve o texto', async () => {
		// Given
		const calls = useFakeWorkersAi({ text: 'hello' });

		// When
		const text = await new CloudFlareService().transcribeAudio(Promise.resolve(new Uint8Array([1, 2])));

		// Then
		expect(text).toBe('hello');
		expect(calls[0]).toEqual({ model: cloudflareModels.sttModel, inputs: { audio: 'AQI=' } });
	});

	test('transcribeFile junta o markdown de cada arquivo', async () => {
		// Given
		useFakeWorkersAi({}, [
			{ name: 'a.pdf', format: 'markdown', data: '# a' },
			{ name: 'b.pdf', format: 'markdown', data: '# b' },
		]);

		// When
		const markdown = await new CloudFlareService().transcribeFile([
			{ content: Promise.resolve(new Uint8Array([1])), fileName: 'a.pdf' },
			{ content: Promise.resolve(new Uint8Array([2])), fileName: 'b.pdf' },
		]);

		// Then
		expect(markdown).toBe('# a\n\n# b');
	});

	test('transcribeFile falha quando um arquivo não é convertido', async () => {
		// Given
		useFakeWorkersAi({}, [{ name: 'a.bin', format: 'error', error: 'unsupported' }]);

		// When / Then
		await expect(new CloudFlareService().transcribeFile([{ content: Promise.resolve(new Uint8Array([1])), fileName: 'a.bin' }])).rejects.toThrow('a.bin');
	});

	test('sem binding registrado o erro explica que só roda no Workers', async () => {
		// Given
		setWorkersAi(null);

		// When / Then
		await expect(new CloudFlareService().transcribeAudio(Promise.resolve(new Uint8Array([1])))).rejects.toThrow('Workers AI indisponível');
	});
});
