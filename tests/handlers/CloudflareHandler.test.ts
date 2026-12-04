import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import '@/service/TelegramService.ts';
import { cloudflareModels } from '@/config/models.ts';
import { handleCloudflare } from '@/handlers/CloudflareHandler.ts';
import CloudFlareService from '@/service/openai/CloudFlareService.ts';

const streamReply = { reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (body: string) => body };

/**
 * Build a fake Telegram context for a text message, or for a photo message captioned with the text.
 * @param text - Message text, or caption when photos are given
 * @param photos - Photos attached to the message
 * @returns Fake context
 */
function createCtx(text: string, photos?: unknown[]): any {
	const message = photos ? { message_id: 10, caption: text } : { message_id: 10, text };
	return {
		replyWithPhoto: vi.fn(() => Promise.resolve()),
		replyWithQuote: vi.fn(() => Promise.resolve()),
		streamReply: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: photos ? undefined : text, photos, caption: photos ? text : undefined, quote: undefined }),
		),
		api: { getFile: () => Promise.resolve({ file_path: 'photos/a.jpg' }) },
		message,
	};
}

describe('CloudflareHandler', () => {
	const original = {
		generateText: CloudFlareService.prototype.generateText,
		generateTextFromImage: CloudFlareService.prototype.generateTextFromImage,
		generateImageBinary: CloudFlareService.prototype.generateImageBinary,
	};
	const usedModels: string[] = [];
	const generateText = vi.fn(function (this: { model: string }, ..._args: unknown[]) {
		usedModels.push(this.model);
		return Promise.resolve(streamReply);
	});
	const generateTextFromImage = vi.fn((..._args: unknown[]) => Promise.resolve(streamReply));
	const generateImageBinary = vi.fn((..._args: unknown[]) => Promise.resolve(new Uint8Array([1, 2, 3])));

	beforeAll(() => {
		Object.assign(CloudFlareService.prototype, { generateText, generateTextFromImage, generateImageBinary });
	});

	afterAll(() => {
		Object.assign(CloudFlareService.prototype, original);
	});

	test('comando qwen responde com texto em stream', async () => {
		// Given
		const ctx = createCtx('qwen: hello');

		// When
		await handleCloudflare(ctx);

		// Then
		expect(generateText.mock.calls[0]).toEqual(['user:1', '', 'hello']);
		expect(ctx.streamReply).toHaveBeenCalledTimes(1);
	});

	test('cada comando de chat usa o seu modelo', async () => {
		// Given
		usedModels.length = 0;

		// When
		await handleCloudflare(createCtx('Gemma: hello'));
		await handleCloudflare(createCtx('qwen: hello'));

		// Then
		expect(usedModels).toEqual([cloudflareModels.textModel, cloudflareModels.qwenModel]);
		expect(generateText.mock.calls.at(-2)).toEqual(['user:1', '', 'hello']);
	});

	test('prefixo qwen em qualquer caixa é removido do prompt', async () => {
		// Given
		const ctx = createCtx('Qwen: hello');

		// When
		await handleCloudflare(ctx);

		// Then
		expect(generateText.mock.calls.at(-1)).toEqual(['user:1', '', 'hello']);
	});

	test('foto sem legenda usa o prompt padrão de imagem', async () => {
		// Given
		const ctx = createCtx('', [{ file_id: 'f1' }]);

		// When
		await handleCloudflare(ctx, 'qwen: ');

		// Then
		expect(generateTextFromImage.mock.calls.at(-1)?.[3]).toBe('descreva a imagem');
	});

	test('mensagem com foto usa o caminho de visão', async () => {
		// Given
		const ctx = createCtx('QWEN: o que é isso?', [{ file_id: 'f1' }]);

		// When
		await handleCloudflare(ctx);

		// Then
		expect(generateTextFromImage.mock.calls.at(-1)?.[3]).toBe('o que é isso?');
		expect(ctx.streamReply).toHaveBeenCalledTimes(1);
	});

	test('comando cloudflareImage gera a imagem a partir do prompt sem o prefixo', async () => {
		// Given
		const ctx = createCtx('cloudflareImage: a tree');

		// When
		await handleCloudflare(ctx);

		// Then
		expect(generateImageBinary.mock.calls[0]).toEqual(['a tree']);
		expect(ctx.replyWithPhoto).toHaveBeenCalledTimes(1);
	});

	test('comando cloudflareImage sem prompt não chama o modelo', async () => {
		// Given
		const ctx = createCtx('cloudflareImage:');
		const callsBefore = generateImageBinary.mock.calls.length;

		// When
		await handleCloudflare(ctx);

		// Then
		expect(generateImageBinary.mock.calls.length).toEqual(callsBefore);
		expect(ctx.replyWithQuote).toHaveBeenCalledTimes(1);
	});
});
