import { Context } from 'grammy';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import '@/prototype/StringExtensionPrototype.ts';
import '@/prototype/ContextExtensionPrototype.ts';
import { transcribeAudio } from '@/service/TelegramService.ts';

vi.mock('@/service/TelegramService.ts', () => ({ transcribeAudio: vi.fn() }));

const proto = Context.prototype as any;

/** Builds a minimal Context-like object that delegates to the real prototype methods. */
function makeCtx(overrides: Record<string, unknown> = {}) {
	const ctx: any = {
		chat: { id: 7 },
		from: { id: 42 },
		message: { message_id: 10 },
		api: { editMessageText: vi.fn().mockResolvedValue(true) },
		reply: vi.fn().mockResolvedValue({ message_id: 99 }),
		replyWithQuote: (...a: unknown[]) => proto.replyWithQuote.apply(ctx, a),
		replyInChunks: (...a: unknown[]) => proto.replyInChunks.apply(ctx, a),
		streamReply: (...a: unknown[]) => proto.streamReply.apply(ctx, a),
		...overrides,
	};
	return ctx;
}

/** Creates a reader yielding the given text chunks. */
function readerOf(chunks: string[]) {
	const enc = new TextEncoder();
	let i = 0;
	return {
		read: vi.fn(async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true, value: undefined })),
	} as any;
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.mocked(transcribeAudio).mockReset();
});

describe('replyWithQuote / vision', () => {
	test('replyWithQuote replies with reply_to_message_id and merges config', async () => {
		const ctx = makeCtx();
		await proto.replyWithQuote.call(ctx, 'hi', { parse_mode: 'Markdown' });
		expect(ctx.reply).toHaveBeenCalledWith('hi', { reply_to_message_id: 10, parse_mode: 'Markdown' });
	});

	test('replyWithVisionNotSupportedByModel quotes a fixed message', async () => {
		const ctx = makeCtx();
		await proto.replyWithVisionNotSupportedByModel.call(ctx);
		expect(ctx.reply).toHaveBeenCalledWith('esse modelo não suporta leitura de foto', { reply_to_message_id: 10 });
	});
});

describe('startTypingIndicator', () => {
	test('sets chatAction immediately and re-sets it every 4 seconds', () => {
		const ctx = makeCtx();
		const timer = proto.startTypingIndicator.call(ctx);
		expect(ctx.chatAction).toBe('typing');
		ctx.chatAction = undefined;
		vi.advanceTimersByTime(3999);
		expect(ctx.chatAction).toBeUndefined();
		vi.advanceTimersByTime(1);
		expect(ctx.chatAction).toBe('typing');
		clearInterval(timer);
		ctx.chatAction = undefined;
		vi.advanceTimersByTime(8000);
		expect(ctx.chatAction).toBeUndefined();
	});
});

describe('replyInChunks', () => {
	test('splits long output into 4093 char chunks with ellipsis on all but last', async () => {
		const sent: string[] = [];
		const ctx = makeCtx({
			replyWithQuote: vi.fn(async (t: string) => {
				sent.push(t);
			}),
		});
		await proto.replyInChunks.call(ctx, 'a'.repeat(4093) + 'b'.repeat(10));
		expect(sent).toEqual([`${'a'.repeat(4093)}...`, 'b'.repeat(10)]);
	});

	test('falls back to plain text and warns when markdown reply fails', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const replyWithQuote = vi.fn().mockRejectedValueOnce(new Error('bad md')).mockResolvedValueOnce({});
		const ctx = makeCtx({ replyWithQuote });
		await proto.replyInChunks.call(ctx, '**x**');
		expect(replyWithQuote.mock.calls).toEqual([['*x*', { parse_mode: 'Markdown' }], ['**x**']]);
		expect(warn).toHaveBeenCalledWith('Error on markdown parse_mode, message:', '**x**');
	});
});

