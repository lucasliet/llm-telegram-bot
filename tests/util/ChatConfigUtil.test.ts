import { expect, test } from 'vitest';
import { getSystemPrompt, mapChatToolsToResponsesTools } from '../../src/util/ChatConfigUtil.ts';
import type OpenAI from 'openai';

test('mapChatToolsToResponsesTools', () => {
	const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
		{ type: 'function', function: { name: 'foo', parameters: { type: 'object', properties: {} } } },
	];
	const mapped = mapChatToolsToResponsesTools(tools);
	expect(mapped.length).toBe(1);
	expect((mapped[0] as { name: string }).name).toBe('foo');
});

test('mapChatToolsToResponsesTools returns empty array when no tools', () => {
	const mapped = mapChatToolsToResponsesTools();
	expect(mapped.length).toBe(0);
});

test('mapChatToolsToResponsesTools throws on unsupported tool', () => {
	let threw = false;
	try {
		mapChatToolsToResponsesTools([{ type: 'other' } as unknown as OpenAI.Chat.Completions.ChatCompletionTool]);
	} catch {
		threw = true;
	}
	expect(threw).toBe(true);
});

test('getSystemPrompt', () => {
	const prompt = getSystemPrompt('Bot', 'model', 100);
	const containsChat = prompt.includes('Bot');
	const containsModel = prompt.includes('model');
	const containsTokens = prompt.includes('100');
	expect(containsChat && containsModel && containsTokens).toBe(true);
});

test('mapChatToolsToResponsesTools handles missing parameters and strict', () => {
	const tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [
		{ type: 'function', function: { name: 'bar', description: 'desc' } } as any,
	];
	(tools[0] as any).strict = false;
	const mapped = mapChatToolsToResponsesTools(tools);
	const params = (mapped[0] as { parameters: unknown }).parameters;
	const strict = (mapped[0] as { strict: boolean }).strict;
	const desc = (mapped[0] as { description: string }).description;
	const check = JSON.stringify(params) === JSON.stringify({ type: 'object', additionalProperties: false, properties: {}, required: [] }) && strict === false &&
		desc === 'desc';
	expect(check).toBe(true);
});
