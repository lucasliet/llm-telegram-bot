import process from 'node:process';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SYSTEM_ONE_MODELS, SYSTEM_ONE_TIMEOUTS_MS } from '@/config/systemOne.ts';
import { hasSystemOneBinding, isSystemOneAvailable, runClairic, runClef, setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';
import type { ClairicRequestInput, ClefQuestions } from '@/service/systemone/types.ts';

const questions = {
	flag: { type: 'noul', instructions: 'is it?' },
	pick: { type: 'choice', instructions: 'which?', criteria: { a: 'A', b: 'B' } },
	rate: { type: 'score', instructions: 'how much?', criteria: ['low', 'high'] },
} as const satisfies ClefQuestions;

const validClefResponse = {
	model: 'clef-flash',
	answers: {
		flag: { type: 'noul', noul: 0.9 },
		pick: { type: 'choice', choice: 'a', probabilities: { a: 0.8, b: 0.2 }, confidence: 0.8 },
		rate: { type: 'score', score: 0.4, legend: { '0': 'low', '1': 'high' }, probabilities: { '0': 0.6, '1': 0.4 }, confidence: 0.6 },
	},
	usage: { input_tokens: 123, output_tokens: 3 },
};

const fields = {
	title: { type: 'text', nullable: true },
	tags: { type: 'list', items: 'text' },
	ok: { type: 'boolean' },
	eta: { type: 'estimate', min: 0, max: 10 },
} as const satisfies ClairicRequestInput['fields'];

const validClairicResponse = {
	model: 'clairic-27b',
	answers: {
		title: { type: 'text', value: 'x', confidence: 0.9, p_null: 0.01 },
		tags: { type: 'list', value: ['a'], confidences: [0.9] },
		ok: { type: 'boolean', value: null, confidence: 0.2 },
		eta: { type: 'estimate', value: 3 },
	},
	truncated: false,
	usage: { input_tokens: 77, output_tokens: 0, passes: 3 },
};

interface Fake {
	run: ReturnType<typeof vi.fn>;
}

function install(impl: (model: string, inputs: Record<string, unknown>) => Promise<unknown>): Fake {
	const fake = { run: vi.fn(impl) };
	setSystemOneBinding(fake);
	return fake;
}

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	setSystemOneBinding(null);
	vi.restoreAllMocks();
	vi.useRealTimers();
	delete process.env.SYSTEM_ONE_ENABLED;
	delete process.env.SYSTEM_ONE_DISABLED_FEATURES;
});

function telemetry(): Record<string, unknown>[] {
	return logSpy.mock.calls.filter((call: unknown[]) => call[0] === '[SystemOne]').map((call: unknown[]) => JSON.parse(call[1] as string));
}

test('binding registration and availability follow the binding and the feature flags', () => {
	expect(hasSystemOneBinding()).toBe(false);
	expect(isSystemOneAvailable('routing')).toBe(false);
	install(async () => ({}));
	expect(hasSystemOneBinding()).toBe(true);
	expect(isSystemOneAvailable('routing')).toBe(true);
	process.env.SYSTEM_ONE_DISABLED_FEATURES = 'routing';
	expect(isSystemOneAvailable('routing')).toBe(false);
	expect(isSystemOneAvailable('reminders')).toBe(true);
	process.env.SYSTEM_ONE_ENABLED = 'false';
	expect(isSystemOneAvailable('reminders')).toBe(false);
});

test('without a binding both runners return null and "unavailable" is logged once per feature', async () => {
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions })).toBeNull();
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions })).toBeNull();
	expect(await runClairic('reminders', SYSTEM_ONE_MODELS.clairic, { state: 'x', fields })).toBeNull();
	expect(await runClairic('reminders', SYSTEM_ONE_MODELS.clairic, { state: 'x', fields })).toBeNull();
	expect(telemetry()).toEqual([
		{ feature: 'routing', model: 'clef-flash', ok: false, ms: 0, reason: 'unavailable' },
		{ feature: 'reminders', model: 'clairic', ok: false, ms: 0, reason: 'unavailable' },
	]);
});

