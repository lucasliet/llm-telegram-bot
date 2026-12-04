import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type NewReminder, REMINDERS_GLOBAL_CAP, type ReminderScheduler, reminderBackoffMs } from '@/durable/ReminderScheduler.ts';

let counter = 0;

/**
 * Gets a scheduler instance with its own storage.
 * @returns Stub of a fresh scheduler
 */
function freshScheduler() {
	return env.REMINDER_SCHEDULER.getByName(`test-${++counter}-${Math.random()}`);
}

/**
 * Builds the input of a reminder.
 * @param overrides - Fields to change
 * @returns A reminder due in the past by default
 */
function input(overrides: Partial<NewReminder> = {}): NewReminder {
	return {
		userId: 1,
		chatId: 10,
		text: 'beber água',
		dueAt: Date.now() + 3_600_000,
		createdAt: 1,
		timeZone: 'America/Sao_Paulo',
		isAdmin: false,
		...overrides,
	};
}

/**
 * Builds a Telegram API reply.
 * @param status - HTTP status, 200 for success
 * @returns The response
 */
function telegram(status: number): Response {
	if (status === 200) return new Response(JSON.stringify({ ok: true, result: { message_id: 1, date: 0, chat: { id: 1, type: 'private' } } }), { status });
	return new Response(JSON.stringify({ ok: false, error_code: status, description: `error ${status}` }), { status });
}

/**
 * Reads the alarm of a scheduler.
 * @param stub - Scheduler stub
 * @returns Alarm time or null
 */
function alarmOf(stub: ReturnType<typeof freshScheduler>): Promise<number | null> {
	return runInDurableObject(stub, (_i: ReminderScheduler, state) => state.storage.getAlarm());
}

/**
 * Makes every reminder due now, as if its backoff had elapsed.
 * @param stub - Scheduler stub
 */
async function elapseBackoff(stub: ReturnType<typeof freshScheduler>): Promise<void> {
	await runInDurableObject(stub, (_i: ReminderScheduler, state) => {
		state.storage.sql.exec('UPDATE reminders SET next_at = 0');
	});
}

/**
 * Makes reminders due and runs the alarm. Reminders are created in the future so the real alarm cannot fire on its own mid-test.
 * @param stub - Scheduler stub
 * @param texts - When given, only reminders with these texts become due
 * @returns Whether an alarm was scheduled and ran
 */
async function fire(stub: ReturnType<typeof freshScheduler>, texts?: string[]): Promise<boolean> {
	await runInDurableObject(stub, (_i: ReminderScheduler, state) => {
		if (texts) for (const text of texts) state.storage.sql.exec('UPDATE reminders SET next_at = 0 WHERE text = ?', text);
		else state.storage.sql.exec('UPDATE reminders SET next_at = 0');
	});
	return runDurableObjectAlarm(stub);
}

