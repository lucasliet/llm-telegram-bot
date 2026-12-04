import type { Context } from 'grammy';
import type { Document, PhotoSize } from 'grammy/types';
import { SYSTEM_ONE_LIMITS } from '@/config/systemOne.ts';
import CloudFlareService from '@/service/openai/CloudFlareService.ts';
import { trimForState } from '@/service/systemone/SystemOneAnswers.ts';
import { FileUtils } from '@/util/FileUtils.ts';

/**
 * MIME type of PDF documents.
 */
export const PDF_MIME_TYPE = 'application/pdf';

/**
 * Request used when the PDF has no caption.
 */
const DEFAULT_PDF_REQUEST = 'Resuma o documento.';

/**
 * File name used when Telegram does not provide one.
 */
const DEFAULT_PDF_NAME = 'documento.pdf';

/**
 * Downloads a Telegram file, accepting only successful responses.
 *
 * @param url - File URL.
 * @returns The bytes, or null when the response is not OK.
 */
async function fetchTelegramFile(url: string): Promise<Uint8Array | null> {
	const response = await fetch(url);
	if (!response.ok) return null;
	return new Uint8Array(await response.arrayBuffer());
}

/**
 * Whether a Telegram document is a PDF, by MIME type or by file extension.
 *
 * @param document - Telegram document.
 * @returns True for PDFs.
 */
export function isPdfDocument(document: { mime_type?: string; file_name?: string } | undefined): boolean {
	if (!document) return false;
	if (document.mime_type?.toLowerCase() === PDF_MIME_TYPE) return true;
	return !document.mime_type && !!document.file_name?.toLowerCase().endsWith('.pdf');
}

/**
 * Downloads a Telegram PDF, converts it to Markdown with Workers AI and builds the prompt for the regular model path.
 *
 * @param ctx - Telegram context.
 * @param document - PDF document.
 * @param caption - User request attached to the document.
 * @returns The prompt, or null when the binding is missing, the file is too large or the conversion fails.
 */
export async function buildPdfPrompt(ctx: Context, document: Document, caption?: string): Promise<string | null> {
	try {
		if ((document.file_size ?? 0) > SYSTEM_ONE_LIMITS.pdfMaxBytes) return null;
		const name = document.file_name || DEFAULT_PDF_NAME;
		const [url] = await Promise.all(FileUtils.getTelegramFilesUrl(ctx, [document]));
		const bytes = await fetchTelegramFile(url);
		if (!bytes || bytes.length === 0 || bytes.length > SYSTEM_ONE_LIMITS.pdfMaxBytes) return null;
		const markdown = await new CloudFlareService().transcribeFile([{ content: Promise.resolve(bytes), fileName: name }]);
		const text = trimForState(markdown, SYSTEM_ONE_LIMITS.pdfMarkdownChars);
		if (!text.trim()) return null;
		return `Documento "${name}":\n${text}\n\nPedido: ${caption?.trim() || DEFAULT_PDF_REQUEST}`;
	} catch (error) {
		console.error('Erro ao converter PDF para markdown:', error);
		return null;
	}
}

/**
 * Downloads the bytes of a Telegram photo or document.
 *
 * @param ctx - Telegram context.
 * @param file - Photo size or document.
 * @returns The bytes, or null on failure, empty content or more than the attachment limit.
 */
export async function downloadAttachment(ctx: Context, file: PhotoSize | Document): Promise<Uint8Array | null> {
	try {
		const maxBytes = SYSTEM_ONE_LIMITS.attachmentMaxBytes;
		if ((file.file_size ?? 0) > maxBytes) return null;
		const [url] = await Promise.all(FileUtils.getTelegramFilesUrl(ctx, [file]));
		const bytes = await fetchTelegramFile(url);
		return bytes && bytes.length > 0 && bytes.length <= maxBytes ? bytes : null;
	} catch {
		return null;
	}
}
