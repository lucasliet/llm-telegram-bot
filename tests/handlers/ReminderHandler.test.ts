import { env } from 'cloudflare:test';
import type { Context } from 'grammy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { NewReminder, Reminder } from '@/durable/ReminderScheduler.ts';
import {
	handleCancelReminderCallback,
	handleCancelReminderCommand,
	handleListReminders,
	handleReminderRequest,
	REMINDER_CANCEL_CALLBACK_PREFIX,
	REMINDER_PREFIX_PATTERN,
} from '@/handlers/ReminderHandler.ts';
import { listReminders, type ReminderSchedulerStub, setReminderScheduler } from '@/service/ReminderService.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';
import { formatReminderWhen } from '@/util/TimeZoneUtils.ts';

const USER = 12345;

/** Builds a fake grammy context. */
function makeCtx(options: { text?: string; data?: string; userId?: number | null; chatId?: number } = {}) {
	const ctx = {
		from: options.userId === null ? undefined : { id: options.userId ?? USER },
		chat: options.chatId === undefined ? undefined : { id: options.chatId },
		message: { text: options.text ?? '' },
		callbackQuery: options.data === undefined ? undefined : { data: options.data },
		reply: vi.fn().mockResolvedValue(undefined),
		answerCallbackQuery: vi.fn().mockResolvedValue(undefined),
		editMessageReplyMarkup: vi.fn().mockResolvedValue(undefined),
	};
	return { ctx, typed: ctx as unknown as Context };
}

/** Registers a binding with the given answers over neutral defaults. */
function bind(overrides: Record<string, unknown> = {}) {
	const answers = {
		is_reminder: { type: 'boolean', value: true, confidence: 0.99 },
		is_recurring: { type: 'boolean', value: false, confidence: 0.99 },
		remind_at: { type: 'datetime', value: null, confidence: 0.1, p_null: 0.99 },
		delay: { type: 'duration', value: 120, confidence: 0.99, p_null: 0.01, unit: 'minutes' },
		reminder_text: { type: 'text', value: 'ligar pro dentista', confidence: 0.99, p_null: 0.01 },
		...overrides,
	};
	const run = vi.fn(async (_model: string, body: Record<string, any>) => ({
		model: 'clairic',
		answers,
		truncated: false,
		usage: { input_tokens: 1, output_tokens: 1 },
		body,
	}));
	setSystemOneBinding({ run });
	return run;
}

let stub: ReminderSchedulerStub;
let counter = 0;

/** Stores a reminder directly in the scheduler; reminders live one hour after `offsetMs` so the real alarm never fires. */
async function add(userId: number, text: string, options: { chatId?: number; offsetMs?: number } = {}): Promise<Reminder> {
	const input: NewReminder = {
		userId,
		chatId: options.chatId ?? userId,
		text,
		dueAt: Date.now() + 3_600_000 + (options.offsetMs ?? 0),
		createdAt: 1,
		timeZone: 'America/Sao_Paulo',
		isAdmin: false,
	};
	const result = await stub.create(input);
	if (result.kind !== 'created') throw new Error('not created');
	return result.reminder;
}

