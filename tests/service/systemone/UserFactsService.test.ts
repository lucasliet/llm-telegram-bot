import process from 'node:process';
import type OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { SYSTEM_ONE_MODELS } from '@/config/systemOne.ts';
import { InMemoryKeyValueStore, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import { getUserFacts, saveUserFacts, type UserFacts } from '@/repository/UserFactsRepository.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';
import {
	buildUserFactsPrompt,
	extractUserFacts,
	loadUserFactsPrompt,
	mergeUserFacts,
	refreshUserFacts,
	USER_FACTS_FIELDS,
} from '@/service/systemone/UserFactsService.ts';

type History = OpenAI.ChatCompletionMessageParam[];

const now = new Date('2026-12-04T10:00:00Z');
const base: UserFacts = { name: 'Ana', language: 'pt', preferences: ['curto'], currentTopic: 'KV', decisions: ['usar KV'], updatedAt: 1 };

/**
 * Build a history with `turns` user/assistant pairs.
 */
function makeHistory(turns: number): History {
	const history: History = [];
	for (let i = 1; i <= turns; i++) {
		history.push({ role: 'user', content: `pergunta ${i}` }, { role: 'assistant', content: `resposta ${i}` });
	}
	return history;
}

const goodAnswers = {
	name: { type: 'text', value: ' Lucas ', confidence: 0.9, p_null: 0.1 },
	language: { type: 'enum', value: 'pt', confidence: 0.9 },
	preferences: { type: 'list', value: ['respostas curtas', 'baixa confianca', 'respostas curtas'], confidences: [0.9, 0.2, 0.9] },
	current_topic: { type: 'text', value: 'Workers', confidence: 0.8, p_null: 0.2 },
	decisions: { type: 'list', value: ['migrar'], confidences: [0.8] },
};

/**
 * Wrap answers in a Clairic response.
 */
function response(answers: Record<string, unknown>) {
	return { model: 'clairic', answers, truncated: false, usage: { input_tokens: 10, output_tokens: 1 } };
}

const run = vi.fn();

beforeEach(() => {
	run.mockReset();
	setSystemOneBinding({ run });
	setKeyValueStore(new InMemoryKeyValueStore());
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	setSystemOneBinding(null);
	setKeyValueStore(new InMemoryKeyValueStore());
	vi.restoreAllMocks();
	delete process.env.SYSTEM_ONE_DISABLED_FEATURES;
	delete process.env.SYSTEM_ONE_ENABLED;
});

describe('extractUserFacts', () => {
	test('sends the clairic selector, the five fields and a dated state', async () => {
		run.mockResolvedValue(response(goodAnswers));
		const facts = await extractUserFacts(makeHistory(2), now);
		const [model, body] = run.mock.calls[0];
		expect(model).toBe(SYSTEM_ONE_MODELS.clairic);
		expect(body.model).toBe('clairic');
		expect(Object.keys(body.fields)).toEqual(['name', 'language', 'preferences', 'current_topic', 'decisions']);
		expect(body.fields).toEqual(USER_FACTS_FIELDS);
		expect(body.fields.language.enum).toEqual(['pt', 'en', 'es', 'fr', 'de', 'it', 'other']);
		expect(body.state).toBe('Today: 2026-12-04\nUser: pergunta 1\nAssistant: resposta 1\nUser: pergunta 2\nAssistant: resposta 2');
		expect(facts).toEqual({
			name: 'Lucas',
			language: 'pt',
			preferences: ['respostas curtas'],
			currentTopic: 'Workers',
			decisions: ['migrar'],
		});
	});

	test('keeps only the last 16 entries, trims each to 1500 chars, skips non chat roles and handles content parts', async () => {
		run.mockResolvedValue(response({}));
		const history: History = [{ role: 'system', content: 'sys' }, ...makeHistory(12)];
		history.push({
			role: 'user',
			content: [
				{ type: 'text', text: 'a'.repeat(2000) },
				{ type: 'image_url', image_url: { url: 'x' } },
			],
		});
		history.push(
			{ role: 'assistant', content: null },
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'parte' },
					{ type: 'text', text: 'dois' },
				],
			},
		);
		await extractUserFacts(history, now);
		const lines = (run.mock.calls[0][1].state as string).split('\n').slice(1);
		expect(lines.filter((line) => /^(User|Assistant): /.test(line))).toHaveLength(16);
		expect(lines).toHaveLength(17);
		expect((run.mock.calls[0][1].state as string).split('\n')[0]).toBe('Today: 2026-12-04');
		expect(lines.some((line) => line.startsWith('User: aaaa') && line.length === 'User: '.length + 1500 && line.endsWith('…'))).toBe(true);
		expect(run.mock.calls[0][1].state).not.toContain('sys');
		expect(run.mock.calls[0][1].state).toContain('User: parte\ndois');
		expect(run.mock.calls[0][1].state).not.toContain('pergunta 1\n');
	});

	test('drops the oldest entries first when the state exceeds 24000 characters', async () => {
		run.mockResolvedValue(response({}));
		const history: History = Array.from(
			{ length: 16 },
			(_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${i}${'x'.repeat(1699)}` }) as History[number],
		);
		await extractUserFacts(history, now);
		const state = run.mock.calls[0][1].state as string;
		const lines = state.split('\n');
		expect(state.length).toBeLessThanOrEqual(24_000);
		expect(lines[0]).toBe('Today: 2026-12-04');
		expect(lines.length).toBeLessThan(17);
		expect(lines.at(-1)).toBe(`Assistant: ${`15${'x'.repeat(1699)}`.slice(0, 1499)}…`);
		expect(lines[1]).not.toContain('User: 0x');
	});

	test('returns null without calling when the history has no text', async () => {
		expect(await extractUserFacts([], now)).toBeNull();
		expect(await extractUserFacts([{ role: 'user', content: '   ' }], now)).toBeNull();
		expect(await extractUserFacts([{ role: 'user', content: 42 as unknown as string }], now)).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	test('returns null when the binding fails or throws', async () => {
		run.mockRejectedValue(new Error('boom'));
		expect(await extractUserFacts(makeHistory(1), now)).toBeNull();
	});

	test('returns null when nothing passes acceptance', async () => {
		run.mockResolvedValue(
			response({
				name: { type: 'text', value: 'Zed', confidence: 0.3, p_null: 0.1 },
				language: { type: 'enum', value: 'pt', confidence: 0.5 },
				preferences: { type: 'list', value: ['x'], confidences: [0.4] },
				current_topic: { type: 'text', value: 'T', confidence: 0.9, p_null: 0.9 },
				decisions: { type: 'list', value: [], confidences: [] },
			}),
		);
		expect(await extractUserFacts(makeHistory(1), now)).toBeNull();
	});

	test('accepts a partial result and rejects languages outside the enum', async () => {
		run.mockResolvedValue(
			response({
				name: { type: 'text', value: null, confidence: 0.9 },
				language: { type: 'enum', value: 'klingon', confidence: 0.9 },
				preferences: { type: 'list', value: [], confidences: [] },
				current_topic: { type: 'text', value: 'Tema', confidence: 0.7, p_null: 0.1 },
				decisions: { type: 'list', value: [], confidences: [] },
			}),
		);
		expect(await extractUserFacts(makeHistory(1), now)).toEqual({ currentTopic: 'Tema' });
	});

	test('returns null when the feature is disabled', async () => {
		process.env.SYSTEM_ONE_DISABLED_FEATURES = 'userFacts';
		expect(await extractUserFacts(makeHistory(1), now)).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});
});

describe('mergeUserFacts', () => {
	test('creates facts from nothing', () => {
		expect(mergeUserFacts(null, { name: 'Ana', preferences: ['a'] }, now)).toEqual({
			name: 'Ana',
			language: null,
			preferences: ['a'],
			currentTopic: null,
			decisions: [],
			updatedAt: now.getTime(),
		});
	});

	test('non-null scalars override and absent ones keep the previous value', () => {
		const merged = mergeUserFacts(base, { name: 'Bia', currentTopic: 'Novo' }, now);
		expect(merged.name).toBe('Bia');
		expect(merged.currentTopic).toBe('Novo');
		expect(merged.language).toBe('pt');
		expect(merged.updatedAt).toBe(now.getTime());
	});

	test('unites lists, dedupes case-insensitively moving repeats to the end', () => {
		const merged = mergeUserFacts(base, { preferences: ['CURTO', 'formal'], decisions: ['Usar kv', 'deploy'] }, now);
		expect(merged.preferences).toEqual(['CURTO', 'formal']);
		expect(merged.decisions).toEqual(['Usar kv', 'deploy']);
	});

	test('keeps the last 8 items of each list', () => {
		const previous = { ...base, preferences: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'] };
		const merged = mergeUserFacts(previous, { preferences: ['p7', 'p8', 'p9', 'p10'] }, now);
		expect(merged.preferences).toEqual(['p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10']);
	});

	test('an empty update keeps previous facts', () => {
		expect(mergeUserFacts(base, {}, now)).toEqual({ ...base, updatedAt: now.getTime() });
	});
});

describe('refreshUserFacts', () => {
	beforeEach(() => {
		run.mockResolvedValue(response(goodAnswers));
	});

	test('skips on turn 7, runs on turn 8 and saves merged facts', async () => {
		await refreshUserFacts('user:1', makeHistory(7), { now });
		expect(run).not.toHaveBeenCalled();
		expect(await getUserFacts('user:1')).toBeNull();

		await saveUserFacts('user:1', base);
		await refreshUserFacts('user:1', makeHistory(8), { now });
		expect(run).toHaveBeenCalledTimes(1);
		const saved = await getUserFacts('user:1');
		expect(saved?.name).toBe('Lucas');
		expect(saved?.preferences).toEqual(['curto', 'respostas curtas']);
		expect(saved?.decisions).toEqual(['usar KV', 'migrar']);
		expect(saved?.updatedAt).toBe(now.getTime());
	});

	test('runs on turn 16 and skips on 0 turns', async () => {
		await refreshUserFacts('user:1', makeHistory(16), { now });
		expect(run).toHaveBeenCalledTimes(1);
		await refreshUserFacts('user:1', [], { now });
		expect(run).toHaveBeenCalledTimes(1);
	});

	test('force bypasses the cadence and defaults the clock', async () => {
		await refreshUserFacts('user:1', makeHistory(3), { force: true });
		expect(run).toHaveBeenCalledTimes(1);
		expect((await getUserFacts('user:1'))?.name).toBe('Lucas');
	});

	test('saves nothing when extraction yields null', async () => {
		run.mockResolvedValue(response({}));
		await refreshUserFacts('user:1', makeHistory(8), { now });
		expect(await getUserFacts('user:1')).toBeNull();
	});

	test('does nothing without a binding or when disabled', async () => {
		setSystemOneBinding(null);
		await refreshUserFacts('user:1', makeHistory(8), { force: true });
		setSystemOneBinding({ run });
		process.env.SYSTEM_ONE_ENABLED = 'false';
		await refreshUserFacts('user:1', makeHistory(8), { force: true });
		expect(run).not.toHaveBeenCalled();
	});

	test('never throws when the store fails', async () => {
		setKeyValueStore({
			get: () => Promise.reject(new Error('kv down')),
			set: () => Promise.reject(new Error('kv down')),
			delete: () => Promise.reject(new Error('kv down')),
		});
		await expect(refreshUserFacts('user:1', makeHistory(8), { now })).resolves.toBeUndefined();
	});
});

describe('buildUserFactsPrompt', () => {
	test('returns empty for null or fact-less records', () => {
		expect(buildUserFactsPrompt(null)).toBe('');
		expect(buildUserFactsPrompt({ name: null, language: null, preferences: [], currentTopic: null, decisions: [], updatedAt: 1 })).toBe('');
	});

	test('renders the pt-BR block with every line', () => {
		const prompt = buildUserFactsPrompt({ ...base, preferences: ['curto', 'formal'], decisions: ['a', 'b'] });
		expect(prompt).toBe(
			[
				'Fatos persistentes sobre o usuário (use quando for relevante, não os repita sem necessidade):',
				'- Nome: Ana',
				'- Idioma: pt',
				'- Preferências: curto; formal',
				'- Assunto atual: KV',
				'- Decisões: a; b',
			].join('\n'),
		);
	});

	test('omits empty lines', () => {
		const prompt = buildUserFactsPrompt({ ...base, name: null, language: null, preferences: [], decisions: [] });
		expect(prompt).toBe('Fatos persistentes sobre o usuário (use quando for relevante, não os repita sem necessidade):\n- Assunto atual: KV');
	});

	test('caps the block at 1200 characters', () => {
		const prompt = buildUserFactsPrompt({ ...base, preferences: Array.from({ length: 8 }, () => 'p'.repeat(400)) });
		expect(prompt.length).toBe(1200);
		expect(prompt.endsWith('…')).toBe(true);
	});
});

describe('loadUserFactsPrompt', () => {
	test('loads from KV without any binding', async () => {
		setSystemOneBinding(null);
		await saveUserFacts('user:1', base);
		expect(await loadUserFactsPrompt('user:1')).toContain('- Nome: Ana');
	});

	test('returns empty when nothing is stored', async () => {
		expect(await loadUserFactsPrompt('user:1')).toBe('');
	});

	test('returns empty when the feature is disabled', async () => {
		await saveUserFacts('user:1', base);
		process.env.SYSTEM_ONE_DISABLED_FEATURES = 'userFacts';
		expect(await loadUserFactsPrompt('user:1')).toBe('');
	});

	test('returns empty on a store error', async () => {
		setKeyValueStore({ get: () => Promise.reject(new Error('x')), set: () => Promise.resolve(), delete: () => Promise.resolve() });
		expect(await loadUserFactsPrompt('user:1')).toBe('');
	});
});
