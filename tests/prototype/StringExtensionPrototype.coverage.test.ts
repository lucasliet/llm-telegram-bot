import { describe, expect, test } from 'vitest';
import '@/prototype/StringExtensionPrototype.ts';

describe('StringExtensionPrototype', () => {
	test('startsIn matches any prefix case-insensitively', () => {
		expect('/Free hello'.startsIn('/pro', '/FREE')).toBe(true);
		expect('hello'.startsIn('x', 'y')).toBe(false);
		expect('hello'.startsIn()).toBe(false);
	});

	test('removeThinkingChatCompletion strips multi-line think blocks', () => {
		expect('a<think>x\ny</think>b<think>z</think>c'.removeThinkingChatCompletion()).toBe('abc');
	});

	test('convertBlackBoxWebSearchSourcesToMarkdown converts an array of sources', () => {
		const input = 'see $~~~$[{"title":"A","link":"http://a"},{"title":"B","link":"http://b"}]$~~~$ end';
		expect(input.convertBlackBoxWebSearchSourcesToMarkdown()).toBe('see [A](http://a)\n[B](http://b) end');
	});

	test('convertBlackBoxWebSearchSourcesToMarkdown converts a single source object', () => {
		const input = '$~~~$' + '{"title":"A","link":"http://a"}' + '$~~~$';
		expect(input.convertBlackBoxWebSearchSourcesToMarkdown()).toBe('[A](http://a)');
	});

	test('convertBlackBoxWebSearchSourcesToMarkdown keeps inner content when JSON is invalid', () => {
		expect('x $~~~$not json$~~~$ y'.convertBlackBoxWebSearchSourcesToMarkdown()).toBe('x not json y');
	});
});
