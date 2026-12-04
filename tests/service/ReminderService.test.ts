import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
	cancelReminder,
	createReminder,
	createTelegramReminderSender,
	formatReminderMessage,
	hasReminderScheduler,
	listReminders,
	type ReminderSchedulerNamespace,
	type ReminderSchedulerStub,
	setReminderScheduler,
} from '@/service/ReminderService.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';

let counter = 0;

/**
 * Builds a namespace whose "global" instance is a Durable Object of its own, so tests never share storage.
 * @returns Namespace and the name it resolved
 */
function isolatedNamespace(): { namespace: ReminderSchedulerNamespace; requested: string[] } {
	const unique = `svc-${++counter}-${Math.random()}`;
	const requested: string[] = [];
	return {
		requested,
		namespace: {
			getByName: (name: string) => {
				requested.push(name);
				return env.REMINDER_SCHEDULER.getByName(unique) as unknown as ReminderSchedulerStub;
			},
		},
	};
}

/**
 * Registers a binding that parses every message as a delay.
 * @param minutes - Delay in minutes
 * @param extra - Answers to override
 * @returns The binding spy
 */
function bindDelay(minutes = 60, extra: Record<string, unknown> = {}) {
	const run = vi.fn(async () => ({
		model: 'clairic',
		truncated: false,
		usage: { input_tokens: 1, output_tokens: 1 },
		answers: {
			is_reminder: { type: 'boolean', value: true, confidence: 0.99 },
			is_recurring: { type: 'boolean', value: false, confidence: 0.99 },
			remind_at: { type: 'datetime', value: null, confidence: 0.1, p_null: 0.99 },
			delay: { type: 'duration', value: minutes, confidence: 0.99, p_null: 0.01, unit: 'minutes' },
			reminder_text: { type: 'text', value: 'ligar pro dentista', confidence: 0.99, p_null: 0.01 },
			...extra,
		},
	}));
	setSystemOneBinding({ run });
	return run;
}