test('registering a binding resets the unavailable log memory', async () => {
	await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions });
	setSystemOneBinding(null);
	await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions });
	expect(telemetry()).toHaveLength(2);
});

test('a disabled feature returns null without calling the binding', async () => {
	const fake = install(async () => validClefResponse);
	process.env.SYSTEM_ONE_DISABLED_FEATURES = 'routing';
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions })).toBeNull();
	process.env.SYSTEM_ONE_ENABLED = 'off';
	expect(await runClairic('reminders', SYSTEM_ONE_MODELS.clairic, { state: 'x', fields })).toBeNull();
	expect(fake.run).not.toHaveBeenCalled();
});

test('runClef sends the model id, the selector in the body and every input field, and returns the validated output', async () => {
	const fake = install(async () => validClefResponse);
	const images = [{ content_type: 'image/png', base64: 'AAA' }];
	const output = await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: { message: 'oi' }, questions, images });
	expect(output).toEqual(validClefResponse);
	expect(fake.run).toHaveBeenCalledTimes(1);
	expect(fake.run).toHaveBeenCalledWith('@cf/cloudflare/clef-flash', { state: { message: 'oi' }, questions, images, model: 'clef-flash' });
	expect(telemetry()).toEqual([{ feature: 'routing', model: 'clef-flash', ok: true, ms: expect.any(Number), inputTokens: 123 }]);
});

test.each([
	[SYSTEM_ONE_MODELS.clef, 'clef'],
	[SYSTEM_ONE_MODELS.clefFlash, 'clef-flash'],
	[SYSTEM_ONE_MODELS.clefOmni, 'clef-omni'],
] as const)('runClef uses the %s selector %s', async (model, selector) => {
	const fake = install(async () => validClefResponse);
	await runClef('toolResults', model, { state: 's', questions });
	expect(fake.run.mock.calls[0][0]).toBe(model);
	expect((fake.run.mock.calls[0][1] as Record<string, unknown>).model).toBe(selector);
});

test('runClef accepts audio on clef-omni and rejects it on other models without calling the binding', async () => {
	const fake = install(async () => validClefResponse);
	const audio = [{ content_type: 'audio/ogg', base64: 'AAA' }];
	expect(await runClef('voiceTriage', SYSTEM_ONE_MODELS.clefOmni, { state: 's', questions, audio })).not.toBeNull();
	expect(fake.run.mock.calls[0][1]).toMatchObject({ audio, model: 'clef-omni' });
	expect(await runClef('voiceTriage', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions, audio })).toBeNull();
	expect(await runClef('voiceTriage', SYSTEM_ONE_MODELS.clef, { state: 's', questions, audio })).toBeNull();
	expect(fake.run).toHaveBeenCalledTimes(1);
	expect(telemetry().filter((entry) => entry.reason === 'invalid_input')).toHaveLength(2);
});

test('runClef rejects invalid local input: question counts, ids, option and level counts, media counts', async () => {
	const fake = install(async () => validClefResponse);
	const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`q${i}`, { type: 'noul', instructions: 'x' }])) as ClefQuestions;
	const sixtyFour = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`q${i}`, { type: 'noul', instructions: 'x' }])) as ClefQuestions;
	const sixtyFourAnswers = Object.fromEntries(Object.keys(sixtyFour).map((id) => [id, { type: 'noul', noul: 0.5 }]));
	const bad = async (qs: ClefQuestions, extra: object = {}) => runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions: qs, ...extra });
	expect(await bad({})).toBeNull();
	expect(await bad(many)).toBeNull();
	expect(await bad({ 'bad id': { type: 'noul', instructions: 'x' } })).toBeNull();
	expect(await bad({ ['a'.repeat(101)]: { type: 'noul', instructions: 'x' } })).toBeNull();
	expect(await bad({ q: { type: 'choice', instructions: 'x', criteria: { only: 'one' } } })).toBeNull();
	expect(await bad({ q: { type: 'score', instructions: 'x', criteria: ['one'] } })).toBeNull();
	expect(await bad({ q: { type: 'score', instructions: 'x', criteria: Array.from({ length: 11 }, (_, i) => `l${i}`) } })).toBeNull();
	expect(await bad({ q: { type: 'weird', instructions: 'x' } as never })).toBeNull();
	expect(await bad({ q: null as never })).toBeNull();
	expect(await bad(questions, { images: Array.from({ length: 5 }, () => 'data:image/png;base64,AA') })).toBeNull();
	expect(await bad(questions, { audio: [], images: [] })).not.toBeNull();
	expect(fake.run).toHaveBeenCalledTimes(1);
	expect(fake.run.mock.calls[0][1]).not.toHaveProperty('audio');
	expect(fake.run.mock.calls[0][1]).not.toHaveProperty('images');
	fake.run.mockResolvedValueOnce({ model: 'clef-flash', answers: sixtyFourAnswers, usage: { input_tokens: 1, output_tokens: 0 } });
	expect(await bad(sixtyFour)).not.toBeNull();
	expect(telemetry().filter((entry) => entry.reason === 'invalid_input')).toHaveLength(10);
});

