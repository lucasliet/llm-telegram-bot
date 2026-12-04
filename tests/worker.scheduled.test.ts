import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CloudflareKeyValueStore, InMemoryKeyValueStore, type KVNamespaceBinding, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import { addReminder, type Reminder } from '@/repository/ReminderRepository.ts';
import { mockEnv } from './test_helpers.ts';

/** KV namespace backed by a map, so the reminder index written by the test is read by the scheduled handler. */
class MapKVNamespace implements KVNamespaceBinding {
	readonly data = new Map<string, string>();

	get(key: string, _type: 'json'): Promise<unknown> {
		const value = this.data.get(key);
		return Promise.resolve(value === undefined ? null : JSON.parse(value));
	}

	put(key: string, value: string): Promise<void> {
		this.data.set(key, value);
		return Promise.resolve();
	}

	delete(key: string): Promise<void> {
		this.data.delete(key);
		return Promise.resolve();
	}
}

/**
 * Build a pending reminder.
 * @param id - Reminder id
 * @param text - Reminder text
 * @param dueAt - Due instant in epoch milliseconds
 * @returns The reminder
 */
function reminder(id: string, text: string, dueAt: number): Reminder {
	return { id, userId: 7, chatId: 99, text, dueAt, createdAt: 0, timeZone: 'America/Sao_Paulo', attempts: 0 };
}

describe('worker.ts scheduled handler', () => {
	const originalFetch = globalThis.fetch;
	let worker: typeof import('@/worker.ts').default;
	let kv: MapKVNamespace;
	let sentBodies: Array<{ chat_id: number; text: string }>;
	let log: ReturnType<typeof vi.spyOn>;
	let error: ReturnType<typeof vi.spyOn>;

	beforeEach(async () => {
		worker = (await import('@/worker.ts')).default;
		mockEnv({ BOT_TOKEN: '123:test' });
		kv = new MapKVNamespace();
		sentBodies = [];
		log = vi.spyOn(console, 'log').mockImplementation(() => {});
		error = vi.spyOn(console, 'error').mockImplementation(() => {});
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/sendMessage')) {
				sentBodies.push(JSON.parse(String(init?.body)));
				return new Response(JSON.stringify({ ok: true, result: { message_id: 1, date: 0, chat: { id: 1, type: 'private' } } }), { status: 200 });
			}
			return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
		}) as typeof fetch;
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		setKeyValueStore(new InMemoryKeyValueStore());
		vi.restoreAllMocks();
	});

	/**
	 * Run the scheduled handler the way the runtime does.
	 * @param scheduledTime - Epoch milliseconds of the cron tick
	 */
	async function runScheduled(scheduledTime: number): Promise<void> {
		const controller = createScheduledController({ scheduledTime, cron: '* * * * *' });
		const ctx = createExecutionContext();
		await worker.scheduled?.(controller, { KV: kv } as unknown as Env, ctx);
		await waitOnExecutionContext(ctx);
	}

	test('delivers due reminders through Telegram, logs the report and clears them', async () => {
		// Given
		setKeyValueStore(new CloudflareKeyValueStore(kv));
		const now = 1_800_000_000_000;
		await addReminder(reminder('a', 'beber água', now - 1000));
		await addReminder(reminder('b', 'futuro', now + 3_600_000));

		// When
		await runScheduled(now);

		// Then
		expect(sentBodies).toEqual([{ chat_id: 99, text: '⏰ Lembrete: beber água' }]);
		expect(log).toHaveBeenCalledWith('[CRON] reminders', { due: 1, sent: 1, failed: 0, dropped: 0 });
		expect(error).not.toHaveBeenCalled();
		const index = await kv.get('reminders:index', 'json');
		expect((index as { reminders: Reminder[] }).reminders.map((item) => item.id)).toEqual(['b']);
	});

	test('reports nothing due without sending messages', async () => {
		await runScheduled(1_800_000_000_000);

		expect(sentBodies).toEqual([]);
		expect(log).toHaveBeenCalledWith('[CRON] reminders', { due: 0, sent: 0, failed: 0, dropped: 0 });
	});

	test('never rethrows: unexpected failures are logged', async () => {
		// Given
		const brokenEnv = {
			get KV(): never {
				throw new Error('kv binding missing');
			},
		} as unknown as Env;
		const controller = createScheduledController({ scheduledTime: 1, cron: '* * * * *' });
		const ctx = createExecutionContext();

		// When
		await expect(worker.scheduled?.(controller, brokenEnv, ctx)).resolves.toBeUndefined();
		await waitOnExecutionContext(ctx);

		// Then
		expect(error).toHaveBeenCalledWith('[CRON] Failed to dispatch reminders:', expect.any(Error));
		expect(log).not.toHaveBeenCalledWith('[CRON] reminders', expect.anything());
	});

	test('never rethrows when the dispatch itself rejects', async () => {
		// Given
		const rejectingKv = { get: () => Promise.reject(new Error('kv down')), put: () => Promise.resolve(), delete: () => Promise.resolve() };
		const controller = createScheduledController({ scheduledTime: 1, cron: '* * * * *' });
		const ctx = createExecutionContext();

		// When
		await expect(worker.scheduled?.(controller, { KV: rejectingKv } as unknown as Env, ctx)).resolves.toBeUndefined();
		await waitOnExecutionContext(ctx);

		// Then
		expect(error).toHaveBeenCalledWith('[ReminderService] Dispatch failed:', expect.any(Error));
		expect(log).toHaveBeenCalledWith('[CRON] reminders', { due: 0, sent: 0, failed: 0, dropped: 0 });
	});
});
