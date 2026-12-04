import { afterEach, describe, expect, test, vi } from 'vitest';
import '@/service/TelegramService.ts';
import { handleOpenAI } from '@/handlers/OpenAIHandler.ts';
import GithubService from '@/service/openai/GithubService.ts';
import OpenAiService from '@/service/openai/OpenAIService.ts';
import { FileUtils } from '@/util/FileUtils.ts';

function createCtx(keys: Record<string, unknown>): any {
	return {
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', ...keys })),
		streamReply: vi.fn(() => Promise.resolve()),
		replyWithMediaGroup: vi.fn(() => Promise.resolve()),
		message: { message_id: 77 },
	};
}

describe('handleOpenAI', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('foto com legenda envia para visão', async () => {
		const urls = [Promise.resolve('u')];
		vi.spyOn(FileUtils, 'getTelegramFilesUrl').mockReturnValue(urls);
		const gen = vi.spyOn(OpenAiService.prototype, 'generateTextFromImage').mockResolvedValue('R' as any);
		const photos = [{ file_id: 'a' }];
		const ctx = createCtx({ photos, caption: 'legenda', quote: 'q' });
		await handleOpenAI(ctx);
		expect(gen).toHaveBeenCalledWith('user:1', 'q', urls, 'legenda');
		expect(ctx.streamReply).toHaveBeenCalledWith('R');
		expect(ctx.extractContextKeys).toHaveBeenCalledTimes(1);
	});

	test('foto sem legenda usa o prompt padrão', async () => {
		vi.spyOn(FileUtils, 'getTelegramFilesUrl').mockReturnValue([]);
		const gen = vi.spyOn(OpenAiService.prototype, 'generateTextFromImage').mockResolvedValue('R' as any);
		await handleOpenAI(createCtx({ photos: [{}] }));
		expect(gen.mock.calls[0][3]).toBe('descreva a imagem');
	});

	test('gpt usa GithubService removendo o prefixo e respeitando commandMessage', async () => {
		const gen = vi.spyOn(GithubService.prototype, 'generateText').mockResolvedValue('G' as any);
		const ctx = createCtx({ contextMessage: 'ignorada', quote: 'q' });
		await handleOpenAI(ctx, 'GPT: hello');
		expect(gen).toHaveBeenCalledWith('user:1', 'q', 'GPT: hello');
		expect(ctx.streamReply).toHaveBeenCalledWith('G');
	});

	test('gptimage gera mídia em grupo respondendo à mensagem', async () => {
		const gen = vi.spyOn(OpenAiService.prototype, 'generateImage').mockResolvedValue(['https://i/1', 'https://i/2'] as any);
		const ctx = createCtx({ contextMessage: 'gptImage: a cat' });
		await handleOpenAI(ctx);
		expect(gen).toHaveBeenCalledWith('user:1', ' a cat');
		expect(ctx.chatAction).toBe('upload_photo');
		const [media, opts] = ctx.replyWithMediaGroup.mock.calls[0];
		expect(media.map((m: any) => [m.type, m.media])).toEqual([
			['photo', 'https://i/1'],
			['photo', 'https://i/2'],
		]);
		expect(opts).toEqual({ reply_to_message_id: 77 });
	});

	test('outro comando não faz nada', async () => {
		const gh = vi.spyOn(GithubService.prototype, 'generateText');
		const img = vi.spyOn(OpenAiService.prototype, 'generateImage');
		const ctx = createCtx({ contextMessage: 'other: x' });
		await handleOpenAI(ctx);
		expect(gh).not.toHaveBeenCalled();
		expect(img).not.toHaveBeenCalled();
		expect(ctx.streamReply).not.toHaveBeenCalled();
		expect(ctx.replyWithMediaGroup).not.toHaveBeenCalled();
	});
});
