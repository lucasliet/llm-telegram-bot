import { expect, test } from 'vitest';
import { getSystemPrompt, type StreamReplyResponse } from '@/util/ChatConfigUtil.ts';

test('getSystemPrompt without extraContext is identical to the base prompt', () => {
	expect(getSystemPrompt('Bot', 'm', 100, '')).toBe(getSystemPrompt('Bot', 'm', 100));
	expect(getSystemPrompt('Bot', 'm', 100, undefined)).toBe(getSystemPrompt('Bot', 'm', 100));
});

test('getSystemPrompt appends extraContext after the prompt separated by a blank line', () => {
	const base = getSystemPrompt('Bot', 'm', 100);
	const prompt = getSystemPrompt('Bot', 'm', 100, 'Fatos: nome Ana');
	expect(prompt).toBe(`${base}\n\nFatos: nome Ana`);
	expect(prompt.endsWith('\n\nFatos: nome Ana')).toBe(true);
});

test('StreamReplyResponse accepts an optional compressionNotice', () => {
	const response: StreamReplyResponse = {
		reader: new ReadableStream<Uint8Array>().getReader(),
		onComplete: async () => {},
		compressionNotice: 'aviso',
	};
	expect(response.compressionNotice).toBe('aviso');
});
