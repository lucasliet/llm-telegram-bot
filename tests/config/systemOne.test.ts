import process from 'node:process';
import { afterEach, expect, test } from 'vitest';
import { MODEL_COMMANDS } from '@/config/models.ts';
import {
	CLAIRIC_SELECTOR,
	CLEF_CONTEXT_TOKENS,
	CLEF_SELECTOR,
	EXPLICIT_PREFIX_PATTERN,
	getDisabledSystemOneFeatures,
	getReminderTimezone,
	hasExplicitPrefix,
	isSystemOneEnabled,
	isSystemOneFeatureEnabled,
	SYSTEM_ONE_FEATURES,
	SYSTEM_ONE_MODELS,
	SYSTEM_ONE_THRESHOLDS,
	TOOL_CAPABLE_MODEL_COMMANDS,
} from '@/config/systemOne.ts';

declare global {
	interface ImportMeta {
		glob(pattern: string, options: { query: string; import: string; eager: true }): Record<string, unknown>;
	}
}

afterEach(() => {
	delete process.env.SYSTEM_ONE_ENABLED;
	delete process.env.SYSTEM_ONE_DISABLED_FEATURES;
	delete process.env.REMINDER_TIMEZONE;
});

test('System One is enabled by default and for any value other than false/0/off', () => {
	expect(isSystemOneEnabled()).toBe(true);
	for (const value of ['true', '1', 'on', '', 'yes']) {
		process.env.SYSTEM_ONE_ENABLED = value;
		expect(isSystemOneEnabled()).toBe(true);
	}
});

test.each(['false', '0', 'off', 'FALSE', 'Off', ' false '])('SYSTEM_ONE_ENABLED=%j disables System One and every feature', (value) => {
	process.env.SYSTEM_ONE_ENABLED = value;
	expect(isSystemOneEnabled()).toBe(false);
	for (const feature of SYSTEM_ONE_FEATURES) expect(isSystemOneFeatureEnabled(feature)).toBe(false);
});

test('disabled features are parsed with trimming and case folding, ignoring unknown names', () => {
	expect(getDisabledSystemOneFeatures().size).toBe(0);
	process.env.SYSTEM_ONE_DISABLED_FEATURES = ' routing , TOOLRESULTS,unknown,,userfacts ';
	expect([...getDisabledSystemOneFeatures()].sort()).toEqual(['routing', 'toolResults', 'userFacts']);
	process.env.SYSTEM_ONE_DISABLED_FEATURES = '';
	expect(getDisabledSystemOneFeatures().size).toBe(0);
});

test('isSystemOneFeatureEnabled reflects the disabled list only for the listed features', () => {
	process.env.SYSTEM_ONE_DISABLED_FEATURES = 'routing,reminders';
	expect(isSystemOneFeatureEnabled('routing')).toBe(false);
	expect(isSystemOneFeatureEnabled('reminders')).toBe(false);
	expect(isSystemOneFeatureEnabled('guardrail')).toBe(true);
});

test('getReminderTimezone defaults to America/Sao_Paulo, accepts valid zones and rejects invalid ones', () => {
	expect(getReminderTimezone()).toBe('America/Sao_Paulo');
	process.env.REMINDER_TIMEZONE = 'America/New_York';
	expect(getReminderTimezone()).toBe('America/New_York');
	process.env.REMINDER_TIMEZONE = '  UTC ';
	expect(getReminderTimezone()).toBe('UTC');
	process.env.REMINDER_TIMEZONE = 'Not/AZone';
	expect(getReminderTimezone()).toBe('America/Sao_Paulo');
	process.env.REMINDER_TIMEZONE = '   ';
	expect(getReminderTimezone()).toBe('America/Sao_Paulo');
});

