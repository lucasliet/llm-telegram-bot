import process from 'node:process';
import type { Context } from 'grammy';
import type { Document, PhotoSize, Voice } from 'grammy/types';
import type OpenAi from 'openai';
import { type ModelCommand, modelCommands, WHITELISTED_MODELS } from '@/config/models.ts';
import { hasExplicitPrefix, SYSTEM_ONE_LIMITS } from '@/config/systemOne.ts';
import {
	handleCloudflare,
	handleFala,
	handleGemini,
	handleGithubCopilot,
	handleLuaVision,
	handleOpenAI,
	handleOpencode,
	handleOpenRouter,
	handleOpenWebUI,
	handlePerplexity,
	handleVertex,
	handleZai,
} from '@/handlers/index.ts';
import { handleReminderRequest } from '@/handlers/ReminderHandler.ts';
import { addContentToChatHistory, getChatHistory, getCurrentModel, setCurrentModel } from '@/repository/ChatRepository.ts';
import { buildPdfPrompt, downloadAttachment } from '@/service/DocumentService.ts';
import { extractFromAttachment, formatAttachmentAnswer } from '@/service/systemone/AttachmentExtractor.ts';
import { triageMessage, triageVoice } from '@/service/systemone/MessageTriage.ts';
import { extractPayload } from '@/service/systemone/PayloadExtractor.ts';
import { isSystemOneAvailable } from '@/service/systemone/SystemOneClient.ts';
import { runWithSystemOneContext } from '@/service/systemone/SystemOneContext.ts';
import { evaluateFreeGuard, FREE_GUARD_BLOCK_REPLY, isSilentVoice, pickZaiTier, resolveRoute, SILENT_VOICE_REPLY } from '@/service/systemone/TriagePolicy.ts';
import type { TriageDecision } from '@/service/systemone/types.ts';
import { FileUtils } from '@/util/FileUtils.ts';
import { escapeMarkdownV1 } from '@/util/MarkdownUtils.ts';
import { getServiceForCommand } from '@/util/ServiceFactory.ts';
import { deriveWebhookSecret } from '@/util/WebhookSecret.ts';

const getToken = () => process.env.BOT_TOKEN as string;
const getAdminUserIds = () => (process.env.ADMIN_USER_IDS as string).split('|').map((id) => parseInt(id, 10));

/**
 * Builds the reply for a stored model preference that no longer exists, listing the commands that select a valid one
 * @param model - Model command stored for the user
 */
function buildUnavailableModelMessage(model: string): string {
	return `O modelo selecionado (${model}) não está mais disponível. Escolha outro enviando um destes comandos: ${modelCommands.join(', ')}`;
}

/**
 * Reads the user's chat history for triage, only when routing is available
 * @param userKey - User storage key
 * @returns Chat history, or an empty list when System One routing is unavailable or the read fails
 */
async function readHistoryForTriage(userKey: string): Promise<OpenAi.ChatCompletionMessageParam[]> {
	if (!isSystemOneAvailable('routing')) return [];
	try {
		return await getChatHistory(userKey);
	} catch {
		return [];
	}
}

const LEADING_COMMAND_PATTERN = /^\/\S*\s*/;

/**
 * Removes every explicit prefix (`gpt:`, `free:`, `lembrete:`...) and leading `/word` from a message of a user for whom those shortcuts do not run,
 * so the triage guard sees what the default model will actually receive. It strips until none remain, so nesting cannot hide text from the guard.
 * @param text - Message text or caption
 * @returns The text without shortcuts
 */
export function stripClosedShortcuts(text: string | undefined): string | undefined {
	if (text === undefined) return undefined;
	let current = text.trim();
	for (;;) {
		const match = hasExplicitPrefix(current) ? current.match(/^[^:]*:\s*/) : current.match(LEADING_COMMAND_PATTERN);
		if (!match || match[0].length === 0) return current;
		current = current.slice(match[0].length);
	}
}

/**
 * Runs the text triage, skipping the history read when routing is unavailable or the text has an explicit prefix
 * @param text - Message text or caption
 * @param quote - Text of the replied-to message
 * @param attachments - Which attachment kinds the message carries
 * @param isAdmin - Whether the user is an admin
 * @param currentModel - Model command resolved for the user
 * @param userKey - User storage key
 * @returns The triage decision, or null when triage did not run or failed
 */
