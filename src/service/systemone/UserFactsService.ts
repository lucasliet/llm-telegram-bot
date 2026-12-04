import type OpenAI from 'openai';
import { isSystemOneFeatureEnabled, SYSTEM_ONE_LIMITS, SYSTEM_ONE_MODELS, SYSTEM_ONE_THRESHOLDS } from '@/config/systemOne.ts';
import { getUserFacts, saveUserFacts, type UserFacts } from '@/repository/UserFactsRepository.ts';
import { acceptEnum, acceptList, acceptText, trimForState } from '@/service/systemone/SystemOneAnswers.ts';
import { isSystemOneAvailable, runClairic } from '@/service/systemone/SystemOneClient.ts';
import type { ClairicField } from '@/service/systemone/types.ts';

const MAX_ENTRY_CHARS = 1500;
const MAX_LIST_ITEMS = 8;
const MAX_PROMPT_CHARS = 1200;
const FACT_LANGUAGES = ['pt', 'en', 'es', 'fr', 'de', 'it', 'other'] as const;

/**
 * Clairic fields used to extract user facts.
 */
export const USER_FACTS_FIELDS: Record<string, ClairicField> = {
	name: {
		type: 'text',
		nullable: true,
		maxLength: 60,
		instructions: 'Name or nickname the User says they have or want to be called (only from User lines)',
	},
	language: { type: 'enum', nullable: true, enum: [...FACT_LANGUAGES], instructions: 'Language the User writes in' },
	preferences: {
		type: 'list',
		items: 'text',
		max_items: MAX_LIST_ITEMS,
		instructions: 'Lasting preferences or constraints the User stated (answer format, tone, tastes, tools, restrictions), only from User lines',
	},
	current_topic: { type: 'text', nullable: true, maxLength: 120, instructions: 'Main subject of the most recent messages' },
	decisions: {
		type: 'list',
		items: 'text',
		max_items: MAX_LIST_ITEMS,
		instructions: 'Decisions, conclusions or agreed next steps reached in the conversation',
	},
};

/**
 * Flatten the content of a chat message to plain text.
 *
 * @param content - Message content (string, array of parts or absent).
 * @returns The text parts joined by newlines.
 */
function contentToText(content: unknown): string {
	if (typeof content === 'string') return content;
	if (!Array.isArray(content)) return '';
	return content
		.map((part) => (part && typeof part === 'object' && (part as { type?: string }).type === 'text' ? String((part as { text?: unknown }).text ?? '') : ''))
		.filter(Boolean)
		.join('\n');
}

/**
 * Build the Clairic state from the tail of the history, dropping the oldest entries first when the state cap is exceeded.
 *
 * @param history - Chat history.
 * @param now - Reference date.
 * @returns The state text, or null when no user or assistant text exists.
 */
function buildState(history: OpenAI.ChatCompletionMessageParam[], now: Date): string | null {
	const lines: string[] = [];
	for (const message of history) {
		if (message.role !== 'user' && message.role !== 'assistant') continue;
		const text = contentToText(message.content).trim();
		if (!text) continue;
		lines.push(`${message.role === 'user' ? 'User' : 'Assistant'}: ${trimForState(text, MAX_ENTRY_CHARS)}`);
	}
	const recent = lines.slice(-SYSTEM_ONE_LIMITS.factsHistoryEntries);
	if (!recent.length) return null;
	const header = `Today: ${now.toISOString().slice(0, 10)}`;
	let start = 0;
	let total = header.length + recent.reduce((sum, line) => sum + line.length + 1, 0);
	while (total > SYSTEM_ONE_LIMITS.factsMaxStateChars && start < recent.length - 1) total -= recent[start++].length + 1;
	return [header, ...recent.slice(start)].join('\n');
}

/**
 * Extract user facts from the recent conversation with Clairic (feature `userFacts`).
 *
 * @param history - Chat history.
 * @param now - Reference date.
 * @returns The accepted partial facts, or null when unavailable, failed or nothing was accepted.
 */
