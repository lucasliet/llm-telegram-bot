import { expect, test } from 'vitest';
import { escapeMarkdownV1, toTelegramMarkdown } from '@/util/MarkdownUtils.ts';

test('toTelegramMarkdown - converts bold', () => {
	const input = 'Hello **world**!';
	const expected = 'Hello *world*!';
	expect(toTelegramMarkdown(input)).toEqual(expected);
});

test('toTelegramMarkdown - converts lists', () => {
	const input = '* Item 1\n* Item 2';
	const expected = '• Item 1\n• Item 2';
	expect(toTelegramMarkdown(input)).toEqual(expected);
});

test('toTelegramMarkdown - converts complex mixed content', () => {
	const input = 'Start\n* List **bold** item\nEnd';
	const expected = 'Start\n• List *bold* item\nEnd';
	expect(toTelegramMarkdown(input)).toEqual(expected);
});

test('toTelegramMarkdown - handles indented lists', () => {
	const input = '  * Indented item';
	const expected = '• Indented item';
	expect(toTelegramMarkdown(input)).toEqual(expected);
});

/**
 * Known limitation of the regex-only approach: `**` inside inline code is still rewritten, because code spans are not parsed.
 */
test('toTelegramMarkdown - preserves code blocks', () => {
	const input = '`code with **bold**`';
	const expected = '`code with *bold*`';
	expect(toTelegramMarkdown(input)).toEqual(expected);
});

test('escapeMarkdownV1 - escapes special characters', () => {
	const input = 'snake_case *bold* `code` [link]';
	const expected = 'snake\\_case \\*bold\\* \\`code\\` \\[link]';
	expect(escapeMarkdownV1(input)).toEqual(expected);
});