async function triageText(
	text: string | undefined,
	quote: string | undefined,
	attachments: { photo: boolean; pdf: boolean },
	isAdmin: boolean,
	currentModel: ModelCommand,
	userKey: string,
): Promise<TriageDecision | null> {
	if (!isSystemOneAvailable('routing') || hasExplicitPrefix(text)) return null;
	const history = await readHistoryForTriage(userKey);
	return triageMessage({ text: text ?? '', quote, history, attachments, isAdmin, currentModel, now: new Date() });
}

/**
 * Downloads a voice message and runs the voice triage on it
 * @param ctx - Telegram context
 * @param voice - Voice note
 * @returns The voice decision, or null when the download fails, the audio is too long or large, or triage fails
 */
async function triageVoiceMessage(ctx: Context, voice: Voice): Promise<TriageDecision | null> {
	if (voice.duration > SYSTEM_ONE_LIMITS.voiceMaxSeconds || (voice.file_size ?? 0) > SYSTEM_ONE_LIMITS.voiceMaxBytes) return null;
	const audio = await downloadVoiceBytes(ctx, voice);
	if (!audio) return null;
	const userId = ctx.from?.id;
	const userKey = `user:${userId}`;
	const currentModel = await getCurrentModel(userKey);
	const isAdmin = userId != null && getAdminUserIds().includes(userId);
	const resolvedModel: ModelCommand = isAdmin || WHITELISTED_MODELS.includes(currentModel) ? currentModel : '/free';
	return triageVoice({
		audio,
		mimeType: voice.mime_type ?? 'audio/ogg',
		durationSeconds: voice.duration,
		fileSize: voice.file_size,
		caption: ctx.message?.caption,
		quote: ctx.message?.reply_to_message?.text,
		history: await readHistoryForTriage(userKey),
		isAdmin,
		currentModel: resolvedModel,
		now: new Date(),
	});
}

/**
 * Downloads the bytes of a Telegram voice message
 * @param ctx - Telegram context
 * @param voice - Voice note
 * @returns The audio bytes, or null when the download fails
 */
async function downloadVoiceBytes(ctx: Context, voice: Voice): Promise<Uint8Array | null> {
	try {
		const [url] = await Promise.all(FileUtils.getTelegramFilesUrl(ctx, [voice]));
		return await FileUtils.downloadTelegramFile(url);
	} catch {
		return null;
	}
}

/**
 * Tries to answer a question about the first photo or PDF with Clairic and replies with the Markdown-safe extraction
 * @param ctx - Telegram context
 * @param userKey - User storage key
 * @param question - The user's question
 * @param photos - Photos or image documents of the message
 * @param documents - PDF documents of the message
 * @returns True when an answer was sent; false so the caller falls back to the chat route
 */
async function replyWithAttachmentExtraction(
	ctx: Context,
	userKey: string,
	question: string,
	photos: PhotoSize[] | Document[] | undefined,
	documents: Document[] | undefined,
): Promise<boolean> {
	const photo = photos?.[0];
	const file = photo ?? documents?.[0];
	if (!file) return false;
	const bytes = await downloadAttachment(ctx, file);
	if (!bytes) return false;
	const mimeType = photo && 'mime_type' in photo && photo.mime_type ? photo.mime_type : 'image/jpeg';
	const answer = await extractFromAttachment({ question, ...(photo ? { images: [{ bytes, mimeType }] } : { pdfs: [{ bytes }] }) });
	if (!answer) return false;
	const text = formatAttachmentAnswer(answer);
	await ctx.replyInChunks(text);
	try {
		await addContentToChatHistory(await getChatHistory(userKey), question, text, userKey);
	} catch (err) {
		console.error('Failed to persist attachment extraction history', err);
	}
	return true;
}

/**
 * Service for handling Telegram bot interactions
 */
