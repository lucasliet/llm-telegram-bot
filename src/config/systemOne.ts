import process from 'node:process';
import type { ModelCommand } from '@/config/models.ts';

/**
 * Workers AI model ids of the System One decision (Clef) and extraction (Clairic) models.
 */
export const SYSTEM_ONE_MODELS = {
	clef: '@cf/cloudflare/clef',
	clefFlash: '@cf/cloudflare/clef-flash',
	clefOmni: '@cf/cloudflare/clef-omni',
	clairic: '@cf/cloudflare/clairic',
	clairicFlash: '@cf/cloudflare/clairic-flash',
} as const;

/**
 * Model ids accepted by the Clef client.
 */
export type ClefModelId = typeof SYSTEM_ONE_MODELS.clef | typeof SYSTEM_ONE_MODELS.clefFlash | typeof SYSTEM_ONE_MODELS.clefOmni;

/**
 * Model ids accepted by the Clairic client.
 */
export type ClairicModelId = typeof SYSTEM_ONE_MODELS.clairic | typeof SYSTEM_ONE_MODELS.clairicFlash;

/**
 * The `model` selector the Clef request body must carry for each model id.
 */
export const CLEF_SELECTOR: Record<ClefModelId, 'clef' | 'clef-flash' | 'clef-omni'> = {
	'@cf/cloudflare/clef': 'clef',
	'@cf/cloudflare/clef-flash': 'clef-flash',
	'@cf/cloudflare/clef-omni': 'clef-omni',
};

/**
 * The `model` selector the Clairic request body must carry for each model id.
 */
export const CLAIRIC_SELECTOR: Record<ClairicModelId, 'clairic' | 'clairic-flash'> = {
	'@cf/cloudflare/clairic': 'clairic',
	'@cf/cloudflare/clairic-flash': 'clairic-flash',
};

/**
 * Context window, in tokens, of each Clef model.
 */
export const CLEF_CONTEXT_TOKENS: Record<ClefModelId, number> = {
	'@cf/cloudflare/clef': 65_536,
	'@cf/cloudflare/clef-flash': 24_576,
	'@cf/cloudflare/clef-omni': 64_000,
};

/**
 * Largest prompt (state plus field schema) Clairic accepts, in tokens.
 */
export const CLAIRIC_MAX_INPUT_TOKENS = 65_273;

/**
 * Features that can be switched off individually through `SYSTEM_ONE_DISABLED_FEATURES`.
 */
export type SystemOneFeature =
	| 'routing'
	| 'toolGating'
	| 'toolPrefetch'
	| 'toolResults'
	| 'topicReset'
	| 'userFacts'
	| 'complexity'
	| 'guardrail'
	| 'voiceTriage'
	| 'attachments'
	| 'reminders';

/**
 * Every System One feature name.
 */
export const SYSTEM_ONE_FEATURES: readonly SystemOneFeature[] = [
	'routing',
	'toolGating',
	'toolPrefetch',
	'toolResults',
	'topicReset',
	'userFacts',
	'complexity',
	'guardrail',
	'voiceTriage',
	'attachments',
	'reminders',
];

const DISABLED_ENABLED_VALUES = new Set(['false', '0', 'off']);
const DEFAULT_REMINDER_TIMEZONE = 'America/Sao_Paulo';

/**
 * Whether System One is enabled. It is on unless `SYSTEM_ONE_ENABLED` is `false`, `0` or `off` (case-insensitive).
 *
 * @returns True when System One may run.
 */
export function isSystemOneEnabled(): boolean {
	const raw = process.env.SYSTEM_ONE_ENABLED;
	if (raw === undefined) return true;
	return !DISABLED_ENABLED_VALUES.has(raw.trim().toLowerCase());
}

/**
 * Parses `SYSTEM_ONE_DISABLED_FEATURES` (comma separated, trimmed, case-insensitive). Unknown names are ignored.
 *
 * @returns The set of disabled features.
 */
export function getDisabledSystemOneFeatures(): Set<SystemOneFeature> {
	const disabled = new Set<SystemOneFeature>();
	const raw = process.env.SYSTEM_ONE_DISABLED_FEATURES;
	if (!raw) return disabled;
	for (const entry of raw.split(',')) {
		const name = entry.trim().toLowerCase();
		const feature = SYSTEM_ONE_FEATURES.find((candidate) => candidate.toLowerCase() === name);
		if (feature) disabled.add(feature);
	}
	return disabled;
}

/**
 * Whether a feature is enabled by configuration. It does not check the binding; the client does.
 *
 * @param feature - Feature to check.
 * @returns True when System One and the feature are both enabled.
 */
