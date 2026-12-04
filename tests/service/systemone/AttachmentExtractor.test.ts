import { afterEach, describe, expect, test, vi } from 'vitest';
import { attachmentMaxTotalBytes, countPdfPages, extractFromAttachment, formatAttachmentAnswer } from '@/service/systemone/AttachmentExtractor.ts';
import { toBase64 } from '@/service/systemone/SystemOneAnswers.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';
import type { ClairicAnswer } from '@/service/systemone/types.ts';

const MAX = 4 * 1024 * 1024;
const png = new Uint8Array([1, 2, 3, 4]);
const pdf = new Uint8Array([37, 80, 68, 70]);

interface Overrides {
	found?: Partial<ClairicAnswer>;
	answer?: Partial<ClairicAnswer>;
	items?: Partial<ClairicAnswer>;
}

/**
 * Builds a Clairic response for the three attachment fields.
 */
function response(o: Overrides = {}) {
	return {
		model: 'clairic',
		truncated: false,
		usage: { input_tokens: 10, output_tokens: 5 },
		answers: {
			found: { type: 'boolean', value: true, confidence: 0.9, ...o.found },
			answer: { type: 'text', value: 'R$ 42,00', confidence: 0.9, p_null: 0.05, ...o.answer },
			items: { type: 'list', value: [], confidences: [], ...o.items },
		},
	};
}

/**
 * Registers a fake binding that returns the given response and exposes its mock.
 */
function useBinding(result: unknown) {
	const run = vi.fn().mockResolvedValue(result);
	setSystemOneBinding({ run });
	return run;
}

afterEach(() => {
	setSystemOneBinding(null);
	vi.restoreAllMocks();
});

describe('extractFromAttachment request', () => {
	test('sends an image with the question, fields and clairic selector', async () => {
		const run = useBinding(response());
		const result = await extractFromAttachment({ question: '  Qual o total?  ', images: [{ bytes: png, mimeType: 'image/jpeg' }] });
		expect(result).toEqual({ answer: 'R$ 42,00', items: [] });
		const [model, body] = run.mock.calls[0];
		expect(model).toBe('@cf/cloudflare/clairic');
		expect(body.model).toBe('clairic');
		expect(body.state).toBe('Question: Qual o total?');
		expect(body.images).toEqual([{ content_type: 'image/jpeg', base64: toBase64(png) }]);
		expect(body.documents).toBeUndefined();
		expect(Object.keys(body.fields)).toEqual(['found', 'answer', 'items']);
		expect(body.fields.found).toMatchObject({ type: 'boolean' });
		expect(body.fields.answer).toMatchObject({ type: 'text', nullable: true });
		expect(body.fields.items).toMatchObject({ type: 'list', items: 'text', max_items: 30 });
	});

	test('sends a pdf as a document without images', async () => {
		const run = useBinding(response());
		await extractFromAttachment({ question: 'Datas?', pdfs: [{ bytes: pdf }] });
		const body = run.mock.calls[0][1];
		expect(body.documents).toEqual([{ content_type: 'application/pdf', base64: toBase64(pdf) }]);
		expect(body.images).toBeUndefined();
	});

	test('truncates a long question to 1000 characters', async () => {
		const run = useBinding(response());
		await extractFromAttachment({ question: 'x'.repeat(5000), pdfs: [{ bytes: pdf }] });
		expect(run.mock.calls[0][1].state).toHaveLength('Question: '.length + 1000);
	});
});

