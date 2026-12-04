import type { Context } from 'grammy';
import type { Voice } from 'grammy/types';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockEnv } from '../test_helpers.ts';

const mocks = vi.hoisted(() => ({
	handleCloudflare: vi.fn(),
	handleFala: vi.fn(),
	handleGemini: vi.fn(),
	handleGithubCopilot: vi.fn(),
	handleLuaVision: vi.fn(),
	handleOpenAI: vi.fn(),
	handleOpencode: vi.fn(),
	handleOpenRouter: vi.fn(),
	handleOpenWebUI: vi.fn(),
	handlePerplexity: vi.fn(),
	handleVertex: vi.fn(),
	handleZai: vi.fn(),
	getCurrentModel: vi.fn(),
	setCurrentModel: vi.fn(),
	getServiceForCommand: vi.fn(),
	downloadTelegramFile: vi.fn(),
	transcribeAudio: vi.fn(),
	textToSpeech: vi.fn(),
}));

vi.mock('@/handlers/index.ts', () => ({
	handleCloudflare: mocks.handleCloudflare,
	handleFala: mocks.handleFala,
	handleGemini: mocks.handleGemini,
	handleGithubCopilot: mocks.handleGithubCopilot,
	handleLuaVision: mocks.handleLuaVision,
	handleOpenAI: mocks.handleOpenAI,
	handleOpencode: mocks.handleOpencode,
	handleOpenRouter: mocks.handleOpenRouter,
	handleOpenWebUI: mocks.handleOpenWebUI,
	handlePerplexity: mocks.handlePerplexity,
	handleVertex: mocks.handleVertex,
	handleZai: mocks.handleZai,
}));
vi.mock('@/repository/ChatRepository.ts', () => ({
	getCurrentModel: mocks.getCurrentModel,
	setCurrentModel: mocks.setCurrentModel,
}));
vi.mock('@/util/ServiceFactory.ts', () => ({ getServiceForCommand: mocks.getServiceForCommand }));
vi.mock('@/util/FileUtils.ts', () => ({
	FileUtils: {
		downloadTelegramFile: mocks.downloadTelegramFile,
		transcribeAudio: mocks.transcribeAudio,
		textToSpeech: mocks.textToSpeech,
	},
}));

import { modelCommands } from '@/config/models.ts';
import TelegramService, { downloadTelegramFile, getUsage, textToSpeech, transcribeAudio } from '@/service/TelegramService.ts';

type Keys = { userId?: number; userKey?: string; contextMessage?: string; caption?: string };

function makeCtx(keys: Keys = {}, extra: Record<string, unknown> = {}) {
	const ctx = {
		reply: vi.fn(() => Promise.resolve()),
		replyWithVoice: vi.fn(() => Promise.resolve()),
		startTypingIndicator: vi.fn(() => 42),
		extractContextKeys: vi.fn(() => Promise.resolve(keys)),
		from: { id: keys.userId },
		message: { text: keys.contextMessage, message_id: 7 },
		msg: { message_id: 7, from: { id: keys.userId } },
		chatAction: 'typing',
		...extra,
	};
	return ctx as typeof ctx & Context;
}

