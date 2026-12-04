import process from 'node:process';
import { expect, test } from 'vitest';
import { mockEnv } from '../test_helpers.ts';

test(
	'Instantiate OpenAI-related service classes constructors',
	async () => {
		const apiKeys = {
			GEMINI_API_KEY: 'g',
			OPENWEBUI_API_KEY: 'o',
			OPENROUTER_API_KEY: 'r',
			PERPLEXITY_API_KEY: 'p',
			COPILOT_GITHUB_TOKEN: 'c',
		};
		const originalEnv = { ...process.env };
		mockEnv(apiKeys);
		try {
			const Gemini = (await import('../../src/service/openai/GeminiService.ts'))
				.default;
			const OpenWebUI = (
				await import('../../src/service/openai/OpenWebUIService.ts')
			).default;
			const Openrouter = (
				await import('../../src/service/openai/OpenrouterService.ts')
			).default;
			const Perplexity = (
				await import('../../src/service/openai/PerplexityService.ts')
			).default;
			const GithubCopilot = (
				await import('../../src/service/openai/GithubCopilotService.ts')
			).default;
			const Cloudflare = (
				await import('../../src/service/openai/CloudFlareService.ts')
			).default;
			const Opencode = (await import('../../src/service/openai/OpencodeService.ts'))
				.default;

			const g = new (Gemini as any)();
			const w = new (OpenWebUI as any)();
			const r = new (Openrouter as any)();
			const p = new (Perplexity as any)('/perplexity');
			const c = new (GithubCopilot as any)();
			const cf = new (Cloudflare as any)();
			const oc = new (Opencode as any)();

			expect(typeof g).toBe('object');
			expect(typeof w).toBe('object');
			expect(typeof r).toBe('object');
			expect(typeof p).toBe('object');
			expect(typeof c).toBe('object');
			expect(typeof cf).toBe('object');
			expect(typeof oc).toBe('object');
		} finally {
			for (const name of Object.keys(apiKeys)) {
				if (originalEnv[name] === undefined) {
					delete process.env[name];
				} else {
					process.env[name] = originalEnv[name];
				}
			}
		}
	},
);
