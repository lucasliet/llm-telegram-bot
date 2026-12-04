import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockEnv } from '../../test_helpers.ts';

describe('GeminiService and PerplexityService', () => {
	beforeEach(() => {
		mockEnv({ GEMINI_API_KEY: 'gem-key', PERPLEXITY_API_KEY: 'pplx-key' });
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('Gemini uses the Gemini OpenAI-compatible endpoint, default model and key', async () => {
		const Gemini = (await import('@/service/openai/GeminiService.ts')).default;
		const svc = new Gemini() as any;
		expect(svc.model).toBe('gemini-2.5-flash');
		expect(svc.openai.apiKey).toBe('gem-key');
		expect(svc.openai.baseURL).toBe('https://generativelanguage.googleapis.com/v1beta/openai/');
		expect(new Gemini('custom')['model' as never]).toBe('custom');
	});

	test('Gemini.generateTextFromImage delegates to base class with flag true', async () => {
		const Base = (await import('@/service/openai/OpenAIService.ts')).default;
		const Gemini = (await import('@/service/openai/GeminiService.ts')).default;
		const result = { reader: undefined } as any;
		const spy = vi.spyOn(Base.prototype, 'generateTextFromImage').mockResolvedValue(result);
		const photos = [Promise.resolve('u')];
		const out = await new Gemini().generateTextFromImage('k', 'q', photos, 'p');
		expect(out).toBe(result);
		expect(spy).toHaveBeenCalledWith('k', 'q', photos, 'p', true);
	});

	test('Perplexity picks text model for /perplexity', async () => {
		const Perplexity = (await import('@/service/openai/PerplexityService.ts')).default;
		const svc = new Perplexity('/perplexity') as any;
		expect(svc.model).toBe('sonar');
		expect(svc.maxTokens).toBe(1000);
		expect(svc.supportTools).toBe(false);
		expect(svc.openai.baseURL).toBe('https://api.perplexity.ai');
		expect(svc.openai.apiKey).toBe('pplx-key');
	});

	test('Perplexity picks reasoning model for /perplexityreasoning', async () => {
		const Perplexity = (await import('@/service/openai/PerplexityService.ts')).default;
		expect((new Perplexity('/perplexityreasoning') as any).model).toBe('sonar-reasoning-pro');
	});
});
