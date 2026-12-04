import { expect, test, vi } from 'vitest';
import { mockEnv } from '../test_helpers.ts';

test('OpenAIHandler routes to GithubService on gpt command', async () => {
	mockEnv({ OPENAI_API_KEY: 'x', GITHUB_TOKEN: 'y' });
	const ctx: any = {
		replyWithMediaGroup: vi.fn(() => Promise.resolve()),
		streamReply: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: 'gpt: hello', photos: undefined, caption: undefined, quote: undefined }),
		),
		message: { message_id: 1 },
	};
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/OpenAIHandler.ts');
	const gh = await import('../../src/service/openai/GithubService.ts');
	(gh.default as any).prototype.generateText = vi.fn(() =>
		Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s }),
	);
	await mod.handleOpenAI(ctx as any);
	expect(ctx.streamReply).toHaveBeenCalledTimes(1);
});

test('OpenAIHandler handles gptimage path', async () => {
	mockEnv({ OPENAI_API_KEY: 'x', GITHUB_TOKEN: 'y' });
	const ctx: any = {
		replyWithMediaGroup: vi.fn(() => Promise.resolve()),
		streamReply: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({ userKey: 'user:1', contextMessage: 'gptImage: draw', photos: undefined, caption: undefined, quote: undefined }),
		),
		message: { message_id: 2 },
	};
	await import('../../src/service/TelegramService.ts');
	const mod = await import('../../src/handlers/OpenAIHandler.ts');
	const svc = await import('../../src/service/openai/OpenAIService.ts');
	(svc.default as any).prototype.generateImage = vi.fn(() => Promise.resolve(['https://img/1']));
	await mod.handleOpenAI(ctx as any);
	expect(ctx.replyWithMediaGroup).toHaveBeenCalledTimes(1);
});
