import type { Context } from 'grammy';
import type { Document } from 'grammy/types';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setWorkersAi, type WorkersAiBinding } from '@/config/WorkersAi.ts';
import { buildPdfPrompt, downloadAttachment, isPdfDocument, PDF_MIME_TYPE } from '@/service/DocumentService.ts';

const MIB = 1024 * 1024;

/**
 * Builds a fake grammy context whose getFile returns a deterministic path.
 */
function fakeCtx() {
	const getFile = vi.fn(async (id: string) => ({ file_id: id, file_path: `docs/${id}.pdf` }));
	return { ctx: { api: { getFile } } as unknown as Context, getFile };
}

/**
 * Builds a PDF document with defaults.
 */
function doc(extra: Partial<Document> = {}): Document {
	return { file_id: 'f1', file_unique_id: 'u1', file_name: 'contrato.pdf', mime_type: PDF_MIME_TYPE, file_size: 1000, ...extra };
}

/**
 * Registers a fake Workers AI binding with the given toMarkdown.
 */
function useAi(toMarkdown: WorkersAiBinding['toMarkdown']) {
	const fake = { run: vi.fn(), toMarkdown: vi.fn(toMarkdown) };
	setWorkersAi(fake);
	return fake;
}

beforeEach(() => {
	vi.stubEnv('BOT_TOKEN', 'TOKEN');
});

afterEach(() => {
	setWorkersAi(null);
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('isPdfDocument', () => {
	test('detects by mime type, case-insensitively', () => {
		expect(isPdfDocument({ mime_type: 'application/pdf' })).toBe(true);
		expect(isPdfDocument({ mime_type: 'Application/PDF' })).toBe(true);
	});
	test('falls back to the extension only when there is no mime type', () => {
		expect(isPdfDocument({ file_name: 'A.PDF' })).toBe(true);
		expect(isPdfDocument({ file_name: 'a.txt' })).toBe(false);
		expect(isPdfDocument({ mime_type: 'text/plain', file_name: 'a.pdf' })).toBe(false);
	});
	test('rejects undefined and empty documents', () => {
		expect(isPdfDocument(undefined)).toBe(false);
		expect(isPdfDocument({})).toBe(false);
	});
});

describe('buildPdfPrompt', () => {
	test('downloads, converts and builds the prompt with the caption', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
		vi.stubGlobal('fetch', fetchMock);
		const ai = useAi(async () => [{ name: 'contrato.pdf', format: 'markdown', data: '# Título' }]);
		const { ctx, getFile } = fakeCtx();

		const prompt = await buildPdfPrompt(ctx, doc(), 'Quais as multas?');

		expect(prompt).toBe('Documento "contrato.pdf":\n# Título\n\nPedido: Quais as multas?');
		expect(getFile).toHaveBeenCalledWith('f1');
		expect(fetchMock).toHaveBeenCalledWith('https://api.telegram.org/file/botTOKEN/docs/f1.pdf');
		const files = ai.toMarkdown.mock.calls[0][0];
		expect(files).toHaveLength(1);
		expect(files[0].name).toBe('contrato.pdf');
		expect(files[0].blob.size).toBe(3);
	});

	test('defaults the request and file name when missing', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]))));
		const ai = useAi(async () => [{ name: 'documento.pdf', format: 'markdown', data: 'texto' }]);
		const { ctx } = fakeCtx();

		expect(await buildPdfPrompt(ctx, doc({ file_name: undefined }), '   ')).toBe('Documento "documento.pdf":\ntexto\n\nPedido: Resuma o documento.');
		expect(ai.toMarkdown.mock.calls[0][0][0].name).toBe('documento.pdf');
	});

	test('truncates the markdown to 30000 characters', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]))));
		useAi(async () => [{ name: 'a.pdf', format: 'markdown', data: 'x'.repeat(50_000) }]);
		const { ctx } = fakeCtx();

		const prompt = (await buildPdfPrompt(ctx, doc(), 'q')) as string;
		const body = prompt.slice('Documento "contrato.pdf":\n'.length, prompt.indexOf('\n\nPedido:'));
		expect(body).toHaveLength(30_000);
		expect(body.endsWith('…')).toBe(true);
	});

	test('returns null without Workers AI binding', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]))));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { ctx } = fakeCtx();
		expect(await buildPdfPrompt(ctx, doc(), 'q')).toBeNull();
	});

	test('returns null when toMarkdown reports an error', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]))));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		useAi(async () => [{ name: 'a.pdf', format: 'error', error: 'bad' }]);
		const { ctx } = fakeCtx();
		expect(await buildPdfPrompt(ctx, doc(), 'q')).toBeNull();
	});

	test('returns null when the converted markdown is blank', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]))));
		useAi(async () => [{ name: 'a.pdf', format: 'markdown', data: '  \n ' }]);
		const { ctx } = fakeCtx();
		expect(await buildPdfPrompt(ctx, doc(), 'q')).toBeNull();
	});

	test('returns null when the download fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('net')));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const ai = useAi(async () => []);
		const { ctx } = fakeCtx();
		expect(await buildPdfPrompt(ctx, doc(), 'q')).toBeNull();
		expect(ai.toMarkdown).not.toHaveBeenCalled();
	});

	test('rejects files over 20 MiB without downloading, accepts exactly 20 MiB', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1])));
		vi.stubGlobal('fetch', fetchMock);
		useAi(async () => [{ name: 'a.pdf', format: 'markdown', data: 'ok' }]);
		const { ctx, getFile } = fakeCtx();

		expect(await buildPdfPrompt(ctx, doc({ file_size: 20 * MIB + 1 }), 'q')).toBeNull();
		expect(getFile).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(await buildPdfPrompt(ctx, doc({ file_size: 20 * MIB }), 'q')).toContain('ok');
	});

	test('returns null without converting when the download response is not OK', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not found', { status: 404 })));
		const ai = useAi(async () => [{ name: 'a.pdf', format: 'markdown', data: 'ok' }]);
		const { ctx } = fakeCtx();
		expect(await buildPdfPrompt(ctx, doc(), 'q')).toBeNull();
		expect(ai.toMarkdown).not.toHaveBeenCalled();
	});

	test('rejects downloaded bytes over 20 MiB when file_size is missing', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array(20 * MIB + 1))));
		const ai = useAi(async () => [{ name: 'a.pdf', format: 'markdown', data: 'ok' }]);
		const { ctx } = fakeCtx();
		expect(await buildPdfPrompt(ctx, doc({ file_size: undefined }), 'q')).toBeNull();
		expect(ai.toMarkdown).not.toHaveBeenCalled();
	});

	test('handles a document without file_size', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1]))));
		useAi(async () => [{ name: 'a.pdf', format: 'markdown', data: 'ok' }]);
		const { ctx } = fakeCtx();
		expect(await buildPdfPrompt(ctx, doc({ file_size: undefined }))).toContain('Pedido: Resuma o documento.');
	});
});

