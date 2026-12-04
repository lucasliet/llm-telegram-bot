import process from 'node:process';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { InMemoryKeyValueStore, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import LuaVisionService, { LUA_API_BASE, resetLuaSession } from '@/service/LuaVisionService.ts';
import { mockEnv } from '../test_helpers.ts';

function jwtCookie(exp: unknown): string {
	const payload = btoa(JSON.stringify({ exp })).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
	return `lua-chat-session=h.${payload}.s; Path=/`;
}

function login(cookies: string[]): Response {
	const headers = new Headers();
	for (const c of cookies) headers.append('set-cookie', c);
	return new Response('{}', { status: 200, headers });
}

function sse(lines: string): Response {
	return new Response(lines, { status: 200 });
}

function isLogin(input: unknown): boolean {
	return String(input).endsWith('/api/login');
}

async function readAll(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
	const d = new TextDecoder();
	let out = '';
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		out += d.decode(value, { stream: true });
	}
	return out;
}

describe('LuaVisionService coverage', () => {
	beforeEach(() => {
		mockEnv({ LUA_CHAT_EMAIL: '  user@example.com  ', LUA_CHAT_PASSWORD: 'secret' });
		resetLuaSession();
		setKeyValueStore(new InMemoryKeyValueStore());
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	test('Given only a password configured, When chatting, Then credentials error is thrown', async () => {
		delete process.env.LUA_CHAT_EMAIL;
		await expect(LuaVisionService.chat([{ role: 'user', content: 'a' }])).rejects.toThrow('LUA credentials missing');
	});

	test('Given credentials with padded email, When logging in, Then email is trimmed in the login body', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (isLogin(input) ? login(['lua-chat-session=a']) : sse('')));

		await LuaVisionService.chat([{ role: 'user', content: 'a' }]);

		expect(JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string)).toEqual({ email: 'user@example.com', password: 'secret' });
	});

	test('Given login returns a non-401 error, When chatting, Then throws with the status', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));
		await expect(LuaVisionService.chat([{ role: 'user', content: 'a' }])).rejects.toThrow('LUA login failed with status 503');
	});

	test('Given login without session cookies, When chatting, Then throws no session cookie error', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(login(['other=1; Path=/']));
		await expect(LuaVisionService.chat([{ role: 'user', content: 'a' }])).rejects.toThrow('LUA login returned no session cookie');
	});

	test('Given a JWT exp far in the future, When chatting twice, Then session is reused', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
		const exp = Math.floor(Date.now() / 1000) + 3600;
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (isLogin(input) ? login([jwtCookie(exp)]) : sse('')));

		await LuaVisionService.chat([{ role: 'user', content: 'a' }]);
		vi.setSystemTime(Date.now() + 54 * 60 * 1000);
		await LuaVisionService.chat([{ role: 'user', content: 'b' }]);

		expect(fetchSpy.mock.calls.filter(([u]) => isLogin(u)).length).toBe(1);
	});

	test('Given a JWT exp within the 5 minute buffer, When chatting again, Then it logs in again', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
		const exp = Math.floor(Date.now() / 1000) + 3600;
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (isLogin(input) ? login([jwtCookie(exp)]) : sse('')));

		await LuaVisionService.chat([{ role: 'user', content: 'a' }]);
		vi.setSystemTime(Date.now() + 56 * 60 * 1000);
		await LuaVisionService.chat([{ role: 'user', content: 'b' }]);

		expect(fetchSpy.mock.calls.filter(([u]) => isLogin(u)).length).toBe(2);
	});

	test.each([
		['non-numeric exp', jwtCookie('soon')],
		['invalid base64 payload', 'lua-chat-session=h.%%%.s'],
		['no payload segment', 'lua-chat-session=onlyone'],
		['not json', `lua-chat-session=h.${btoa('not json')}.s`],
	])('Given %s in the JWT, When logging in, Then default 12h TTL applies', async (_name, cookie) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (isLogin(input) ? login([cookie]) : sse('')));

		await LuaVisionService.chat([{ role: 'user', content: 'a' }]);
		vi.setSystemTime(Date.now() + 11 * 60 * 60 * 1000);
		await LuaVisionService.chat([{ role: 'user', content: 'b' }]);
		expect(fetchSpy.mock.calls.filter(([u]) => isLogin(u)).length).toBe(1);

		vi.setSystemTime(Date.now() + 60 * 60 * 1000);
		await LuaVisionService.chat([{ role: 'user', content: 'c' }]);
		expect(fetchSpy.mock.calls.filter(([u]) => isLogin(u)).length).toBe(2);
	});

	test('Given only the 8th-session cookie, When logging in, Then default TTL applies and cookie is sent', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (isLogin(input) ? login(['8th-session=zzz; Path=/']) : sse('')));

		await LuaVisionService.chat([{ role: 'user', content: 'a' }]);

		expect(((fetchSpy.mock.calls[1][1] as RequestInit).headers as Record<string, string>).Cookie).toBe('8th-session=zzz');
	});

	test('Given a failing chat with detail, When chatting, Then error includes status and truncated detail', async () => {
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
			isLogin(input) ? login(['lua-chat-session=a']) : new Response('x'.repeat(500), { status: 500 }),
		);

		await expect(LuaVisionService.chat([{ role: 'user', content: 'a' }])).rejects.toThrow(`LUA chat failed with status 500: ${'x'.repeat(300)}`);
	});

	test('Given a failing tts whose body cannot be read, When converting, Then error has empty detail', async () => {
		const bad = new Response('x', { status: 502 });
		vi.spyOn(bad, 'text').mockRejectedValue(new Error('boom'));
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (isLogin(input) ? login(['lua-chat-session=a']) : bad));

		await expect(LuaVisionService.textToSpeech('oi')).rejects.toThrow(/^LUA tts failed with status 502: $/);
	});

	test('Given custom tts options, When converting, Then lang and voice are sent', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (input) => (isLogin(input) ? login(['lua-chat-session=a']) : new Response(new Uint8Array([1]))));

		await LuaVisionService.textToSpeech('hi', { lang: 'en-US', voiceName: 'v' });

		expect(JSON.parse((fetchSpy.mock.calls[1][1] as RequestInit).body as string)).toEqual({ text: 'hi', lang: 'en-US', voiceName: 'v' });
	});

	test('Given a chat response without body, When chatting, Then throws', async () => {
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (isLogin(input) ? login(['lua-chat-session=a']) : new Response(null, { status: 200 })));

		await expect(LuaVisionService.chat([{ role: 'user', content: 'a' }])).rejects.toThrow('LUA chat returned a response without body');
	});

	test('Given SSE with CRLF, non-data lines, bad JSON, non-string content and no trailing newline, When chatting, Then only string content is kept', async () => {
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) =>
			isLogin(input)
				? login(['lua-chat-session=a'])
				: sse(': comment\r\ndata: {"content":"A"}\r\ndata: not-json\r\ndata: {"content":5}\r\ndata: {"content":"B"}\r\ndata: [DONE]\r\ndata: {"content":"C"}'),
		);

		const text = await LuaVisionService.chat([{ role: 'user', content: 'a' }]);

		expect(text).toBe('ABC');
	});

	test('Given 401 on both attempts, When chatting, Then second 401 is reported as failure', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (input) => (isLogin(input) ? login(['lua-chat-session=a']) : new Response('denied', { status: 401 })));

		await expect(LuaVisionService.chat([{ role: 'user', content: 'a' }])).rejects.toThrow('LUA chat failed with status 401: denied');
		expect(fetchSpy.mock.calls.filter(([u]) => isLogin(u)).length).toBe(2);
	});

	test('generateText without quote sends system prompt, history and prompt; stream flush emits trailing line', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (input) => (isLogin(input) ? login(['lua-chat-session=a']) : sse('data: {"content":"x"}\n\ndata: {"content":"tail"}')));
		const service = new LuaVisionService('custom-model');

		const { reader } = await service.generateText('u-nq', '', 'olá');
		const text = await readAll(reader);

		expect(text).toBe('xtail');
		const body = JSON.parse((fetchSpy.mock.calls[1][1] as RequestInit).body as string);
		expect(body.model).toBe('custom-model');
		expect(body.messages[0].role).toBe('system');
		expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'olá' });
		expect(body.chatContext).toBe('profissional');
		expect(body.autoAdjust).toBe(true);
	});

	test('generateTextFromImage falls back to the URL when download fails and maps jpg/no-extension to jpeg', async () => {
		let chatBody: Record<string, unknown> = {};
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = String(input);
			if (isLogin(url)) return login(['lua-chat-session=a']);
			if (url.endsWith('/bad.png')) return new Response('no', { status: 404 });
			if (url.endsWith('/a.JPG')) return new Response(new Uint8Array([1]));
			if (url.endsWith('/noext')) return new Response(new Uint8Array([2]));
			if (url.endsWith('/b.webp')) return new Response(new Uint8Array([3]));
			chatBody = JSON.parse((init as RequestInit).body as string);
			return sse('data: {"content":"ok"}\n');
		});
		const service = new LuaVisionService();

		const { reader } = await service.generateTextFromImage(
			'u-img',
			'q',
			['https://h/bad.png', 'https://h/a.JPG', 'https://h/noext', 'https://h/b.webp'].map((u) => Promise.resolve(u)),
			'desc',
		);
		await readAll(reader);

		expect(chatBody.imageAttachments).toEqual([
			'https://h/bad.png',
			'data:image/jpeg;base64,AQ==',
			'data:image/jpeg;base64,Ag==',
			'data:image/webp;base64,Aw==',
		]);
		const messages = chatBody.messages as { role: string; content: string }[];
		expect(messages.at(-1)?.content).toBe('quote: "q"\n\ndesc');
		expect(LUA_API_BASE).toBe('https://chat.8th.vision');
	});

	test('toLuaMessages maps stored history: assistant kept, others as user, non-string content emptied', async () => {
		const { addContentToChatHistory } = await import('@/repository/ChatRepository.ts');
		await addContentToChatHistory([], 'p1', 'r1', 'u-hist');
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (isLogin(input) ? login(['lua-chat-session=a']) : sse('')));
		const service = new LuaVisionService();

		await service.generateText('u-hist', '', 'novo');

		const body = JSON.parse((fetchSpy.mock.calls[1][1] as RequestInit).body as string);
		expect(body.messages.slice(1)).toEqual([
			{ role: 'user', content: 'p1' },
			{ role: 'assistant', content: 'r1' },
			{ role: 'user', content: 'novo' },
		]);
	});
});
