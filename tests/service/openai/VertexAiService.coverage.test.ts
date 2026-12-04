import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockEnv } from '../../test_helpers.ts';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const b64 = (o: unknown) => btoa(JSON.stringify(o));
const REFRESH = { client_id: 'cid', client_secret: 'sec', refresh_token: 'rt' };

async function load() {
	const Base = (await import('@/service/openai/OpenAIService.ts')).default;
	const Svc = (await import('@/service/openai/VertexAiService.ts')).default;
	return { Base, Svc };
}
const tokenResponse = (t: string) => new Response(JSON.stringify({ access_token: t }));
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('VertexAiService', () => {
	beforeEach(() => {
		mockEnv({ VERTEX_CREDENTIALS_BASE64: b64(REFRESH), VERTEX_PROJECT_ID: 'my-proj', VERTEX_LOCATION: '' });
	});
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('constructor prefixes model, sets limits and eventually swaps in the refreshed access token', async () => {
		const { Svc } = await load();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(tokenResponse('acc-1'));
		const svc = new Svc() as any;
		expect(svc.model).toBe('google/gemini-2.5-flash-lite');
		expect(svc.maxTokens).toBe(65536);
		expect(svc.supportTools).toBe(true);
		expect(svc.openai.baseURL).toBe('https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/endpoints/openapi');
		await flush();
		expect(svc.openai.apiKey).toBe('acc-1');
		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toBe(TOKEN_URL);
		expect(init.method).toBe('POST');
		expect(init.headers).toEqual({ 'Content-Type': 'application/x-www-form-urlencoded' });
		expect(Object.fromEntries(init.body as URLSearchParams)).toEqual({
			client_id: 'cid',
			client_secret: 'sec',
			refresh_token: 'rt',
			grant_type: 'refresh_token',
		});
	});

	test('uses custom location and model', async () => {
		mockEnv({ VERTEX_LOCATION: 'us-central1' });
		const { Svc } = await load();
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(tokenResponse('x'));
		const svc = new Svc('gemini-x') as any;
		expect(svc.model).toBe('google/gemini-x');
		expect(svc.openai.baseURL).toContain('/locations/us-central1/');
		await flush();
	});

	test('generateText refreshes the token and delegates', async () => {
		const { Base, Svc } = await load();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(tokenResponse('t'));
		const result = {} as any;
		const base = vi.spyOn(Base.prototype, 'generateText').mockResolvedValue(result);
		const svc = new Svc() as any;
		await flush();
		fetchSpy.mockResolvedValue(tokenResponse('fresh'));
		expect(await svc.generateText('u', undefined, 'p')).toBe(result);
		expect(base).toHaveBeenCalledWith('u', '', 'p');
		expect(svc.openai.apiKey).toBe('fresh');
	});

	test('generateTextFromImage refreshes the token and delegates with flag true', async () => {
		const { Base, Svc } = await load();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(tokenResponse('t'));
		const result = {} as any;
		const base = vi.spyOn(Base.prototype, 'generateTextFromImage').mockResolvedValue(result);
		const svc = new Svc() as any;
		await flush();
		fetchSpy.mockResolvedValue(tokenResponse('img'));
		const photos = [Promise.resolve('u')];
		expect(await svc.generateTextFromImage('u', 'q', photos, 'p')).toBe(result);
		expect(base).toHaveBeenCalledWith('u', 'q', photos, 'p', true);
		expect(svc.openai.apiKey).toBe('img');
	});

	test('service account credentials sign a JWT bearer assertion', async () => {
		const pair = (await crypto.subtle.generateKey(
			{ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
			true,
			['sign', 'verify'],
		)) as CryptoKeyPair;
		const der = new Uint8Array(await (crypto.subtle as any).exportKey('pkcs8', pair.privateKey));
		const body64 = btoa(String.fromCharCode(...der)).replace(/(.{64})/g, '$1\n');
		const pem = `-----BEGIN PRIVATE KEY-----\n${body64}\n-----END PRIVATE KEY-----\n`;
		mockEnv({ VERTEX_CREDENTIALS_BASE64: b64({ client_email: 'sa@x.iam', private_key: pem }) });
		const { Svc } = await load();
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(tokenResponse('sa-tok'));
		const svc = new Svc() as any;
		await vi.waitFor(() => expect(svc.openai.apiKey).toBe('sa-tok'));
		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toBe(TOKEN_URL);
		const body = init.body as string;
		expect(body.startsWith('grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=')).toBe(true);
		const [h, p, s] = body.split('assertion=')[1].split('.');
		const dec = (x: string) => JSON.parse(atob(x.replace(/-/g, '+').replace(/_/g, '/')));
		expect(dec(h)).toEqual({ alg: 'RS256', typ: 'JWT' });
		const payload = dec(p);
		expect(payload).toMatchObject({
			iss: 'sa@x.iam',
			sub: 'sa@x.iam',
			aud: TOKEN_URL,
			scope: 'https://www.googleapis.com/auth/cloud-platform',
		});
		expect(payload.exp - payload.iat).toBe(3600);
		const sig = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
		expect(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', pair.publicKey, sig, new TextEncoder().encode(`${h}.${p}`))).toBe(true);
	});

	test('credentials with neither refresh_token nor private_key are rejected', async () => {
		mockEnv({ VERTEX_CREDENTIALS_BASE64: b64({ foo: 1 }) });
		const { Svc } = await load();
		const init = vi.spyOn(Svc.prototype as any, 'initializeAuth').mockResolvedValue(undefined);
		const svc = new Svc();
		expect(init).toHaveBeenCalledTimes(1);
		init.mockRestore();
		await expect(svc.generateText('u', '', 'p')).rejects.toThrow('Invalid credentials format: must contain either refresh_token or private_key');
	});
});
