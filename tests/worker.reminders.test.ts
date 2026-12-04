import { env as testEnv } from 'cloudflare:test';
import type { Update } from 'grammy/types';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { hasReminderScheduler, setReminderScheduler } from '@/service/ReminderService.ts';
import { mockEnv } from './test_helpers.ts';

/**
 * Builds a queue batch with no messages; the consumer only needs to run its binding setup.
 * @returns An empty batch
 */
function emptyBatch(): MessageBatch<Update> {
	return { messages: [] } as unknown as MessageBatch<Update>;
}

describe('worker.ts reminders wiring', () => {
	let worker: typeof import('@/worker.ts');

	beforeAll(async () => {
		worker = await import('@/worker.ts');
		mockEnv({ BOT_TOKEN: '123:test' });
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ ok: true, result: { id: 1, is_bot: true, first_name: 'b', username: 'b' } }), { status: 200 })),
		);
	});

	afterEach(() => {
		setReminderScheduler(null);
	});

	test('exports the ReminderScheduler Durable Object class and no scheduled handler', () => {
		expect(typeof worker.ReminderScheduler).toBe('function');
		expect((worker.default as { scheduled?: unknown }).scheduled).toBeUndefined();
	});

	test('the queue consumer registers the REMINDER_SCHEDULER binding', async () => {
		expect(hasReminderScheduler()).toBe(false);
		const binding = { getByName: vi.fn() };
		await worker.default.queue(emptyBatch(), { KV: testEnv.KV, AI: {}, REMINDER_SCHEDULER: binding } as unknown as Env);
		expect(hasReminderScheduler()).toBe(true);
	});

	test('the queue consumer leaves reminders unavailable when the binding is absent', async () => {
		setReminderScheduler({ getByName: vi.fn() });
		await worker.default.queue(emptyBatch(), { KV: testEnv.KV, AI: {} } as unknown as Env);
		expect(hasReminderScheduler()).toBe(false);
	});
});
