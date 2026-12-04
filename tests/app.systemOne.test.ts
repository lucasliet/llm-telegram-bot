import type { Update } from 'grammy/types';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { adminHelpMessage, userHelpMessage } from '@/config/KeyboardConfig.ts';
import { mockEnv } from './test_helpers.ts';

vi.mock('@/repository/ChatRepository.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/repository/ChatRepository.ts')>()),
	clearChatHistory: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/repository/UserFactsRepository.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/repository/UserFactsRepository.ts')>()),
	clearUserFacts: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/handlers/ReminderHandler.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/handlers/ReminderHandler.ts')>()),
	handleReminderRequest: vi.fn(() => Promise.resolve(true)),
	handleListReminders: vi.fn(() => Promise.resolve()),
	handleCancelReminderCommand: vi.fn(() => Promise.resolve()),
	handleCancelReminderCallback: vi.fn(() => Promise.resolve()),
}));

import { createBot } from '@/app.ts';
import { handleCancelReminderCallback, handleCancelReminderCommand, handleListReminders, handleReminderRequest } from '@/handlers/ReminderHandler.ts';
import { clearChatHistory } from '@/repository/ChatRepository.ts';
import { clearUserFacts } from '@/repository/UserFactsRepository.ts';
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
 * Stubs the Telegram API so every method succeeds and calls are recorded.
 * @param calls - Array receiving the calls made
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
let updateId = 5000;

/**
 * Builds a text message update; commands get a bot_command entity.
 * @param text - Message text
 * @param userId - Sender id
 */
function textUpdate(text: string, userId = 11111): Update {
	const entities = text.startsWith('/') ? [{ type: 'bot_command' as const, offset: 0, length: text.split(' ')[0].length }] : undefined;
	return {
		update_id: updateId++,
		message: { message_id: 5, date: 0, chat: { id: 7, type: 'private', first_name: 'u' }, from: user(userId), text, entities },
	} as Update;
}

/**
 * Builds a callback query update.
 * @param data - Callback data
 * @param userId - Sender id
 */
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