describe('ReminderService', () => {
	let requested: string[];

	beforeEach(() => {
		const isolated = isolatedNamespace();
		requested = isolated.requested;
		setReminderScheduler(isolated.namespace);
	});

	afterEach(() => {
		setReminderScheduler(null);
		setSystemOneBinding(null);
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	describe('createReminder', () => {
		test('stores a reminder in the single "global" scheduler with the configured time zone and parsed due time', async () => {
			vi.stubEnv('REMINDER_TIMEZONE', 'America/New_York');
			bindDelay(60);
			const now = new Date();
			const result = await createReminder({ userId: 1, chatId: 10, text: 'me lembra daqui 1 hora', now });
			expect(result.kind).toBe('created');
			if (result.kind !== 'created') return;
			expect(result.reminder).toMatchObject({
				userId: 1,
				chatId: 10,
				text: 'ligar pro dentista',
				dueAt: now.getTime() + 3_600_000,
				createdAt: now.getTime(),
				timeZone: 'America/New_York',
				attempts: 0,
			});
			expect(result.reminder.id).toMatch(/^[0-9a-f]{8}$/);
			expect(requested).toEqual(['global']);
			expect(await listReminders(1, 10)).toEqual([result.reminder]);
		});

		test('is unavailable without a scheduler binding and does not call the model', async () => {
			const run = bindDelay();
			setReminderScheduler(undefined);
			expect(hasReminderScheduler()).toBe(false);
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: new Date() })).toEqual({ kind: 'unavailable' });
			expect(run).not.toHaveBeenCalled();
		});

		test('is unavailable without a System One binding, when the feature is disabled, or when the call fails', async () => {
			expect(hasReminderScheduler()).toBe(true);
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: new Date() })).toEqual({ kind: 'unavailable' });

			const run = bindDelay();
			vi.stubEnv('SYSTEM_ONE_DISABLED_FEATURES', 'reminders');
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: new Date() })).toEqual({ kind: 'unavailable' });
			expect(run).not.toHaveBeenCalled();
			vi.unstubAllEnvs();

			setSystemOneBinding({ run: vi.fn().mockRejectedValue(new Error('down')) });
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: new Date() })).toEqual({ kind: 'unavailable' });
			expect(await listReminders(1, 1)).toEqual([]);
		});

		test('propagates non-ok parse kinds without storing', async () => {
			bindDelay(60, { is_recurring: { type: 'boolean', value: true, confidence: 0.99 } });
			expect(await createReminder({ userId: 1, chatId: 1, text: 'todo dia', now: new Date() })).toEqual({ kind: 'recurring' });
			bindDelay(60, { is_reminder: { type: 'boolean', value: false, confidence: 0.99 } });
			expect(await createReminder({ userId: 1, chatId: 1, text: 'oi', now: new Date() })).toEqual({ kind: 'not_reminder' });
			expect(await listReminders(1, 1)).toEqual([]);
		});

		test('the 21st reminder of a user is refused with the user scope while other users still create', async () => {
			bindDelay();
			for (let i = 0; i < 20; i++) expect((await createReminder({ userId: 1, chatId: 1, text: 'x', now: new Date() })).kind).toBe('created');
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: new Date() })).toEqual({ kind: 'limit', scope: 'user' });
			expect((await createReminder({ userId: 2, chatId: 2, text: 'x', now: new Date() })).kind).toBe('created');
		});

		test('admins from ADMIN_USER_IDS are flagged as admin for the scheduler, others are not', async () => {
			vi.stubEnv('ADMIN_USER_IDS', '5|7');
			bindDelay();
			const create = vi.fn().mockResolvedValue({ kind: 'limit', scope: 'user' });
			setReminderScheduler({ getByName: () => ({ create, list: vi.fn(), cancel: vi.fn() }) });
			await createReminder({ userId: 7, chatId: 1, text: 'x', now: new Date() });
			await createReminder({ userId: 8, chatId: 1, text: 'x', now: new Date() });
			expect(create.mock.calls.map(([payload]) => [payload.userId, payload.isAdmin])).toEqual([
				[7, true],
				[8, false],
			]);
		});

		test('tolerates a missing ADMIN_USER_IDS', async () => {
			vi.stubEnv('ADMIN_USER_IDS', undefined as unknown as string);
			bindDelay();
			const create = vi.fn().mockResolvedValue({ kind: 'limit', scope: 'global' });
			setReminderScheduler({ getByName: () => ({ create, list: vi.fn(), cancel: vi.fn() }) });
			expect(await createReminder({ userId: 7, chatId: 1, text: 'x', now: new Date() })).toEqual({ kind: 'limit', scope: 'global' });
			expect(create.mock.calls[0][0].isAdmin).toBe(false);
		});

		test('returns error (not unavailable) when the scheduler rejects', async () => {
			bindDelay();
			setReminderScheduler({ getByName: () => ({ create: vi.fn().mockRejectedValue(new Error('do down')), list: vi.fn(), cancel: vi.fn() }) });
			vi.spyOn(console, 'error').mockImplementation(() => {});
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: new Date() })).toEqual({ kind: 'error' });
		});

		test('returns unavailable when the namespace stops resolving a scheduler after the guard', async () => {
			bindDelay();
			setReminderScheduler({ getByName: () => null as unknown as ReminderSchedulerStub });
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: new Date() })).toEqual({ kind: 'unavailable' });
		});
	});

	describe('listReminders', () => {
		test('returns only the reminders of that chat', async () => {
			bindDelay();
			await createReminder({ userId: 1, chatId: 10, text: 'privado', now: new Date() });
			await createReminder({ userId: 1, chatId: -500, text: 'grupo', now: new Date() });
			expect(await listReminders(1, 10)).toHaveLength(1);
			expect((await listReminders(1, -500))[0].chatId).toBe(-500);
			expect(await listReminders(1, 999)).toEqual([]);
		});

		test('returns [] without a binding and when the scheduler fails', async () => {
			setReminderScheduler(null);
			expect(await listReminders(1, 1)).toEqual([]);
			setReminderScheduler({ getByName: () => ({ create: vi.fn(), list: vi.fn().mockRejectedValue(new Error('x')), cancel: vi.fn() }) });
			vi.spyOn(console, 'error').mockImplementation(() => {});
			expect(await listReminders(1, 1)).toEqual([]);
		});
	});

	describe('cancelReminder', () => {
		test('only the owner can cancel', async () => {
			bindDelay();
			const created = await createReminder({ userId: 1, chatId: 10, text: 'x', now: new Date() });
			if (created.kind !== 'created') throw new Error('not created');
			const { id } = created.reminder;
			expect(await cancelReminder(2, id)).toBe(false);
			expect(await listReminders(1, 10)).toHaveLength(1);
			expect(await cancelReminder(1, 'zzz')).toBe(false);
			expect(await cancelReminder(1, id)).toBe(true);
			expect(await listReminders(1, 10)).toEqual([]);
		});

		test('returns false without a binding and when the scheduler fails', async () => {
			setReminderScheduler(null);
			expect(await cancelReminder(1, 'a')).toBe(false);
			setReminderScheduler({ getByName: () => ({ create: vi.fn(), list: vi.fn(), cancel: vi.fn().mockRejectedValue(new Error('x')) }) });
			vi.spyOn(console, 'error').mockImplementation(() => {});
			expect(await cancelReminder(1, 'a')).toBe(false);
		});
	});

	describe('createTelegramReminderSender', () => {
		test('posts sendMessage with chat_id and text through grammy', async () => {
			const fetchMock = vi.fn(
				async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 }),
			);
			vi.stubGlobal('fetch', fetchMock);
			await createTelegramReminderSender('123:ABC')(42, '⏰ Lembrete: x');
			expect(fetchMock).toHaveBeenCalledTimes(1);
			const [url, init] = fetchMock.mock.calls[0];
			expect(String(url)).toContain('/bot123:ABC/sendMessage');
			expect(String(init?.body)).toContain('"chat_id":42');
			expect(String(init?.body)).toContain('Lembrete: x');
		});

		test('rejects with the Telegram error code so callers can classify it', async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }), { status: 403 })),
			);
			await expect(createTelegramReminderSender('123:ABC')(1, 'x')).rejects.toMatchObject({ error_code: 403 });
		});
	});

	test('formatReminderMessage', () => {
		expect(formatReminderMessage({ id: 'a', userId: 1, chatId: 1, text: 'texto a', dueAt: 1, createdAt: 1, timeZone: 'UTC', attempts: 0 })).toBe(
			'⏰ Lembrete: texto a',
		);
	});
});