test('model ids map to the documented selectors, context windows and thresholds', () => {
	expect(CLEF_SELECTOR[SYSTEM_ONE_MODELS.clef]).toBe('clef');
	expect(CLEF_SELECTOR[SYSTEM_ONE_MODELS.clefFlash]).toBe('clef-flash');
	expect(CLEF_SELECTOR[SYSTEM_ONE_MODELS.clefOmni]).toBe('clef-omni');
	expect(CLAIRIC_SELECTOR[SYSTEM_ONE_MODELS.clairic]).toBe('clairic');
	expect(CLAIRIC_SELECTOR[SYSTEM_ONE_MODELS.clairicFlash]).toBe('clairic-flash');
	expect(CLEF_CONTEXT_TOKENS[SYSTEM_ONE_MODELS.clef]).toBe(65_536);
	expect(CLEF_CONTEXT_TOKENS[SYSTEM_ONE_MODELS.clefFlash]).toBe(24_576);
	expect(CLEF_CONTEXT_TOKENS[SYSTEM_ONE_MODELS.clefOmni]).toBe(64_000);
	const noulThresholds = [
		SYSTEM_ONE_THRESHOLDS.toolsSkipBelow,
		SYSTEM_ONE_THRESHOLDS.toolPrefetchMinNeed,
		SYSTEM_ONE_THRESHOLDS.topicResetMin,
		SYSTEM_ONE_THRESHOLDS.freeBlockJailbreak,
		SYSTEM_ONE_THRESHOLDS.toolRelevanceIrrelevantBelow,
		SYSTEM_ONE_THRESHOLDS.toolInjectionMin,
		SYSTEM_ONE_THRESHOLDS.silentVoiceMax,
	];
	for (const value of noulThresholds) expect(value < 0.4 || value > 0.6).toBe(true);
});

test('TOOL_CAPABLE_MODEL_COMMANDS only lists real model commands and excludes /free and /lua', () => {
	for (const command of TOOL_CAPABLE_MODEL_COMMANDS) expect(MODEL_COMMANDS).toContain(command);
	expect(TOOL_CAPABLE_MODEL_COMMANDS).not.toContain('/free');
	expect(TOOL_CAPABLE_MODEL_COMMANDS).not.toContain('/lua');
	expect(new Set(TOOL_CAPABLE_MODEL_COMMANDS).size).toBe(TOOL_CAPABLE_MODEL_COMMANDS.length);
});

const APP_PREFIXES = [
	'gemma',
	'qwen',
	'cloudflareImage',
	'fala',
	'perplexity',
	'reasonSearch',
	'search',
	'gptImage',
	'gpt',
	'gpt5',
	'claude',
	'gemini',
	'pgpt',
	'pgrok',
	'po3',
	'pclaude',
	'free',
	'opencode',
	'spark',
	'zai',
	'glm',
	'glmflash',
	'lua',
	'lembrete',
	'lembrar',
];

test.each(APP_PREFIXES)('hasExplicitPrefix recognises "%s:" in any case and its prefix pattern does not match without the colon', (prefix) => {
	expect(hasExplicitPrefix(`${prefix}: oi`)).toBe(true);
	expect(hasExplicitPrefix(`${prefix.toUpperCase()}:oi`)).toBe(true);
	expect(hasExplicitPrefix(`${prefix} oi`)).toBe(false);
});

test('every prefix in app.ts bot.hears is covered by EXPLICIT_PREFIX_PATTERN', () => {
	const sources = import.meta.glob('../../src/app.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
	const source = Object.values(sources)[0] ?? '';
	const alternatives = [...source.matchAll(/bot\.hears\(\/\^\(([^)]+)\):\/gi/g)].flatMap((match) => match[1].split('|'));
	expect(alternatives.length).toBeGreaterThan(10);
	for (const prefix of alternatives) expect(EXPLICIT_PREFIX_PATTERN.test(`${prefix}:`)).toBe(true);
});

test('hasExplicitPrefix is false for undefined, plain text, mid-text prefixes and unknown prefixes', () => {
	expect(hasExplicitPrefix(undefined)).toBe(false);
	expect(hasExplicitPrefix('')).toBe(false);
	expect(hasExplicitPrefix('oi tudo bem?')).toBe(false);
	expect(hasExplicitPrefix('me explica gpt: o que é')).toBe(false);
	expect(hasExplicitPrefix('image: um gato')).toBe(false);
	expect(hasExplicitPrefix('/gpt')).toBe(false);
});
