import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { copilotModels, geminiModels, luaModels, openRouterModels, zaiModels } from '@/config/models.ts';
import { getServiceForCommand } from '@/util/ServiceFactory.ts';
import { mockEnv } from '../test_helpers.ts';

describe('getServiceForCommand', () => {
	beforeEach(() => {
		mockEnv({
			VERTEX_CREDENTIALS_BASE64: btoa(JSON.stringify({ client_id: 'a', client_secret: 'b', refresh_token: 'c' })),
			VERTEX_PROJECT_ID: 'proj',
			COPILOT_GITHUB_TOKEN: 'gh',
			ZAI_API_KEY: 'z',
			OPENROUTER_API_KEY: 'r',
			LUA_API_KEY: 'l',
		});
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ access_token: 'tok' })));
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test.each([
		['/gemini', 'VertexAiService', geminiModels.geminiFlash, 1048576],
		['/gpt', 'GithubCopilotService', copilotModels.gpt5mini, 128000],
		['/zai', 'ZaiService', zaiModels.flash, 128000],
		['/glmflash', 'ZaiService', zaiModels.flash, 128000],
		['/glm', 'ZaiService', zaiModels.standard, 128000],
		['/lua', 'LuaVisionService', luaModels.supreme, 128000],
		['/other', 'OpenrouterService', openRouterModels.freeModel, 128000],
	])('%s maps to %s with model %s', (command, className, model, maxTokens) => {
		const info = getServiceForCommand(command as Parameters<typeof getServiceForCommand>[0]);
		expect(info.service.constructor.name).toBe(className);
		expect(info.model).toBe(model);
		expect(info.maxTokens).toBe(maxTokens);
	});
});
