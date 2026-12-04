import { afterEach, expect, test, vi } from 'vitest';
import '@/service/TelegramService.ts';
import { geminiModels } from '@/config/models.ts';
import { handleVertex } from '@/handlers/VertexHandler.ts';
import VertexAiService from '@/service/openai/VertexAiService.ts';
import { mockEnv } from '../test_helpers.ts';

const envKeys = ['VERTEX_CREDENTIALS_BASE64', 'VERTEX_PROJECT_ID'];
const savedEnv: Record<string, string | undefined> = {};
for (const k of envKeys) savedEnv[k] = process.env[k];

afterEach(() => {
	vi.restoreAllMocks();
	for (const k of envKeys) {
		if (savedEnv[k] === undefined) delete process.env[k];
		else process.env[k] = savedEnv[k];
	}
});

test('handleVertex usa o modelo gemini flash e faz stream da resposta', async () => {
	mockEnv({
		VERTEX_CREDENTIALS_BASE64: btoa(JSON.stringify({ client_id: 'a', client_secret: 'b', refresh_token: 'c' })),
		VERTEX_PROJECT_ID: 'proj',
	});
	vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ access_token: 'tok' })));
	const response: any = { reader: new ReadableStream().getReader(), onComplete: undefined, responseMap: (s: string) => s };
	const models: unknown[] = [];
	const generateText = vi.spyOn(VertexAiService.prototype, 'generateText').mockImplementation(function (this: any) {
		models.push(this.model);
		return Promise.resolve(response);
	});
	const ctx: any = {
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', contextMessage: 'gemini: oi', quote: 'q' })),
		streamReply: vi.fn(() => Promise.resolve()),
	};
	await handleVertex(ctx);
	expect(generateText).toHaveBeenCalledWith('user:1', 'q', 'oi');
	expect(models).toEqual([`google/${geminiModels.geminiFlash}`]);
	expect(ctx.streamReply).toHaveBeenCalledWith(response);
});