describe('downloadAttachment', () => {
	test('returns the downloaded bytes', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([9, 8, 7])));
		vi.stubGlobal('fetch', fetchMock);
		const { ctx } = fakeCtx();
		const bytes = await downloadAttachment(ctx, { file_id: 'p1', file_unique_id: 'u', width: 1, height: 1, file_size: 10 });
		expect(Array.from(bytes as Uint8Array)).toEqual([9, 8, 7]);
		expect(fetchMock).toHaveBeenCalledWith('https://api.telegram.org/file/botTOKEN/docs/p1.pdf');
	});

	test('rejects declared sizes over 4 MiB without downloading, accepts exactly 4 MiB', async () => {
		const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1])));
		vi.stubGlobal('fetch', fetchMock);
		const { ctx } = fakeCtx();
		expect(await downloadAttachment(ctx, doc({ file_size: 4 * MIB + 1 }))).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(await downloadAttachment(ctx, doc({ file_size: 4 * MIB }))).not.toBeNull();
	});

	test('rejects bytes over 4 MiB when file_size is missing', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array(4 * MIB + 1))));
		const { ctx } = fakeCtx();
		expect(await downloadAttachment(ctx, doc({ file_size: undefined }))).toBeNull();
	});

	test('returns null when the response is not OK', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('err', { status: 500 })));
		const { ctx } = fakeCtx();
		expect(await downloadAttachment(ctx, doc())).toBeNull();
	});

	test('returns null for empty content', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array(0))));
		const { ctx } = fakeCtx();
		expect(await downloadAttachment(ctx, doc())).toBeNull();
	});

	test('returns null when getFile or fetch fail', async () => {
		const failing = { api: { getFile: vi.fn().mockRejectedValue(new Error('x')) } } as unknown as Context;
		expect(await downloadAttachment(failing, doc())).toBeNull();
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('net')));
		const { ctx } = fakeCtx();
		expect(await downloadAttachment(ctx, doc())).toBeNull();
	});
});