export default {
	/**
	 * Sets the webhook URL for the Telegram bot, with a `secret_token` derived from the bot token
	 * that Telegram echoes on every delivery so forged updates can be rejected
	 * @returns Response from Telegram API
	 */
	async setWebhook(): Promise<Response> {
		console.log('Setting webhook...');
		const serverUrl = process.env.SERVER_URL || 'https://llm-telegram-bot.lucasliet.workers.dev/webhook';
		return fetch(`https://api.telegram.org/bot${getToken()}/setWebhook`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				url: serverUrl,
				secret_token: await deriveWebhookSecret(getToken()),
			}),
		});
	},

	/**
	 * Calls a model function if the user is an admin, otherwise defaults to text content
	 * @param ctx - Telegram context
	 * @param modelCallFunction - Function to call for the specific model
	 * @returns Promise resolved once the reply was sent
	 */
	callAdminModel(ctx: Context, modelCallFunction: (ctx: Context) => Promise<void>): Promise<void> {
		const userId = ctx.from?.id;
		if (userId && getAdminUserIds().includes(userId)) {
			return this.callModel(ctx, modelCallFunction);
		}
		return this.callModel(ctx, this.replyTextContent);
	},

	/**
	 * Generic model call handler with typing indicator, logging and a user-facing error reply.
	 * The returned promise must be awaited: Workers cancel pending work once the update handler resolves.
	 * @param ctx - Telegram context
	 * @param modelCallFunction - Function to call for the specific model
	 * @returns Promise resolved once the reply (or the error message) was sent
	 */
	async callModel(ctx: Context, modelCallFunction: (ctx: Context) => Promise<void>): Promise<void> {
		console.info(`user: ${ctx.msg?.from?.id}, message: ${ctx.message?.text}`);

		const startTime = Date.now();
		const typingId = ctx.startTypingIndicator();

		try {
			await modelCallFunction(ctx);
			console.log(`Request processed in ${Date.now() - startTime}ms`);
		} catch (err) {
			console.error(err);
			await ctx.reply(`Eita, algo deu errado: ${(err as Error).message}`, {
				reply_to_message_id: ctx.msg?.message_id,
			});
		} finally {
			ctx.chatAction = undefined;
			clearInterval(typingId);
		}
	},

	/**
	 * Retrieves and sends GitHub Copilot usage information to the user if the user is an admin.
	 * @param ctx - The Telegram context.
	 * @returns A promise that resolves when the usage information has been sent.
	 */
	async getUsage(ctx: Context): Promise<any> {
		const { userId } = await ctx.extractContextKeys();
		if (!userId || !getAdminUserIds().includes(userId)) return;

		const data = await getUsage();

		const quotas = (data as any).quota_snapshots ?? {};
		const chat = quotas.chat as Quota | undefined;
		const completions = quotas.completions as Quota | undefined;
		const premium = quotas.premium_interactions as Quota | undefined;

		const formatted = `🤖
GitHub Copilot - Status de Uso

📋
Informações Gerais:
• *Plano*: ${escapeMarkdownV1((data as any).copilot_plan ?? 'n/a')}
• *Tipo de acesso*: ${escapeMarkdownV1((data as any).access_type_sku ?? 'n/a')}
• *Chat habilitado*: ${(data as any).chat_enabled ? 'Sim' : 'Não'}
• *Data de atribuição*: ${formatDate((data as any).assigned_date)}
• *Próxima renovação de cota*: ${formatDate((data as any).quota_reset_date)}

📊
Cotas de Uso:

🗨️
Chat:
• *Status*: ${formatQuota(chat)}
• *Overage permitido*: ${chat?.overage_permitted ? 'Sim' : 'Não'}
• *Contador de overage*: ${chat?.overage_count ?? 0}

💡
Completions (Autocompletar):
• *Status*: ${formatQuota(completions)}
• *Overage permitido*: ${completions?.overage_permitted ? 'Sim' : 'Não'}
• *Contador de overage*: ${completions?.overage_count ?? 0}

⭐
Interações Premium:
• *Status*: ${formatQuota(premium)}
• *Overage permitido*: ${premium?.overage_permitted ? 'Sim' : 'Não'}
• *Contador de overage*: ${premium?.overage_count ?? 0}`;

		await ctx.reply(formatted, { parse_mode: 'Markdown' });
	},

	/**
	 * Returns admin IDs if the requesting user is an admin
	 * @param ctx - Telegram context
	 * @returns Array of admin user IDs
	 */
	async getAdminIds(ctx: Context): Promise<number[]> {
		const { userId } = await ctx.extractContextKeys();
		if (userId && getAdminUserIds().includes(userId)) return getAdminUserIds();
		return [];
	},

	/**
	 * Gets the current model for the user
	 * @param ctx - Telegram context
	 * @returns Current model command
	 */
	async getCurrentModel(ctx: Context): Promise<ModelCommand> {
		const { userKey } = await ctx.extractContextKeys();
		return getCurrentModel(userKey);
	},

	/**
	 * Sets the current model for the user
	 * @param ctx - Telegram context
	 */
	async setCurrentModel(ctx: Context): Promise<void> {
		console.info(`user: ${ctx.msg?.from?.id}, message: ${ctx.message?.text}`);
		const { userId, userKey, contextMessage: message } = await ctx.extractContextKeys();

		const command = (message || ctx.callbackQuery?.data) as ModelCommand;

		const isValidCommand = modelCommands.includes(command);
		const isAuthorizedUser = (userId && getAdminUserIds().includes(userId)) || WHITELISTED_MODELS.includes(command);

		if (!isValidCommand || !isAuthorizedUser) return;

		await setCurrentModel(userKey, command);
		await ctx.reply(`Novo modelo de inteligência escolhido: ${command}`);
	},

	/**
	 * Replies with text content for the default message path. Runs System One triage (voice or text), the free-user guard and the route switch
	 * (image, search, audio, reminder, attachment extraction), then falls back to the handler of the user's selected model.
	 * @param ctx - Telegram context
	 */
	async replyTextContent(ctx: Context): Promise<void> {
		const voice = ctx.message?.voice;
		const voiceDecision = voice && isSystemOneAvailable('voiceTriage') ? await triageVoiceMessage(ctx, voice) : null;
		if (isSilentVoice(voiceDecision)) {
			await ctx.reply(SILENT_VOICE_REPLY, { reply_to_message_id: ctx.message?.message_id });
			return;
		}

		const { userId, userKey, contextMessage: message, caption, photos, documents, quote } = await ctx.extractContextKeys();
		const currentModel = await getCurrentModel(userKey);
		const isAdmin = userId != null && getAdminUserIds().includes(userId);
		const isAllowed = isAdmin || WHITELISTED_MODELS.includes(currentModel);
		const resolvedModel: ModelCommand = isAllowed ? currentModel : '/free';
		let promptText = message ?? caption;

		const triageSource = isAdmin ? promptText : stripClosedShortcuts(promptText);
		const decision = voiceDecision ?? (await triageText(triageSource, quote, { photo: !!photos, pdf: !!documents }, isAdmin, resolvedModel, userKey));

		const guard = resolvedModel === '/free' ? evaluateFreeGuard(decision) : 'allow';
		if (guard === 'block') {
			await ctx.reply(FREE_GUARD_BLOCK_REPLY, { reply_to_message_id: ctx.message?.message_id });
			return;
		}

		const { route } = resolveRoute(decision, { isAdmin, hasAttachment: !!photos || !!documents, perplexityConfigured: !!process.env.PERPLEXITY_API_KEY });
		const rawText = promptText ?? '';

		switch (route) {
			case 'generate_image':
				return handleCloudflare(ctx, `cloudflareImage: ${(await extractPayload('generate_image', rawText)) ?? rawText}`);
			case 'web_search':
				return handlePerplexity(ctx, `search: ${(await extractPayload('web_search', rawText)) ?? rawText}`);
			case 'reply_audio':
				return handleFala(ctx, getServiceForCommand(currentModel).service, `fala: ${(await extractPayload('reply_audio', rawText)) ?? rawText}`);
			case 'set_reminder':
				if (await handleReminderRequest(ctx, rawText)) return;
				break;
			case 'extract_from_attachment':
				if (await replyWithAttachmentExtraction(ctx, userKey, rawText, photos, documents)) return;
				break;
			default:
				break;
		}

		if (documents && !photos) {
			const pdfPrompt = await buildPdfPrompt(ctx, documents[0], caption);
			if (pdfPrompt) promptText = pdfPrompt;
		}

		const zaiCommand = currentModel === '/zai' && isSystemOneAvailable('complexity') ? pickZaiTier(decision, !!photos) : 'zai';
		const modelHandlers: Record<ModelCommand, () => Promise<void>> = {
			'/gpt': () => handleGithubCopilot(ctx, `gpt: ${promptText ?? ''}`),
			'/gemma': () => handleCloudflare(ctx, `gemma: ${promptText ?? ''}`),
			'/qwen': () => handleCloudflare(ctx, `qwen: ${promptText ?? ''}`),
			'/gemini': () => handleVertex(ctx, `gemini: ${promptText ?? ''}`),
			'/zai': () => handleZai(ctx, `${zaiCommand}: ${promptText ?? ''}`),
			'/glm': () => handleZai(ctx, `glm: ${promptText ?? ''}`),
			'/glmflash': () => handleZai(ctx, `glmflash: ${promptText ?? ''}`),
			'/free': () => handleOpenRouter(ctx, `free: ${promptText ?? ''}`),
			'/opencode': () => handleOpencode(ctx, `opencode: ${promptText ?? ''}`),
			'/spark': () => handleOpencode(ctx, `spark: ${promptText ?? ''}`),
			'/lua': () => handleLuaVision(ctx, `lua: ${promptText ?? ''}`),
		};

		const handler = modelHandlers[resolvedModel];

		if (handler) {
			await runWithSystemOneContext({ userKey, decision, guard: guard === 'caution' ? 'caution' : 'allow' }, () => handler());
		} else {
			await ctx.reply(buildUnavailableModelMessage(currentModel), {
				reply_to_message_id: ctx.message?.message_id,
			});
		}
	},

	callPerplexityModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handlePerplexity(ctx, commandMessage);
	},
	callOpenAIModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleOpenAI(ctx, commandMessage);
	},
	callCloudflareModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleCloudflare(ctx, commandMessage);
	},
	callOpenRouterModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleOpenRouter(ctx, commandMessage);
	},
	callOpencodeModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleOpencode(ctx, commandMessage);
	},
	callGithubCopilotModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleGithubCopilot(ctx, commandMessage);
	},
	callOpenWebUIModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleOpenWebUI(ctx, commandMessage);
	},
	callGeminiModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleGemini(ctx, commandMessage);
	},
	callVertexModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleVertex(ctx, commandMessage);
	},
	async callFala(ctx: Context, commandMessage?: string): Promise<void> {
		const userKey = `user:${ctx.from?.id}`;
		const currentModel = await getCurrentModel(userKey);
		const { service } = getServiceForCommand(currentModel);
		return handleFala(ctx, service, commandMessage);
	},
	callZaiModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleZai(ctx, commandMessage);
	},
	callLuaVisionModel(ctx: Context, commandMessage?: string): Promise<void> {
		return handleLuaVision(ctx, commandMessage);
	},
};

