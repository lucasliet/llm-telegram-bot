import { afterEach, describe, expect, test } from 'vitest';
import { cloudflareModels } from '@/config/models.ts';
import { setWorkersAi } from '@/config/WorkersAi.ts';
import CloudFlareService from '@/service/openai/CloudFlareService.ts';

afterEach(() => {
	setWorkersAi(null);
});

describe('CloudFlareService (cobertura adicional)', () => {
	test('usa o modelo de texto e 128000 tokens por padrão, com tools habilitadas', () => {
		// When
		const service = new CloudFlareService() as any;

		// Then
		expect(service.model).toEqual(cloudflareModels.textModel);
		expect(service.maxTokens).toBe(128000);
		expect(service.supportTools).toBe(true);
	});

	test('aceita modelo e maxTokens customizados', () => {
		// When
		const service = new CloudFlareService('@cf/custom/model', 4096) as any;

		// Then
		expect(service.model).toBe('@cf/custom/model');
		expect(service.maxTokens).toBe(4096);
	});

	test('erro do binding que não é Error vira a mensagem em string', async () => {
		// Given
		setWorkersAi({
			run: () => Promise.reject('quota exceeded'),
			toMarkdown: () => Promise.resolve([]),
		});

		// When / Then
		await expect(new CloudFlareService().generateText('user:cf-nonerror', '', 'oi')).rejects.toThrow('quota exceeded');
	});

	test('envia o modelo configurado ao binding sem repassá-lo nos inputs', async () => {
		// Given
		const calls: { model: string; inputs: Record<string, any> }[] = [];
		setWorkersAi({
			run: (model, inputs) => {
				calls.push({ model, inputs });
				return Promise.resolve(new Response('data: [DONE]\n\n').body);
			},
			toMarkdown: () => Promise.resolve([]),
		});

		// When
		await new CloudFlareService('@cf/custom/model', 2048).generateText('user:cf-model', '', 'oi');

		// Then
		expect(calls[0].model).toBe('@cf/custom/model');
		expect(calls[0].inputs.max_tokens).toBe(2048);
	});
});
