import { describe, expect, test } from 'vitest';
import { escapeMarkdownV1, toTelegramMarkdown } from '@/util/MarkdownUtils.ts';

describe('MarkdownUtils', () => {
	test('escapeMarkdownV1 returns empty string for empty input', () => {
		expect(escapeMarkdownV1('')).toBe('');
	});

	test('escapeMarkdownV1 escapes underscore, asterisk, backtick and bracket', () => {
		expect(escapeMarkdownV1('a_b*c`d[e')).toBe('a\\_b\\*c\\`d\\[e');
		expect(escapeMarkdownV1('plain')).toBe('plain');
	});

	test('toTelegramMarkdown maps __x__ to _x_', () => {
		expect(toTelegramMarkdown('__under__ text')).toBe('_under_ text');
	});
});