describe('app.ts System One registrations', () => {
	let calls: ApiCall[];
	let bot: Awaited<ReturnType<typeof createBot>>;

	beforeEach(async () => {
		mockEnv({ BOT_TOKEN: '123:test', ADMIN_USER_IDS: '1|2' });
		calls = [];
		stubTelegram(calls);
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'info').mockImplementation(() => {});
		bot = await createBot();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.mocked(clearChatHistory).mockClear();
		vi.mocked(clearUserFacts).mockClear();
		vi.mocked(handleReminderRequest).mockClear();
		vi.mocked(handleListReminders).mockClear();
		vi.mocked(handleCancelReminderCommand).mockClear();
		vi.mocked(handleCancelReminderCallback).mockClear();
	});

	test('/lembretes lists reminders', async () => {
		await bot.handleUpdate(textUpdate('/lembretes'));
		expect(handleListReminders).toHaveBeenCalledOnce();
		expect(handleCancelReminderCommand).not.toHaveBeenCalled();
	});

	test('/cancelarlembrete delegates to the cancel command handler', async () => {
		await bot.handleUpdate(textUpdate('/cancelarlembrete abc123'));
		expect(handleCancelReminderCommand).toHaveBeenCalledOnce();
		expect(handleListReminders).not.toHaveBeenCalled();
	});

	test.each([
		['lembrete: beber água em 10 minutos', 'beber água em 10 minutos'],
		['Lembrar: ligar para o João amanhã', 'ligar para o João amanhã'],
	])('"%s" creates an explicit reminder for any user without reaching the chat path', async (text, stripped) => {
		const replySpy = vi.spyOn(TelegramService, 'replyTextContent').mockResolvedValue(undefined);
		const adminSpy = vi.spyOn(TelegramService, 'callAdminModel').mockResolvedValue(undefined);
		await bot.handleUpdate(textUpdate(text, 99));
		expect(handleReminderRequest).toHaveBeenCalledTimes(1);
		expect(vi.mocked(handleReminderRequest).mock.calls[0][1]).toBe(stripped);
		expect(vi.mocked(handleReminderRequest).mock.calls[0][2]).toEqual({ explicit: true });
		expect(replySpy).not.toHaveBeenCalled();
		expect(adminSpy).not.toHaveBeenCalled();
	});

	test('a reminder sent as a media caption is created from the caption', async () => {
		await bot.handleUpdate({
			update_id: updateId++,
			message: { message_id: 5, date: 0, chat: { id: 7, type: 'private', first_name: 'u' }, from: user(99), caption: 'lembrete: pagar boleto amanhã' },
		} as Update);
		expect(handleReminderRequest).toHaveBeenCalledTimes(1);
		expect(vi.mocked(handleReminderRequest).mock.calls[0][1]).toBe('pagar boleto amanhã');
	});

	test('a reminder-like text without the colon prefix goes to the default chat path', async () => {
		const modelSpy = vi.spyOn(TelegramService, 'callModel').mockResolvedValue(undefined);
		await bot.handleUpdate(textUpdate('lembrete de beber água'));
		expect(handleReminderRequest).not.toHaveBeenCalled();
		expect(modelSpy).toHaveBeenCalledOnce();
		expect(modelSpy.mock.calls[0][1]).toBe(TelegramService.replyTextContent);
	});

	test('the reminder cancel callback is answered by its own handler, before the generic model callback', async () => {
		const setModel = vi.spyOn(TelegramService, 'setCurrentModel').mockResolvedValue(undefined);
		vi.mocked(handleCancelReminderCallback).mockImplementationOnce(async (ctx) => {
			await ctx.answerCallbackQuery({ text: 'Lembrete cancelado.' });
		});
		await bot.handleUpdate(callbackUpdate('reminder:cancel:abc'));
		expect(handleCancelReminderCallback).toHaveBeenCalledOnce();
		expect(setModel).not.toHaveBeenCalled();
		expect(calls.filter((c) => c.method === 'answerCallbackQuery')).toHaveLength(1);
	});

	test('other callbacks still reach the generic model handler', async () => {
		const setModel = vi.spyOn(TelegramService, 'setCurrentModel').mockResolvedValue(undefined);
		await bot.handleUpdate(callbackUpdate('/gemini'));
		expect(setModel).toHaveBeenCalledOnce();
		expect(handleCancelReminderCallback).not.toHaveBeenCalled();
	});

	test('/clear also forgets the user facts', async () => {
		await bot.handleUpdate(textUpdate('/clear', 321));
		expect(clearChatHistory).toHaveBeenCalledWith('user:321');
		expect(clearUserFacts).toHaveBeenCalledWith('user:321');
	});

	test('the "Limpar Histórico" callback also forgets the user facts', async () => {
		await bot.handleUpdate(callbackUpdate('/clear', 654));
		expect(clearChatHistory).toHaveBeenCalledWith('user:654');
		expect(clearUserFacts).toHaveBeenCalledWith('user:654');
	});
});

describe('help messages', () => {
	test.each([
		['user', userHelpMessage],
		['admin', adminHelpMessage],
	])('the %s help documents reminders', (_name, message) => {
		expect(message).toContain('lembrete:');
		expect(message).toContain('/lembretes');
		expect(message).toContain('/cancelarlembrete');
	});

	test('only the admin help describes automatic image, search and audio routing', () => {
		expect(adminHelpMessage).toContain('linguagem natural');
		expect(userHelpMessage).not.toContain('linguagem natural');
		expect(userHelpMessage).not.toContain('Roteamento');
		expect(userHelpMessage).toContain('fotos ou PDFs');
	});

	test('the zai: prefix line keeps its original text because the prefix is not automatic', () => {
		expect(adminHelpMessage).toContain('\\- `zai:` mensagem \\- Faz uma pergunta usando o __GLM 5\\.3 Flash__ pelo __Zai__');
		expect(adminHelpMessage).not.toContain('GLM automático');
	});

	test('only the admin help describes the automatic /zai tier', () => {
		expect(adminHelpMessage).toContain('`/zai` selecionado');
		expect(adminHelpMessage).toContain('automática conforme a complexidade');
		expect(userHelpMessage).not.toContain('GLM');
	});
});
