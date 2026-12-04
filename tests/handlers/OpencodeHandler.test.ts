import { expect, test, vi } from 'vitest';

test('OpencodeHandler streams text path', async () => {
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userKey: 'user:1',
				contextMessage: 'opencode: hi',
				photos: undefined,
				caption: undefined,
				quote: undefined,
			}),
		),
	};
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/OpencodeHandler.ts');
	const svc = await import('../../src/service/openai/OpencodeService.ts');
	(svc.default as any).prototype.generateText = vi.fn(() =>
		Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s }),
	);
	await mod.handleOpencode(ctx);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
});

test('OpencodeHandler routes spark prefix to muse-spark model', async () => {
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userKey: 'user:1',
				contextMessage: 'spark: hi',
				photos: undefined,
				caption: undefined,
				quote: undefined,
			}),
		),
	};
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/OpencodeHandler.ts');
	const svc = await import('../../src/service/openai/OpencodeService.ts');
	const models = (await import('../../src/config/models.ts')).opencodeModels;
	const generateText = vi.fn(function (this: any) {
		return Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s });
	});
	(svc.default as any).prototype.generateText = generateText;
	await mod.handleOpencode(ctx);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
	expect(generateText.mock.contexts[0].model).toEqual(models.museSpark);
});

test('OpencodeHandler streams image generation flow', async () => {
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: undefined, photos: [{}], caption: 'opencode: caption', quote: undefined }),
		),
	};
	const fu = await import('../../src/util/FileUtils.ts');
	(fu.FileUtils as any).getTelegramFilesUrl = vi.fn(() => ['https://file/1']);
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/OpencodeHandler.ts');
	const svc = await import('../../src/service/openai/OpencodeService.ts');
	(svc.default as any).prototype.generateTextFromImage = vi.fn(() =>
		Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s }),
	);
	await mod.handleOpencode(ctx);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
	expect((svc.default as any).prototype.generateTextFromImage).toHaveBeenCalledTimes(1);
});