test('runClef returns null when the binding throws or rejects with a non error', async () => {
	install(async () => {
		throw new Error('upstream 500');
	});
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions })).toBeNull();
	install(() => Promise.reject('plain string'));
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions })).toBeNull();
	expect(telemetry().map((entry) => entry.reason)).toEqual(['error', 'error']);
});

test('runClef times out after the given timeout, clears the timer and logs the timeout', async () => {
	install(() => new Promise(() => {}));
	const started = Date.now();
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions }, 20)).toBeNull();
	expect(Date.now() - started).toBeLessThan(1000);
	expect(telemetry()).toEqual([{ feature: 'routing', model: 'clef-flash', ok: false, ms: expect.any(Number), reason: 'timeout' }]);
});

test('default timeouts are 2500 ms for clef, 4000 ms for clef-omni, 8000 ms for clairic and 4000 ms for clairic-flash', async () => {
	vi.useFakeTimers();
	const cases: Array<[() => Promise<unknown>, number]> = [
		[() => runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions }), SYSTEM_ONE_TIMEOUTS_MS.clef],
		[() => runClef('voiceTriage', SYSTEM_ONE_MODELS.clefOmni, { state: 's', questions }), SYSTEM_ONE_TIMEOUTS_MS.clefOmni],
		[() => runClairic('reminders', SYSTEM_ONE_MODELS.clairic, { state: 's', fields }), SYSTEM_ONE_TIMEOUTS_MS.clairic],
		[() => runClairic('routing', SYSTEM_ONE_MODELS.clairicFlash, { state: 's', fields }), SYSTEM_ONE_TIMEOUTS_MS.clairicFlash],
	];
	for (const [call, timeout] of cases) {
		install(() => new Promise(() => {}));
		let settled = false;
		const pending = call().then((value) => {
			settled = true;
			return value;
		});
		await vi.advanceTimersByTimeAsync(timeout - 1);
		expect(settled).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(await pending).toBeNull();
	}
	expect(telemetry().map((entry) => entry.reason)).toEqual(['timeout', 'timeout', 'timeout', 'timeout']);
});

test('a fast response is not affected by the timeout and leaves no pending timer', async () => {
	vi.useFakeTimers();
	install(async () => validClefResponse);
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions }, 50)).not.toBeNull();
	expect(vi.getTimerCount()).toBe(0);
});