describe('ReminderHandler', () => {
	beforeEach(() => {
		const unique = `handler-${++counter}-${Math.random()}`;
		stub = env.REMINDER_SCHEDULER.getByName(unique) as unknown as ReminderSchedulerStub;
		setReminderScheduler({ getByName: () => stub });
	});

	afterEach(() => {
		setReminderScheduler(null);
		setSystemOneBinding(null);
		vi.unstubAllEnvs();
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	test('REMINDER_PREFIX_PATTERN matches lembrete: and lembrar: only', () => {
		expect('Lembrete: x'.replace(REMINDER_PREFIX_PATTERN, '')).toBe('x');
		expect('lembrar:   y'.replace(REMINDER_PREFIX_PATTERN, '')).toBe('y');
		expect(REMINDER_PREFIX_PATTERN.test('lembre: x')).toBe(false);
	});

	describe('handleReminderRequest', () => {
		test('created: stores, replies with the label and a Cancelar button, returns true', async () => {
			const before = Date.now();
			const run = bind();
			const { ctx, typed } = makeCtx({ chatId: 777 });
			expect(await handleReminderRequest(typed, 'lembrete: me lembra em 2 horas de ligar pro dentista', { explicit: true })).toBe(true);

			const stored = await listReminders(USER, 777);
			expect(stored).toHaveLength(1);
			expect(stored[0]).toMatchObject({ chatId: 777, text: 'ligar pro dentista' });
			expect(stored[0].dueAt).toBeGreaterThanOrEqual(before + 7_200_000);
			expect(stored[0].dueAt).toBeLessThanOrEqual(Date.now() + 7_200_000);
			const body = run.mock.calls[0][1];
			expect(body.state).toContain('Message: me lembra em 2 horas de ligar pro dentista');
			expect(body.state).not.toContain('lembrete:');

			const [text, options] = ctx.reply.mock.calls[0];
			expect(text).toBe(`⏰ Lembrete criado para ${formatReminderWhen(stored[0].dueAt, 'America/Sao_Paulo')}: ligar pro dentista`);
			const button = options.reply_markup.inline_keyboard[0][0];
			expect(button).toEqual({ text: 'Cancelar', callback_data: `reminder:cancel:${stored[0].id}` });
		});

		test('uses the user id as chat id when the context has no chat', async () => {
			bind();
			const { typed } = makeCtx();
			await handleReminderRequest(typed, 'me lembra em 2 horas');
			expect((await listReminders(USER, USER))[0].chatId).toBe(USER);
		});

		test('recurring, past, unparsed and limit reply and return true', async () => {
			bind({ is_recurring: { type: 'boolean', value: true, confidence: 0.99 } });
			let { ctx, typed } = makeCtx();
			expect(await handleReminderRequest(typed, 'todo dia')).toBe(true);
			expect(ctx.reply).toHaveBeenCalledWith('Lembretes recorrentes ainda não são suportados.');

			bind({
				delay: { type: 'duration', value: null, confidence: 0.1, p_null: 0.99 },
				remind_at: { type: 'datetime', value: '2020-01-01T10:00:00', confidence: 0.99, p_null: 0.01 },
			});
			({ ctx, typed } = makeCtx());
			expect(await handleReminderRequest(typed, 'ontem')).toBe(true);
			expect(ctx.reply).toHaveBeenCalledWith('Esse horário já passou. Me diga uma data futura.');

			bind({ delay: { type: 'duration', value: null, confidence: 0.1, p_null: 0.99 } });
			({ ctx, typed } = makeCtx());
			expect(await handleReminderRequest(typed, 'me lembra')).toBe(true);
			expect(ctx.reply).toHaveBeenCalledWith('Não entendi quando devo te lembrar. Exemplo: “me lembra amanhã às 15h de ligar pro dentista”.');

			bind();
			for (let i = 0; i < 20; i++) await add(USER, `r${i}`, { offsetMs: i });
			({ ctx, typed } = makeCtx());
			expect(await handleReminderRequest(typed, 'me lembra em 2 horas')).toBe(true);
			expect(ctx.reply).toHaveBeenCalledWith('Você já tem 20 lembretes pendentes (limite por usuário). Cancele algum com /lembretes.');
		});

		test('the global limit reply says it is the bot-wide limit, not the user one', async () => {
			bind();
			setReminderScheduler({
				getByName: () => ({ create: async () => ({ kind: 'limit', scope: 'global' }), list: async () => [], cancel: async () => false }),
			});
			const { ctx, typed } = makeCtx();
			expect(await handleReminderRequest(typed, 'me lembra em 2 horas')).toBe(true);
			expect(ctx.reply).toHaveBeenCalledWith('O limite global de lembretes do bot foi atingido. Tente novamente mais tarde.');
		});

		test('default path returns false without replying for unavailable and not_reminder', async () => {
			let { ctx, typed } = makeCtx();
			expect(await handleReminderRequest(typed, 'oi')).toBe(false);
			expect(ctx.reply).not.toHaveBeenCalled();

			bind({ is_reminder: { type: 'boolean', value: false, confidence: 0.99 } });
			({ ctx, typed } = makeCtx());
			expect(await handleReminderRequest(typed, 'oi')).toBe(false);
			expect(ctx.reply).not.toHaveBeenCalled();
		});

		test('explicit path always replies for unavailable and not_reminder', async () => {
			let { ctx, typed } = makeCtx();
			expect(await handleReminderRequest(typed, 'lembrete: x', { explicit: true })).toBe(true);
			expect(ctx.reply).toHaveBeenCalledWith('Lembretes só funcionam no Cloudflare Workers.');

			bind({ is_reminder: { type: 'boolean', value: false, confidence: 0.99 } });
			({ ctx, typed } = makeCtx());
			expect(await handleReminderRequest(typed, 'lembrete: oi', { explicit: true })).toBe(true);
			expect(ctx.reply.mock.calls[0][0]).toContain('não parece um pedido de lembrete');
		});

		test('explicit prefix with no body replies with the example without calling System One', async () => {
			const run = bind();
			const { ctx, typed } = makeCtx();
			expect(await handleReminderRequest(typed, 'lembrete:   ', { explicit: true })).toBe(true);
			expect(run).not.toHaveBeenCalled();
			expect(ctx.reply.mock.calls[0][0]).toContain('Exemplo');
		});

		test('replies with the storage error text on both paths', async () => {
			bind();
			setReminderScheduler({
				getByName: () => ({ create: () => Promise.reject(new Error('do down')), list: async () => [], cancel: async () => false }),
			});
			vi.spyOn(console, 'error').mockImplementation(() => {});
			let { ctx, typed } = makeCtx();
			expect(await handleReminderRequest(typed, 'me lembra em 2 horas')).toBe(true);
			expect(ctx.reply).toHaveBeenCalledWith('Não consegui salvar o lembrete agora. Tente novamente.');
			({ ctx, typed } = makeCtx());
			expect(await handleReminderRequest(typed, 'lembrete: x', { explicit: true })).toBe(true);
			expect(ctx.reply).toHaveBeenCalledWith('Não consegui salvar o lembrete agora. Tente novamente.');
		});

		test('returns false without a user', async () => {
			const { ctx, typed } = makeCtx({ userId: null });
			expect(await handleReminderRequest(typed, 'x', { explicit: true })).toBe(false);
			expect(ctx.reply).not.toHaveBeenCalled();
		});
	});

	describe('handleListReminders', () => {
		test('unavailable without a binding', async () => {
			const { ctx, typed } = makeCtx();
			await handleListReminders(typed);
			expect(ctx.reply).toHaveBeenCalledWith('Lembretes só funcionam no Cloudflare Workers.');
		});

		test('empty list', async () => {
			bind();
			const { ctx, typed } = makeCtx();
			await handleListReminders(typed);
			expect(ctx.reply).toHaveBeenCalledWith('Você não tem lembretes pendentes.');
		});

		test('lists only the user reminders of this chat with one cancel button each, texts shortened', async () => {
			bind();
			const long = 'x'.repeat(60);
			const second = await add(USER, long, { offsetMs: 2 * 3_600_000 });
			const first = await add(USER, 'primeiro', { offsetMs: 0 });
			await add(999, 'de outro usuário', { chatId: 999 });
			const { ctx, typed } = makeCtx();
			await handleListReminders(typed);
			const [text, options] = ctx.reply.mock.calls[0];
			const when = (reminder: Reminder) => formatReminderWhen(reminder.dueAt, reminder.timeZone);
			expect(text).toBe(`⏰ Seus lembretes:\n1. ${when(first)}: primeiro (${first.id})\n2. ${when(second)}: ${long} (${second.id})`);
			const rows = options.reply_markup.inline_keyboard;
			expect(rows).toHaveLength(2);
			expect(rows[0][0]).toEqual({ text: 'Cancelar 1: primeiro', callback_data: `reminder:cancel:${first.id}` });
			expect(rows[1][0]).toEqual({ text: `Cancelar 2: ${'x'.repeat(29)}…`, callback_data: `reminder:cancel:${second.id}` });
		});

		test('a group chat lists only reminders created in that group, never the private ones', async () => {
			bind();
			const privateReminder = await add(USER, 'segredo privado', { chatId: USER });
			const groupReminder = await add(USER, 'reunião do grupo', { chatId: -1001 });
			let { ctx, typed } = makeCtx({ chatId: -1001 });
			await handleListReminders(typed);
			expect(ctx.reply.mock.calls[0][0]).toContain(groupReminder.id);
			expect(ctx.reply.mock.calls[0][0]).not.toContain('segredo privado');
			expect(ctx.reply.mock.calls[0][0]).not.toContain(privateReminder.id);

			({ ctx, typed } = makeCtx({ chatId: USER }));
			await handleListReminders(typed);
			expect(ctx.reply.mock.calls[0][0]).toContain('segredo privado');
			expect(ctx.reply.mock.calls[0][0]).not.toContain('reunião do grupo');

			({ ctx, typed } = makeCtx({ chatId: -42 }));
			await handleListReminders(typed);
			expect(ctx.reply).toHaveBeenCalledWith('Você não tem lembretes pendentes.');
		});

		test('is unavailable when only the scheduler binding is missing', async () => {
			bind();
			setReminderScheduler(null);
			const { ctx, typed } = makeCtx();
			await handleListReminders(typed);
			expect(ctx.reply).toHaveBeenCalledWith('Lembretes só funcionam no Cloudflare Workers.');
		});

		test('ignores updates without a user', async () => {
			const { ctx, typed } = makeCtx({ userId: null });
			await handleListReminders(typed);
			expect(ctx.reply).not.toHaveBeenCalled();
		});
	});

	describe('handleCancelReminderCommand', () => {
		test('cancels an owned reminder by id', async () => {
			const reminder = await add(USER, 'x');
			const { ctx, typed } = makeCtx({ text: `/cancelarlembrete ${reminder.id}` });
			await handleCancelReminderCommand(typed);
			expect(ctx.reply).toHaveBeenCalledWith('Lembrete cancelado.');
			expect(await listReminders(USER, USER)).toEqual([]);
		});

		test('reports not found for unknown ids and other users reminders', async () => {
			const reminder = await add(999, 'x');
			const { ctx, typed } = makeCtx({ text: `/cancelarlembrete ${reminder.id}` });
			await handleCancelReminderCommand(typed);
			expect(ctx.reply).toHaveBeenCalledWith('Lembrete não encontrado.');
			expect(await listReminders(999, 999)).toHaveLength(1);
		});

		test('shows usage when no id is given or text is missing', async () => {
			let { ctx, typed } = makeCtx({ text: '/cancelarlembrete' });
			await handleCancelReminderCommand(typed);
			expect(ctx.reply).toHaveBeenCalledWith('Use /cancelarlembrete <id>. Veja os ids em /lembretes.');
			({ ctx, typed } = makeCtx());
			(ctx as { message?: unknown }).message = undefined;
			await handleCancelReminderCommand(typed);
			expect(ctx.reply).toHaveBeenCalledWith('Use /cancelarlembrete <id>. Veja os ids em /lembretes.');
		});

		test('ignores updates without a user', async () => {
			const { ctx, typed } = makeCtx({ userId: null, text: '/cancelarlembrete a' });
			await handleCancelReminderCommand(typed);
			expect(ctx.reply).not.toHaveBeenCalled();
		});
	});

	describe('handleCancelReminderCallback', () => {
		test('cancels, answers the callback and removes the keyboard', async () => {
			const reminder = await add(USER, 'x');
			const { ctx, typed } = makeCtx({ data: `${REMINDER_CANCEL_CALLBACK_PREFIX}${reminder.id}` });
			await handleCancelReminderCallback(typed);
			expect(ctx.answerCallbackQuery).toHaveBeenCalledTimes(1);
			expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Lembrete cancelado.' });
			expect(ctx.editMessageReplyMarkup).toHaveBeenCalledTimes(1);
			expect(await listReminders(USER, USER)).toEqual([]);
		});

		test('still succeeds when the keyboard cannot be edited', async () => {
			const reminder = await add(USER, 'x');
			const { ctx, typed } = makeCtx({ data: `reminder:cancel:${reminder.id}` });
			ctx.editMessageReplyMarkup.mockRejectedValue(new Error('message too old'));
			await expect(handleCancelReminderCallback(typed)).resolves.toBeUndefined();
			expect(await listReminders(USER, USER)).toEqual([]);
		});

		test('unknown id answers not found and does not edit the message', async () => {
			const { ctx, typed } = makeCtx({ data: 'reminder:cancel:nope' });
			await handleCancelReminderCallback(typed);
			expect(ctx.answerCallbackQuery).toHaveBeenCalledTimes(1);
			expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Lembrete não encontrado.' });
			expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
		});

		test('a user cannot cancel another user reminder via callback', async () => {
			const reminder = await add(999, 'x');
			const { ctx, typed } = makeCtx({ data: `reminder:cancel:${reminder.id}` });
			await handleCancelReminderCallback(typed);
			expect(ctx.answerCallbackQuery).toHaveBeenCalledTimes(1);
			expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({ text: 'Lembrete não encontrado.' });
			expect(await listReminders(999, 999)).toHaveLength(1);
		});

		test('answers once without acting on foreign callback data, missing data and missing user', async () => {
			for (const options of [{ data: 'other:thing' }, {}, { userId: null, data: 'reminder:cancel:a' }]) {
				const { ctx, typed } = makeCtx(options);
				await handleCancelReminderCallback(typed);
				expect(ctx.answerCallbackQuery).toHaveBeenCalledTimes(1);
				expect(ctx.answerCallbackQuery).toHaveBeenCalledWith();
			}
		});
	});
});
