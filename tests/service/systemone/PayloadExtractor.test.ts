import { afterEach, describe, expect, test, vi } from 'vitest';
import { extractPayload, PAYLOAD_FIELDS, type PayloadIntent } from '@/service/systemone/PayloadExtractor.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';

/**
 * Builds a Clairic response with one text answer.
 */
const reply = (name: string, value: unknown, extra: Record<string, unknown> = {}) => ({
	model: 'clairic-flash',
	truncated: false,
	usage: { input_tokens: 10 },
	answers: { [name]: { type: 'text', value, confidence: 0.9, p_null: 0.05, ...extra } },
});

afterEach(() => {
	setSystemOneBinding(null);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe('PAYLOAD_FIELDS', () => {
	test('declares one nullable text field per intent', () => {
		expect(PAYLOAD_FIELDS.generate_image.name).toBe('image_prompt');
		expect(PAYLOAD_FIELDS.web_search.name).toBe('search_query');
		expect(PAYLOAD_FIELDS.reply_audio.name).toBe('spoken_request');
		expect(PAYLOAD_FIELDS.generate_image.spec).toMatchObject({ type: 'text', nullable: true, minLength: 3 });
		expect(PAYLOAD_FIELDS.web_search.spec.minLength).toBe(2);
		expect(PAYLOAD_FIELDS.reply_audio.spec.minLength).toBe(2);
	});
});

describe('extractPayload', () => {
	test.each([
		['generate_image', 'image_prompt', 'gera uma imagem de um gato astronauta', 'um gato astronauta'],
		['web_search', 'search_query', 'pesquisa o preço do dólar hoje', 'preço do dólar hoje'],
		['reply_audio', 'spoken_request', 'responde em áudio quanto é a capital da França', 'capital da França'],
	] as [PayloadIntent, string, string, string][])('sends clairic-flash request and returns payload for %s', async (intent, field, text, value) => {
		const run = vi.fn().mockResolvedValue(reply(field, ` ${value} `));
		setSystemOneBinding({ run });
		expect(await extractPayload(intent, text)).toBe(value);
		expect(run).toHaveBeenCalledTimes(1);
		const [model, body] = run.mock.calls[0];
		expect(model).toBe('@cf/cloudflare/clairic-flash');
		expect(body.model).toBe('clairic-flash');
		expect(body.state).toBe(`Message: ${text}`);
		expect(Object.keys(body.fields)).toEqual([field]);
		expect(body.fields[field]).toEqual(PAYLOAD_FIELDS[intent].spec);
	});

	test('truncates the message sent as state to 4000 characters', async () => {
		const run = vi.fn().mockResolvedValue(reply('search_query', 'abc'));
		setSystemOneBinding({ run });
		await extractPayload('web_search', 'x'.repeat(9000));
		expect((run.mock.calls[0][1].state as string).length).toBeLessThan(4100);
	});

	test('returns null on low confidence, high p_null, null value or too short value', async () => {
		for (const answer of [
			reply('search_query', 'abc', { confidence: 0.5 }),
			reply('search_query', 'abc', { p_null: 0.6 }),
			reply('search_query', null),
			reply('search_query', 'a'),
		]) {
			setSystemOneBinding({ run: vi.fn().mockResolvedValue(answer) });
			expect(await extractPayload('web_search', 'pesquisa abc')).toBeNull();
		}
	});

	test('enforces minLength 3 for images', async () => {
		setSystemOneBinding({ run: vi.fn().mockResolvedValue(reply('image_prompt', 'ab')) });
		expect(await extractPayload('generate_image', 'desenha ab')).toBeNull();
	});

	test('returns null without calling the binding for blank text', async () => {
		const run = vi.fn();
		setSystemOneBinding({ run });
		expect(await extractPayload('web_search', '   ')).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	test('returns null when no binding is registered', async () => {
		expect(await extractPayload('web_search', 'pesquisa algo')).toBeNull();
	});

	test('returns null when the binding throws or returns garbage', async () => {
		setSystemOneBinding({ run: vi.fn().mockRejectedValue(new Error('boom')) });
		expect(await extractPayload('web_search', 'pesquisa algo')).toBeNull();
		setSystemOneBinding({ run: vi.fn().mockResolvedValue({ nope: true }) });
		expect(await extractPayload('web_search', 'pesquisa algo')).toBeNull();
	});

	test('returns null when the routing feature is disabled', async () => {
		vi.stubEnv('SYSTEM_ONE_DISABLED_FEATURES', 'routing');
		const run = vi.fn().mockResolvedValue(reply('search_query', 'abc'));
		setSystemOneBinding({ run });
		expect(await extractPayload('web_search', 'pesquisa abc')).toBeNull();
		expect(run).not.toHaveBeenCalled();
	});

	test('returns null for an unknown intent', async () => {
		setSystemOneBinding({ run: vi.fn() });
		expect(await extractPayload('bogus' as PayloadIntent, 'texto')).toBeNull();
	});
});