test.each([
	['non object', 'oops'],
	['null', null],
	['no answers', { model: 'clef', usage: {} }],
	['answers is an array', { answers: [] }],
	['missing id', { answers: { flag: validClefResponse.answers.flag, pick: validClefResponse.answers.pick } }],
	['wrong type', { answers: { ...validClefResponse.answers, flag: { type: 'choice', choice: 'a', probabilities: {}, confidence: 1 } } }],
	['answer not an object', { answers: { ...validClefResponse.answers, flag: 0.5 } }],
	['noul not finite', { answers: { ...validClefResponse.answers, flag: { type: 'noul', noul: Number.NaN } } }],
	['noul missing', { answers: { ...validClefResponse.answers, flag: { type: 'noul' } } }],
	['choice not a string', { answers: { ...validClefResponse.answers, pick: { type: 'choice', choice: 3, probabilities: { a: 1 }, confidence: 1 } } }],
	[
		'choice confidence NaN',
		{ answers: { ...validClefResponse.answers, pick: { type: 'choice', choice: 'a', probabilities: { a: 1 }, confidence: Number.NaN } } },
	],
	[
		'choice probability NaN',
		{ answers: { ...validClefResponse.answers, pick: { type: 'choice', choice: 'a', probabilities: { a: Number.NaN }, confidence: 1 } } },
	],
	['choice probabilities missing', { answers: { ...validClefResponse.answers, pick: { type: 'choice', choice: 'a', confidence: 1 } } }],
	['score NaN', { answers: { ...validClefResponse.answers, rate: { ...validClefResponse.answers.rate, score: Number.NaN } } }],
	[
		'score probabilities Infinity',
		{ answers: { ...validClefResponse.answers, rate: { ...validClefResponse.answers.rate, probabilities: { '0': Number.POSITIVE_INFINITY } } } },
	],
	['score confidence missing', { answers: { ...validClefResponse.answers, rate: { type: 'score', score: 1, probabilities: { '0': 1 } } } }],
])('runClef returns null for an invalid response: %s', async (_name, response) => {
	install(async () => response);
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions })).toBeNull();
	expect(telemetry()).toEqual([{ feature: 'routing', model: 'clef-flash', ok: false, ms: expect.any(Number), reason: 'invalid_response' }]);
});

test('runClef tolerates a missing usage block and omits the token count from telemetry', async () => {
	install(async () => ({ answers: validClefResponse.answers }));
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 's', questions })).not.toBeNull();
	expect(telemetry()).toEqual([{ feature: 'routing', model: 'clef-flash', ok: true, ms: expect.any(Number) }]);
});

test('runClef never throws, even for a null input', async () => {
	install(async () => validClefResponse);
	await expect(runClef('routing', SYSTEM_ONE_MODELS.clefFlash, null as never)).resolves.toBeNull();
});

test('telemetry never contains the message text', async () => {
	install(async () => validClefResponse);
	await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: { message: 'segredo-super-privado' }, questions });
	expect(JSON.stringify(logSpy.mock.calls)).not.toContain('segredo-super-privado');
});

test('runClairic sends the selector in the body with every input field and returns the validated response', async () => {
	const fake = install(async () => validClairicResponse);
	const input: ClairicRequestInput = {
		state: 'Message: oi',
		fields,
		images: [{ content_type: 'image/png', base64: 'AAA' }],
		documents: [{ content_type: 'application/pdf', base64: 'BBB' }],
		reference_date: '2026-12-04',
		options: { return_state_text: true },
	};
	const response = await runClairic('attachments', SYSTEM_ONE_MODELS.clairic, input);
	expect(response).toEqual(validClairicResponse);
	expect(fake.run).toHaveBeenCalledWith('@cf/cloudflare/clairic', { ...input, model: 'clairic' });
	expect(telemetry()).toEqual([{ feature: 'attachments', model: 'clairic', ok: true, ms: expect.any(Number), inputTokens: 77, passes: 3 }]);
});

test('runClairic uses the clairic-flash selector', async () => {
	const fake = install(async () => validClairicResponse);
	await runClairic('routing', SYSTEM_ONE_MODELS.clairicFlash, { state: 's', fields });
	expect(fake.run.mock.calls[0][0]).toBe('@cf/cloudflare/clairic-flash');
	expect((fake.run.mock.calls[0][1] as Record<string, unknown>).model).toBe('clairic-flash');
});

test('runClairic rejects invalid local input: no fields, more than 4 images or documents', async () => {
	const fake = install(async () => validClairicResponse);
	expect(await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields: {} })).toBeNull();
	expect(
		await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields, images: Array.from({ length: 5 }, () => 'data:image/png;base64,AA') }),
	).toBeNull();
	expect(
		await runClairic('routing', SYSTEM_ONE_MODELS.clairic, {
			state: 's',
			fields,
			documents: Array.from({ length: 5 }, () => 'data:application/pdf;base64,AA'),
		}),
	).toBeNull();
	expect(fake.run).not.toHaveBeenCalled();
	expect(telemetry().map((entry) => entry.reason)).toEqual(['invalid_input', 'invalid_input', 'invalid_input']);
});

