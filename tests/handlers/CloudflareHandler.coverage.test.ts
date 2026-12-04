import { afterEach, describe, expect, test, vi } from 'vitest';
import '@/service/TelegramService.ts';
import { handleCloudflare } from '@/handlers/CloudflareHandler.ts';
import CloudFlareService from '@/service/openai/CloudFlareService.ts';

const streamReply: any = { reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (b: string) => b };

function createCtx(message: Record<string, unknown> | undefined, contextMessage?: string): any {
	return {
		replyWithPhoto: vi.fn(() => Promise.resolve()),
		replyWithQuote: vi.fn(() => Promise.resolve()),
		streamReply: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', contextMessage, photos: undefined, caption: undefined, quote: undefined })),
		message,
	};
}

describe('handleCloudflare (ramos de seleção da mensagem)', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('usa a legenda quando não há texto', async () => {
		const generateImageBinary = vi.spyOn(CloudFlareService.prototype, 'generateImageBinary').mockResolvedValue(new Uint8Array([9]) as any);
		const ctx = createCtx({ message_id: 5, caption: 'image: a dog' });
		await handleCloudflare(ctx);
		expect(generateImageBinary).toHaveBeenCalledWith('a dog');
		expect(ctx.chatAction).toBe('upload_photo');
		const [file, opts] = ctx.replyWithPhoto.mock.calls[0];
		expect(file.filename).toBe('image.jpg');
		expect(opts).toEqual({ reply_to_message_id: 5 });
	});

	test('mensagem vazia delega ao chat com a mensagem do contexto e sem prompt responde nada a processar', async () => {
		const generateText = vi.spyOn(CloudFlareService.prototype, 'generateText').mockResolvedValue(streamReply);
		const ctx = createCtx(undefined, 'gemma: oi');
		await handleCloudflare(ctx);
		expect(generateText).toHaveBeenCalledWith('user:1', '', 'oi');
		expect(ctx.streamReply).toHaveBeenCalledWith(streamReply);

		const empty = createCtx(undefined, undefined);
		await handleCloudflare(empty);
		expect(empty.replyWithQuote).toHaveBeenCalledWith('consigo ler apenas texto, foto ou imagem anexada como arquivo');
	});

	test('geração de imagem sem message_id responde sem reply_to', async () => {
		vi.spyOn(CloudFlareService.prototype, 'generateImageBinary').mockResolvedValue(new Uint8Array([1]) as any);
		const ctx = createCtx(undefined);
		await handleCloudflare(ctx, 'image: x');
		expect(ctx.replyWithPhoto.mock.calls[0][1]).toEqual({ reply_to_message_id: undefined });
	});
});
