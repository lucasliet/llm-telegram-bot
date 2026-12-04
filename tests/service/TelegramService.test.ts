import type { Context } from 'grammy';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { InMemoryKeyValueStore, type KeyValueStore, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import { deriveWebhookSecret } from '@/util/WebhookSecret.ts';
import type { ModelCommand } from '../../src/config/models.ts';
import { modelCommands, WHITELISTED_MODELS } from '../../src/config/models.ts';
import { assertSpyCalls, createMockContext, type MockContext, mockEnv } from '../test_helpers.ts';

type TelegramServiceModule = typeof import('../../src/service/TelegramService.ts').default;

const handlerGlobals = globalThis as unknown as Record<string, unknown>;

/**
 * View a mock context as the grammy context the service expects.
 * @param ctx - Mock context
 * @returns The same object typed as a grammy context
 */
function asContext(ctx: MockContext): Context {
	return ctx as unknown as Context;
}

describe('TelegramService', () => {
	const originalFetch = globalThis.fetch;
	const mockFetch = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })));

	const mockKv = {
		get: () => Promise.resolve('/gpt'),
		set: vi.fn(() => Promise.resolve()),
		delete: () => Promise.resolve(),
	};

	const originalSetInterval = globalThis.setInterval;
	const originalClearInterval = globalThis.clearInterval;
	const originalSetTimeout = globalThis.setTimeout;
	const originalClearTimeout = globalThis.clearTimeout;

	const originalHandlers = {
		handleOpenAI: handlerGlobals.handleOpenAI,
		handlePerplexity: handlerGlobals.handlePerplexity,
		handleCloudflare: handlerGlobals.handleCloudflare,
		handleGemini: handlerGlobals.handleGemini,
	};

	const mockChatRepository = {
		setCurrentModel: vi.fn(),
		getCurrentModel: vi.fn((_userKey: string) => '/gpt'),
		clearChatHistory: vi.fn(),
	};

	let TelegramService: TelegramServiceModule;
	let originalSetCurrentModel: TelegramServiceModule['setCurrentModel'];
	let originalGetCurrentModel: TelegramServiceModule['getCurrentModel'];
	let originalCallModel: TelegramServiceModule['callModel'];
	let originalReplyTextContent: TelegramServiceModule['replyTextContent'];

	beforeAll(async () => {
		mockEnv({
			BOT_TOKEN: 'test_token',
			ADMIN_USER_IDS: '12345|67890',
			SERVER_URL: 'https://llm-telegram-bot.lucasliet.workers.dev/webhook',
			OPENAI_API_KEY: 'test_openai_key',
		});
		globalThis.fetch = mockFetch as unknown as typeof fetch;
		setKeyValueStore(mockKv as unknown as KeyValueStore);

		const originalModule = await import('../../src/service/TelegramService.ts');
		TelegramService = originalModule.default;

		originalSetCurrentModel = TelegramService.setCurrentModel;
		originalGetCurrentModel = TelegramService.getCurrentModel;
		originalCallModel = TelegramService.callModel;
		originalReplyTextContent = TelegramService.replyTextContent;

		TelegramService.setCurrentModel = async (context: Context) => {
			const ctx = context as unknown as MockContext;
			const { userKey, contextMessage: message } = await ctx.extractContextKeys();
			const command = (message || ctx.callbackQuery?.data) as ModelCommand;
			await mockChatRepository.setCurrentModel(userKey, command);
			ctx.reply(`Novo modelo de inteligência escolhido: ${command}`);
		};

		TelegramService.getCurrentModel = async (context: Context) => {
			const { userKey } = await (context as unknown as MockContext).extractContextKeys();
			return (await mockChatRepository.getCurrentModel(userKey)) as ModelCommand;
		};
	});

	afterAll(() => {
		globalThis.fetch = originalFetch;
		setKeyValueStore(new InMemoryKeyValueStore());
		globalThis.setInterval = originalSetInterval;
		globalThis.clearInterval = originalClearInterval;
		globalThis.setTimeout = originalSetTimeout;
		globalThis.clearTimeout = originalClearTimeout;

		handlerGlobals.handleOpenAI = originalHandlers.handleOpenAI;
		handlerGlobals.handlePerplexity = originalHandlers.handlePerplexity;
		handlerGlobals.handleCloudflare = originalHandlers.handleCloudflare;
		handlerGlobals.handleGemini = originalHandlers.handleGemini;

		TelegramService.setCurrentModel = originalSetCurrentModel;
		TelegramService.getCurrentModel = originalGetCurrentModel;
		TelegramService.callModel = originalCallModel;
		TelegramService.replyTextContent = originalReplyTextContent;
	});

	test('setWebhook should call Telegram API', async () => {
		await TelegramService.setWebhook();

		assertSpyCalls(mockFetch, 1);
		const [url, init] = mockFetch.mock.calls[0];
		const options = init as { method: string; headers: Record<string, string>; body: string };

		expect(url).toBe('https://api.telegram.org/bottest_token/setWebhook');
		expect(options.method).toBe('POST');
		expect(options.headers['Content-Type']).toBe('application/json');
		expect(JSON.parse(options.body)).toEqual({
			url: 'https://llm-telegram-bot.lucasliet.workers.dev/webhook',
			secret_token: await deriveWebhookSecret('test_token'),
		});
	});

	test('getAdminIds should return admin IDs for admin users', async () => {
		const adminCtx = createMockContext({ userId: 12345 });
		const adminIds = await TelegramService.getAdminIds(asContext(adminCtx));

		expect(adminIds).toEqual([12345, 67890]);

		const userCtx = createMockContext({ userId: 99999 });
		const emptyIds = await TelegramService.getAdminIds(asContext(userCtx));

		expect(emptyIds).toEqual([]);
	});

	test('getCurrentModel should get model from repository', async () => {
		const ctx = createMockContext();

		const model = await TelegramService.getCurrentModel(asContext(ctx));

		expect(model).toBe('/gpt');
		assertSpyCalls(mockChatRepository.getCurrentModel, 1);
	});

	test('setCurrentModel should update current model', async () => {
		const ctx = createMockContext({
			message: '/gpt',
		});

		await TelegramService.setCurrentModel(asContext(ctx));

		assertSpyCalls(mockChatRepository.setCurrentModel, 1);
		assertSpyCalls(ctx.reply, 1);
		expect(ctx.reply.mock.calls[0][0]).toBe('Novo modelo de inteligência escolhido: /gpt');
	});

	test('setCurrentModel should enforce whitelist for non-admin users', async () => {
		const nonAdmin = 99999;
		expect(
			WHITELISTED_MODELS.every((m) => modelCommands.includes(m)),
			'WHITELISTED_MODELS deve ser subconjunto de modelCommands',
		).toBe(true);
		expect(new Set(WHITELISTED_MODELS).size, 'WHITELISTED_MODELS não deve conter duplicatas').toBe(WHITELISTED_MODELS.length);
		for (const model of WHITELISTED_MODELS) {
			mockKv.set = vi.fn(() => Promise.resolve());
			const ctx = createMockContext({ userId: nonAdmin, message: model });
			await originalSetCurrentModel(asContext(ctx));
			assertSpyCalls(mockKv.set, 1);
			assertSpyCalls(ctx.reply, 1);
			const expectedKey = `user:${nonAdmin}:current_model`;
			const setArgs = mockKv.set.mock.calls[0] as unknown[];
			expect(setArgs[0]).toBe(expectedKey);
			expect(setArgs[1]).toBe(model);
			expect(ctx.reply.mock.calls[0][0]).toBe(`Novo modelo de inteligência escolhido: ${model}`);
		}
		const disallowed = modelCommands.filter((m) => !WHITELISTED_MODELS.includes(m));
		for (const model of disallowed) {
			mockKv.set = vi.fn(() => Promise.resolve());
			const ctx = createMockContext({ userId: nonAdmin, message: model });
			await originalSetCurrentModel(asContext(ctx));
			assertSpyCalls(mockKv.set, 0);
			assertSpyCalls(ctx.reply, 0);
		}
	});

	test('callAdminModel should route to proper model for admin users', () => {
		const origCallModel = TelegramService.callModel;
		const mockCallModel = vi.fn();
		TelegramService.callModel = mockCallModel;

		try {
			const adminCtx = createMockContext({ userId: 12345 });
			const modelFunc = vi.fn();

			TelegramService.callAdminModel(asContext(adminCtx), modelFunc);

			assertSpyCalls(mockCallModel, 1);
			expect(mockCallModel.mock.calls[0][0]).toBe(adminCtx);
			expect(mockCallModel.mock.calls[0][1]).toBe(modelFunc);

			const mockCallModel2 = vi.fn();
			TelegramService.callModel = mockCallModel2;
			const userCtx = createMockContext({ userId: 99999 });

			TelegramService.callAdminModel(asContext(userCtx), modelFunc);

			assertSpyCalls(mockCallModel2, 1);
			expect(mockCallModel2.mock.calls[0][0]).toBe(userCtx);
			expect(mockCallModel2.mock.calls[0][1]).toBe(TelegramService.replyTextContent);
		} finally {
			TelegramService.callModel = origCallModel;
		}
	});

	test('callModel só resolve depois que a chamada ao modelo termina', async () => {
		// Given
		const mockClearInterval = vi.fn();
		globalThis.clearInterval = mockClearInterval as unknown as typeof clearInterval;
		const ctx = createMockContext();
		ctx.startTypingIndicator = vi.fn(() => 456);
		let finishModelCall = () => {};
		const modelFunc = vi.fn((_ctx: Context) => new Promise<void>((resolve) => (finishModelCall = resolve)));
		let settled = false;

		// When
		const callModelPromise = TelegramService.callModel(asContext(ctx), modelFunc).then(() => (settled = true));
		await Promise.resolve();
		const settledBeforeModelFinished = settled;
		finishModelCall();
		await callModelPromise;

		// Then
		expect(settledBeforeModelFinished).toBe(false);
		expect(settled).toBe(true);
		expect(modelFunc.mock.calls[0][0]).toBe(ctx);
		assertSpyCalls(ctx.startTypingIndicator, 1);
		expect(mockClearInterval.mock.calls[0][0]).toBe(456);
	});

	test('callModel aguarda a resposta de erro quando a chamada ao modelo falha', async () => {
		// Given
		const mockClearInterval = vi.fn();
		globalThis.clearInterval = mockClearInterval as unknown as typeof clearInterval;
		const ctx = createMockContext();
		ctx.startTypingIndicator = vi.fn(() => 456);
		const modelFunc = vi.fn((_ctx: Context) => Promise.reject(new Error('Test error')));

		// When
		await TelegramService.callModel(asContext(ctx), modelFunc);

		// Then
		assertSpyCalls(ctx.reply, 1);
		expect(ctx.reply.mock.calls[0][0]).toBe('Eita, algo deu errado: Test error');
		assertSpyCalls(mockClearInterval, 1);
	});

	test('service should have model-specific handler wrappers', () => {
		expect(typeof TelegramService.callOpenAIModel).toBe('function');
		expect(typeof TelegramService.callPerplexityModel).toBe('function');
		expect(typeof TelegramService.callCloudflareModel).toBe('function');

		const ctx = createMockContext();
		const mockHandleOpenAI = vi.fn();

		handlerGlobals.handleOpenAI = mockHandleOpenAI;

		TelegramService.callOpenAIModel(asContext(ctx), 'test message');
	});
});
