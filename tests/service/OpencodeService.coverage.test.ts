import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { opencodeModels } from '@/config/models.ts';
import OpenAiService from '@/service/openai/OpenAIService.ts';
import OpencodeService, { buildOpencodeHeaders, OPENCODE_BASE_URL, OPENCODE_SESSION_HEADER } from '@/service/openai/OpencodeService.ts';
import { mockEnv } from '../test_helpers.ts';

const ENV_KEYS = ['OPENCODE_API_KEY', 'OPENCODE_BASE_URL'] as const;
let originalEnv: Record<string, string | undefined> = {};

beforeEach(() => {
	originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
});

afterEach(() => {
	vi.restoreAllMocks();
	for (const key of ENV_KEYS) {
		if (originalEnv[key] === undefined) Reflect.deleteProperty(process.env, key);
		else process.env[key] = originalEnv[key];
	}
});

describe('OpencodeService (cobertura adicional)', () => {
	test('exporta a URL base do OpenCode Go', () => {
		expect(OPENCODE_BASE_URL).toBe('https://opencode.ai/zen/go/v1');
	});

	test('usa a chave e a URL base do ambiente', () => {
		// Given
		mockEnv({ OPENCODE_API_KEY: 'key-1', OPENCODE_BASE_URL: 'https://custom.example/v1' });

		// When
		const service = new OpencodeService(opencodeModels.mimo, 'op') as any;

		// Then
		expect(service.openai.apiKey).toBe('key-1');
		expect(service.openai.baseURL).toBe('https://custom.example/v1');
	});

	test('sem variáveis de ambiente usa chave vazia e a URL padrão', () => {
		// Given
		delete process.env.OPENCODE_API_KEY;
		delete process.env.OPENCODE_BASE_URL;

		// When
		const service = new OpencodeService(opencodeModels.mimo, 'op') as any;

		// Then
		expect(service.openai.apiKey).toBe('');
		expect(service.openai.baseURL).toBe(OPENCODE_BASE_URL);
	});

	test('generateTextFromImage reaplica a sessão estável e delega com fotos em base64', async () => {
		// Given
		const result = { reader: undefined } as any;
		const base = vi.spyOn(OpenAiService.prototype, 'generateTextFromImage').mockResolvedValue(result);
		const service = new OpencodeService(opencodeModels.mimo, 'op-before') as any;
		const photos = [Promise.resolve('http://a/1.png')];

		// When
		const out = await service.generateTextFromImage('user:1', 'quote', photos, 'prompt');

		// Then
		expect(out).toBe(result);
		expect(base).toHaveBeenCalledWith('user:1', 'quote', photos, 'prompt', true);
		expect(service.getOperationId()).not.toBe('op-before');
		expect(service.openai._options.defaultHeaders).toMatchObject(buildOpencodeHeaders(service.getOperationId()));
		expect(service.openai._options.defaultHeaders[OPENCODE_SESSION_HEADER]).toBe(service.getOperationId());
	});

	test('generateText delega com os mesmos argumentos', async () => {
		// Given
		const result = { reader: undefined } as any;
		const base = vi.spyOn(OpenAiService.prototype, 'generateText').mockResolvedValue(result);
		const service = new OpencodeService();

		// When
		const out = await service.generateText('user:2', 'q', 'p');

		// Then
		expect(out).toBe(result);
		expect(base).toHaveBeenCalledWith('user:2', 'q', 'p');
	});
});
