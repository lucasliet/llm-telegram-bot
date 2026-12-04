import { geminiModels } from '@/config/models.ts';
import VertexAiService from '@/service/openai/VertexAiService.ts';
import { createVisionHandler } from './HandlerUtils.ts';

const modelMap = {
	gemini: geminiModels.geminiFlash,
};

/**
 * Handles requests for Vertex AI models
 */
export const handleVertex = createVisionHandler({
	modelMap,
	createService: (model) => new VertexAiService(model),
});
