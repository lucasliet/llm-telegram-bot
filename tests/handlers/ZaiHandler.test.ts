import { expect, test, vi } from 'vitest';
import { mockEnv } from '../test_helpers.ts';

const streamResponse = () => Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s });

test('ZaiService sends images as base64 because Z.ai cannot fetch Telegram URLs', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x' });
	await import('../../src/service/TelegramService.ts');
	const base = await import('../../src/service/openai/OpenAIService.ts');
	const svc = await import('../../src/service/openai/ZaiService.ts');

	const superGenerate = vi.fn((..._args: unknown[]) => streamResponse());
	(base.default as any).prototype.generateTextFromImage = superGenerate;
	(svc.default as any).prototype.generateText = vi.fn(() => {
		throw new Error('text path should not run');
	});

	await (svc.default as any).prototype.generateTextFromImage.call(
		new (svc.default as any)(),
		'user:1',
		undefined,
		[Promise.resolve('https://file/1')] as any,
		'descreva a imagem',
	);

	expect(superGenerate).toHaveBeenCalledTimes(1);
	expect(superGenerate.mock.calls[0][4]).toBe(true);
});

test('ZaiHandler accepts image input for vision-capable flash model', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x' });
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: undefined, photos: [{}], caption: 'o que é isso?', quote: undefined }),
		),
	};
	await import('../../src/service/TelegramService.ts');
	const fu = await import('../../src/util/FileUtils.ts');
	(fu.FileUtils as any).getTelegramFilesUrl = vi.fn(() => ['https://file/1']);
	const mod = await import('../../src/handlers/ZaiHandler.ts');
	const svc = await import('../../src/service/openai/ZaiService.ts');
	const generateTextFromImage = vi.fn(streamResponse);
	(svc.default as any).prototype.generateTextFromImage = generateTextFromImage;
	(svc.default as any).prototype.generateText = vi.fn(() => {
		throw new Error('text path should not run for photo messages');
	});
	await mod.handleZai(ctx);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
	expect(ctx.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(0);
});

test('ZaiHandler rejects image input for text-only glm model', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x' });
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', contextMessage: undefined, photos: [{}], caption: 'descreva', quote: undefined })),
	};
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/ZaiHandler.ts');
	const svc = await import('../../src/service/openai/ZaiService.ts');
	(svc.default as any).prototype.generateTextFromImage = vi.fn(() => {
		throw new Error('vision path should not run for glm model');
	});
	await mod.handleZai(ctx, 'glm: descreva');
	expect(ctx.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(1);
	expect(ctx.streamReply).toHaveBeenCalledTimes(0);
});

test('ZaiHandler keeps text flow for text-only glm model', async () => {
	mockEnv({ ZHIPU_API_KEY: 'x' });
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', contextMessage: 'glm: oi', photos: undefined, caption: undefined, quote: undefined })),
	};
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/ZaiHandler.ts');
	const svc = await import('../../src/service/openai/ZaiService.ts');
	(svc.default as any).prototype.generateText = vi.fn(streamResponse);
	await mod.handleZai(ctx);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
	expect(ctx.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(0);
});
