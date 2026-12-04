import { SYSTEM_ONE_LIMITS, SYSTEM_ONE_MODELS } from '@/config/systemOne.ts';
import { acceptText, trimForState } from '@/service/systemone/SystemOneAnswers.ts';
import { runClairic } from '@/service/systemone/SystemOneClient.ts';
import type { ClairicTextField } from '@/service/systemone/types.ts';

/**
 * Intents whose payload is extracted from a natural-language request.
 */
export type PayloadIntent = 'generate_image' | 'web_search' | 'reply_audio';

/**
 * Clairic text field (one pass each) used to extract the payload of every routed intent.
 */
export const PAYLOAD_FIELDS: Record<PayloadIntent, { name: string; spec: ClairicTextField }> = {
	generate_image: {
		name: 'image_prompt',
		spec: {
			type: 'text',
			nullable: true,
			minLength: 3,
			instructions:
				"Description of the image to generate: subject, scene and style, without the request wording (e.g. without 'generate an image of' / 'gera uma imagem de')",
		},
	},
	web_search: {
		name: 'search_query',
		spec: {
			type: 'text',
			nullable: true,
			minLength: 2,
			instructions: "The search query that answers the user's question, without greetings or the request to search",
		},
	},
	reply_audio: {
		name: 'spoken_request',
		spec: {
			type: 'text',
			nullable: true,
			minLength: 2,
			instructions: 'The question or request to be answered, without the instruction to reply by audio or voice',
		},
	},
};

/**
 * Extracts the payload of a routed intent (image prompt, search query or spoken request) with clairic-flash.
 * Never throws.
 *
 * @param intent - Routed intent.
 * @param text - Full user message.
 * @returns The extracted payload, or null when the caller should use the full message.
 */
export async function extractPayload(intent: PayloadIntent, text: string): Promise<string | null> {
	const field = PAYLOAD_FIELDS[intent];
	if (!field || !text.trim()) return null;
	const response = await runClairic('routing', SYSTEM_ONE_MODELS.clairicFlash, {
		state: `Message: ${trimForState(text, SYSTEM_ONE_LIMITS.triageMessageChars)}`,
		fields: { [field.name]: field.spec },
	});
	if (!response) return null;
	return acceptText(response.answers[field.name], { minLength: field.spec.minLength });
}
