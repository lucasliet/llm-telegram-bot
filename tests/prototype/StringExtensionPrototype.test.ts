import { expect, test } from 'vitest';
import '../../src/prototype/StringExtensionPrototype.ts';

test('String.prototype.startsIn works case-insensitively', () => {
	const value = 'Hello World';
	const result = (value as any).startsIn('he', 'x');
	expect(result).toBe(true);
});

test('String.prototype.removeThinkingChatCompletion removes <think> blocks', () => {
	const input = 'Answer <think>secret reasoning</think> done';
	const output = (input as any).removeThinkingChatCompletion();
	expect(output.includes('<think>')).toBe(false);
});

test('String.prototype.convertBlackBoxWebSearchSourcesToMarkdown converts arrays', () => {
	const payload =
		'$~~~$' +
		JSON.stringify([
			{ title: 'A', link: 'https://a' },
			{ title: 'B', link: 'https://b' },
		]) +
		'$~~~$';
	const output = (payload as any).convertBlackBoxWebSearchSourcesToMarkdown();
	const ok = output.includes('[A](https://a)') && output.includes('[B](https://b)');
	expect(ok).toBe(true);
});

test('String.prototype.convertBlackBoxWebSearchSourcesToMarkdown converts object', () => {
	const payload = `$~~~$${JSON.stringify({ title: 'Z', link: 'https://z' })}$~~~$`;
	const output = (payload as any).convertBlackBoxWebSearchSourcesToMarkdown();
	expect(output.includes('[Z](https://z)')).toBe(true);
});

test('String.prototype.convertBlackBoxWebSearchSourcesToMarkdown leaves invalid JSON as-is', () => {
	const inner = '{ invalid json }';
	const payload = `$~~~$${inner}$~~~$`;
	const output = (payload as any).convertBlackBoxWebSearchSourcesToMarkdown();
	expect(output.includes(inner)).toBe(true);
});
