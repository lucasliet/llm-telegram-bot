import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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
		['/gemini', 'VertexAiService', 'gemini-3.8-flash', 1048576],
		['/gpt', 'GithubCopilotService', 'gpt-5-mini', 128000],
		['/zai', 'ZaiService', 'glm-4.7-flash', 128000],
		['/glmflash', 'ZaiService', 'glm-4.7-flash', 128000],
		['/glm', 'ZaiService', null, 128000],
		['/lua', 'LuaVisionService', null, 128000],
		['/other', 'OpenrouterService', null, 128000],
	])('%s maps to %s', async (command, className, model, maxTokens) => {
		const { getServiceForCommand } = await import('@/util/ServiceFactory.ts');
		const { zaiModels, luaModels, openRouterModels } = await import('@/config/models.ts');
		const info = getServiceForCommand(command as any);
		expect(info.service.constructor.name).toBe(className);
		expect(info.maxTokens).toBe(maxTokens);
		const expected = model ?? (command === '/glm' ? zaiModels.standard : command === '/lua' ? luaModels.supreme : openRouterModels.freeModel);
		if (command === '/zai' || command === '/glmflash') {
			expect(info.model).toBe(zaiModels.flash);
		} else {
			expect(info.model).toBe(expected);
		}
	});
});