describe('TelegramService coverage', () => {
	beforeEach(() => {
		mockEnv({ BOT_TOKEN: 'tok', ADMIN_USER_IDS: '1|2', COPILOT_GITHUB_TOKEN: 'gh' });
		for (const fn of Object.values(mocks)) fn.mockReset();
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'info').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.useRealTimers();
	});

	describe('setWebhook', () => {
		test('falls back to the default server url when SERVER_URL is unset', async () => {
			// Given
			vi.stubEnv('SERVER_URL', undefined);
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
			// When
			await TelegramService.setWebhook();
			// Then
			const body = JSON.parse((fetchSpy.mock.calls[0][1] as RequestInit).body as string);
			expect(body.url).toBe('https://llm-telegram-bot.lucasliet.workers.dev/webhook');
			expect(fetchSpy.mock.calls[0][0]).toBe('https://api.telegram.org/bottok/setWebhook');
		});
	});

	describe('callAdminModel', () => {
		test('admin user runs the given model function', async () => {
			const ctx = makeCtx({ userId: 1 });
			const fn = vi.fn(() => Promise.resolve());
			const spy = vi.spyOn(TelegramService, 'callModel').mockResolvedValue();
			await TelegramService.callAdminModel(ctx, fn);
			expect(spy).toHaveBeenCalledWith(ctx, fn);
		});

		test('non-admin user falls back to replyTextContent', async () => {
			const ctx = makeCtx({ userId: 99 });
			const spy = vi.spyOn(TelegramService, 'callModel').mockResolvedValue();
			await TelegramService.callAdminModel(ctx, vi.fn());
			expect(spy).toHaveBeenCalledWith(ctx, TelegramService.replyTextContent);
		});

		test('missing user id falls back to replyTextContent', async () => {
			const ctx = makeCtx({}, { from: undefined });
			const spy = vi.spyOn(TelegramService, 'callModel').mockResolvedValue();
			await TelegramService.callAdminModel(ctx, vi.fn());
			expect(spy).toHaveBeenCalledWith(ctx, TelegramService.replyTextContent);
		});
	});

	describe('callModel', () => {
		test('runs the function, then clears the typing indicator', async () => {
			const clearSpy = vi.spyOn(globalThis, 'clearInterval');
			const ctx = makeCtx({ userId: 1 });
			const fn = vi.fn(() => Promise.resolve());
			await TelegramService.callModel(ctx, fn);
			expect(fn).toHaveBeenCalledWith(ctx);
			expect(ctx.reply).not.toHaveBeenCalled();
			expect(ctx.chatAction).toBeUndefined();
			expect(clearSpy).toHaveBeenCalledWith(42);
		});

		test('replies with the error message quoting the original message on failure', async () => {
			const clearSpy = vi.spyOn(globalThis, 'clearInterval');
			const ctx = makeCtx({ userId: 1 });
			await TelegramService.callModel(ctx, () => Promise.reject(new Error('boom')));
			expect(ctx.reply).toHaveBeenCalledWith('Eita, algo deu errado: boom', { reply_to_message_id: 7 });
			expect(ctx.chatAction).toBeUndefined();
			expect(clearSpy).toHaveBeenCalledWith(42);
		});
	});

	describe('getUsage method', () => {
		const payload = {
			copilot_plan: 'pro_plus',
			access_type_sku: 'sku',
			chat_enabled: true,
			assigned_date: '2024-05-06T12:00:00Z',
			quota_reset_date: 'not a date',
			quota_snapshots: {
				chat: { entitlement: 100, remaining: 25, overage_permitted: true, overage_count: 3 },
				completions: { unlimited: true },
				premium_interactions: { percent_remaining: 12.345 },
			},
		};

		test('does nothing for non-admin users and without user id', async () => {
			const fetchSpy = vi.spyOn(globalThis, 'fetch');
			const ctx = makeCtx({ userId: 99 });
			await TelegramService.getUsage(ctx);
			const ctx2 = makeCtx({});
			await TelegramService.getUsage(ctx2);
			expect(ctx.reply).not.toHaveBeenCalled();
			expect(ctx2.reply).not.toHaveBeenCalled();
			expect(fetchSpy).not.toHaveBeenCalled();
		});

		test('formats every quota kind for an admin', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(payload)));
			const ctx = makeCtx({ userId: 1 });
			await TelegramService.getUsage(ctx);
			expect(ctx.reply).toHaveBeenCalledTimes(1);
			const [text, opts] = (ctx.reply.mock.calls as unknown as Array<[string, unknown]>)[0];
			expect(opts).toEqual({ parse_mode: 'Markdown' });
			expect(text).toContain('• *Chat habilitado*: Sim');
			expect(text).toContain('Usadas 75 de 100 (25% restante)');
			expect(text).toContain('• *Overage permitido*: Sim');
			expect(text).toContain('• *Contador de overage*: 3');
			expect(text).toContain('• *Status*: Ilimitado');
			expect(text).toContain('• *Status*: 12.35% restante');
			expect(text).toContain('• *Próxima renovação de cota*: not a date');
			expect(text).toMatch(/• \*Data de atribuição\*: 06\/05\/2024/);
			expect(text).toContain('• *Plano*: pro\\_plus');
		});

		test('uses n/a fallbacks for an empty payload', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
			const ctx = makeCtx({ userId: 2 });
			await TelegramService.getUsage(ctx);
			const text = (ctx.reply.mock.calls as unknown as Array<[string]>)[0][0];
			expect(text).toContain('• *Plano*: n/a');
			expect(text).toContain('• *Tipo de acesso*: n/a');
			expect(text).toContain('• *Chat habilitado*: Não');
			expect(text).toContain('• *Data de atribuição*: n/a');
			expect(text).toContain('• *Status*: n/a');
			expect(text).toContain('• *Overage permitido*: Não');
			expect(text).toContain('• *Contador de overage*: 0');
		});

		test('quota with zero entitlement and no percent is n/a; over-used quota clamps at 0%', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(
				new Response(
					JSON.stringify({
						quota_snapshots: {
							chat: { entitlement: 0 },
							completions: { entitlement: 10, remaining: 20 },
							premium_interactions: { entitlement: 10, remaining: -5 },
						},
					}),
				),
			);
			const ctx = makeCtx({ userId: 1 });
			await TelegramService.getUsage(ctx);
			const text = (ctx.reply.mock.calls as unknown as Array<[string]>)[0][0];
			expect(text).toContain('• *Status*: n/a');
			expect(text).toContain('Usadas 0 de 10 (100% restante)');
			expect(text).toContain('Usadas 15 de 10 (0% restante)');
		});
	});

	describe('getAdminIds', () => {
		test('returns the admin ids for an admin', async () => {
			expect(await TelegramService.getAdminIds(makeCtx({ userId: 2 }))).toEqual([1, 2]);
		});
		test('returns an empty list for non-admins and missing user', async () => {
			expect(await TelegramService.getAdminIds(makeCtx({ userId: 3 }))).toEqual([]);
			expect(await TelegramService.getAdminIds(makeCtx({}))).toEqual([]);
		});
	});

	describe('getCurrentModel', () => {
		test('reads the model stored for the user key', async () => {
			mocks.getCurrentModel.mockResolvedValue('/qwen');
			expect(await TelegramService.getCurrentModel(makeCtx({ userKey: 'user:1' }))).toBe('/qwen');
			expect(mocks.getCurrentModel).toHaveBeenCalledWith('user:1');
		});
	});

	describe('setCurrentModel', () => {
		test('admin can pick any valid model from the message', async () => {
			const ctx = makeCtx({ userId: 1, userKey: 'user:1', contextMessage: '/gpt' });
			await TelegramService.setCurrentModel(ctx);
			expect(mocks.setCurrentModel).toHaveBeenCalledWith('user:1', '/gpt');
			expect(ctx.reply).toHaveBeenCalledWith('Novo modelo de inteligência escolhido: /gpt');
		});

		test('uses the callback query data when there is no message', async () => {
			const ctx = makeCtx({ userId: 1, userKey: 'user:1' }, { callbackQuery: { data: '/qwen' } });
			await TelegramService.setCurrentModel(ctx);
			expect(mocks.setCurrentModel).toHaveBeenCalledWith('user:1', '/qwen');
		});

		test('non-admin can only pick whitelisted models', async () => {
			const ok = makeCtx({ userId: 99, userKey: 'user:99', contextMessage: '/free' });
			await TelegramService.setCurrentModel(ok);
			expect(mocks.setCurrentModel).toHaveBeenCalledWith('user:99', '/free');

			mocks.setCurrentModel.mockClear();
			const denied = makeCtx({ userId: 99, userKey: 'user:99', contextMessage: '/gpt' });
			await TelegramService.setCurrentModel(denied);
			expect(mocks.setCurrentModel).not.toHaveBeenCalled();
			expect(denied.reply).not.toHaveBeenCalled();
		});

		test('invalid commands are ignored', async () => {
			const ctx = makeCtx({ userId: 1, userKey: 'user:1', contextMessage: '/nope' });
			await TelegramService.setCurrentModel(ctx);
			expect(mocks.setCurrentModel).not.toHaveBeenCalled();
			expect(ctx.reply).not.toHaveBeenCalled();
		});
	});

	describe('replyTextContent', () => {
		const table: Array<[string, keyof typeof mocks, string]> = [
			['/gpt', 'handleGithubCopilot', 'gpt'],
			['/gemma', 'handleCloudflare', 'gemma'],
			['/qwen', 'handleCloudflare', 'qwen'],
			['/gemini', 'handleVertex', 'gemini'],
			['/zai', 'handleZai', 'zai'],
			['/glm', 'handleZai', 'glm'],
			['/glmflash', 'handleZai', 'glmflash'],
			['/free', 'handleOpenRouter', 'free'],
			['/opencode', 'handleOpencode', 'opencode'],
			['/spark', 'handleOpencode', 'spark'],
			['/lua', 'handleLuaVision', 'lua'],
		];

		test.each(table)('admin with %s dispatches to %s', async (model, handler, prefix) => {
			mocks.getCurrentModel.mockResolvedValue(model);
			const ctx = makeCtx({ userId: 1, userKey: 'user:1', contextMessage: 'olá' });
			await TelegramService.replyTextContent(ctx);
			expect(mocks[handler]).toHaveBeenCalledTimes(1);
			expect(mocks[handler]).toHaveBeenCalledWith(ctx, `${prefix}: olá`);
		});

		test('uses an empty prompt when neither message nor caption exist', async () => {
			mocks.getCurrentModel.mockResolvedValue('/gpt');
			const ctx = makeCtx({ userId: 1, userKey: 'user:1' });
			await TelegramService.replyTextContent(ctx);
			expect(mocks.handleGithubCopilot).toHaveBeenCalledWith(ctx, 'gpt: ');
		});

		test('non-admin with a non-whitelisted model is routed to /free', async () => {
			mocks.getCurrentModel.mockResolvedValue('/gpt');
			const ctx = makeCtx({ userId: 99, userKey: 'user:99', contextMessage: 'oi' });
			await TelegramService.replyTextContent(ctx);
			expect(mocks.handleGithubCopilot).not.toHaveBeenCalled();
			expect(mocks.handleOpenRouter).toHaveBeenCalledWith(ctx, 'free: oi');
		});

		test('missing user id is treated as non-admin', async () => {
			mocks.getCurrentModel.mockResolvedValue('/gpt');
			const ctx = makeCtx({ contextMessage: 'oi' });
			await TelegramService.replyTextContent(ctx);
			expect(mocks.handleOpenRouter).toHaveBeenCalledWith(ctx, 'free: oi');
		});

		test('a stored model with no handler gets the unavailable-model reply', async () => {
			mocks.getCurrentModel.mockResolvedValue('/removed');
			const ctx = makeCtx({ userId: 1, userKey: 'user:1', contextMessage: 'oi' });
			await TelegramService.replyTextContent(ctx);
			expect(ctx.reply).toHaveBeenCalledWith(
				`O modelo selecionado (/removed) não está mais disponível. Escolha outro enviando um destes comandos: ${modelCommands.join(', ')}`,
				{ reply_to_message_id: 7 },
			);
		});
	});

	describe('call*Model delegates', () => {
		const delegates: Array<[keyof typeof TelegramService, keyof typeof mocks]> = [
			['callPerplexityModel', 'handlePerplexity'],
			['callOpenAIModel', 'handleOpenAI'],
			['callCloudflareModel', 'handleCloudflare'],
			['callOpenRouterModel', 'handleOpenRouter'],
			['callOpencodeModel', 'handleOpencode'],
			['callGithubCopilotModel', 'handleGithubCopilot'],
			['callOpenWebUIModel', 'handleOpenWebUI'],
			['callGeminiModel', 'handleGemini'],
			['callVertexModel', 'handleVertex'],
			['callZaiModel', 'handleZai'],
			['callLuaVisionModel', 'handleLuaVision'],
		];

		test.each(delegates)('%s forwards ctx and command message to %s', async (method, handler) => {
			mocks[handler].mockResolvedValue(undefined);
			const ctx = makeCtx({ userId: 1 });
			await (TelegramService[method] as (c: Context, m?: string) => Promise<void>)(ctx, 'cmd');
			expect(mocks[handler]).toHaveBeenCalledWith(ctx, 'cmd');
		});
	});

	describe('callFala', () => {
		test('resolves the service of the current model and hands it to handleFala', async () => {
			const service = { name: 'svc' };
			mocks.getCurrentModel.mockResolvedValue('/gpt');
			mocks.getServiceForCommand.mockReturnValue({ service });
			const ctx = makeCtx({ userId: 5 });
			await TelegramService.callFala(ctx, 'falar');
			expect(mocks.getCurrentModel).toHaveBeenCalledWith('user:5');
			expect(mocks.getServiceForCommand).toHaveBeenCalledWith('/gpt');
			expect(mocks.handleFala).toHaveBeenCalledWith(ctx, service, 'falar');
		});
	});

	describe('file helpers', () => {
		test('downloadTelegramFile delegates to FileUtils', async () => {
			const data = new Uint8Array([1, 2]);
			mocks.downloadTelegramFile.mockResolvedValue(data);
			expect(await downloadTelegramFile('https://f/x')).toBe(data);
			expect(mocks.downloadTelegramFile).toHaveBeenCalledWith('https://f/x');
		});

		test('transcribeAudio delegates to FileUtils', async () => {
			mocks.transcribeAudio.mockResolvedValue('texto');
			const ctx = makeCtx({});
			const voice = { file_id: 'v' } as Voice;
			expect(await transcribeAudio(1, 'user:1', ctx, voice)).toBe('texto');
			expect(mocks.transcribeAudio).toHaveBeenCalledWith(1, 'user:1', ctx, voice);
		});

		test('textToSpeech replies with the generated voice quoting the message', async () => {
			const audio = new Uint8Array([9]);
			mocks.textToSpeech.mockResolvedValue(audio);
			const ctx = makeCtx({});
			await textToSpeech(ctx, 'oi');
			expect(mocks.textToSpeech).toHaveBeenCalledWith('oi');
			expect(ctx.replyWithVoice).toHaveBeenCalledWith(audio, { reply_to_message_id: 7 });
		});
	});

	describe('getUsage function', () => {
		test('sends the Copilot headers and returns parsed JSON', async () => {
			const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"a":1}'));
			expect(await getUsage()).toEqual({ a: 1 });
			const [url, init] = fetchSpy.mock.calls[0];
			expect(url).toBe('https://api.github.com/copilot_internal/user');
			expect((init as RequestInit).headers).toMatchObject({ Authorization: 'token gh', Accept: 'application/json' });
		});

		test('returns the raw text when the body is not JSON', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('plain'));
			expect(await getUsage()).toBe('plain');
		});

		test('throws with the parsed JSON error body', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"message":"bad"}', { status: 401 }));
			await expect(getUsage()).rejects.toThrow('Copilot API error 401: {"message":"bad"}');
		});

		test('throws with the raw text error body when not JSON', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('down', { status: 503 }));
			await expect(getUsage()).rejects.toThrow('Copilot API error 503: "down"');
		});
	});
});
