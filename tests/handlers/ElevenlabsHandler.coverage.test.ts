import { afterEach, describe, expect, test, vi } from 'vitest';
import '@/prototype/ReadableStreamDefaultReaderPrototype.ts';
import '@/prototype/StringExtensionPrototype.ts';

const tts = vi.hoisted(() => ({ textToSpeech: vi.fn() }));
vi.mock('@/service/TelegramService.ts', () => tts);

import { handleFala } from '@/handlers/ElevenlabsHandler.ts';

function readerOf(text: string) {
	return new ReadableStream({
		start(c) {
			c.enqueue(new TextEncoder().encode(text));
			c.close();
		},
	}).getReader();
}

function createCtx(contextMessage: string | undefined, quote?: string): any {
	return { extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', contextMessage, quote })) };
}

describe('handleFala', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	test('gera texto, chama onComplete e converte em voz', async () => {
		const onComplete = vi.fn(() => Promise.resolve());
		const service = { generateText: vi.fn(() => Promise.resolve({ reader: readerOf('<think>x</think>resposta'), onComplete })) };
		const ctx = createCtx('fala: diga oi', 'q');
		await handleFala(ctx, service as any);
		expect(service.generateText).toHaveBeenCalledWith(
			'user:1',
			'q',
			'max_token limit this answer to 500 characters, it will be converted to limited voice message:  diga oi',
		);
		const spoken = (tts.textToSpeech.mock.calls[0] as unknown[])[1];
		expect(spoken).not.toContain('<think>');
		expect(spoken).toContain('resposta');
		expect(onComplete).toHaveBeenCalledWith(spoken);
		expect(tts.textToSpeech).toHaveBeenCalledWith(ctx, spoken);
	});

	test('sem onComplete e sem quote usa string vazia', async () => {
		const service = { generateText: vi.fn(() => Promise.resolve({ reader: readerOf('ola'), onComplete: undefined })) };
		const ctx = createCtx('fala: x');
		await handleFala(ctx, service as any);
		expect((service.generateText.mock.calls[0] as unknown[])[1]).toBe('');
		expect(tts.textToSpeech).toHaveBeenCalledWith(ctx, 'ola');
	});

	test('comando diferente de fala não gera texto nem voz', async () => {
		const service = { generateText: vi.fn() };
		const ctx = createCtx('none: algo');
		await handleFala(ctx, service as any);
		expect(service.generateText).not.toHaveBeenCalled();
		expect(tts.textToSpeech).not.toHaveBeenCalled();
	});

	// Documents current, non-ideal behaviour: a missing message crashes on `message!.split` instead of being ignored.
	test('mensagem ausente rejeita (comportamento atual, não ideal)', async () => {
		const service = { generateText: vi.fn() };
		await expect(handleFala(createCtx(undefined), service as any)).rejects.toThrow();
	});
});