describe('ReminderScheduler', () => {
	let sent: Array<{ chat_id: number; text: string }>;
	let statuses: number[];
	let onSend: (() => Promise<void>) | null;
	let errorSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		sent = [];
		statuses = [];
		onSend = null;
		errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				const body = JSON.parse(String(init?.body)) as { chat_id: number; text: string };
				const status = statuses.shift() ?? 200;
				if (status === 200) sent.push(body);
				await onSend?.();
				onSend = null;
				return telegram(status);
			}),
		);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	describe('create, list and cancel', () => {
		test('stores a reminder with an 8 hex id and lists it for its owner only', async () => {
			const stub = freshScheduler();
			const dueAt = Date.now() + 3_600_000;
			const result = await stub.create(input({ dueAt, text: 'a' }));
			expect(result.kind).toBe('created');
			if (result.kind !== 'created') return;
			expect(result.reminder).toEqual({
				id: expect.stringMatching(/^[0-9a-f]{8}$/),
				userId: 1,
				chatId: 10,
				text: 'a',
				dueAt,
				createdAt: 1,
				timeZone: 'America/Sao_Paulo',
				attempts: 0,
			});
			expect(await stub.list(1)).toEqual([result.reminder]);
			expect(await stub.list(2)).toEqual([]);
		});

		test('lists sorted by due time and filters by chat when given', async () => {
			const stub = freshScheduler();
			const base = Date.now() + 3_600_000;
			await stub.create(input({ text: 'late', dueAt: base + 9000, chatId: 10 }));
			await stub.create(input({ text: 'early', dueAt: base + 1000, chatId: 10 }));
			await stub.create(input({ text: 'group', dueAt: base + 5000, chatId: -100 }));
			expect((await stub.list(1)).map((r) => r.text)).toEqual(['early', 'group', 'late']);
			expect((await stub.list(1, 10)).map((r) => r.text)).toEqual(['early', 'late']);
			expect((await stub.list(1, -100)).map((r) => r.text)).toEqual(['group']);
			expect(await stub.list(1, 55)).toEqual([]);
		});

		test('only the owner can cancel, and a second cancel returns false', async () => {
			const stub = freshScheduler();
			const created = await stub.create(input());
			if (created.kind !== 'created') throw new Error('not created');
			expect(await stub.cancel(2, created.reminder.id)).toBe(false);
			expect(await stub.list(1)).toHaveLength(1);
			expect(await stub.cancel(1, 'nope')).toBe(false);
			expect(await stub.cancel(1, created.reminder.id)).toBe(true);
			expect(await stub.cancel(1, created.reminder.id)).toBe(false);
			expect(await stub.list(1)).toEqual([]);
		});

		test('regenerates the id when it collides with a stored one', async () => {
			const stub = freshScheduler();
			await runInDurableObject(stub, async (instance: ReminderScheduler) => {
				const uuid = vi.spyOn(crypto, 'randomUUID');
				uuid.mockReturnValueOnce('aaaaaaaa-0000-0000-0000-000000000000');
				await instance.create(input({ userId: 5 }));
				uuid.mockReturnValueOnce('aaaaaaaa-1111-1111-1111-111111111111');
				uuid.mockReturnValueOnce('bbbbbbbb-2222-2222-2222-222222222222');
				const second = await instance.create(input({ userId: 6 }));
				expect(second.kind === 'created' && second.reminder.id).toBe('bbbbbbbb');
			});
		});

		test('table creation is idempotent: a second instance over the same storage sees the data', async () => {
			const stub = freshScheduler();
			await stub.create(input({ text: 'persisted' }));
			const { ReminderScheduler: SchedulerClass } = await import('@/durable/ReminderScheduler.ts');
			await runInDurableObject(stub, (_instance: ReminderScheduler, state) => {
				const second = new SchedulerClass(state, env);
				expect(second.list(1).map((r) => r.text)).toEqual(['persisted']);
			});
		});
	});

	describe('concurrency', () => {
		test('parallel creates and cancels are never lost', async () => {
			const stub = freshScheduler();
			const results = await Promise.all(
				Array.from({ length: 15 }, (_, i) => stub.create(input({ userId: 1, text: `r${i}`, dueAt: Date.now() + 100_000 + i }))),
			);
			const ids = results.map((r) => (r.kind === 'created' ? r.reminder.id : ''));
			expect(new Set(ids).size).toBe(15);
			expect(await stub.list(1)).toHaveLength(15);

			const cancels = ids.slice(0, 7).map((id) => stub.cancel(1, id));
			const creates = Array.from({ length: 5 }, (_, i) => stub.create(input({ userId: 2, text: `o${i}`, dueAt: Date.now() + 200_000 })));
			const outcomes = await Promise.all([...cancels, ...creates]);
			expect(outcomes.slice(0, 7).every((value) => value === true)).toBe(true);
			expect(await stub.list(1)).toHaveLength(8);
			expect(await stub.list(2)).toHaveLength(5);
		});

		test('parallel creates cannot exceed the per-user limit', async () => {
			const stub = freshScheduler();
			const results = await Promise.all(Array.from({ length: 30 }, (_, i) => stub.create(input({ userId: 3, dueAt: Date.now() + 100_000 + i }))));
			expect(results.filter((r) => r.kind === 'created')).toHaveLength(20);
			expect(results.filter((r) => r.kind === 'limit')).toHaveLength(10);
			expect(await stub.list(3)).toHaveLength(20);
		});
	});

	describe('limits', () => {
		test('per-user limit of 20 reports the user scope and does not block other users', async () => {
			const stub = freshScheduler();
			for (let i = 0; i < 20; i++) await stub.create(input({ dueAt: Date.now() + 100_000 + i }));
			expect(await stub.create(input())).toEqual({ kind: 'limit', scope: 'user' });
			expect((await stub.create(input({ userId: 2 }))).kind).toBe('created');
		});

		test('the per-user limit also applies to admins', async () => {
			const stub = freshScheduler();
			for (let i = 0; i < 20; i++) await stub.create(input({ isAdmin: true, dueAt: Date.now() + 100_000 + i }));
			expect(await stub.create(input({ isAdmin: true }))).toEqual({ kind: 'limit', scope: 'user' });
		});

		test('global cap of 5000 blocks non-admins with the global scope and admins are exempt', async () => {
			expect(REMINDERS_GLOBAL_CAP).toBe(5000);
			const stub = freshScheduler();
			await runInDurableObject(stub, (_instance: ReminderScheduler, state) => {
				const due = Date.now() + 1_000_000;
				for (let i = 0; i < REMINDERS_GLOBAL_CAP; i++) {
					state.storage.sql.exec(
						"INSERT INTO reminders (id, user_id, chat_id, text, due_at, created_at, time_zone, attempts, retries, next_at) VALUES (?, ?, 1, 'x', ?, 1, 'UTC', 0, 0, ?)",
						`f${i}`,
						100 + (i % 500),
						due,
						due,
					);
				}
			});
			expect(await stub.create(input({ userId: 9000 }))).toEqual({ kind: 'limit', scope: 'global' });
			expect((await stub.create(input({ userId: 9001, isAdmin: true }))).kind).toBe('created');
			expect(await stub.list(9000)).toEqual([]);
		});
	});

	describe('alarm', () => {
		test('create arms the alarm at the earliest due time and never moves it later', async () => {
			const stub = freshScheduler();
			const soon = Date.now() + 60_000;
			await stub.create(input({ dueAt: soon + 600_000 }));
			await stub.create(input({ dueAt: soon }));
			await stub.create(input({ dueAt: soon + 900_000 }));
			expect(await alarmOf(stub)).toBe(soon);
		});

		test('sends due reminders, removes them and re-arms for the next future one', async () => {
			const stub = freshScheduler();
			const future = Date.now() + 3_600_000;
			await stub.create(input({ text: 'agora', chatId: 77 }));
			await stub.create(input({ text: 'depois', dueAt: future }));
			expect(await fire(stub, ['agora'])).toBe(true);
			expect(sent).toEqual([{ chat_id: 77, text: '⏰ Lembrete: agora' }]);
			expect((await stub.list(1)).map((r) => r.text)).toEqual(['depois']);
			expect(await alarmOf(stub)).toBe(future);
		});

		test('does not re-arm when nothing is left', async () => {
			const stub = freshScheduler();
			await stub.create(input());
			await fire(stub);
			expect(await alarmOf(stub)).toBeNull();
			expect(await runDurableObjectAlarm(stub)).toBe(false);
		});

		test('a reminder cancelled before the alarm is never sent', async () => {
			const stub = freshScheduler();
			const created = await stub.create(input({ text: 'cancelado' }));
			await stub.create(input({ text: 'mantido', userId: 2, chatId: 20 }));
			if (created.kind !== 'created') throw new Error('not created');
			expect(await stub.cancel(1, created.reminder.id)).toBe(true);
			await fire(stub);
			expect(sent).toEqual([{ chat_id: 20, text: '⏰ Lembrete: mantido' }]);
		});

		test('a reminder cancelled while an earlier one is being sent is skipped', async () => {
			const stub = freshScheduler();
			await stub.create(input({ text: 'primeiro', dueAt: Date.now() + 3_600_000 }));
			const second = await stub.create(input({ text: 'segundo', userId: 2, dueAt: Date.now() + 3_700_000 }));
			if (second.kind !== 'created') throw new Error('not created');
			let instance: ReminderScheduler | null = null;
			await runInDurableObject(stub, (current: ReminderScheduler) => {
				instance = current;
			});
			const cancelled: boolean[] = [];
			onSend = async () => {
				cancelled.push((instance as unknown as ReminderScheduler).cancel(2, second.reminder.id));
			};
			await fire(stub);
			expect(cancelled).toEqual([true]);
			expect(sent.map((s) => s.text)).toEqual(['⏰ Lembrete: primeiro']);
			expect(await stub.list(2)).toEqual([]);
		});

		test('nothing is sent when the alarm fires before any reminder is due', async () => {
			const stub = freshScheduler();
			await stub.create(input({ dueAt: Date.now() + 3_600_000, text: 'futuro' }));
			await runDurableObjectAlarm(stub);
			expect(sent).toEqual([]);
			expect(await stub.list(1)).toHaveLength(1);
		});

		test('sends at most 30 per alarm and re-arms immediately for the rest', async () => {
			const stub = freshScheduler();
			for (let i = 0; i < 31; i++) await stub.create(input({ userId: 1 + i, text: `n${i}`, dueAt: Date.now() + 3_600_000 + i }));
			await runInDurableObject(stub, async (instance: ReminderScheduler, state) => {
				state.storage.sql.exec('UPDATE reminders SET next_at = 0');
				await instance.alarm();
				expect(sent).toHaveLength(30);
				const alarm = await state.storage.getAlarm();
				expect(alarm).not.toBeNull();
				expect(alarm as number).toBeLessThanOrEqual(Date.now() + 1000);
			});
			await vi.waitFor(() => expect(sent).toHaveLength(31));
			expect(sent).toHaveLength(31);
		});
	});

	describe('delivery errors', () => {
		test('403 drops the reminder at once', async () => {
			const stub = freshScheduler();
			await stub.create(input());
			statuses.push(403);
			await fire(stub);
			expect(await stub.list(1)).toEqual([]);
			expect(await alarmOf(stub)).toBeNull();
		});

		test('other errors consume an attempt, back off, and drop after 3 attempts in total', async () => {
			const stub = freshScheduler();
			await stub.create(input());
			statuses.push(500, 500, 500);

			await fire(stub);
			expect((await stub.list(1))[0].attempts).toBe(1);
			let alarm = (await alarmOf(stub)) as number;
			expect(alarm - Date.now()).toBeGreaterThan(reminderBackoffMs(1) - 5000);
			expect(alarm - Date.now()).toBeLessThanOrEqual(reminderBackoffMs(1));

			await elapseBackoff(stub);
			await fire(stub);
			expect((await stub.list(1))[0].attempts).toBe(2);
			alarm = (await alarmOf(stub)) as number;
			expect(alarm - Date.now()).toBeGreaterThan(reminderBackoffMs(2) - 5000);

			await elapseBackoff(stub);
			await fire(stub);
			expect(await stub.list(1)).toEqual([]);
			expect(sent).toEqual([]);
		});

		test('a retry that succeeds delivers the reminder once', async () => {
			const stub = freshScheduler();
			await stub.create(input());
			statuses.push(500);
			await fire(stub);
			await elapseBackoff(stub);
			await fire(stub);
			expect(sent).toHaveLength(1);
			expect(await stub.list(1)).toEqual([]);
		});

		test('a network failure without an HTTP code counts as an ordinary failure', async () => {
			const stub = freshScheduler();
			await stub.create(input());
			vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
			await fire(stub);
			expect((await stub.list(1))[0].attempts).toBe(1);
		});

		test('401 and 404 never consume attempts, are logged, back off, and the reminders are delivered once the token works', async () => {
			const stub = freshScheduler();
			await stub.create(input({ text: 'a' }));
			await stub.create(input({ text: 'b', userId: 2 }));
			statuses.push(401, 404);
			await fire(stub);
			expect((await stub.list(1))[0].attempts).toBe(0);
			expect((await stub.list(2))[0].attempts).toBe(0);
			expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('HTTP 401'));
			expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('HTTP 404'));
			expect((await alarmOf(stub)) as number).toBeGreaterThan(Date.now() + reminderBackoffMs(1) - 5000);

			for (let round = 0; round < 5; round++) {
				statuses.push(401, 401);
				await elapseBackoff(stub);
				await fire(stub);
			}
			expect(await stub.list(1)).toHaveLength(1);
			const retries = await runInDurableObject(
				stub,
				(_i: ReminderScheduler, state) => state.storage.sql.exec<{ retries: number }>('SELECT retries FROM reminders WHERE user_id = 1').one().retries,
			);
			expect(retries).toBe(6);

			await elapseBackoff(stub);
			await fire(stub);
			expect(sent.map((s) => s.text).sort()).toEqual(['⏰ Lembrete: a', '⏰ Lembrete: b']);
		});

		test('a missing BOT_TOKEN logs, keeps every reminder untouched and re-arms', async () => {
			const stub = freshScheduler();
			await stub.create(input());
			vi.stubEnv('BOT_TOKEN', '');
			const before = Date.now();
			await fire(stub);
			expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('BOT_TOKEN is missing'));
			expect(fetch).not.toHaveBeenCalled();
			expect((await stub.list(1))[0].attempts).toBe(0);
			expect((await alarmOf(stub)) as number).toBeGreaterThanOrEqual(before + 59_000);

			vi.unstubAllEnvs();
			await elapseBackoff(stub);
			await fire(stub);
			expect(sent).toHaveLength(1);
		});

		test('an unexpected failure inside the alarm is logged and never rethrown', async () => {
			const stub = freshScheduler();
			await stub.create(input());
			await runInDurableObject(stub, async (instance: ReminderScheduler) => {
				vi.spyOn(instance, 'dispatchDue').mockRejectedValue(new Error('boom'));
				await expect(instance.alarm()).resolves.toBeUndefined();
			});
			expect(errorSpy).toHaveBeenCalledWith('[ReminderScheduler] Alarm failed:', expect.any(Error));
		});

		test('a failure while re-arming is logged and never rethrown', async () => {
			const stub = freshScheduler();
			await stub.create(input({ dueAt: Date.now() + 100_000 }));
			await runInDurableObject(stub, async (instance: ReminderScheduler, state) => {
				vi.spyOn(state.storage, 'setAlarm').mockRejectedValue(new Error('no alarm'));
				await expect(instance.alarm()).resolves.toBeUndefined();
			});
			expect(errorSpy).toHaveBeenCalledWith('[ReminderScheduler] Failed to re-arm alarm:', expect.any(Error));
		});
	});

	test('reminderBackoffMs doubles from 30s and caps at 15 minutes', () => {
		expect([1, 2, 3, 4, 5, 6, 7, 0].map(reminderBackoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 900_000, 900_000, 30_000]);
	});
});
