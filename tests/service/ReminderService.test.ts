import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { InMemoryKeyValueStore, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import { addReminder, listUserReminders, loadReminderIndex, type Reminder } from '@/repository/ReminderRepository.ts';
import { cancelReminder, createReminder, createTelegramReminderSender, dispatchDueReminders, formatReminderMessage } from '@/service/ReminderService.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';

const NOW = new Date('2026-12-04T17:20:00Z');

const make = (id: string, userId: number, dueAt: number, attempts = 0): Reminder => ({
	id,
	userId,
	chatId: userId * 10,
	text: `texto ${id}`,
	dueAt,
	createdAt: 1,
	timeZone: 'America/Sao_Paulo',
	attempts,
});

/** Registers a binding that parses every message as a delay of 60 minutes. */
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
	beforeEach(() => {
		setKeyValueStore(new InMemoryKeyValueStore());
	});

	afterEach(() => {
		setSystemOneBinding(null);
		setKeyValueStore(new InMemoryKeyValueStore());
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	describe('createReminder', () => {
		test('stores a reminder with an 8-hex id, the configured time zone and the parsed due time', async () => {
			vi.stubEnv('REMINDER_TIMEZONE', 'America/New_York');
			bindDelay(60);
			const result = await createReminder({ userId: 1, chatId: 10, text: 'me lembra daqui 1 hora', now: NOW });
			expect(result.kind).toBe('created');
			if (result.kind !== 'created') return;
			expect(result.reminder).toMatchObject({
				userId: 1,
				chatId: 10,
				text: 'ligar pro dentista',
				dueAt: NOW.getTime() + 3_600_000,
				createdAt: NOW.getTime(),
				timeZone: 'America/New_York',
				attempts: 0,
			});
			expect(result.reminder.id).toMatch(/^[0-9a-f]{8}$/);
			expect(await listUserReminders(1)).toEqual([result.reminder]);
		});

		test('returns unavailable without a binding, when the feature is disabled, or when the call fails', async () => {
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: NOW })).toEqual({ kind: 'unavailable' });

			const run = bindDelay();
			vi.stubEnv('SYSTEM_ONE_DISABLED_FEATURES', 'reminders');
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: NOW })).toEqual({ kind: 'unavailable' });
			expect(run).not.toHaveBeenCalled();
			vi.unstubAllEnvs();

			setSystemOneBinding({ run: vi.fn().mockRejectedValue(new Error('down')) });
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: NOW })).toEqual({ kind: 'unavailable' });
			expect((await loadReminderIndex()).reminders).toEqual([]);
		});

		test('propagates non-ok parse kinds without storing', async () => {
			bindDelay(60, { is_recurring: { type: 'boolean', value: true, confidence: 0.99 } });
			expect(await createReminder({ userId: 1, chatId: 1, text: 'todo dia', now: NOW })).toEqual({ kind: 'recurring' });
			bindDelay(60, { is_reminder: { type: 'boolean', value: false, confidence: 0.99 } });
			expect(await createReminder({ userId: 1, chatId: 1, text: 'oi', now: NOW })).toEqual({ kind: 'not_reminder' });
			expect((await loadReminderIndex()).reminders).toEqual([]);
		});

		test('enforces 20 per user (the 21st is refused, other users still allowed)', async () => {
			for (let i = 0; i < 20; i++) await addReminder(make(`u${i}`, 1, NOW.getTime() + 1_000_000 + i));
			bindDelay();
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: NOW })).toEqual({ kind: 'limit' });
			expect((await createReminder({ userId: 2, chatId: 2, text: 'x', now: NOW })).kind).toBe('created');
		});

		test('enforces the global limit of 1000', async () => {
			const store = new InMemoryKeyValueStore();
			setKeyValueStore(store);
			const reminders = Array.from({ length: 1000 }, (_, i) => make(`g${i}`, 1000 + i, NOW.getTime() + 1_000_000 + i));
			await store.set('reminders:index', { version: 1, reminders });
			bindDelay();
			expect(await createReminder({ userId: 5, chatId: 5, text: 'x', now: NOW })).toEqual({ kind: 'limit' });
			expect((await loadReminderIndex()).reminders).toHaveLength(1000);
		});

		test('regenerates the id while it already exists in the index', async () => {
			await addReminder(make('aaaaaaaa', 9, NOW.getTime() + 1_000_000));
			bindDelay();
			const uuid = vi.spyOn(crypto, 'randomUUID');
			uuid.mockReturnValueOnce('aaaaaaaa-0000-0000-0000-000000000000');
			uuid.mockReturnValueOnce('aaaaaaaa-1111-1111-1111-111111111111');
			uuid.mockReturnValueOnce('bbbbbbbb-2222-2222-2222-222222222222');
			const result = await createReminder({ userId: 1, chatId: 10, text: 'x', now: NOW });
			expect(result.kind === 'created' && result.reminder.id).toBe('bbbbbbbb');
			expect(uuid).toHaveBeenCalledTimes(3);
			expect((await loadReminderIndex()).reminders.map((r) => r.id).sort()).toEqual(['aaaaaaaa', 'bbbbbbbb']);
		});

		test('returns error (not unavailable) when storage fails', async () => {
			bindDelay();
			const store = new InMemoryKeyValueStore();
			store.get = () => Promise.reject(new Error('kv down'));
			setKeyValueStore(store);
			vi.spyOn(console, 'error').mockImplementation(() => {});
			expect(await createReminder({ userId: 1, chatId: 1, text: 'x', now: NOW })).toEqual({ kind: 'error' });
		});
	});

	describe('cancelReminder', () => {
		test('only the owner can cancel', async () => {
			await addReminder(make('a', 1, 100));
			expect(await cancelReminder(2, 'a')).toBe(false);
			expect((await loadReminderIndex()).reminders).toHaveLength(1);
			expect(await cancelReminder(1, 'zzz')).toBe(false);
			expect(await cancelReminder(1, 'a')).toBe(true);
			expect((await loadReminderIndex()).reminders).toEqual([]);
		});

		test('returns false when storage fails', async () => {
			const store = new InMemoryKeyValueStore();
			store.get = () => Promise.reject(new Error('kv down'));
			setKeyValueStore(store);
			vi.spyOn(console, 'error').mockImplementation(() => {});
			expect(await cancelReminder(1, 'a')).toBe(false);
		});
	});

	describe('dispatchDueReminders', () => {
		test('sends only due reminders (inclusive), removes them and reports', async () => {
			await addReminder(make('due', 1, 1000));
			await addReminder(make('edge', 2, 2000));
			await addReminder(make('later', 3, 2001));
			const send = vi.fn().mockResolvedValue(undefined);
			const report = await dispatchDueReminders(2000, send);
			expect(report).toEqual({ due: 2, sent: 2, failed: 0, dropped: 0 });
			expect(send.mock.calls).toEqual([
				[10, '⏰ Lembrete: texto due'],
				[20, '⏰ Lembrete: texto edge'],
			]);
			expect((await loadReminderIndex()).reminders.map((r) => r.id)).toEqual(['later']);
		});

		test('does not touch storage when nothing is due', async () => {
			await addReminder(make('later', 1, 5000));
			const store = new InMemoryKeyValueStore();
			const writes = vi.spyOn(store, 'set');
			setKeyValueStore(store);
			await store.set('reminders:index', { version: 1, reminders: [make('later', 1, 5000)] });
			writes.mockClear();
			const send = vi.fn();
			expect(await dispatchDueReminders(1000, send)).toEqual({ due: 0, sent: 0, failed: 0, dropped: 0 });
			expect(send).not.toHaveBeenCalled();
			expect(writes).not.toHaveBeenCalled();
		});

		test('a failed send increments attempts and keeps the reminder', async () => {
			await addReminder(make('a', 1, 1000));
			const send = vi.fn().mockRejectedValue(new Error('network'));
			expect(await dispatchDueReminders(2000, send)).toEqual({ due: 1, sent: 0, failed: 1, dropped: 0 });
			expect((await loadReminderIndex()).reminders[0].attempts).toBe(1);
		});

		test('drops on the third failed attempt', async () => {
			await addReminder(make('a', 1, 1000, 2));
			const send = vi.fn().mockRejectedValue(new Error('network'));
			expect(await dispatchDueReminders(2000, send)).toEqual({ due: 1, sent: 0, failed: 0, dropped: 1 });
			expect((await loadReminderIndex()).reminders).toEqual([]);
		});

		test('drops immediately on a 403 (error_code or status)', async () => {
			await addReminder(make('a', 1, 1000));
			await addReminder(make('b', 2, 1000));
			const send = vi.fn().mockRejectedValueOnce({ error_code: 403 }).mockRejectedValueOnce({ status: 403 });
			expect(await dispatchDueReminders(2000, send)).toEqual({ due: 2, sent: 0, failed: 0, dropped: 2 });
			expect((await loadReminderIndex()).reminders).toEqual([]);
		});

		test('non-object errors count as ordinary failures', async () => {
			await addReminder(make('a', 1, 1000));
			const send = vi.fn().mockRejectedValue('string error');
			expect(await dispatchDueReminders(2000, send)).toEqual({ due: 1, sent: 0, failed: 1, dropped: 0 });
		});

		test('mixes success, retry and drop in one run', async () => {
			await addReminder(make('ok', 1, 1000));
			await addReminder(make('retry', 2, 1001));
			await addReminder(make('blocked', 3, 1002));
			const send = vi.fn(async (chatId: number) => {
				if (chatId === 20) throw new Error('timeout');
				if (chatId === 30) throw { error_code: 403 };
			});
			expect(await dispatchDueReminders(2000, send)).toEqual({ due: 3, sent: 1, failed: 1, dropped: 1 });
			const left = (await loadReminderIndex()).reminders;
			expect(left.map((r) => [r.id, r.attempts])).toEqual([['retry', 1]]);
		});

		test('never throws when storage fails', async () => {
			const store = new InMemoryKeyValueStore();
			store.get = () => Promise.reject(new Error('kv down'));
			setKeyValueStore(store);
			vi.spyOn(console, 'error').mockImplementation(() => {});
			expect(await dispatchDueReminders(2000, vi.fn())).toEqual({ due: 0, sent: 0, failed: 0, dropped: 0 });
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

		test('a Telegram 403 makes dispatch drop the reminder at once', async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }), { status: 403 })),
			);
			await addReminder(make('a', 1, 1000));
			expect(await dispatchDueReminders(2000, createTelegramReminderSender('123:ABC'))).toEqual({ due: 1, sent: 0, failed: 0, dropped: 1 });
		});

		test('a Telegram 500 keeps the reminder for retry', async () => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => new Response(JSON.stringify({ ok: false, error_code: 500, description: 'Internal' }), { status: 500 })),
			);
			await addReminder(make('a', 1, 1000));
			expect(await dispatchDueReminders(2000, createTelegramReminderSender('123:ABC'))).toEqual({ due: 1, sent: 0, failed: 1, dropped: 0 });
		});
	});

	test('formatReminderMessage', () => {
		expect(formatReminderMessage(make('a', 1, 1))).toBe('⏰ Lembrete: texto a');
	});
});
