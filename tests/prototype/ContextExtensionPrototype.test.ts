import process from 'node:process';
import { expect, test, vi } from 'vitest';
import '../../src/prototype/StringExtensionPrototype.ts';
import { Context } from 'grammy';

process.env.ADMIN_USER_IDS = '123';

/**
 * Creates a mock Context-like object with minimal API used by extensions.
 * @param overrides - Optional overrides for default fields.
 * @returns A mock context object.
 */
function createContext(overrides: Partial<any> = {}) {
	const base: any = {
		chat: { id: 1 },
		from: { id: 123 },
		message: { text: 'ping', message_id: 10 },
		api: { editMessageText: vi.fn(() => Promise.resolve()) },
		reply: vi.fn((text: string) => Promise.resolve({ text, message_id: 10 })),
		replyWithQuote: undefined,
		replyInChunks: undefined,
		streamReply: undefined,
		extractContextKeys: undefined,
	};
	return Object.assign(base, overrides);
}

test('replyInChunks splits large messages and calls replyWithQuote', async () => {
	const calls: any[] = [];
	const ctx = createContext({
		replyWithQuote: vi.fn((text: string) => {
			calls.push(text);
			return Promise.resolve({ message_id: 10 });
		}),
	});
	const big = 'x'.repeat(5000);
	await import('../../src/prototype/ContextExtensionPrototype.ts');
	await (Context.prototype as any).replyInChunks.call(ctx, big);
	const ok = calls.length >= 2;
	expect(ok).toBe(true);
});

test('replyInChunks fallback removes Markdown when reply fails', async () => {
	let first = true;
	const calls: any[] = [];
	const ctx = createContext({
		replyWithQuote: vi.fn((_text: string, cfg?: any) => {
			calls.push(cfg);
			if (first) {
				first = false;
				return Promise.reject(new Error('md'));
			}
			return Promise.resolve({ message_id: 10 });
		}),
	});
	await import('../../src/prototype/ContextExtensionPrototype.ts');
	await (Context.prototype as any).replyInChunks.call(ctx, 'small');
	const attemptedMarkdown = calls[0]?.parse_mode === 'Markdown';
	const attemptedFallback = !calls[1];
	expect(attemptedMarkdown && attemptedFallback).toBe(true);
});

test('replyWithVisionNotSupportedByModel answers expected text', async () => {
	const ctx = createContext({
		replyWithQuote: vi.fn((text: string) => {
			return (ctx as any).reply(text);
		}),
	});
	await import('../../src/prototype/ContextExtensionPrototype.ts');
	await (Context.prototype as any).replyWithVisionNotSupportedByModel.call(ctx);
	expect(ctx.reply.mock.calls[0][0]).toBe('esse modelo não suporta leitura de foto');
});

test('streamReply edits message and calls onComplete', async () => {
	const ctx = createContext({
		replyWithQuote: vi.fn(() => Promise.resolve({ message_id: 11 })),
	});
	const encoder = new TextEncoder();
	const reader = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode('Hello'));
			controller.enqueue(encoder.encode(' world'));
			controller.close();
		},
	}).getReader();
	const onComplete = vi.fn(() => Promise.resolve());
	await import('../../src/prototype/ContextExtensionPrototype.ts');
	await (Context.prototype as any).streamReply.call(ctx, { reader, onComplete });
	expect(ctx.api.editMessageText.mock.calls.length > 0).toBe(true);
	expect(onComplete).toHaveBeenCalledTimes(1);
});

test('extractContextKeys returns expected payload', async () => {
	const ctx = createContext({
		message: { text: 'hello', message_id: 22 },
	});
	await import('../../src/prototype/ContextExtensionPrototype.ts');
	const keys = await (Context.prototype as any).extractContextKeys.call(ctx);
	const ok = keys.userId === 123 && keys.userKey === 'user:123' && keys.contextMessage === 'hello';
	expect(ok).toBe(true);
});

test('startTypingIndicator sets chat action and returns interval', async () => {
	await import('../../src/prototype/ContextExtensionPrototype.ts');

	const mockSetInterval = vi.fn((_handler: () => void, _timeout?: number) => 123);
	const setIntervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation(mockSetInterval as unknown as typeof setInterval);

	const ctx = createContext();
	const id = (Context.prototype as any).startTypingIndicator.call(ctx);
	setIntervalSpy.mockRestore();

	expect(id).toBe(123);
	expect(ctx.chatAction).toBe('typing');
	expect(mockSetInterval).toHaveBeenCalledTimes(1);
	expect(mockSetInterval.mock.calls[0][1]).toBe(4000);
});
