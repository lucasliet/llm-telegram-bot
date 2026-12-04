import { expect, test, vi } from 'vitest';
import { mockEnv } from '../test_helpers.ts';
import { InMemoryKeyValueStore, setKeyValueStore } from '@/repository/KeyValueStore.ts';

const streamResponse = () =>
	Promise.resolve({
		reader: new ReadableStream().getReader(),
		onComplete: () => Promise.resolve(),
		responseMap: (s: string) => s,
	});

class CurrentModelKeyValueStore extends InMemoryKeyValueStore {
	constructor(private readonly model: string) {
		super();
	}

	override get<T>(key: string): Promise<T | null> {
		return Promise.resolve(key.endsWith(':current_model') ? this.model as T : null);
	}
}

function stubKvWithCurrentModel(model: string): () => void {
	setKeyValueStore(new CurrentModelKeyValueStore(model));
	return () => setKeyValueStore(new InMemoryKeyValueStore());
}

test('replyTextContent forwards photo caption to vision handler when message has no text', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x', ADMIN_USER_IDS: '1' });
	const restoreKv = stubKvWithCurrentModel('/zai');

	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userId: 1,
				userKey: 'user:1',
				contextMessage: undefined,
				photos: [{}],
				caption: 'o que tem nessa imagem?',
				quote: undefined,
			})
		),
	};

	await import('../../src/service/TelegramService.ts');
	const fu = await import('../../src/util/FileUtils.ts');
	(fu.FileUtils as any).getTelegramFilesUrl = vi.fn(() => ['https://file/1']);

	const svc = await import('../../src/service/openai/ZaiService.ts');
	const generateTextFromImage = vi.fn(
		(_userKey: string, _quote: string | undefined, _photosUrl: unknown[], _prompt: string) => streamResponse(),
	);
	(svc.default as any).prototype.generateTextFromImage = generateTextFromImage;
	(svc.default as any).prototype.generateText = vi.fn(() => {
		throw new Error('text path should not run for photo messages');
	});

	const TelegramService = (await import('../../src/service/TelegramService.ts')).default;
	await TelegramService.replyTextContent(ctx);

	expect(generateTextFromImage).toHaveBeenCalledTimes(1);
	expect((generateTextFromImage.mock.calls[0][3] as string).trim()).toBe('o que tem nessa imagem?');
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
	expect(ctx.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(0);

	restoreKv();
});

test('replyTextContent keeps using message text for text messages', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x', ADMIN_USER_IDS: '1' });
	const restoreKv = stubKvWithCurrentModel('/zai');

	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userId: 1,
				userKey: 'user:1',
				contextMessage: 'me conte uma piada',
				photos: undefined,
				caption: undefined,
				quote: undefined,
			})
		),
	};

	await import('../../src/service/TelegramService.ts');
	const svc = await import('../../src/service/openai/ZaiService.ts');
	const generateText = vi.fn(
		(_userKey: string, _quote: string, _prompt: string) => streamResponse(),
	);
	(svc.default as any).prototype.generateText = generateText;
	(svc.default as any).prototype.generateTextFromImage = vi.fn(() => {
		throw new Error('vision path should not run for text messages');
	});

	const TelegramService = (await import('../../src/service/TelegramService.ts')).default;
	await TelegramService.replyTextContent(ctx);

	expect(generateText).toHaveBeenCalledTimes(1);
	expect((generateText.mock.calls[0][2] as string).trim()).toBe('me conte uma piada');
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);

	restoreKv();
});

test('replyTextContent sends caption-less photo to vision with default prompt', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x', ADMIN_USER_IDS: '1' });
	const restoreKv = stubKvWithCurrentModel('/zai');

	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userId: 1,
				userKey: 'user:1',
				contextMessage: undefined,
				photos: [{}],
				caption: undefined,
				quote: undefined,
			})
		),
	};

	await import('../../src/service/TelegramService.ts');
	const fu = await import('../../src/util/FileUtils.ts');
	(fu.FileUtils as any).getTelegramFilesUrl = vi.fn(() => ['https://file/1']);

	const svc = await import('../../src/service/openai/ZaiService.ts');
	const generateTextFromImage = vi.fn(
		(_userKey: string, _quote: string | undefined, _photosUrl: unknown[], _prompt: string) => streamResponse(),
	);
	(svc.default as any).prototype.generateTextFromImage = generateTextFromImage;
	(svc.default as any).prototype.generateText = vi.fn(() => {
		throw new Error('text path should not run for photo messages');
	});

	const TelegramService = (await import('../../src/service/TelegramService.ts')).default;
	await TelegramService.replyTextContent(ctx);

	expect(generateTextFromImage).toHaveBeenCalledTimes(1);
	expect(generateTextFromImage.mock.calls[0][3]).toBe('descreva a imagem');
	expect(ctx.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(0);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);

	restoreKv();
});

