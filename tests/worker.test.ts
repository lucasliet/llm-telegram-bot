import type { Update } from 'grammy/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { WorkersAiBinding } from '@/config/WorkersAi.ts';
import { InMemoryKeyValueStore, type KVNamespaceBinding, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import { hasSystemOneBinding, setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';
import { deriveWebhookSecret, WEBHOOK_SECRET_HEADER } from '@/util/WebhookSecret.ts';
import { mockEnv } from './test_helpers.ts';

class FakeKVNamespace implements KVNamespaceBinding {
	get(_key: string, _type: 'json'): Promise<unknown> {
		return Promise.resolve(null);
	}

	put(_key: string, _value: string): Promise<void> {
		return Promise.resolve();
	}

	delete(_key: string): Promise<void> {
		return Promise.resolve();
	}
}

class FakeUpdateQueue {
	readonly sent: Update[] = [];
	failing = false;

	send(body: Update): Promise<void> {
		if (this.failing) return Promise.reject(new Error('queue unavailable'));
		this.sent.push(body);
		return Promise.resolve();
	}
}

class FakeQueueMessage {
	readonly attempts = 1;
	acked = false;

	constructor(readonly body: Update) {}

	ack(): void {
		this.acked = true;
	}
}

const fakeWorkersAi: WorkersAiBinding = {
	run: () => Promise.resolve({}),
	toMarkdown: () => Promise.resolve([]),
};

const fakeExecutionContext = {
	waitUntil: () => {},
	passThroughOnException: () => {},
} as unknown as ExecutionContext;

/**
 * Build the queue batch delivered to the consumer.
 * @param messages - Messages of the batch
 * @returns Batch carrying the given messages
 */
function queueBatch(...messages: FakeQueueMessage[]): MessageBatch<Update> {
	return { messages } as unknown as MessageBatch<Update>;
}

const getMeResult = {
	ok: true,
	result: {
		id: 1,
		is_bot: true,
		first_name: 'bot',
		username: 'test_bot',
		can_join_groups: true,
		can_read_all_group_messages: false,
		supports_inline_queries: false,
	},
};

/**
 * Fake Telegram API: getMe is rejected with 401 while `tokenRejected` is true; setWebhook always succeeds.
 * A 401 is used because grammy retries 5xx/network errors on init instead of failing.
 */
function createTelegramFetch(state: { tokenRejected: boolean; calls: string[] }): typeof fetch {
	return ((input: string | URL | Request) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		const method = url.split('/').pop() ?? '';
		state.calls.push(method);
		if (method === 'getMe' && state.tokenRejected) {
			return Promise.resolve(new Response(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }), { status: 401 }));
		}
		const body = method === 'getMe' ? getMeResult : { ok: true, result: true };
		return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
	}) as typeof fetch;
}

type IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const textUpdate = {
	update_id: 42,
	message: { message_id: 1, date: 0, chat: { id: 1, type: 'private', first_name: 'user' }, from: { id: 1, is_bot: false, first_name: 'user' }, text: 'oi' },
} as Update;

/**
 * Build a POST request carrying a Telegram update to the webhook route.
 * @param update - Update sent as the JSON body
 * @param secret - Value of the Telegram secret header, omitted when undefined
 * @returns Webhook request
 */
function webhookRequest(update: Update, secret?: string): IncomingRequest {
	const headers = secret === undefined ? undefined : { [WEBHOOK_SECRET_HEADER]: secret };
	return new Request('https://bot.example/webhook', { method: 'POST', body: JSON.stringify(update), headers }) as IncomingRequest;
}

describe('worker.ts', () => {
	const originalFetch = globalThis.fetch;
	const state = { tokenRejected: true, calls: [] as string[] };
	const queue = new FakeUpdateQueue();
	const env = { KV: new FakeKVNamespace(), AI: fakeWorkersAi, UPDATES_QUEUE: queue } as unknown as Env;
	let webhookSecret: string;
	let worker: typeof import('@/worker.ts').default;

	beforeAll(async () => {
		worker = (await import('@/worker.ts')).default;
		mockEnv({ BOT_TOKEN: '123:test', ADMIN_USER_IDS: '1' });
		globalThis.fetch = createTelegramFetch(state);
		webhookSecret = await deriveWebhookSecret('123:test');
	});

	afterEach(() => {
		setSystemOneBinding(null);
	});

	afterAll(() => {
		globalThis.fetch = originalFetch;
		setKeyValueStore(new InMemoryKeyValueStore());
	});

	test('webhook enfileira o update e responde sem chamar o Telegram', async () => {
		// Given
		state.calls.length = 0;

		// When
		const response = await worker.fetch(webhookRequest(textUpdate, webhookSecret), env, fakeExecutionContext);

		// Then
		expect(response.status).toBe(200);
		expect(queue.sent).toEqual([textUpdate]);
		expect(state.calls).toEqual([]);
	});

	test('webhook rejeita update forjado sem o segredo derivado do bot token', async () => {
		// Given
		queue.sent.length = 0;
		const otherBotSecret = await deriveWebhookSecret('999:other-bot');

		// When
		const withoutHeader = await worker.fetch(webhookRequest(textUpdate), env, fakeExecutionContext);
		const withOtherBotSecret = await worker.fetch(webhookRequest(textUpdate, otherBotSecret), env, fakeExecutionContext);

		// Then
		expect(withoutHeader.status).toBe(401);
		expect(withOtherBotSecret.status).toBe(401);
		expect(queue.sent).toEqual([]);
	});

	test('webhook responde 500 quando a fila falha, para o Telegram reenviar', async () => {
		// Given
		queue.failing = true;

		// When
		const response = await worker.fetch(webhookRequest(textUpdate, webhookSecret), env, fakeExecutionContext);

		// Then
		queue.failing = false;
		expect(response.status).toBe(500);
	});

	test('GET aguarda o setWebhook antes de responder', async () => {
		// Given
		state.calls.length = 0;

		// When
		const response = await worker.fetch(new Request('https://bot.example/') as IncomingRequest, env, fakeExecutionContext);

		// Then
		expect(response.status).toBe(200);
		expect(await response.text()).toBe('Use with https://t.me/llm_gemini_bot');
		expect(state.calls).toEqual(['setWebhook']);
	});

	test('consumidor não cacheia inicialização que falhou e tenta de novo no próximo lote', async () => {
		// Given
		state.tokenRejected = true;
		const message = new FakeQueueMessage(textUpdate);
		const batch = queueBatch(message);

		// When / Then
		await expect(worker.queue(batch, env)).rejects.toThrow();
		expect(message.acked).toBe(false);

		state.tokenRejected = false;
		await worker.queue(batch, env);
		expect(message.acked).toBe(true);
	});

	test('consumidor processa o update com o bot e confirma a mensagem', async () => {
		// Given
		state.calls.length = 0;
		const message = new FakeQueueMessage({ update_id: 43 } as Update);

		// When
		await worker.queue(queueBatch(message), env);

		// Then
		expect(message.acked).toBe(true);
		expect(state.calls.includes('getMe')).toBe(false);
		expect(hasSystemOneBinding()).toBe(true);
	});
});