describe('streamReply', () => {
	test('warns about compression, streams and finishes with a final edit and onComplete', async () => {
		const ctx = makeCtx();
		const onComplete = vi.fn();
		const reader = readerOf(['Hel', 'lo']);
		await proto.streamReply.call(ctx, { reader, onComplete, isCompressed: true, responseMap: (s: string) => s.toUpperCase() });

		expect(ctx.reply.mock.calls[0][0]).toBe('⚠️ Contexto comprimido para economizar espaço.');
		expect(ctx.reply.mock.calls[1][0]).toBe('processando...');
		// within 2s no intermediate edit; only the final edit
		expect(ctx.api.editMessageText).toHaveBeenCalledTimes(1);
		expect(ctx.api.editMessageText).toHaveBeenCalledWith(7, 99, 'HELLO', { parse_mode: 'Markdown' });
		expect(onComplete).toHaveBeenCalledWith('HELLO');
	});

	test('edits intermediately after 2 seconds with a trailing ellipsis', async () => {
		const ctx = makeCtx();
		const reader = readerOf(['one', 'two']);
		const origRead = reader.read.getMockImplementation()!;
		reader.read.mockImplementation(async () => {
			vi.advanceTimersByTime(2500);
			return origRead();
		});
		const onComplete = vi.fn();
		await proto.streamReply.call(ctx, { reader, onComplete });
		const texts = ctx.api.editMessageText.mock.calls.map((c: unknown[]) => c[2]);
		expect(texts).toEqual(['one...', 'onetwo...', 'onetwo']);
	});

	test('uses lastResult as prefix and strips thinking blocks at the end', async () => {
		const ctx = makeCtx();
		const onComplete = vi.fn();
		await proto.streamReply.call(ctx, { reader: readerOf(['<think>x</think>B']), onComplete }, 'A');
		expect(ctx.api.editMessageText).toHaveBeenLastCalledWith(7, 99, 'AB', { parse_mode: 'Markdown' });
		expect(onComplete).toHaveBeenCalledWith('A<think>x</think>B');
	});

	test('splits mid-stream when the sanitized result exceeds 4093 chars and sends the first part', async () => {
		const ctx = makeCtx();
		const onComplete = vi.fn();
		const reader = readerOf(['a'.repeat(4000), 'b'.repeat(200), 'c']);
		await proto.streamReply.call(ctx, { reader, onComplete });

		const edits = ctx.api.editMessageText.mock.calls.map((c: unknown[]) => c[2] as string);
		// first message finalized at exactly 4093 chars (no ellipsis)
		expect(edits).toContain(`${'a'.repeat(4000)}${'b'.repeat(93)}`);
		expect(onComplete.mock.calls[0][0]).toBe(`${'a'.repeat(4000)}${'b'.repeat(93)}`);
		expect(onComplete).toHaveBeenCalledTimes(2);
		expect(ctx.reply.mock.calls.map((c: unknown[]) => c[0])).toEqual(['processando...', 'processando...']);
	});

	// SUSPECTED BUG (src/prototype/ContextExtensionPrototype.ts:122): the overflowing chunk is appended twice
	// (result.substring(4093) + chunk, while result already contains chunk). Desired behaviour is asserted; test.fails
	// documents the defect and will start failing (prompting removal of .fails) once src is fixed.
	test.fails('mid-stream split does not duplicate the overflowing chunk', async () => {
		const ctx = makeCtx();
		const onComplete = vi.fn();
		const input = `${'a'.repeat(4000)}${'b'.repeat(200)}c`;
		await proto.streamReply.call(ctx, { reader: readerOf(['a'.repeat(4000), 'b'.repeat(200), 'c']), onComplete });

		expect(onComplete.mock.calls[1][0]).toBe(`${'b'.repeat(107)}c`);
		expect(onComplete.mock.calls[0][0] + onComplete.mock.calls[1][0]).toBe(input);
	});

	test('strips thinking blocks mid-stream when the raw result exceeds 4093 chars', async () => {
		const ctx = makeCtx();
		const onComplete = vi.fn();
		const reader = readerOf([`<think>${'z'.repeat(5000)}</think>${'q'.repeat(100)}`]);
		await proto.streamReply.call(ctx, { reader, onComplete });
		expect(ctx.api.editMessageText).toHaveBeenLastCalledWith(7, 99, 'q'.repeat(100), { parse_mode: 'Markdown' });
		expect(onComplete).toHaveBeenCalledTimes(1);
	});

	test('final result longer than 4093 (from lastResult) edits truncated text and replies the rest', async () => {
		const ctx = makeCtx();
		const onComplete = vi.fn();
		const full = `${'m'.repeat(4093)}tail`;
		await proto.streamReply.call(ctx, { reader: readerOf([]), onComplete }, full);
		expect(ctx.api.editMessageText).toHaveBeenLastCalledWith(7, 99, `${'m'.repeat(4093)}...`, { parse_mode: 'Markdown' });
		expect(ctx.reply).toHaveBeenLastCalledWith('tail', { reply_to_message_id: 10, parse_mode: 'Markdown' });
		expect(onComplete).toHaveBeenCalledWith(full);
	});

	test('ignores "message is not modified" errors', async () => {
		const ctx = makeCtx();
		ctx.api.editMessageText.mockRejectedValue(new Error('Bad Request: message is not modified'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await proto.streamReply.call(ctx, { reader: readerOf(['x']), onComplete: vi.fn() });
		expect(ctx.api.editMessageText).toHaveBeenCalledTimes(1);
		expect(warn).not.toHaveBeenCalled();
	});

	test('retries plain text when markdown edit fails', async () => {
		const ctx = makeCtx();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		ctx.api.editMessageText.mockRejectedValueOnce(new Error("can't parse entities")).mockResolvedValueOnce(true);
		await proto.streamReply.call(ctx, { reader: readerOf(['x']), onComplete: vi.fn() });
		expect(ctx.api.editMessageText.mock.calls).toEqual([
			[7, 99, 'x', { parse_mode: 'Markdown' }],
			[7, 99, 'x'],
		]);
		expect(warn).toHaveBeenCalledWith('Error on markdown parse_mode, message:', 'x');
	});

	test('logs and continues when both edits fail', async () => {
		const ctx = makeCtx();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const fail = new Error('network');
		ctx.api.editMessageText.mockRejectedValue(fail);
		const onComplete = vi.fn();
		await proto.streamReply.call(ctx, { reader: readerOf(['x']), onComplete });
		expect(error).toHaveBeenCalledWith('Failed to edit message 99 in chat 7:', fail);
		expect(onComplete).toHaveBeenCalledWith('x');
	});

	test('treats non-Error rejections as markdown failures and retries plain text', async () => {
		const ctx = makeCtx();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		ctx.api.editMessageText.mockRejectedValueOnce('string failure').mockResolvedValueOnce(true);
		await proto.streamReply.call(ctx, { reader: readerOf(['y']), onComplete: vi.fn() });
		expect(ctx.api.editMessageText).toHaveBeenCalledTimes(2);
		expect(ctx.api.editMessageText).toHaveBeenLastCalledWith(7, 99, 'y');
	});

	test('does not re-edit when the displayed message is unchanged', async () => {
		const ctx = makeCtx();
		await proto.streamReply.call(ctx, { reader: readerOf([]), onComplete: vi.fn() }, 'same');
		expect(ctx.api.editMessageText).toHaveBeenCalledTimes(1);
	});
});

describe('extractContextKeys', () => {
	test('returns text, largest photo, caption and quote', async () => {
		const photos = [{ file_id: 's' }, { file_id: 'l' }];
		const ctx = makeCtx({
			message: { text: 'hello', photo: photos, caption: 'cap', reply_to_message: { text: 'quoted' } },
		});
		const keys = await proto.extractContextKeys.call(ctx);
		expect(keys).toEqual({
			userId: 42,
			userKey: 'user:42',
			contextMessage: 'hello',
			audio: undefined,
			photos: [{ file_id: 'l' }],
			caption: 'cap',
			quote: 'quoted',
		});
	});

	test('transcribes voice messages and uses the result as contextMessage', async () => {
		const voice = { file_id: 'v' };
		vi.mocked(transcribeAudio).mockResolvedValue('transcrito');
		const ctx = makeCtx({ message: { voice } });
		const keys = await proto.extractContextKeys.call(ctx);
		expect(transcribeAudio).toHaveBeenCalledWith(42, 'user:42', ctx, voice);
		expect(keys.contextMessage).toBe('transcrito');
		expect(keys.audio).toBe(voice);
	});

	test('falls back to message.audio when there is no voice', async () => {
		const audio = { file_id: 'a' };
		vi.mocked(transcribeAudio).mockResolvedValue('t');
		const keys = await proto.extractContextKeys.call(makeCtx({ message: { audio } }));
		expect(keys.audio).toBe(audio);
	});

	test('image documents are treated as photos; other documents are not', async () => {
		const doc = { file_id: 'd', mime_type: 'image/png' };
		expect((await proto.extractContextKeys.call(makeCtx({ message: { document: doc } }))).photos).toEqual([doc]);
		const pdf = { file_id: 'p', mime_type: 'application/pdf' };
		expect((await proto.extractContextKeys.call(makeCtx({ message: { document: pdf } }))).photos).toBeUndefined();
	});

	test('rich messages yield joined text and photos from nested blocks', async () => {
		const rich = {
			blocks: [
				{ type: 'paragraph', text: [{ text: 'Hello ' }, 'world'] },
				{ type: 'photo', photo: [{ file_id: 'small' }, { file_id: 'big' }], caption: { text: 'legenda' } },
				{ type: 'list', items: ['item1', { type: 'paragraph', text: 'item2' }, { text: 'annotated' }] },
				{ type: 'table', rows: [['c1', { text: 'c2' }], []] },
				{ type: 'collage', blocks: [{ type: 'photo', photo: [{ file_id: 'n' }] }] },
				{ type: 'empty', items: [''] },
			],
		};
		const keys = await proto.extractContextKeys.call(makeCtx({ message: { rich_message: rich } }));
		expect(keys.contextMessage).toBe('Hello world\nlegenda\nitem1\nitem2\nannotated\nc1\nc2');
		expect(keys.photos).toEqual([{ file_id: 'big' }, { file_id: 'n' }]);
	});

	test('rich message without text or photos yields undefined for both', async () => {
		const keys = await proto.extractContextKeys.call(makeCtx({ message: { rich_message: { blocks: [{ type: 'divider' }] } } }));
		expect(keys.contextMessage).toBeUndefined();
		expect(keys.photos).toBeUndefined();
		const none = await proto.extractContextKeys.call(makeCtx({ message: { rich_message: { blocks: [] } } }));
		expect(none.contextMessage).toBeUndefined();
	});

	test('plain text takes precedence over rich message content', async () => {
		const keys = await proto.extractContextKeys.call(makeCtx({ message: { text: 'plain', rich_message: { blocks: [{ type: 'paragraph', text: 'rich' }] } } }));
		expect(keys.contextMessage).toBe('plain');
	});
});
