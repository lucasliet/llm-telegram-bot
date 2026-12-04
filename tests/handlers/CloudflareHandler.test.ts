import { assertEquals } from 'asserts';
import { spy } from 'mock';
import '@/service/TelegramService.ts';
import { handleCloudflare } from '@/handlers/CloudflareHandler.ts';
import CloudFlareService from '@/service/openai/CloudFlareService.ts';
import { cloudflareModels } from '@/config/models.ts';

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
		replyWithPhoto: spy(() => Promise.resolve()),
		replyWithQuote: spy(() => Promise.resolve()),
		streamReply: spy(() => Promise.resolve()),
		extractContextKeys: spy(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: photos ? undefined : text, photos, caption: photos ? text : undefined, quote: undefined })
		),
		api: { getFile: () => Promise.resolve({ file_path: 'photos/a.jpg' }) },
		message,
	};
}

Deno.test('CloudflareHandler', async (t) => {
	const original = {
		generateText: CloudFlareService.prototype.generateText,
		generateTextFromImage: CloudFlareService.prototype.generateTextFromImage,
		generateImageBinary: CloudFlareService.prototype.generateImageBinary,
	};
	const usedModels: string[] = [];
	const generateText = spy(function (this: { model: string }, ..._args: unknown[]) {
		usedModels.push(this.model);
		return Promise.resolve(streamReply);
	});
	const generateTextFromImage = spy((..._args: unknown[]) => Promise.resolve(streamReply));
	const generateImageBinary = spy((..._args: unknown[]) => Promise.resolve(new Uint8Array([1, 2, 3])));
	Object.assign(CloudFlareService.prototype, { generateText, generateTextFromImage, generateImageBinary });

	try {
		await t.step('comando qwen responde com texto em stream', async () => {
			// Given
			const ctx = createCtx('qwen: hello');

			// When
			await handleCloudflare(ctx);

			// Then
			assertEquals(generateText.calls[0].args, ['user:1', '', 'hello']);
			assertEquals(ctx.streamReply.calls.length, 1);
		});

		await t.step('cada comando de chat usa o seu modelo', async () => {
			// Given
			usedModels.length = 0;

			// When
			await handleCloudflare(createCtx('Gemma: hello'));
			await handleCloudflare(createCtx('qwen: hello'));

			// Then
			assertEquals(usedModels, [cloudflareModels.textModel, cloudflareModels.qwenModel]);
			assertEquals(generateText.calls.at(-2)?.args, ['user:1', '', 'hello']);
		});

		await t.step('prefixo qwen em qualquer caixa é removido do prompt', async () => {
			// Given
			const ctx = createCtx('Qwen: hello');

			// When
			await handleCloudflare(ctx);

			// Then
			assertEquals(generateText.calls.at(-1)?.args, ['user:1', '', 'hello']);
		});

		await t.step('foto sem legenda usa o prompt padrão de imagem', async () => {
			// Given
			const ctx = createCtx('', [{ file_id: 'f1' }]);

			// When
			await handleCloudflare(ctx, 'qwen: ');

			// Then
			assertEquals(generateTextFromImage.calls.at(-1)?.args[3], 'descreva a imagem');
		});

		await t.step('mensagem com foto usa o caminho de visão', async () => {
			// Given
			const ctx = createCtx('QWEN: o que é isso?', [{ file_id: 'f1' }]);

			// When
			await handleCloudflare(ctx);

			// Then
			assertEquals(generateTextFromImage.calls.at(-1)?.args[3], 'o que é isso?');
			assertEquals(ctx.streamReply.calls.length, 1);
		});

		await t.step('comando cloudflareImage gera a imagem a partir do prompt sem o prefixo', async () => {
			// Given
			const ctx = createCtx('cloudflareImage: a tree');

			// When
			await handleCloudflare(ctx);

			// Then
			assertEquals(generateImageBinary.calls[0].args, ['a tree']);
			assertEquals(ctx.replyWithPhoto.calls.length, 1);
		});

		await t.step('comando cloudflareImage sem prompt não chama o modelo', async () => {
			// Given
			const ctx = createCtx('cloudflareImage:');
			const callsBefore = generateImageBinary.calls.length;

			// When
			await handleCloudflare(ctx);

			// Then
			assertEquals(generateImageBinary.calls.length, callsBefore);
			assertEquals(ctx.replyWithQuote.calls.length, 1);
		});
	} finally {
		Object.assign(CloudFlareService.prototype, original);
	}
});