export async function extractUserFacts(history: OpenAI.ChatCompletionMessageParam[], now: Date): Promise<Partial<UserFacts> | null> {
	try {
		const state = buildState(history, now);
		if (!state) return null;
		const response = await runClairic('userFacts', SYSTEM_ONE_MODELS.clairic, { state, fields: USER_FACTS_FIELDS });
		if (!response) return null;
		const answers = response.answers;
		const textOptions = { maxPNull: SYSTEM_ONE_THRESHOLDS.clairicMaxPNull, minConfidence: SYSTEM_ONE_THRESHOLDS.clairicMinConfidence };
		const facts: Partial<UserFacts> = {};
		const name = acceptText(answers.name, textOptions);
		if (name) facts.name = name;
		const language = acceptEnum(answers.language, FACT_LANGUAGES, SYSTEM_ONE_THRESHOLDS.clairicMinConfidence);
		if (language) facts.language = language;
		const preferences = acceptList(answers.preferences, SYSTEM_ONE_THRESHOLDS.clairicListItemMinConfidence);
		if (preferences.length) facts.preferences = preferences;
		const currentTopic = acceptText(answers.current_topic, textOptions);
		if (currentTopic) facts.currentTopic = currentTopic;
		const decisions = acceptList(answers.decisions, SYSTEM_ONE_THRESHOLDS.clairicListItemMinConfidence);
		if (decisions.length) facts.decisions = decisions;
		return Object.keys(facts).length ? facts : null;
	} catch {
		return null;
	}
}

/**
 * Union two lists, deduplicating case-insensitively and keeping the last entries.
 *
 * @param previous - Existing items.
 * @param update - New items.
 * @returns At most 8 items, newest last.
 */
function unionList(previous: string[], update: string[]): string[] {
	const result: string[] = [];
	for (const item of [...previous, ...update]) {
		const key = item.toLowerCase();
		const existing = result.findIndex((entry) => entry.toLowerCase() === key);
		if (existing >= 0) result.splice(existing, 1);
		result.push(item);
	}
	return result.slice(-MAX_LIST_ITEMS);
}

/**
 * Merge extracted facts into the stored ones: non-null scalars override, lists are united and capped.
 *
 * @param previous - Stored facts, if any.
 * @param update - Newly extracted facts.
 * @param now - Timestamp for `updatedAt`.
 * @returns The merged facts.
 */
export function mergeUserFacts(previous: UserFacts | null, update: Partial<UserFacts>, now: Date): UserFacts {
	return {
		name: update.name ?? previous?.name ?? null,
		language: update.language ?? previous?.language ?? null,
		preferences: unionList(previous?.preferences ?? [], update.preferences ?? []),
		currentTopic: update.currentTopic ?? previous?.currentTopic ?? null,
		decisions: unionList(previous?.decisions ?? [], update.decisions ?? []),
		updatedAt: now.getTime(),
	};
}

/**
 * Extract, merge and save user facts when forced or on every 8th user turn. Never throws.
 *
 * @param userKey - User scoped key prefix.
 * @param history - Chat history including the latest turn.
 * @param options - `force` skips the cadence check; `now` overrides the clock.
 */
export async function refreshUserFacts(
	userKey: string,
	history: OpenAI.ChatCompletionMessageParam[],
	options: { force?: boolean; now?: Date } = {},
): Promise<void> {
	try {
		if (!isSystemOneAvailable('userFacts')) return;
		const userTurns = history.filter((message) => message.role === 'user').length;
		if (!options.force && (userTurns === 0 || userTurns % SYSTEM_ONE_LIMITS.factsRefreshEveryUserTurns !== 0)) return;
		const now = options.now ?? new Date();
		const extracted = await extractUserFacts(history, now);
		if (!extracted) return;
		await saveUserFacts(userKey, mergeUserFacts(await getUserFacts(userKey), extracted, now));
	} catch {
		return;
	}
}

/**
 * Render the facts as a pt-BR system prompt block.
 *
 * @param facts - Stored facts.
 * @returns The block (at most 1200 characters), or an empty string when there is nothing to say.
 */
export function buildUserFactsPrompt(facts: UserFacts | null): string {
	if (!facts) return '';
	const lines: string[] = [];
	if (facts.name) lines.push(`- Nome: ${facts.name}`);
	if (facts.language) lines.push(`- Idioma: ${facts.language}`);
	if (facts.preferences?.length) lines.push(`- Preferências: ${facts.preferences.join('; ')}`);
	if (facts.currentTopic) lines.push(`- Assunto atual: ${facts.currentTopic}`);
	if (facts.decisions?.length) lines.push(`- Decisões: ${facts.decisions.join('; ')}`);
	if (!lines.length) return '';
	const header = 'Fatos persistentes sobre o usuário (use quando for relevante, não os repita sem necessidade):';
	return trimForState([header, ...lines].join('\n'), MAX_PROMPT_CHARS);
}

/**
 * Load the stored facts of a user as a prompt block. Needs only KV, not the binding.
 *
 * @param userKey - User scoped key prefix.
 * @returns The prompt block, or an empty string when disabled, absent or on any error.
 */
export async function loadUserFactsPrompt(userKey: string): Promise<string> {
	try {
		if (!isSystemOneFeatureEnabled('userFacts')) return '';
		return buildUserFactsPrompt(await getUserFacts(userKey));
	} catch {
		return '';
	}
}
