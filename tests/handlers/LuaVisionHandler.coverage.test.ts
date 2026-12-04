import { afterEach, expect, test, vi } from 'vitest';
import '@/service/TelegramService.ts';
import { luaModels } from '@/config/models.ts';
import { handleLuaVision } from '@/handlers/LuaVisionHandler.ts';
import LuaVisionService from '@/service/LuaVisionService.ts';

afterEach(() => {
	vi.restoreAllMocks();
});

test('handleLuaVision usa o modelo supreme como comando padrão', async () => {
	const response: any = { reader: new ReadableStream().getReader(), onComplete: undefined, responseMap: (s: string) => s };
	const models: unknown[] = [];
	const generateText = vi.spyOn(LuaVisionService.prototype, 'generateText').mockImplementation(function (this: any) {
		models.push(this.model);
		return Promise.resolve(response);
	});
	const ctx: any = {
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', contextMessage: 'sem prefixo', quote: undefined })),
		streamReply: vi.fn(() => Promise.resolve()),
	};
	await handleLuaVision(ctx);
	expect(generateText).toHaveBeenCalledWith('user:1', '', 'sem prefixo');
	expect(models).toEqual([luaModels.supreme]);
	expect(ctx.streamReply).toHaveBeenCalledWith(response);
});
