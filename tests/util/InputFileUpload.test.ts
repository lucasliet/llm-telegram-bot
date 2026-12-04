import { Bot } from 'grammy';
import { afterEach, expect, test, vi } from 'vitest';
import LuaVisionService from '@/service/LuaVisionService.ts';
import { FileUtils } from '@/util/FileUtils.ts';

afterEach(() => {
	vi.restoreAllMocks();
});

test('files built by the app are uploaded as multipart through the grammY client', async () => {
	// Given
	vi.spyOn(LuaVisionService, 'textToSpeech').mockResolvedValue(new Uint8Array([1, 2, 3]));
	const requests: Request[] = [];
	const fetchStub = (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push(new Request(input as RequestInfo, init as RequestInit));
		return Promise.resolve(Response.json({ ok: true, result: { message_id: 1 } }));
	};
	const bot = new Bot('123:test', { client: { fetch: fetchStub as never } });

	// When
	const voice = await FileUtils.textToSpeech('olá');
	await bot.api.sendVoice(1, voice);

	// Then
	expect(requests).toHaveLength(1);
	expect(requests[0].url).toContain('/sendVoice');
	expect(requests[0].headers.get('content-type')).toContain('multipart/form-data');
});