test('runClairic returns null when the binding throws or times out', async () => {
	install(async () => {
		throw new Error('rejected');
	});
	expect(await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields })).toBeNull();
	install(() => new Promise(() => {}));
	expect(await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields }, 15)).toBeNull();
	expect(telemetry().map((entry) => entry.reason)).toEqual(['error', 'timeout']);
});

test.each([
	['non object', 7],
	['no answers', { model: 'clairic-27b' }],
	['missing field', { answers: { title: validClairicResponse.answers.title } }],
	['field not an object', { answers: { ...validClairicResponse.answers, ok: true } }],
	['type differs from field type', { answers: { ...validClairicResponse.answers, title: { type: 'number', value: 1 } } }],
	['no value key', { answers: { ...validClairicResponse.answers, title: { type: 'text', confidence: 1 } } }],
	['list value not an array', { answers: { ...validClairicResponse.answers, tags: { type: 'list', value: 'a' } } }],
	['estimate not finite', { answers: { ...validClairicResponse.answers, eta: { type: 'estimate', value: Number.NaN } } }],
])('runClairic returns null for an invalid response: %s', async (_name, response) => {
	install(async () => response);
	expect(await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields })).toBeNull();
	expect(telemetry()[0]).toMatchObject({ ok: false, reason: 'invalid_response' });
});

test('runClairic validates forecast fields as arrays and accepts null scalar values', async () => {
	const forecast = { f: { type: 'forecast', min: 0, max: 5 } } as const satisfies ClairicRequestInput['fields'];
	install(async () => ({ answers: { f: { type: 'forecast', value: [1, 2] } }, usage: { input_tokens: 1, output_tokens: 0 } }));
	expect(await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields: forecast })).not.toBeNull();
	install(async () => ({ answers: { f: { type: 'forecast', value: 3 } } }));
	expect(await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields: forecast })).toBeNull();
});

test('runClairic never throws, even for a null input', async () => {
	install(async () => validClairicResponse);
	await expect(runClairic('routing', SYSTEM_ONE_MODELS.clairic, null as never)).resolves.toBeNull();
});

test('onFailure receives the reason once for every null outcome of runClef and runClairic', async () => {
	const onFailure = vi.fn();
	await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions }, undefined, onFailure);
	expect(onFailure).toHaveBeenLastCalledWith('unavailable');

	install(async () => validClefResponse);
	await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions: {} }, undefined, onFailure);
	expect(onFailure).toHaveBeenLastCalledWith('invalid_input');

	install(async () => {
		throw new Error('boom');
	});
	await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions }, undefined, onFailure);
	expect(onFailure).toHaveBeenLastCalledWith('error');

	install(async () => ({ answers: {} }));
	await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields }, undefined, onFailure);
	expect(onFailure).toHaveBeenLastCalledWith('invalid_response');

	install(() => new Promise(() => {}));
	await runClairic('routing', SYSTEM_ONE_MODELS.clairic, { state: 's', fields }, 5, onFailure);
	expect(onFailure).toHaveBeenLastCalledWith('timeout');

	await runClairic('routing', SYSTEM_ONE_MODELS.clairic, null as never, undefined, onFailure);
	expect(onFailure).toHaveBeenLastCalledWith('error');
	expect(onFailure).toHaveBeenCalledTimes(6);
});

test('onFailure is not called on success and a throwing handler never breaks the call', async () => {
	const onFailure = vi.fn();
	install(async () => validClefResponse);
	expect(await runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions }, undefined, onFailure)).not.toBeNull();
	expect(onFailure).not.toHaveBeenCalled();
	const thrower = vi.fn(() => {
		throw new Error('handler');
	});
	install(async () => ({}));
	await expect(runClef('routing', SYSTEM_ONE_MODELS.clefFlash, { state: 'x', questions }, undefined, thrower)).resolves.toBeNull();
	expect(thrower).toHaveBeenCalledTimes(1);
});
