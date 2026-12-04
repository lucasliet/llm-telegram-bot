import { expect, test, vi } from 'vitest';
import { mockEnv } from '../test_helpers.ts';
test(
	'GithubCopilotHandler forwards to service with chosen model',
	async () => {
		mockEnv({ OPENAI_API_KEY: 'x', COPILOT_GITHUB_TOKEN: 'z' });
		const ctx: any = {
			streamReply: vi.fn(() => Promise.resolve()),
			extractContextKeys: vi.fn(() =>
				Promise.resolve({
					userKey: 'user:1',
					contextMessage: 'gpt: hi',
					photos: undefined,
					caption: undefined,
					quote: undefined,
				})
			),
			message: { message_id: 3 },
		};
		await import('../../src/service/TelegramService.ts');
		const mod = await import('../../src/handlers/GithubCopilotHandler.ts');
		const svc = await import('../../src/service/openai/GithubCopilotService.ts');
		(svc.default as any).prototype.generateText = vi.fn(() =>
			Promise.resolve({
				reader: new ReadableStream().getReader(),
				onComplete: () => Promise.resolve(),
				responseMap: (s: string) => s,
			})
		);
		await mod.handleGithubCopilot(ctx as any);
		expect(ctx.streamReply).toHaveBeenCalledTimes(1);
	},
);
