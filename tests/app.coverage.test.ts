import type { Update } from 'grammy/types';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { adminHelpMessage, adminKeyboard, userHelpMessage, userKeyboard } from '@/config/KeyboardConfig.ts';
import { modelCommands } from '@/config/models.ts';
import { deriveWebhookSecret, WEBHOOK_SECRET_HEADER } from '@/util/WebhookSecret.ts';
import { mockEnv } from './test_helpers.ts';

vi.mock('@/repository/ChatRepository.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/repository/ChatRepository.ts')>()),
	clearChatHistory: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/handlers/CompressHandler.ts', () => ({ handleCompress: vi.fn(() => Promise.resolve()) }));

import { createBot, createWebhookApp } from '@/app.ts';
import { handleCompress } from '@/handlers/CompressHandler.ts';
import { clearChatHistory } from '@/repository/ChatRepository.ts';
import TelegramService from '@/service/TelegramService.ts';

const getMe = {
	id: 1,
	is_bot: true,
	first_name: 'bot',
	username: 'test_bot',
	can_join_groups: true,
	can_read_all_group_messages: false,
	supports_inline_queries: false,
};

type ApiCall = { method: string; payload: Record<string, unknown> };

/**
 * Stub the Telegram API: every method succeeds and calls are recorded.
 * @param calls - Array receiving the calls made
 * @returns The fetch spy
 */
function stubTelegram(calls: ApiCall[]) {
	return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
		const method = url.split('/').pop() ?? '';
		const raw = typeof init?.body === 'string' ? init.body : '{}';
		calls.push({ method, payload: JSON.parse(raw) });
		const result = method === 'getMe' ? getMe : method === 'sendMessage' ? { message_id: 1, date: 0, chat: { id: 7, type: 'private' } } : true;
		return new Response(JSON.stringify({ ok: true, result }));
	});
}

const user = (id: number) => ({ id, is_bot: false, first_name: 'u' });
let updateId = 1;

/** Build a text message update; commands get a bot_command entity. */
function textUpdate(text: string, userId = 11111): Update {
	const entities = text.startsWith('/') ? [{ type: 'bot_command' as const, offset: 0, length: text.split(' ')[0].length }] : undefined;
	return {
		update_id: updateId++,
		message: { message_id: 5, date: 0, chat: { id: 7, type: 'private', first_name: 'u' }, from: user(userId), text, entities },
	} as Update;
}

/** Build a callback query update. */
function callbackUpdate(data: string, userId = 11111): Update {
	return {
		update_id: updateId++,
		callback_query: {
			id: 'cb1',
			from: user(userId),
			chat_instance: 'ci',
			data,
			message: { message_id: 5, date: 0, chat: { id: 7, type: 'private', first_name: 'u' } },
		},
	} as Update;
}

