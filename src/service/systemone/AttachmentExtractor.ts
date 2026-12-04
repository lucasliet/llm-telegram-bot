import { SYSTEM_ONE_LIMITS, SYSTEM_ONE_MODELS, SYSTEM_ONE_THRESHOLDS } from '@/config/systemOne.ts';
import { acceptBoolean, acceptList, acceptText, toBase64, trimForState } from '@/service/systemone/SystemOneAnswers.ts';
import { runClairic } from '@/service/systemone/SystemOneClient.ts';
import type { ClairicDocument, ClairicField, ClairicImage } from '@/service/systemone/types.ts';

/**
 * Attachments handed to the extractor.
 */
export interface AttachmentInput {
	question: string;
	images?: { bytes: Uint8Array; mimeType: string }[];
	pdfs?: { bytes: Uint8Array }[];
}

/**
 * Values read from the attachment.
 */
export interface AttachmentAnswer {
	answer: string | null;
	items: string[];
}

/**
 * Maximum number of images plus PDFs sent in a single Clairic call.
 */
const MAX_ATTACHMENTS = 4;

/**
 * Counts the pages of a PDF by scanning for page objects (`/Type /Page`, not `/Type /Pages`). PDFs that hide their page tree in compressed object streams count as zero.
 *
 * @param bytes - PDF bytes.
 * @returns The number of page objects found.
 */
export function countPdfPages(bytes: Uint8Array): number {
	const text = new TextDecoder('latin1').decode(bytes);
	return text.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
}

/**
 * Maximum combined size, in bytes, of every image and PDF sent in a single Clairic call (8 MiB).
 */
export const attachmentMaxTotalBytes = 8 * 1024 * 1024;

/**
 * MIME types of images accepted by Clairic.
 */
const SUPPORTED_IMAGE_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];

/**
 * Maximum number of characters of the question placed in the state.
 */
const QUESTION_MAX_CHARS = 1000;

/**
 * Minimum confidence of the `found` flag.
 */
const FOUND_MIN_CONFIDENCE = 0.6;

/**
 * Minimum confidence of an extracted passage or value.
 */
const ANSWER_MIN_CONFIDENCE = 0.6;

/**
 * Maximum `p_null` of the extracted passage.
 */
const ANSWER_MAX_P_NULL = 0.5;

/**
 * Footer appended to every formatted answer.
 */
const ATTACHMENT_FOOTER = '_extraído automaticamente_';

/**
 * Clairic fields of the attachment extraction.
 */
const ATTACHMENT_FIELDS: Record<string, ClairicField> = {
	found: { type: 'boolean', instructions: 'Whether the attached image or document contains the answer to the Question' },
	answer: { type: 'text', nullable: true, instructions: 'The exact value or passage that answers the Question, as printed in the attachment' },
	items: {
		type: 'list',
		items: 'text',
		max_items: 30,
		instructions: 'When the Question asks for several values (a list, all items, every date), each value as printed; otherwise empty',
	},
};

/**
 * Reads the answer to a question from photos or PDFs with Clairic.
 *
 * @param input - Question and attachments.
 * @returns The accepted answer, or null when unavailable, over the limits (count, PDF pages plus images above 4, size, total bytes), an unsupported image type, not found or not confident enough.
 */
export async function extractFromAttachment(input: AttachmentInput): Promise<AttachmentAnswer | null> {
	try {
		const images = input.images ?? [];
		const pdfs = input.pdfs ?? [];
		const total = images.length + pdfs.length;
		if (total === 0 || total > MAX_ATTACHMENTS) return null;
		const pages = pdfs.reduce((sum, { bytes }) => sum + countPdfPages(bytes), 0);
		if (pages + images.length > MAX_ATTACHMENTS) return null;
		const maxBytes = SYSTEM_ONE_LIMITS.attachmentMaxBytes;
		const question = input.question.trim();
		if (!question) return null;
		if (images.some(({ bytes }) => bytes.length === 0 || bytes.length > maxBytes)) return null;
		if (pdfs.some(({ bytes }) => bytes.length === 0 || bytes.length > maxBytes)) return null;
		if (images.some(({ mimeType }) => !SUPPORTED_IMAGE_MIME_TYPES.includes(mimeType.toLowerCase()))) return null;
		const totalBytes = [...images, ...pdfs].reduce((sum, { bytes }) => sum + bytes.length, 0);
		if (totalBytes > attachmentMaxTotalBytes) return null;

		const clairicImages: ClairicImage[] = images.map(({ bytes, mimeType }) => ({ content_type: mimeType.toLowerCase(), base64: toBase64(bytes) }));
		const clairicDocuments: ClairicDocument[] = pdfs.map(({ bytes }) => ({ content_type: 'application/pdf', base64: toBase64(bytes) }));
		const response = await runClairic('attachments', SYSTEM_ONE_MODELS.clairic, {
			state: `Question: ${trimForState(question, QUESTION_MAX_CHARS)}`,
			fields: ATTACHMENT_FIELDS,
			images: clairicImages,
			documents: clairicDocuments,
		});
		if (!response) return null;

		if (acceptBoolean(response.answers.found, FOUND_MIN_CONFIDENCE) !== true) return null;
		const answer = acceptText(response.answers.answer, { minConfidence: ANSWER_MIN_CONFIDENCE, maxPNull: ANSWER_MAX_P_NULL });
		const items = acceptList(response.answers.items, SYSTEM_ONE_THRESHOLDS.clairicListItemMinConfidence);
		if (answer === null && items.length === 0) return null;
		return { answer, items };
	} catch {
		return null;
	}
}

/**
 * Formats an extraction as pt-BR Markdown: the answer, the bullet items and a footer.
 *
 * @param answer - Accepted extraction.
 * @returns The reply text.
 */
export function formatAttachmentAnswer(answer: AttachmentAnswer): string {
	const parts: string[] = [];
	if (answer.answer) parts.push(answer.answer);
	if (answer.items.length > 0) parts.push(answer.items.map((item) => `- ${item}`).join('\n'));
	parts.push(ATTACHMENT_FOOTER);
	return parts.join('\n\n');
}
