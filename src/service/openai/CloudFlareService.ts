import OpenAi from 'openai';
import OpenAiService from '@/service/openai/OpenAIService.ts';
import { cloudflareModels } from '@/config/models.ts';
import { getWorkersAi } from '@/config/WorkersAi.ts';
import { StreamReplyResponse } from '@/util/ChatConfigUtil.ts';
import { decodeBase64, encodeBase64 } from 'base64';

const { imageModel, sttModel, textModel } = cloudflareModels;

const CLOUDFLARE_MAX_TOKENS = 128000;
const IMAGE_SIDE_PIXELS = '1024';

/**
 * Serve an OpenAI SDK chat completion request through the Workers AI binding,
 * which accepts the Chat Completions format and answers in it (as SSE when streaming).
 * Binding failures become an error response so the SDK reports the original message.
 * @param _url - Ignored, the binding needs no endpoint
 * @param init - Request carrying the Chat Completions JSON body
 * @returns Response in the format the OpenAI SDK expects
 */
async function runChatCompletion(_url: string | URL | Request, init?: RequestInit): Promise<Response> {
	try {
		const { model, ...inputs } = JSON.parse(String(init?.body));
		const result = await getWorkersAi().run(model, inputs);
		return inputs.stream ? new Response(result as ReadableStream, { headers: { 'content-type': 'text/event-stream' } }) : Response.json(result);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return Response.json({ error: { message } }, { status: 500 });
	}
}

class CloudFlareService extends OpenAiService {
	constructor(
		model: string = textModel,
		maxTokens: number = CLOUDFLARE_MAX_TOKENS,
	) {
		super(
			new OpenAi({ apiKey: 'workers-ai-binding', fetch: runChatCompletion, maxRetries: 0 }),
			model,
			true,
			maxTokens,
		);
	}

	/**
	 * Generate text from images, inlining them as base64 because Workers AI should not be handed Telegram file URLs, which hold the bot token.
	 * @param userKey - User identifier for chat history
	 * @param quote - Optional quote to include in context
	 * @param photosUrl - Promises resolving to the photo URLs
	 * @param prompt - Text prompt to accompany the images
	 * @returns Streaming reply
	 */
	override generateTextFromImage(
		userKey: string,
		quote: string = '',
		photosUrl: Promise<string>[],
		prompt: string,
	): Promise<StreamReplyResponse> {
		return super.generateTextFromImage(userKey, quote, photosUrl, prompt, true);
	}

	/**
	 * Generate an image with the Workers AI image model, which only accepts multipart input.
	 * Named differently from OpenAiService.generateImage because the return type differs (Uint8Array vs string[]).
	 * @param prompt - Text prompt describing the desired image
	 * @returns Generated image bytes
	 */
	async generateImageBinary(prompt: string): Promise<Uint8Array> {
		const form = new FormData();
		form.append('prompt', prompt);
		form.append('width', IMAGE_SIDE_PIXELS);
		form.append('height', IMAGE_SIDE_PIXELS);
		const multipart = new Response(form);

		const { image } = await getWorkersAi().run(imageModel, {
			multipart: { body: multipart.body, contentType: multipart.headers.get('content-type') },
		}) as { image?: string };

		if (!image) {
			throw new Error('O modelo de imagem da Cloudflare não retornou nenhuma imagem');
		}

		return decodeBase64(image);
	}

	/**
	 * Transcribe audio to text with the Workers AI speech recognition model.
	 * @param audioFile - Promise resolving to the audio bytes
	 * @param _audioFileUrl - Unused, matches parent signature for compatibility
	 * @returns Transcribed text
	 */
	override async transcribeAudio(
		audioFile: Promise<Uint8Array>,
		_audioFileUrl?: string,
	): Promise<string> {
		const { text } = await getWorkersAi().run(sttModel, { audio: encodeBase64(await audioFile) }) as { text: string };

		return text;
	}

	/**
	 * Convert files to Markdown with the Workers AI markdown conversion.
	 * @param fileDataList - Array of file data with content and fileName
	 * @returns Markdown of every file, separated by blank lines
	 */
	async transcribeFile(
		fileDataList: { content: Promise<Uint8Array>; fileName: string }[],
	): Promise<string> {
		const files = await Promise.all(
			fileDataList.map(async ({ content, fileName }) => ({ name: fileName, blob: new Blob([new Uint8Array(await content)]) })),
		);

		const conversions = await getWorkersAi().toMarkdown(files);
		const failed = conversions.find(({ format }) => format === 'error');
		if (failed) {
			throw new Error(`Falha ao converter ${failed.name} para markdown: ${failed.error}`);
		}

		return conversions.map(({ data }) => data).join('\n\n');
	}
}

export default CloudFlareService;
