import { InputFile } from 'grammy';
import { afterEach, describe, expect, test, vi } from 'vitest';
import ElevenLabsService from '@/service/ElevenLabsService.ts';
import LuaVisionService from '@/service/LuaVisionService.ts';
import CloudFlareService from '@/service/openai/CloudFlareService.ts';
import { downloadTelegramFile, FileUtils, transcribeAudio } from '@/util/FileUtils.ts';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('FileUtils', () => {
	test('getTelegramFilesUrl builds a URL per file from getFile', async () => {
		vi.stubEnv('BOT_TOKEN', 'TKN');
		const getFile = vi.fn(async (id: string) => ({ file_path: `photos/${id}.jpg` }));
		const ctx = { api: { getFile } } as never;

		const urls = await Promise.all(FileUtils.getTelegramFilesUrl(ctx, [{ file_id: 'a' }, { file_id: 'b' }]));

		expect(urls).toEqual(['https://api.telegram.org/file/botTKN/photos/a.jpg', 'https://api.telegram.org/file/botTKN/photos/b.jpg']);
		expect(getFile.mock.calls).toEqual([['a'], ['b']]);
		vi.unstubAllEnvs();
	});

	test('downloadTelegramFile fetches the url and returns bytes', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));

		const bytes = await downloadTelegramFile('https://x/file');

		expect(fetchSpy).toHaveBeenCalledWith('https://x/file');
		expect(Array.from(bytes)).toEqual([1, 2, 3]);
	});

	test('transcribeAudio uses ElevenLabs and passes the downloaded file promise', async () => {
		vi.spyOn(FileUtils, 'getTelegramFilesUrl').mockReturnValue([Promise.resolve('https://x/a')]);
		const bytes = new Uint8Array([9]);
		const download = vi.spyOn(FileUtils, 'downloadTelegramFile').mockResolvedValue(bytes);
		const eleven = vi.spyOn(ElevenLabsService, 'transcribeAudio').mockResolvedValue('texto');
		const cf = vi.spyOn(CloudFlareService.prototype, 'transcribeAudio');

		const text = await transcribeAudio(1, 'user:1', {} as never, { file_id: 'v' } as never);

		expect(text).toBe('texto');
		expect(download).toHaveBeenCalledWith('https://x/a');
		expect(await eleven.mock.calls[0][0]).toBe(bytes);
		expect(cf).not.toHaveBeenCalled();
	});

	test('transcribeAudio falls back to CloudFlare when ElevenLabs fails', async () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(FileUtils, 'getTelegramFilesUrl').mockReturnValue([Promise.resolve('https://x/a')]);
		vi.spyOn(FileUtils, 'downloadTelegramFile').mockResolvedValue(new Uint8Array([9]));
		const boom = new Error('eleven down');
		vi.spyOn(ElevenLabsService, 'transcribeAudio').mockRejectedValue(boom);
		const cf = vi.spyOn(CloudFlareService.prototype, 'transcribeAudio').mockResolvedValue('fallback');

		const text = await FileUtils.transcribeAudio(1, 'user:1', {} as never, { file_id: 'v' } as never);

		expect(text).toBe('fallback');
		expect(cf).toHaveBeenCalledTimes(1);
		expect(errorSpy).toHaveBeenCalledWith('Erro ao transcrever áudio do ElevenLabs:', boom);
	});

	test('textToSpeech returns an InputFile from LuaVision', async () => {
		vi.spyOn(LuaVisionService, 'textToSpeech').mockResolvedValue(new Uint8Array([1]));
		const eleven = vi.spyOn(ElevenLabsService, 'textToSpeech');

		const file = await FileUtils.textToSpeech('oi');

		expect(file).toBeInstanceOf(InputFile);
		expect(eleven).not.toHaveBeenCalled();
	});

	test('textToSpeech falls back to ElevenLabs when LuaVision fails', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const luaError = new Error('lua');
		vi.spyOn(LuaVisionService, 'textToSpeech').mockRejectedValue(luaError);
		const eleven = vi.spyOn(ElevenLabsService, 'textToSpeech').mockResolvedValue(new Uint8Array([2]));

		const file = await FileUtils.textToSpeech('oi');

		expect(file).toBeInstanceOf(InputFile);
		expect(eleven).toHaveBeenCalledWith('oi');
		expect(warn).toHaveBeenCalledWith('Erro ao converter texto para áudio via LUA Vision, usando fallback ElevenLabs:', luaError);
	});

	test('textToSpeech throws a wrapped error when both providers fail', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(LuaVisionService, 'textToSpeech').mockRejectedValue(new Error('lua'));
		vi.spyOn(ElevenLabsService, 'textToSpeech').mockRejectedValue(new Error('eleven'));

		await expect(FileUtils.textToSpeech('oi')).rejects.toThrow('Falha ao gerar áudio: eleven');
	});

	test('textToSpeech reports unknown error for non-Error rejections', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(LuaVisionService, 'textToSpeech').mockRejectedValue('x');
		vi.spyOn(ElevenLabsService, 'textToSpeech').mockRejectedValue('y');

		await expect(FileUtils.textToSpeech('oi')).rejects.toThrow('Falha ao gerar áudio: Erro desconhecido');
	});
});
