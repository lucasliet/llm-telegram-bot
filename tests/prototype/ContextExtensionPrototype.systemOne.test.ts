import { Context } from 'grammy';
import { afterEach, describe, expect, test, vi } from 'vitest';
import '@/prototype/StringExtensionPrototype.ts';
import '@/prototype/ContextExtensionPrototype.ts';
import { COMPRESSION_WARNING_MSG } from '@/service/ContextCompressorService.ts';
import { transcribeAudio } from '@/service/TelegramService.ts';

vi.mock('@/service/TelegramService.ts', () => ({ transcribeAudio: vi.fn() }));

const proto = Context.prototype as any;

/**
 * Builds a minimal Context-like object that delegates to the real prototype methods.
 * @param message - Telegram message of the context
 */
function makeCtx(message: Record<string, unknown> = {}) {
	const ctx: any = {
		chat: { id: 7 },
		from: { id: 42 },
		message: { message_id: 10, ...message },
		api: { editMessageText: vi.fn().mockResolvedValue(true) },
		reply: vi.fn().mockResolvedValue({ message_id: 99 }),
		replyWithQuote: (...a: unknown[]) => proto.replyWithQuote.apply(ctx, a),
		replyInChunks: (...a: unknown[]) => proto.replyInChunks.apply(ctx, a),
	};
	return ctx;
}

/**
 * Creates a reader yielding the given text chunks.
 * @param chunks - Text chunks to emit
 */
function readerOf(chunks: string[]) {
	const enc = new TextEncoder();
	let i = 0;
	return { read: vi.fn(async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true, value: undefined })) } as any;
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.mocked(transcribeAudio).mockReset();
});

describe('extractContextKeys documents', () => {
	test('returns only PDF documents, matched by mime type or by file extension', async () => {
		const byMime = { file_id: 'a', mime_type: 'application/pdf' };
		const byName = { file_id: 'b', file_name: 'Relatório.PDF' };
		expect((await proto.extractContextKeys.call(makeCtx({ document: byMime }))).documents).toEqual([byMime]);
		expect((await proto.extractContextKeys.call(makeCtx({ document: byName }))).documents).toEqual([byName]);
	});

	test('leaves documents undefined for non-PDF files, and keeps image documents as photos', async () => {
		const image = { file_id: 'i', mime_type: 'image/png' };
		const keys = await proto.extractContextKeys.call(makeCtx({ document: image }));
		expect(keys.documents).toBeUndefined();
		expect(keys.photos).toEqual([image]);
		expect((await proto.extractContextKeys.call(makeCtx({ document: { file_id: 'z', mime_type: 'application/zip' } }))).documents).toBeUndefined();
		expect((await proto.extractContextKeys.call(makeCtx({ text: 'oi' }))).documents).toBeUndefined();
	});
});

describe('voice transcription memo', () => {
	test('transcribes the same audio object once across repeated extractContextKeys calls', async () => {
		const voice = { file_id: 'v' };
		vi.mocked(transcribeAudio).mockResolvedValue('olá mundo');
		const ctx = makeCtx({ voice });
		const first = await proto.extractContextKeys.call(ctx);
		const second = await proto.extractContextKeys.call(ctx);
		expect(first.contextMessage).toBe('olá mundo');
		expect(second.contextMessage).toBe('olá mundo');
		expect(transcribeAudio).toHaveBeenCalledTimes(1);
	});

	test('shares one in-flight transcription between concurrent calls', async () => {
		const voice = { file_id: 'v' };
		vi.mocked(transcribeAudio).mockResolvedValue('concorrente');
		const ctx = makeCtx({ voice });
		const [a, b] = await Promise.all([proto.extractContextKeys.call(ctx), proto.extractContextKeys.call(ctx)]);
		expect([a.contextMessage, b.contextMessage]).toEqual(['concorrente', 'concorrente']);
		expect(transcribeAudio).toHaveBeenCalledTimes(1);
	});

	test('transcribes different audio objects separately', async () => {
		vi.mocked(transcribeAudio).mockResolvedValueOnce('um').mockResolvedValueOnce('dois');
		expect((await proto.extractContextKeys.call(makeCtx({ voice: { file_id: 'a' } }))).contextMessage).toBe('um');
		expect((await proto.extractContextKeys.call(makeCtx({ voice: { file_id: 'b' } }))).contextMessage).toBe('dois');
		expect(transcribeAudio).toHaveBeenCalledTimes(2);
	});

	test('does not memoize a failed transcription, so a later call retries', async () => {
		const voice = { file_id: 'v' };
		vi.mocked(transcribeAudio).mockRejectedValueOnce(new Error('asr down')).mockResolvedValueOnce('agora foi');
		const ctx = makeCtx({ voice });
		await expect(proto.extractContextKeys.call(ctx)).rejects.toThrow('asr down');
		expect((await proto.extractContextKeys.call(ctx)).contextMessage).toBe('agora foi');
		expect(transcribeAudio).toHaveBeenCalledTimes(2);
	});
});

describe('streamReply compression notice', () => {
	/**
	 * Streams a one-chunk reply with the given compression flags.
	 * @param flags - Fields of the stream response related to compression
	 */
	async function stream(flags: Record<string, unknown>) {
		const ctx = makeCtx();
		await proto.streamReply.call(ctx, { reader: readerOf(['ok']), onComplete: vi.fn().mockResolvedValue(undefined), ...flags });
		return ctx;
	}

	test('prepends the compression notice instead of the default warning', async () => {
		const ctx = await stream({ isCompressed: true, compressionNotice: 'Novo assunto detectado' });
		expect(ctx.reply.mock.calls[0]).toEqual(['Novo assunto detectado', { reply_to_message_id: 10 }]);
		expect(ctx.reply.mock.calls.map((call: unknown[]) => call[0])).not.toContain(COMPRESSION_WARNING_MSG);
		expect(ctx.reply.mock.calls[1][0]).toBe('processando...');
	});

	test('shows the notice even when isCompressed is not set', async () => {
		const ctx = await stream({ compressionNotice: 'aviso' });
		expect(ctx.reply.mock.calls[0][0]).toBe('aviso');
	});

	test('keeps the default warning when only isCompressed is set', async () => {
		const ctx = await stream({ isCompressed: true });
		expect(ctx.reply.mock.calls[0][0]).toBe(COMPRESSION_WARNING_MSG);
	});

	test('sends no warning when nothing was compressed', async () => {
		const ctx = await stream({});
		expect(ctx.reply.mock.calls[0][0]).toBe('processando...');
		expect(ctx.reply).toHaveBeenCalledTimes(1);
	});
});
