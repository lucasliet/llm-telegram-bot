import type { Context } from 'grammy';
import { InputFile } from 'grammy/types';
import { cloudflareModels } from '@/config/models.ts';
import CloudFlareService from '@/service/openai/CloudFlareService.ts';
import { createVisionHandler, replyWithNothingToProcess } from './HandlerUtils.ts';

const CHAT_COMMAND_PATTERN = /^(gemma|qwen):/i;
const IMAGE_COMMAND_PATTERN = /^(cloudflareimage|image):\s*/i;

const handleCloudflareChat = createVisionHandler({
	modelMap: {
		gemma: cloudflareModels.textModel,
		qwen: cloudflareModels.qwenModel,
	},
	defaultCommand: 'gemma',
	createService: (model) => new CloudFlareService(model),
});

/**
 * Reply with an image generated from the prompt
 * @param ctx - Telegram context
 * @param prompt - Description of the desired image
 */
async function replyWithGeneratedImage(ctx: Context, prompt: string): Promise<void> {
	if (!prompt) {
		await replyWithNothingToProcess(ctx);
		return;
	}

	ctx.chatAction = 'upload_photo';
	const image = await new CloudFlareService().generateImageBinary(prompt);
	await ctx.replyWithPhoto(new InputFile(image, 'image.jpg'), { reply_to_message_id: ctx.message?.message_id });
}

/**
 * Handles requests for Cloudflare Workers AI models: image generation commands, otherwise chat (text or photos).
 * The chat prefix is matched in any letter case and handed over in lower case, the form the chat handler strips.
 * @param ctx - Telegram context
 * @param commandMessage - Optional command message override
 */
export function handleCloudflare(ctx: Context, commandMessage?: string): Promise<void> {
	const message = commandMessage || ctx.message?.text || ctx.message?.caption || '';

	if (IMAGE_COMMAND_PATTERN.test(message)) {
		return replyWithGeneratedImage(ctx, message.replace(IMAGE_COMMAND_PATTERN, '').trim());
	}

	return handleCloudflareChat(ctx, message.replace(CHAT_COMMAND_PATTERN, (prefix) => prefix.toLowerCase()) || undefined);
}