test('replyTextContent falls back to free model for non-admin with restricted model', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x', ADMIN_USER_IDS: '1' });
	const restoreKv = stubKvWithCurrentModel('/opencode');

	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userId: 999,
				userKey: 'user:999',
				contextMessage: 'me conte uma piada',
				photos: undefined,
				caption: undefined,
				quote: undefined,
			})
		),
	};

	await import('../../src/service/TelegramService.ts');
	const openrouter = await import('../../src/service/openai/OpenrouterService.ts');
	const generateText = vi.fn(() => streamResponse());
	(openrouter.default as any).prototype.generateText = generateText;
	const opencode = await import('../../src/service/openai/OpencodeService.ts');
	(opencode.default as any).prototype.generateText = vi.fn(() => {
		throw new Error('paid opencode path should not run for non-admin');
	});

	const TelegramService = (await import('../../src/service/TelegramService.ts')).default;
	await TelegramService.replyTextContent(ctx);

	expect(generateText).toHaveBeenCalledTimes(1);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);

	restoreKv();
});

test('replyTextContent tells an admin how to switch when the stored model no longer exists', async () => {
	mockEnv({ ADMIN_USER_IDS: '1' });
	const restoreKv = stubKvWithCurrentModel('/kimi');

	const ctx: any = {
		message: { message_id: 7 },
		reply: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userId: 1,
				userKey: 'user:1',
				contextMessage: 'oi',
				photos: undefined,
				caption: undefined,
				quote: undefined,
			})
		),
	};

	const TelegramService = (await import('../../src/service/TelegramService.ts')).default;
	await TelegramService.replyTextContent(ctx);

	expect(ctx.reply).toHaveBeenCalledTimes(1);
	const [text, options] = ctx.reply.mock.calls[0];
	expect(text).toContain('(/kimi) não está mais disponível');
	expect(text).toContain('/qwen');
	expect(options).toEqual({ reply_to_message_id: 7 });

	restoreKv();
});

test('extractContextKeys keeps only the largest photo size, image documents and other files', async () => {
	const { Context } = await import('grammy');
	await import('../../src/prototype/ContextExtensionPrototype.ts');

	const photoCtx: any = {
		from: { id: 42 },
		message: { photo: [{ file_id: 'small' }, { file_id: 'big' }] },
	};
	const photoKeys = await (Context.prototype as any).extractContextKeys.call(photoCtx);
	expect((photoKeys.photos as any[]).map((p: any) => p.file_id)).toEqual(['big']);

	const imageDocCtx: any = {
		from: { id: 42 },
		message: { document: { file_id: 'doc123', mime_type: 'image/png' } },
	};
	const imageDocKeys = await (Context.prototype as any).extractContextKeys.call(imageDocCtx);
	expect((imageDocKeys.photos as any[])[0].file_id).toBe('doc123');

	const pdfDocCtx: any = {
		from: { id: 42 },
		message: { document: { file_id: 'doc456', mime_type: 'application/pdf' } },
	};
	const pdfDocKeys = await (Context.prototype as any).extractContextKeys.call(pdfDocCtx);
	expect(pdfDocKeys.photos).toBeUndefined();
});

test('replyTextContent replies helpfully for media it cannot read', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x', ADMIN_USER_IDS: '1' });
	const restoreKv = stubKvWithCurrentModel('/zai');

	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithQuote: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		message: { sticker: { file_id: 'stkr1' } },
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userId: 1,
				userKey: 'user:1',
				contextMessage: undefined,
				photos: undefined,
				caption: undefined,
				quote: undefined,
			})
		),
	};

	await import('../../src/service/TelegramService.ts');
	const svc = await import('../../src/service/openai/ZaiService.ts');
	(svc.default as any).prototype.generateText = vi.fn(() => {
		throw new Error('text path should not run for unreadable media');
	});
	(svc.default as any).prototype.generateTextFromImage = vi.fn(() => {
		throw new Error('vision path should not run for unreadable media');
	});

	const TelegramService = (await import('../../src/service/TelegramService.ts')).default;
	await TelegramService.replyTextContent(ctx);

	expect(ctx.replyWithQuote).toHaveBeenCalledTimes(1);
	expect(ctx.replyWithQuote.mock.calls[0][0]).toBe('consigo ler apenas texto, foto ou imagem anexada como arquivo');
	expect(ctx.streamReply).toHaveBeenCalledTimes(0);

	restoreKv();
});