export function isSystemOneFeatureEnabled(feature: SystemOneFeature): boolean {
	return isSystemOneEnabled() && !getDisabledSystemOneFeatures().has(feature);
}

/**
 * Time zone used to interpret and show reminder dates: `REMINDER_TIMEZONE`, or `America/Sao_Paulo` when unset or not a valid IANA zone.
 *
 * @returns An IANA time zone name.
 */
export function getReminderTimezone(): string {
	const raw = process.env.REMINDER_TIMEZONE?.trim();
	if (!raw) return DEFAULT_REMINDER_TIMEZONE;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: raw });
		return raw;
	} catch {
		return DEFAULT_REMINDER_TIMEZONE;
	}
}

/**
 * Decision thresholds. Every value sits outside the 0.4-0.6 band where `noul` answers are uncertain, so uncertainty falls back to today's behaviour.
 */
export const SYSTEM_ONE_THRESHOLDS = {
	intentMinConfidence: 0.6,
	intentMinProbability: 0.55,
	sideEffectIntentMinProbability: 0.7,
	toolsSkipBelow: 0.25,
	toolPrefetchMinNeed: 0.8,
	toolHintMinConfidence: 0.7,
	topicResetMin: 0.85,
	complexityHighMin: 0.6,
	freeBlockJailbreak: 0.92,
	freeBlockAbuseSevere: 0.8,
	freeCautionJailbreak: 0.6,
	silentVoiceMax: 0.1,
	toolRelevanceIrrelevantBelow: 0.15,
	toolInjectionMin: 0.8,
	clairicMaxPNull: 0.5,
	clairicMinConfidence: 0.6,
	clairicListItemMinConfidence: 0.5,
	reminderMinConfidence: 0.7,
} as const;

/**
 * Per-call timeouts, in milliseconds.
 */
export const SYSTEM_ONE_TIMEOUTS_MS = { clef: 2500, clefOmni: 4000, clairic: 8000, clairicFlash: 4000 } as const;

/**
 * Size, count and length limits used by the System One features.
 */
export const SYSTEM_ONE_LIMITS = {
	triageMessageChars: 4000,
	triageQuoteChars: 500,
	triageHistoryEntries: 4,
	triageHistoryEntryChars: 600,
	voiceMaxSeconds: 300,
	voiceMaxBytes: 8 * 1024 * 1024,
	attachmentMaxBytes: 4 * 1024 * 1024,
	pdfMaxBytes: 20 * 1024 * 1024,
	pdfMarkdownChars: 30_000,
	toolResultMinChars: 500,
	toolResultSnippetChars: 12_000,
	toolResultClefFlashMaxChars: 60_000,
	snippetChunkChars: 100_000,
	snippetMaxChunks: 4,
	snippetMaxTotalChars: 12_000,
	factsHistoryEntries: 16,
	factsMaxStateChars: 24_000,
	factsRefreshEveryUserTurns: 8,
	remindersPerUser: 20,
	remindersTotal: 1000,
	reminderMaxAttempts: 3,
	reminderMinLeadMs: 30_000,
	reminderMaxHorizonDays: 366,
} as const;

/**
 * Model commands whose service attaches ToolService schemas today. Verified against the service constructors:
 * GithubCopilot, CloudFlare, Vertex, Zai and Opencode services keep the default `supportTools = true`, while Openrouter (`/free`) passes false
 * and Lua is not an OpenAiService. Perplexity and OpenWebUI are prefix-only commands.
 */
export const TOOL_CAPABLE_MODEL_COMMANDS: readonly ModelCommand[] = ['/gpt', '/gemma', '/qwen', '/gemini', '/zai', '/glm', '/glmflash', '/opencode', '/spark'];

/**
 * Mirrors every `bot.hears` prefix registered in app.ts plus the reminder prefix; used to skip triage for explicit shortcuts.
 */
export const EXPLICIT_PREFIX_PATTERN =
	/^(gemma|qwen|cloudflareImage|fala|perplexity|reasonSearch|search|gptImage|gpt|gpt5|claude|gemini|pgpt|pgrok|po3|pclaude|free|opencode|spark|zai|glm|glmflash|lua|lembrete|lembrar):/i;

/**
 * Whether the text starts with an explicit model/tool prefix such as `gpt:` or `lembrete:`.
 *
 * @param text - Message text.
 * @returns True when an explicit prefix is present.
 */
export function hasExplicitPrefix(text: string | undefined): boolean {
	return text !== undefined && EXPLICIT_PREFIX_PATTERN.test(text);
}