describe('app.ts bot handlers', () => {
	let calls: ApiCall[];
	let log: ReturnType<typeof vi.spyOn>;
	let bot: Awaited<ReturnType<typeof createBot>>;

	beforeEach(async () => {
		mockEnv({ BOT_TOKEN: '123:test', ADMIN_USER_IDS: '1|2' });
		calls = [];
		stubTelegram(calls);
		log = vi.spyOn(console, 'log').mockImplementation(() => {});
		bot = await createBot();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.mocked(clearChatHistory).mockClear();
		vi.mocked(handleCompress).mockClear();
	});

	const replies = () => calls.filter((c) => c.method === 'sendMessage').map((c) => c.payload);

	test('createBot initializes the bot with getMe', () => {
		expect(calls.map((c) => c.method)).toEqual(['getMe']);
		expect(bot.botInfo.username).toBe('test_bot');
	});

	test('/start greets the user', async () => {
		await bot.handleUpdate(textUpdate('/start'));
		expect(replies()).toHaveLength(1);
		expect(replies()[0]).toMatchObject({ chat_id: 7, text: 'Olá, me envie uma mensagem para começarmos a conversar!' });
	});

	test('/help sends the user help and keyboard to non-admins', async () => {
		await bot.handleUpdate(textUpdate('/help', 99));
		expect(replies()[0]).toMatchObject({ text: userHelpMessage, parse_mode: 'MarkdownV2', reply_markup: JSON.parse(JSON.stringify(userKeyboard)) });
	});

	test('/help sends the admin help and keyboard to admins', async () => {
		await bot.handleUpdate(textUpdate('/help', 2));
		expect(replies()[0]).toMatchObject({ text: adminHelpMessage, parse_mode: 'MarkdownV2', reply_markup: JSON.parse(JSON.stringify(adminKeyboard)) });
	});

	test('/currentmodel replies with the current model', async () => {
		const spy = vi.spyOn(TelegramService, 'getCurrentModel').mockResolvedValue('/gemini');
		await bot.handleUpdate(textUpdate('/currentmodel'));
		expect(spy).toHaveBeenCalledOnce();
		expect(replies()[0].text).toBe('Modelo atual: /gemini');
	});

	test('/adminIds replies with the ids joined by | for admins', async () => {
		vi.spyOn(TelegramService, 'getAdminIds').mockResolvedValue([1, 2]);
		await bot.handleUpdate(textUpdate('/adminIds', 1));
		expect(replies()[0].text).toBe('1|2');
	});

	test('/adminIds is silent for non-admins', async () => {
		const spy = vi.spyOn(TelegramService, 'getAdminIds').mockResolvedValue([1, 2]);
		await bot.handleUpdate(textUpdate('/adminIds', 99));
		expect(spy).not.toHaveBeenCalled();
		expect(replies()).toEqual([]);
	});

	test('/usage delegates to TelegramService.getUsage', async () => {
		const spy = vi.spyOn(TelegramService, 'getUsage').mockResolvedValue(undefined);
		await bot.handleUpdate(textUpdate('/usage'));
		expect(spy).toHaveBeenCalledOnce();
	});

	test('/clear clears the history of the sender and confirms', async () => {
		await bot.handleUpdate(textUpdate('/clear', 321));
		expect(clearChatHistory).toHaveBeenCalledWith('user:321');
		expect(replies()[0].text).toBe('Histórico de conversa apagado com sucesso!');
	});

	test('/compress logs and delegates to handleCompress', async () => {
		await bot.handleUpdate(textUpdate('/compress'));
		expect(log).toHaveBeenCalledWith('Compress command received');
		expect(handleCompress).toHaveBeenCalledOnce();
	});

	const prefixRoutes: Array<[string, keyof typeof TelegramService]> = [
		['gemma: oi', 'callCloudflareModel'],
		['qwen: oi', 'callCloudflareModel'],
		['cloudflareImage: oi', 'callCloudflareModel'],
		['fala: oi', 'callFala'],
		['perplexity: oi', 'callPerplexityModel'],
		['reasonSearch: oi', 'callPerplexityModel'],
		['search: oi', 'callPerplexityModel'],
		['gptImage: oi', 'callOpenAIModel'],
		['gpt: oi', 'callGithubCopilotModel'],
		['gpt5: oi', 'callGithubCopilotModel'],
		['claude: oi', 'callGithubCopilotModel'],
		['gemini: oi', 'callVertexModel'],
		['pgpt: oi', 'callOpenWebUIModel'],
		['pgrok: oi', 'callOpenWebUIModel'],
		['po3: oi', 'callOpenWebUIModel'],
		['pclaude: oi', 'callOpenWebUIModel'],
		['free: oi', 'callOpenRouterModel'],
		['opencode: oi', 'callOpencodeModel'],
		['spark: oi', 'callOpencodeModel'],
		['zai: oi', 'callZaiModel'],
		['glm: oi', 'callZaiModel'],
		['glmflash: oi', 'callZaiModel'],
		['lua: oi', 'callLuaVisionModel'],
	];

	test.each(prefixRoutes)('prefix "%s" is routed through callAdminModel to %s', async (text, method) => {
		const adminSpy = vi.spyOn(TelegramService, 'callAdminModel').mockResolvedValue(undefined);
		const modelSpy = vi.spyOn(TelegramService, 'callModel').mockResolvedValue(undefined);
		await bot.handleUpdate(textUpdate(text));
		expect(adminSpy).toHaveBeenCalledOnce();
		expect(adminSpy.mock.calls[0][1]).toBe(TelegramService[method]);
		expect(modelSpy).not.toHaveBeenCalled();
	});

	test('prefix matching is case-insensitive', async () => {
		const adminSpy = vi.spyOn(TelegramService, 'callAdminModel').mockResolvedValue(undefined);
		await bot.handleUpdate(textUpdate('GEMINI: oi'));
		expect(adminSpy.mock.calls[0][1]).toBe(TelegramService.callVertexModel);
	});

	test('a model command text sets the current model', async () => {
		const spy = vi.spyOn(TelegramService, 'setCurrentModel').mockResolvedValue(undefined);
		await bot.handleUpdate(textUpdate(modelCommands[0]));
		expect(spy).toHaveBeenCalledOnce();
	});

	test('plain messages go to callModel with replyTextContent', async () => {
		const spy = vi.spyOn(TelegramService, 'callModel').mockResolvedValue(undefined);
		await bot.handleUpdate(textUpdate('olá mundo'));
		expect(spy).toHaveBeenCalledOnce();
		expect(spy.mock.calls[0][1]).toBe(TelegramService.replyTextContent);
	});

	test('callback /clear clears history and answers the query', async () => {
		await bot.handleUpdate(callbackUpdate('/clear', 555));
		expect(clearChatHistory).toHaveBeenCalledWith('user:555');
		expect(calls.map((c) => c.method)).toContain('answerCallbackQuery');
	});

	test('callback /currentmodel replies with the model and answers the query', async () => {
		vi.spyOn(TelegramService, 'getCurrentModel').mockResolvedValue('/qwen');
		await bot.handleUpdate(callbackUpdate('/currentmodel'));
		expect(replies()[0]).toMatchObject({ chat_id: 7, text: 'Modelo atual: /qwen' });
		expect(calls.map((c) => c.method)).toEqual(['getMe', 'sendMessage', 'answerCallbackQuery']);
	});

	test('other callback data sets the current model and answers the query', async () => {
		const spy = vi.spyOn(TelegramService, 'setCurrentModel').mockResolvedValue(undefined);
		await bot.handleUpdate(callbackUpdate('gemini'));
		expect(spy).toHaveBeenCalledOnce();
		expect(calls.filter((c) => c.method === 'answerCallbackQuery')).toHaveLength(1);
	});
});

