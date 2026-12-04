import type { Update } from 'grammy/types';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const createBot = vi.fn();
const setWorkersAi = vi.fn();
const setKeyValueStore = vi.fn();
const setSystemOneBinding = vi.fn();

vi.mock('@/app.ts', () => ({ createBot: (...args: unknown[]) => createBot(...args), createWebhookApp: vi.fn() }));
vi.mock('@/config/WorkersAi.ts', () => ({ setWorkersAi: (...args: unknown[]) => setWorkersAi(...args) }));
vi.mock('@/service/systemone/SystemOneClient.ts', () => ({ setSystemOneBinding: (...args: unknown[]) => setSystemOneBinding(...args) }));
vi.mock('@/repository/KeyValueStore.ts', () => ({
	CloudflareKeyValueStore: class {
		constructor(readonly kv: unknown) {}
	},
	setKeyValueStore: (...args: unknown[]) => setKeyValueStore(...args),
}));

const handleUpdate = vi.fn();

/** Build a fake queue message. */
function message(body: Update, attempts = 1) {
	return { body, attempts, ack: vi.fn() };
}

describe('worker.ts queue consumer', () => {
	let worker: typeof import('@/worker.ts').default;
	let loadBot: typeof import('@/worker.ts').loadBot;
	let error: ReturnType<typeof vi.spyOn>;
	const env = { KV: { id: 'kv' }, AI: { run: vi.fn(), toMarkdown: vi.fn() }, UPDATES_QUEUE: { send: vi.fn() } };

	beforeEach(async () => {
		vi.resetModules();
		createBot.mockReset().mockResolvedValue({ handleUpdate });
		handleUpdate.mockReset().mockResolvedValue(undefined);
		setWorkersAi.mockReset();
		setKeyValueStore.mockReset();
		setSystemOneBinding.mockReset();
		env.AI.run.mockReset();
		env.AI.toMarkdown.mockReset();
		error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const mod = await import('@/worker.ts');
		worker = mod.default;
		loadBot = mod.loadBot;
	});

	afterEach(() => vi.restoreAllMocks());

	test('loadBot creates the bot once and reuses it', async () => {
		const first = await loadBot();
		const second = await loadBot();
		expect(first).toBe(second);
		expect(createBot).toHaveBeenCalledOnce();
	});

	test('loadBot does not cache a failed initialization', async () => {
		createBot.mockRejectedValueOnce(new Error('telegram down'));
		await expect(loadBot()).rejects.toThrow('telegram down');
		await expect(loadBot()).resolves.toEqual({ handleUpdate });
		expect(createBot).toHaveBeenCalledTimes(2);
	});

	test('queue installs the KV store and Workers AI adapters delegating to the bindings', async () => {
		env.AI.run.mockResolvedValue({ answer: 1 });
		env.AI.toMarkdown.mockResolvedValue([{ name: 'a', data: 'b' }]);

		await worker.queue({ messages: [] } as never, env as never);

		const store = setKeyValueStore.mock.calls[0][0];
		expect(store.kv).toBe(env.KV);
		const adapter = setWorkersAi.mock.calls[0][0];
		await expect(adapter.run('@cf/model', { prompt: 'x' })).resolves.toEqual({ answer: 1 });
		expect(env.AI.run).toHaveBeenCalledWith('@cf/model', { prompt: 'x' });
		const files = [{ name: 'f.pdf', blob: new Blob(['x']) }];
		await expect(adapter.toMarkdown(files)).resolves.toEqual([{ name: 'a', data: 'b' }]);
		expect(env.AI.toMarkdown).toHaveBeenCalledWith(files);
	});

	test('queue registers the System One binding delegating to env.AI.run with the exact model and inputs', async () => {
		env.AI.run.mockResolvedValue({ response: 'ok' });

		await worker.queue({ messages: [] } as never, env as never);

		expect(setSystemOneBinding).toHaveBeenCalledOnce();
		const binding = setSystemOneBinding.mock.calls[0][0];
		const inputs = { messages: [{ role: 'user', content: 'oi' }] };
		await expect(binding.run('@cf/clef/flash', inputs)).resolves.toEqual({ response: 'ok' });
		expect(env.AI.run).toHaveBeenCalledWith('@cf/clef/flash', inputs);
	});

	test('queue acknowledges a message even when the bot fails, logging the error', async () => {
		const failure = new Error('handler exploded');
		handleUpdate.mockRejectedValueOnce(failure);
		const failing = message({ update_id: 10 } as Update, 3);
		const ok = message({ update_id: 11 } as Update);

		await worker.queue({ messages: [failing, ok] } as never, env as never);

		expect(handleUpdate).toHaveBeenNthCalledWith(1, failing.body);
		expect(handleUpdate).toHaveBeenNthCalledWith(2, ok.body);
		expect(failing.ack).toHaveBeenCalledOnce();
		expect(ok.ack).toHaveBeenCalledOnce();
		expect(error).toHaveBeenCalledWith('[QUEUE] Failed to handle update 10 (attempt 3):', failure);
	});
});
