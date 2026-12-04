import { afterEach, describe, expect, test, vi } from 'vitest';
import ElevenLabsService from '@/service/ElevenLabsService.ts';

describe('ElevenLabsService.transcribeAudio', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('Given audio bytes, When transcribing, Then posts multipart form to scribe endpoint and returns text', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ text: 'olá mundo' }), { status: 200 }));

		const text = await ElevenLabsService.transcribeAudio(Promise.resolve(new Uint8Array([1, 2, 3])));

		expect(text).toBe('olá mundo');
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text?allow_unauthenticated=1');
		expect(init.method).toBe('POST');
		const headers = init.headers as Record<string, string>;
		expect(headers.Origin).toBe('https://elevenlabs.io');
		expect(headers.Referer).toBe('https://elevenlabs.io/');
		const form = init.body as FormData;
		expect(form.get('model_id')).toBe('scribe_v1');
		expect(form.get('tag_audio_events')).toBe('true');
		expect(form.get('diarize')).toBe('true');
		const file = form.get('file') as File;
		expect(file.name).toBe('audio.mp3');
		expect(file.type).toBe('audio/mpeg');
		expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([1, 2, 3]);
	});

	test('Given a non-ok response, When transcribing, Then throws with the status text', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('boom', { status: 500, statusText: 'Server Exploded' }));

		await expect(ElevenLabsService.transcribeAudio(Promise.resolve(new Uint8Array([1])))).rejects.toThrow('Failed to transcribe text: Server Exploded');
	});
});

describe('ElevenLabsService.textToSpeech', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('Given short text and defaults, When converting, Then uses default voice/model and returns audio bytes', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([7, 8, 9]), { status: 200 }));

		const audio = await ElevenLabsService.textToSpeech('oi');

		expect(Array.from(audio)).toEqual([7, 8, 9]);
		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('https://api.elevenlabs.io/v1/text-to-speech/7eUAxNOneHxqfyRS77mW/stream/with-timestamps?allow_unauthenticated=1');
		expect(JSON.parse(init.body as string)).toEqual({ text: 'oi', model_id: 'eleven_v3' });
		expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
	});

	test('Given custom voice and model, When converting, Then they are used in URL and body', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 }));

		await ElevenLabsService.textToSpeech('x', 'voice123', 'model456');

		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toContain('/v1/text-to-speech/voice123/stream/');
		expect(JSON.parse(init.body as string)).toEqual({ text: 'x', model_id: 'model456' });
	});

	test('Given text over 500 chars, When converting, Then truncates to 500 and logs', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 }));
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

		await ElevenLabsService.textToSpeech('a'.repeat(501));

		const body = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
		expect(body.text).toBe('a'.repeat(500));
		expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Texto muito longo (501 caracteres)'));
	});

	test('Given exactly 500 chars, When converting, Then text is kept intact without logging', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 }));
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

		await ElevenLabsService.textToSpeech('b'.repeat(500));

		const body = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
		expect(body.text).toBe('b'.repeat(500));
		expect(logSpy).not.toHaveBeenCalled();
	});

	test('Given a max_character_limit_exceeded error, When converting, Then throws the character limit error', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"detail":"max_character_limit_exceeded"}', { status: 400 }));
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

		await expect(ElevenLabsService.textToSpeech('oi')).rejects.toThrow('Limite de caracteres excedido na API ElevenLabs');
		expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('Status 400'));
	});

	test('Given another API error, When converting, Then throws generic failure with status text', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 503, statusText: 'Unavailable' }));
		vi.spyOn(console, 'error').mockImplementation(() => {});

		await expect(ElevenLabsService.textToSpeech('oi')).rejects.toThrow('Falha ao converter texto para áudio: Unavailable');
	});

	test('Given an unreadable error body, When converting, Then falls back to placeholder text in the log', async () => {
		const bad = new Response('x', { status: 500, statusText: 'Err' });
		vi.spyOn(bad, 'text').mockRejectedValue(new Error('read fail'));
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(bad);
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

		await expect(ElevenLabsService.textToSpeech('oi')).rejects.toThrow('Falha ao converter texto para áudio: Err');
		expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('Não foi possível ler a resposta'));
	});

	test('Given a network failure, When converting, Then logs and rethrows the original error', async () => {
		const failure = new Error('network down');
		vi.spyOn(globalThis, 'fetch').mockRejectedValue(failure);
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

		await expect(ElevenLabsService.textToSpeech('oi')).rejects.toBe(failure);
		expect(errSpy).toHaveBeenCalledWith('Erro ao processar requisição para ElevenLabs:', failure);
	});
});
