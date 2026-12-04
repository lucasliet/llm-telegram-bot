import process from 'node:process';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import '../../src/prototype/ReadableStreamDefaultReaderPrototype.ts';
import '../../src/prototype/StringExtensionPrototype.ts';

process.env.ADMIN_USER_IDS = '12345';
process.env.BOT_TOKEN = 'test_token';

beforeEach(() => {
	vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network disabled in tests'));
});

afterEach(() => {
	vi.restoreAllMocks();
});

test('ElevenlabsHandler does nothing for non-fala command', async () => {
	// Given
	const ctx: any = {
		replyWithVoice: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', contextMessage: 'other: test', quote: '' })),
		message: { message_id: 100 },
	};
	const textModelService = {
		generateText: vi.fn((_userKey: string, _quote: string, _prompt: string) => Promise.resolve({ reader: {} as any, onComplete: () => Promise.resolve() })),
	};
	const mod = await import('../../src/handlers/ElevenlabsHandler.ts');

	// When
	await mod.handleFala(ctx, textModelService as any);

	// Then
	expect(textModelService.generateText).toHaveBeenCalledTimes(0);
	expect(ctx.replyWithVoice).toHaveBeenCalledTimes(0);
});

test('ElevenlabsHandler extracts context correctly for fala command', async () => {
	// Given
	const ctx: any = {
		replyWithVoice: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:123', contextMessage: 'fala: Test message', quote: 'test quote' })),
		message: { message_id: 999 },
	};
	const reader = new ReadableStream({
		start(controller) {
			controller.close();
		},
	}).getReader();
	const textModelService = {
		generateText: vi.fn((_userKey: string, _quote: string, _prompt: string) => Promise.resolve({ reader, onComplete: undefined })),
	};
	const mod = await import('../../src/handlers/ElevenlabsHandler.ts');

	// When
	await mod.handleFala(ctx, textModelService as any).catch(() => undefined);

	// Then
	expect(ctx.extractContextKeys).toHaveBeenCalledTimes(1);
	expect(textModelService.generateText).toHaveBeenCalledTimes(1);
	const generateTextCall = textModelService.generateText.mock.calls[0];
	expect(generateTextCall[0]).toBe('user:123');
	expect(generateTextCall[1]).toBe('test quote');
	expect(typeof generateTextCall[2]).toBe('string');
});

test('ElevenlabsHandler handles command message override', async () => {
	// Given
	const ctx: any = {
		replyWithVoice: vi.fn(() => Promise.resolve()),
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:789', contextMessage: 'original message', quote: '' })),
		message: { message_id: 555 },
	};
	const reader = new ReadableStream({
		start(controller) {
			controller.close();
		},
	}).getReader();
	const textModelService = {
		generateText: vi.fn((_userKey: string, _quote: string, _prompt: string) => Promise.resolve({ reader, onComplete: undefined })),
	};
	const mod = await import('../../src/handlers/ElevenlabsHandler.ts');

	// When
	await mod.handleFala(ctx, textModelService as any, 'fala: override command message').catch(() => undefined);

	// Then
	expect(textModelService.generateText).toHaveBeenCalledTimes(1);
	const generateTextCall = textModelService.generateText.mock.calls[0];
	expect(generateTextCall[2].includes('override command message')).toBe(true);
});
