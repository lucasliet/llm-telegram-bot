import { expect, test, vi } from 'vitest';
import { mockEnv } from '../test_helpers.ts';

test('OpenRouterHandler streams text path', async () => {
	mockEnv({ OPENROUTER_API_KEY: 'x' });
	const ctx: any = {
		streamReply: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: 'llama: hi', photos: undefined, caption: undefined, quote: undefined }),
		),
	};
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/OpenRouterHandler.ts');
	const svc = await import('../../src/service/openai/OpenrouterService.ts');
	(svc.default as any).prototype.generateText = vi.fn(() =>
		Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s }),
	);
	await mod.handleOpenRouter(ctx);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
});