export const downloadTelegramFile = (url: string): Promise<Uint8Array> => FileUtils.downloadTelegramFile(url);
export const transcribeAudio = (userId: number, userKey: string, ctx: Context, audio: Voice): Promise<string> => {
	return FileUtils.transcribeAudio(userId, userKey, ctx, audio);
};

export async function textToSpeech(ctx: Context, text: string): Promise<void> {
	const audioFile = await FileUtils.textToSpeech(text);

	await ctx.replyWithVoice(audioFile, {
		reply_to_message_id: ctx.message?.message_id,
	});
}

/**
 * Retrieves Copilot usage information if the requesting user is an admin.
 * @param ctx - Telegram context.
 * @returns A promise that resolves to the Copilot usage data or an empty object if not authorized.
 */
export async function getUsage() {
	const url = 'https://api.github.com/copilot_internal/user';
	const headers: Record<string, string> = {
		Accept: 'application/json',
		Authorization: `token ${process.env.COPILOT_GITHUB_TOKEN}`,
		'Editor-Version': 'vscode/1.98.1',
		'Editor-Plugin-Version': 'copilot-chat/0.26.7',
		'User-Agent': 'GitHubCopilotChat/0.26.7',
		'X-Github-Api-Version': '2025-04-01',
	};

	const res = await fetch(url, { headers });
	const text = await res.text();
	if (!res.ok) {
		let body: any;
		try {
			body = JSON.parse(text);
		} catch {
			body = text;
		}
		throw new Error(`Copilot API error ${res.status}: ${JSON.stringify(body)}`);
	}

	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/**
 * Formats a date value into a localized string (pt-BR).
 * @param value - The date value to format. Can be a string, number, Date object, or undefined/null.
 * @returns The formatted date string, or 'n/a' if the value is null/undefined, or the original string if parsing fails.
 */
function formatDate(value: string | number | Date | undefined | null): string {
	if (!value) return 'n/a';
	try {
		const d = new Date(value as any);
		if (Number.isNaN(d.getTime())) return String(value);
		return d.toLocaleString('pt-BR', {
			day: '2-digit',
			month: '2-digit',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
		});
	} catch {
		return String(value);
	}
}

type Quota = {
	unlimited?: boolean;
	entitlement?: number;
	remaining?: number;
	percent_remaining?: number;
	overage_permitted?: boolean;
	overage_count?: number;
};

/**
 * Formats a Quota object into a human-readable string.
 * @param q - The Quota object to format.
 * @returns A string representing the quota status, e.g., 'Ilimitado', 'Usadas X de Y (Z% restante)', or 'n/a'.
 */
function formatQuota(q: Quota | undefined): string {
	if (!q) return 'n/a';
	if (q.unlimited) return 'Ilimitado';
	const entitlement = q.entitlement ?? 0;
	const remaining = q.remaining ?? 0;
	if (entitlement > 0) {
		const used = Math.max(0, entitlement - remaining);
		const percent = Math.max(0, Math.min(100, (remaining / entitlement) * 100));
		return `Usadas ${used} de ${entitlement} (${percent.toFixed(0)}% restante)`;
	}
	if (typeof q.percent_remaining === 'number') {
		return `${q.percent_remaining.toFixed(2)}% restante`;
	}
	return 'n/a';
}
