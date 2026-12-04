import { expect, test, vi } from 'vitest';
import { mockEnv } from '../test_helpers.ts';

test('GeminiHandler streams text generation', async () => {
	mockEnv({ GEMINI_API_KEY: 'x' });
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: 'gemini: hello', photos: undefined, caption: undefined, quote: undefined }),
		),
	};
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/GeminiHandler.ts');
	const svc = await import('../../src/service/openai/GeminiService.ts');
	(svc.default as any).prototype.generateText = vi.fn(() =>
		Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s }),
	);
	await mod.handleGemini(ctx);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
});

test('GeminiHandler streams image generation flow', async () => {
	mockEnv({ GEMINI_API_KEY: 'x' });
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: undefined, photos: [{}], caption: 'gemini: caption', quote: undefined }),
		),
	};
	const fu = await import('../../src/util/FileUtils.ts');
	(fu.FileUtils as any).getTelegramFilesUrl = vi.fn(() => ['https://file/1']);
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/GeminiHandler.ts');
	const svc = await import('../../src/service/openai/GeminiService.ts');
	(svc.default as any).prototype.generateTextFromImage = vi.fn(() =>
		Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s }),
	);
	await mod.handleGemini(ctx);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
});
