import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockEnv } from '../../test_helpers.ts';

const TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token';

async function load() {
	vi.resetModules();
	const Base = (await import('@/service/openai/OpenAIService.ts')).default;
	const Svc = (await import('@/service/openai/GithubCopilotService.ts')).default;
	return { Base, Svc };
}

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);

let logSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

describe('GithubCopilotService', () => {
	beforeEach(() => {
		mockEnv({ COPILOT_GITHUB_TOKEN: 'gh-token' });
		logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	test('constructor configures Copilot endpoint, github token and default model', async () => {
		const { Svc } = await load();
		const svc = new Svc() as any;
		expect(svc.model).toBe('gpt-5-mini');
		expect(svc.openai.apiKey).toBe('gh-token');
		expect(svc.openai.baseURL).toBe('https://api.githubcopilot.com');
		expect((new Svc('x') as any).model).toBe('x');
	});

	test('generateText fetches token with auth headers, swaps client and delegates', async () => {
		const { Base, Svc } = await load();
		const exp = Math.floor(Date.now() / 1000) + 600;
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ token: 'cop-tok', expires_at: exp }));
		const result = { reader: undefined } as any;
		const base = vi.spyOn(Base.prototype, 'generateText').mockResolvedValue(result);
		const svc = new Svc() as any;
		const out = await svc.generateText('u', undefined, 'hi');
		expect(out).toBe(result);
		expect(base).toHaveBeenCalledWith('u', '', 'hi');
		expect(fetchSpy).toHaveBeenCalledWith(TOKEN_URL, {
			method: 'GET',
			headers: {
				Authorization: 'token gh-token',
				'Editor-Version': 'vscode/1.95.0',
				'User-Agent': 'GitHubCopilotChat/0.22.4',
				Accept: 'application/json',
			},
		});
		expect(svc.openai.apiKey).toBe('cop-tok');
		expect(svc.openai.baseURL).toBe('https://api.individual.githubcopilot.com');
	});

	test('cached token is reused until expiry, then refetched', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-04T00:00:00Z'));
		const { Base, Svc } = await load();
		const exp = Math.floor(Date.now() / 1000) + 100;
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ token: 't', expires_at: exp }));
		vi.spyOn(Base.prototype, 'generateText').mockResolvedValue({} as any);
		const svc = new Svc();
		await svc.generateText('u', '', 'a');
		await svc.generateText('u', '', 'b');
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		expect(logSpy).toHaveBeenCalledWith('Using cached Copilot token');
		vi.setSystemTime(new Date(exp * 1000 + 1));
		await svc.generateText('u', '', 'c');
		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	test('token without expires_at is returned but not cached', async () => {
		const { Base, Svc } = await load();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ token: 'noexp' }));
		vi.spyOn(Base.prototype, 'generateText').mockResolvedValue({} as any);
		const svc = new Svc() as any;
		await svc.generateText('u', '', 'a');
		expect(svc.openai.apiKey).toBe('noexp');
		await svc.generateText('u', '', 'b');
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(logSpy).toHaveBeenCalledWith('No expiration info, token will not be cached');
	});

	test('non-ok response falls back to the original client with a warning', async () => {
		const { Base, Svc } = await load();
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('no', { status: 401, statusText: 'Unauthorized' }));
		const base = vi.spyOn(Base.prototype, 'generateText').mockResolvedValue({} as any);
		const svc = new Svc() as any;
		await svc.generateText('u', '', 'p');
		expect(base).toHaveBeenCalledTimes(1);
		expect(svc.openai.apiKey).toBe('gh-token');
		const [msg, err] = warnSpy.mock.calls[0];
		expect(msg).toBe('Failed to authenticate with GitHub Copilot, using fallback token:');
		expect(err.message).toBe('Failed to get Copilot token: 401 Unauthorized');
	});

	test('response without token falls back with explicit error', async () => {
		const { Base, Svc } = await load();
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({}));
		vi.spyOn(Base.prototype, 'generateText').mockResolvedValue({} as any);
		await new Svc().generateText('u', '', 'p');
		expect(warnSpy.mock.calls[0][1].message).toBe('Copilot API response does not contain a valid token');
	});

	test('missing github token falls back with "GitHub token is required"', async () => {
		mockEnv({ COPILOT_GITHUB_TOKEN: '' });
		const { Base, Svc } = await load();
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const base = vi.spyOn(Base.prototype, 'generateText').mockResolvedValue({} as any);
		await new Svc().generateText('u', '', 'p');
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(base).toHaveBeenCalled();
		expect(warnSpy.mock.calls[0][1].message).toBe('GitHub token is required');
	});

	test('generateTextFromImage authenticates then delegates with flag true', async () => {
		const { Base, Svc } = await load();
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ token: 'img-tok' }));
		const result = {} as any;
		const base = vi.spyOn(Base.prototype, 'generateTextFromImage').mockResolvedValue(result);
		const photos = [Promise.resolve('url')];
		const svc = new Svc() as any;
		expect(await svc.generateTextFromImage('u', 'q', photos, 'p')).toBe(result);
		expect(base).toHaveBeenCalledWith('u', 'q', photos, 'p', true);
		expect(svc.openai.apiKey).toBe('img-tok');
	});
});