describe('extractFromAttachment limits', () => {
	test.each([
		['no attachments', { question: 'q' }],
		['empty question', { question: '   ', pdfs: [{ bytes: pdf }] }],
		['more than 4 attachments', { question: 'q', images: Array(3).fill({ bytes: png, mimeType: 'image/png' }), pdfs: [{ bytes: pdf }, { bytes: pdf }] }],
		['oversized image', { question: 'q', images: [{ bytes: new Uint8Array(MAX + 1), mimeType: 'image/png' }] }],
		['oversized pdf', { question: 'q', pdfs: [{ bytes: new Uint8Array(MAX + 1) }] }],
		['empty image', { question: 'q', images: [{ bytes: new Uint8Array(0), mimeType: 'image/png' }] }],
		['empty pdf', { question: 'q', pdfs: [{ bytes: new Uint8Array(0) }] }],
	])('returns null without calling Clairic for %s', async (_name, input) => {
		const run = useBinding(response());
		expect(await extractFromAttachment(input)).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	test('accepts attachments exactly at the size limit', async () => {
		const run = useBinding(response());
		const result = await extractFromAttachment({ question: 'q', pdfs: [{ bytes: new Uint8Array(MAX) }] });
		expect(result).not.toBeNull();
		expect(run).toHaveBeenCalledOnce();
	});

	test('rejects when images plus pdfs exceed 8 MiB in total, accepts exactly 8 MiB', async () => {
		const run = useBinding(response());
		const half = new Uint8Array(MAX);
		expect(attachmentMaxTotalBytes).toBe(8 * 1024 * 1024);
		expect(
			await extractFromAttachment({ question: 'q', images: [{ bytes: half, mimeType: 'image/png' }], pdfs: [{ bytes: new Uint8Array(MAX + 1) }] }),
		).toBeNull();
		expect(run).not.toHaveBeenCalled();
		expect(await extractFromAttachment({ question: 'q', images: [{ bytes: half, mimeType: 'image/png' }], pdfs: [{ bytes: half }] })).not.toBeNull();
		expect(run).toHaveBeenCalledTimes(1);
	});

	test('rejects unsupported image mime types without calling Clairic and accepts png, jpeg and webp', async () => {
		const run = useBinding(response());
		for (const mimeType of ['image/gif', 'image/heic', 'application/pdf']) {
			expect(await extractFromAttachment({ question: 'q', images: [{ bytes: png, mimeType }] })).toBeNull();
		}
		expect(run).not.toHaveBeenCalled();
		for (const mimeType of ['image/png', 'image/jpeg', 'image/webp']) {
			expect(await extractFromAttachment({ question: 'q', images: [{ bytes: png, mimeType }] })).not.toBeNull();
		}
		expect(run).toHaveBeenCalledTimes(3);
	});

	test('returns null when no binding is registered', async () => {
		expect(await extractFromAttachment({ question: 'q', pdfs: [{ bytes: pdf }] })).toBeNull();
	});

	test('returns null when the binding fails', async () => {
		setSystemOneBinding({ run: vi.fn().mockRejectedValue(new Error('boom')) });
		expect(await extractFromAttachment({ question: 'q', pdfs: [{ bytes: pdf }] })).toBeNull();
	});
});

/**
 * Builds PDF-like bytes with the given number of page objects and a page tree.
 */
function fakePdf(pages: number): Uint8Array {
	const objects = Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj\n<< /Type /Page /Parent 2 0 R >>\nendobj\n`).join('');
	return new TextEncoder().encode(`%PDF-1.4\n2 0 obj\n<< /Type /Pages /Count ${pages} >>\nendobj\n${objects}%%EOF`);
}

describe('PDF page limits', () => {
	test('countPdfPages counts /Type /Page objects and ignores /Type /Pages and /Type /PageLabels', () => {
		expect(countPdfPages(fakePdf(3))).toBe(3);
		expect(countPdfPages(new TextEncoder().encode('<< /Type /Pages >> << /Type/Page >> << /Type /PageLabels >>'))).toBe(1);
		expect(countPdfPages(pdf)).toBe(0);
	});

	test('skips extraction without calling Clairic when pages exceed 4', async () => {
		const run = useBinding(response());
		expect(await extractFromAttachment({ question: 'Total?', pdfs: [{ bytes: fakePdf(5) }] })).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	test('accepts exactly 4 pages', async () => {
		const run = useBinding(response());
		expect(await extractFromAttachment({ question: 'Total?', pdfs: [{ bytes: fakePdf(4) }] })).not.toBeNull();
		expect(run).toHaveBeenCalledTimes(1);
	});

	test('counts images together with pages', async () => {
		const run = useBinding(response());
		expect(
			await extractFromAttachment({
				question: 'Total?',
				pdfs: [{ bytes: fakePdf(3) }],
				images: [
					{ bytes: png, mimeType: 'image/png' },
					{ bytes: png, mimeType: 'image/png' },
				],
			}),
		).toBeNull();
		expect(run).not.toHaveBeenCalled();
		expect(await extractFromAttachment({ question: 'Total?', pdfs: [{ bytes: fakePdf(3) }], images: [{ bytes: png, mimeType: 'image/png' }] })).not.toBeNull();
	});
});

describe('extractFromAttachment acceptance', () => {
	const input = { question: 'q', pdfs: [{ bytes: pdf }] };

	test('rejects found=false and low found confidence', async () => {
		useBinding(response({ found: { value: false } }));
		expect(await extractFromAttachment(input)).toBeNull();
		useBinding(response({ found: { confidence: 0.59 } }));
		expect(await extractFromAttachment(input)).toBeNull();
	});

	test('accepts found at confidence 0.6', async () => {
		useBinding(response({ found: { confidence: 0.6 } }));
		expect(await extractFromAttachment(input)).toEqual({ answer: 'R$ 42,00', items: [] });
	});

	test('rejects when neither a confident answer nor items exist', async () => {
		useBinding(response({ answer: { value: null, p_null: 0.9 } }));
		expect(await extractFromAttachment(input)).toBeNull();
	});

	test('rejects an answer with high p_null or low confidence and no items', async () => {
		useBinding(response({ answer: { p_null: 0.5 } }));
		expect(await extractFromAttachment(input)).toBeNull();
		useBinding(response({ answer: { confidence: 0.59 } }));
		expect(await extractFromAttachment(input)).toBeNull();
	});

	test('accepts items alone when the answer is rejected, dropping low-confidence items', async () => {
		useBinding(response({ answer: { value: null, p_null: 0.9 }, items: { value: ['a', 'b', 'c'], confidences: [0.9, 0.49, 0.5] } }));
		expect(await extractFromAttachment(input)).toEqual({ answer: null, items: ['a', 'c'] });
	});

	test('returns both answer and items when both pass', async () => {
		useBinding(response({ items: { value: ['01/02', '03/04'], confidences: [0.8, 0.8] } }));
		expect(await extractFromAttachment(input)).toEqual({ answer: 'R$ 42,00', items: ['01/02', '03/04'] });
	});

	test('returns null when the response fails client validation', async () => {
		useBinding({ model: 'clairic', answers: {} });
		expect(await extractFromAttachment(input)).toBeNull();
	});
});

describe('formatAttachmentAnswer', () => {
	test('formats answer, bullets and footer', () => {
		expect(formatAttachmentAnswer({ answer: 'R$ 42,00', items: ['a', 'b'] })).toBe('R$ 42,00\n\n- a\n- b\n\n_extraído automaticamente_');
	});

	test('omits the answer when null', () => {
		expect(formatAttachmentAnswer({ answer: null, items: ['a'] })).toBe('- a\n\n_extraído automaticamente_');
	});

	test('omits the bullets when there are no items', () => {
		expect(formatAttachmentAnswer({ answer: 'x', items: [] })).toBe('x\n\n_extraído automaticamente_');
	});
});