describe('app.ts createWebhookApp', () => {
	let secret: string;
	let log: ReturnType<typeof vi.spyOn>;
	let warn: ReturnType<typeof vi.spyOn>;
	let error: ReturnType<typeof vi.spyOn>;
	beforeEach(async () => {
		mockEnv({ BOT_TOKEN: '123:test', ADMIN_USER_IDS: '1' });
		secret = await deriveWebhookSecret('123:test');
		log = vi.spyOn(console, 'log').mockImplementation(() => {});
		warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		error = vi.spyOn(console, 'error').mockImplementation(() => {});
	});
	afterEach(() => vi.restoreAllMocks());

	const post = (body: string, headers: Record<string, string> = {}) => new Request('https://bot.example/webhook', { method: 'POST', body, headers });

	test('rejects requests without secret with 401 and warns', async () => {
		const enqueue = vi.fn();
		const res = await createWebhookApp(enqueue).fetch(post('{}'));
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ ok: false, error: 'unauthorized' });
		expect(enqueue).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledWith('[WEBHOOK] Rejected request without a valid secret token');
	});

	test('answers 400 on invalid JSON body', async () => {
		const enqueue = vi.fn();
		const res = await createWebhookApp(enqueue).fetch(post('not json', { [WEBHOOK_SECRET_HEADER]: secret }));
		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({ ok: false, error: 'invalid body' });
		expect(enqueue).not.toHaveBeenCalled();
		expect(error).toHaveBeenCalledWith('[WEBHOOK] Failed to parse body:', expect.any(Error));
	});

	test('answers 500 when enqueue fails', async () => {
		const failure = new Error('boom');
		const enqueue = vi.fn().mockRejectedValue(failure);
		const res = await createWebhookApp(enqueue).fetch(post(JSON.stringify({ update_id: 9 }), { [WEBHOOK_SECRET_HEADER]: secret }));
		expect(res.status).toBe(500);
		expect(await res.json()).toEqual({ ok: false, error: 'enqueue failed' });
		expect(error).toHaveBeenCalledWith('[WEBHOOK] Failed to enqueue update 9:', failure);
	});

	test('enqueues the update and answers ok, logging the request', async () => {
		const enqueue = vi.fn().mockResolvedValue(undefined);
		const update = { update_id: 3 };
		const res = await createWebhookApp(enqueue).fetch(post(JSON.stringify(update), { [WEBHOOK_SECRET_HEADER]: secret }));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(enqueue).toHaveBeenCalledWith(update);
		expect(log).toHaveBeenCalledWith(expect.stringMatching(/^POST https:\/\/bot\.example\/webhook - \d+ms$/));
	});

	test('adds CORS headers', async () => {
		const res = await createWebhookApp(vi.fn()).fetch(post('{}'));
		expect(res.headers.get('access-control-allow-origin')).toBe('*');
	});

	test('GET awaits setWebhook before answering', async () => {
		let release!: (value: Response) => void;
		vi.spyOn(TelegramService, 'setWebhook').mockReturnValue(new Promise<Response>((resolve) => (release = resolve)));
		let settled = false;
		const pending = Promise.resolve(createWebhookApp(vi.fn()).fetch(new Request('https://bot.example/anything'))).then((res) => {
			settled = true;
			return res;
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(settled).toBe(false);
		release(new Response());
		const res = await pending;
		expect(await res.text()).toBe('Use with https://t.me/llm_gemini_bot');
	});
});
