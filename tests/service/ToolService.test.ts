import process from 'node:process';
import { expect, test } from 'vitest';
import { mockEnv } from '../test_helpers.ts';
import ToolService from '../../src/service/ToolService.ts';

/**
 * Creates a spy fetch that returns provided responses sequentially.
 * @param responses - Sequence of Response instances to return.
 * @returns A spy function compatible with global fetch.
 */
function mockFetchSequence(responses: Response[]) {
	let i = 0;
	return (..._args: any[]) => Promise.resolve(responses[i++]);
}

/**
 * Puts the Tavily API key back to the value it had before a test changed it.
 * @param value - Original value, or undefined when it was not set.
 */
function restoreTavilyApiKey(value: string | undefined): void {
	if (value === undefined) {
		delete process.env.TAVILY_API_KEY;
	} else {
		mockEnv({ TAVILY_API_KEY: value });
	}
}

test('ToolService.schemas exposes tools list', () => {
	const ok = Array.isArray(ToolService.schemas) && ToolService.schemas.length > 0;
	expect(ok).toBe(true);
});

for (
	const { text, encoded } of [
		{ text: '', encoded: '' },
		{ text: 'Hello', encoded: 'SGVsbG8=' },
		{ text: 'Olá 🌍', encoded: 'T2zDoSDwn4yN' },
		{ text: '\uFEFFHello', encoded: '77u/SGVsbG8=' },
	]
) {
	test(`ToolService Base64 tools encode and decode ${JSON.stringify(text)}`, () => {
		const encode = ToolService.tools.get('base64_encode')!.fn;
		const decode = ToolService.tools.get('base64_decode')!.fn;

		const encodedResult = encode({ text });
		const decodedResult = decode({ text: encoded });

		expect(encodedResult).toEqual(encoded);
		expect(decodedResult).toEqual(text);
	});
}

for (const text of ['!!!', 'A', '/w==']) {
	test(`ToolService base64_decode rejects invalid Base64 or UTF-8 ${text}`, () => {
		const decode = ToolService.tools.get('base64_decode')!.fn;

		expect(() => decode({ text })).toThrow('Invalid Base64 or UTF-8 text');
	});
}

for (const name of ['base64_encode', 'base64_decode']) {
	test(`ToolService exposes ${name} in Chat Completions and Responses schemas`, () => {
		const chatSchema = ToolService.schemas.find((schema) => schema.type === 'function' && schema.function.name === name);
		const responsesSchema = ToolService.responsesSchemas.find((schema) => schema.type === 'function' && schema.name === name);

		expect(chatSchema?.type).toBe('function');
		expect(responsesSchema?.type).toBe('function');
	});
}

test('ToolService search_searx returns mapped results', async () => {
	const json = {
		results: [
			{
				title: 'A',
				url: 'https://a',
				category: 'general',
				content: 'x',
				time: 't',
			},
			{
				title: 'B',
				url: 'https://b',
				category: 'news',
				content: 'y',
				time: 't2',
			},
		],
	};
	const original = globalThis.fetch;
	try {
		globalThis.fetch = mockFetchSequence([
			new Response(JSON.stringify(json), { status: 200 }),
		]) as any;
		const fn = (ToolService as any).tools.get('search_searx').fn as (args: {
			query: string;
			num_results: number;
		}) => Promise<any[]>;
		const res = await fn({ query: 'q', num_results: 1 });
		expect(res.length).toBe(1);
		expect(res[0].title).toBe('A');
	} finally {
		globalThis.fetch = original;
	}
});

test(
	'ToolService fetch returns plain text and parses HTML body',
	async () => {
		const html = '<html><body><div>Hello</div><script>bad()</script></body></html>';
		const original = globalThis.fetch;
		try {
			globalThis.fetch = mockFetchSequence([
				new Response(html, {
					status: 200,
					headers: { 'content-type': 'text/html' },
				}),
			]) as any;
			const fn = (ToolService as any).tools.get('fetch').fn as (args: {
				url: string;
			}) => Promise<string>;
			const res = await fn({ url: 'https://example.com' });
			expect(res.includes('Hello')).toBe(true);
		} finally {
			globalThis.fetch = original;
		}
	},
);

test(
	'ToolService transcript_yt parses captions and returns segments',
	async () => {
		const watchHtml = '{"INNERTUBE_API_KEY":"k"}';
		const innertube = {
			playabilityStatus: { status: 'OK' },
			captions: {
				playerCaptionsTracklistRenderer: {
					captionTracks: [{ languageCode: 'en', baseUrl: 'https://c' }],
					translationLanguages: [{ languageCode: 'pt' }],
				},
			},
		};
		const xml = '<transcript><text start="0" dur="1.0">Hello</text></transcript>';
		const original = globalThis.fetch;
		try {
			globalThis.fetch = mockFetchSequence([
				new Response(watchHtml, { status: 200 }),
				new Response(JSON.stringify(innertube), { status: 200 }),
				new Response(xml, { status: 200 }),
			]) as any;
			const fn = (ToolService as any).tools.get('transcript_yt').fn as (args: {
				videoUrl: string;
				preferredLanguages?: string[];
			}) => Promise<any>;
			const segments = await fn({ videoUrl: 'https://youtu.be/aaaaaaaaaaa' });
			expect(Array.isArray(segments) && segments.length > 0).toBe(true);
		} finally {
			globalThis.fetch = original;
		}
	},
);

test(
	'ToolService transcript_yt returns null for invalid URL',
	async () => {
		const fn = (ToolService as any).tools.get('transcript_yt').fn as (args: {
			videoUrl: string;
			preferredLanguages?: string[];
		}) => Promise<any>;
		const res = await fn({ videoUrl: 'https://example.com' });
		expect(res).toBe(null);
	},
);

test('ToolService transcript_yt accepts live URL format', async () => {
	const watchHtml = '{"INNERTUBE_API_KEY":"k"}';
	const innertube = {
		playabilityStatus: { status: 'OK' },
		captions: {
			playerCaptionsTracklistRenderer: {
				captionTracks: [{ languageCode: 'en', baseUrl: 'https://c' }],
				translationLanguages: [{ languageCode: 'pt' }],
			},
		},
	};
	const xml = '<transcript><text start="0" dur="1.0">Hello</text></transcript>';
	const original = globalThis.fetch;
	try {
		globalThis.fetch = mockFetchSequence([
			new Response(watchHtml, { status: 200 }),
			new Response(JSON.stringify(innertube), { status: 200 }),
			new Response(xml, { status: 200 }),
		]) as any;
		const fn = (ToolService as any).tools.get('transcript_yt').fn as (args: {
			videoUrl: string;
			preferredLanguages?: string[];
		}) => Promise<any>;
		const segments = await fn({
			videoUrl: 'https://www.youtube.com/live/aaaaaaaaaaa',
		});
		expect(Array.isArray(segments) && segments.length > 0).toBe(true);
	} finally {
		globalThis.fetch = original;
	}
});

test('ToolService transcript_yt honors preferredLanguages', async () => {
	const watchHtml = '{"INNERTUBE_API_KEY":"k"}';
	const innertube = {
		playabilityStatus: { status: 'OK' },
		captions: {
			playerCaptionsTracklistRenderer: {
				captionTracks: [
					{ languageCode: 'en', baseUrl: 'https://c-en' },
					{ languageCode: 'pt-BR', baseUrl: 'https://c-pt' },
				],
				translationLanguages: [{ languageCode: 'pt' }, { languageCode: 'en' }],
			},
		},
	};
	const xml = '<transcript><text start="0" dur="1.0">Oi</text></transcript>';
	const original = globalThis.fetch;
	try {
		globalThis.fetch = mockFetchSequence([
			new Response(watchHtml, { status: 200 }),
			new Response(JSON.stringify(innertube), { status: 200 }),
			new Response(xml, { status: 200 }),
		]) as any;
		const fn = (ToolService as any).tools.get('transcript_yt').fn as (args: {
			videoUrl: string;
			preferredLanguages?: string[];
		}) => Promise<any>;
		const res = await fn({
			videoUrl: 'https://youtu.be/aaaaaaaaaaa',
			preferredLanguages: ['pt'],
		});
		expect(Array.isArray(res) && res.length > 0).toBe(true);
	} finally {
		globalThis.fetch = original;
	}
});

test('ToolService search_tavily returns mapped results', async () => {
	const json = {
		results: [
			{
				title: 'Tavily Result',
				url: 'https://tavily.com',
				content: 'Content',
				score: 0.99,
			},
		],
	};
	const originalFetch = globalThis.fetch;
	const originalApiKey = process.env.TAVILY_API_KEY;
	try {
		mockEnv({ TAVILY_API_KEY: 'key' });
		globalThis.fetch = mockFetchSequence([
			new Response(JSON.stringify(json), { status: 200 }),
		]) as any;

		const fn = (ToolService as any).tools.get('search_tavily').fn as (args: {
			query: string;
			max_results?: number;
		}) => Promise<any[]>;

		const res = await fn({ query: 'q', max_results: 1 });
		expect(res.length).toBe(1);
		expect(res[0].title).toBe('Tavily Result');
	} finally {
		globalThis.fetch = originalFetch;
		restoreTavilyApiKey(originalApiKey);
	}
});

test('ToolService search_tavily throws without API key', async () => {
	const originalApiKey = process.env.TAVILY_API_KEY;
	try {
		delete process.env.TAVILY_API_KEY;
		const fn = (ToolService as any).tools.get('search_tavily').fn;
		let threw = false;
		try {
			await fn({ query: 'q' });
		} catch {
			threw = true;
		}
		expect(threw).toBe(true);
	} finally {
		restoreTavilyApiKey(originalApiKey);
	}
});

test('ToolService current_date returns ISO string', async () => {
	const fn = (ToolService as any).tools.get('current_date').fn as (
		args: Record<string, never>,
	) => Promise<string>;
	const res = await fn({} as never);
	expect(typeof res).toBe('string');
	expect(!isNaN(Date.parse(res))).toBe(true);
});

test('ToolService calculator evaluates simple expression', async () => {
	const fn = (ToolService as any).tools.get('calculator').fn as (args: {
		expression: string;
	}) => Promise<string>;
	const res = await fn({ expression: '2 + 2' });
	expect(res).toBe('4');
});

test('ToolService calculator evaluates complex expression', async () => {
	const fn = (ToolService as any).tools.get('calculator').fn as (args: {
		expression: string;
	}) => Promise<string>;
	const res = await fn({ expression: '(10 / 2) * 3 - 5' });
	expect(res).toBe('10');
});

test('ToolService calculator throws on invalid characters', async () => {
	const fn = (ToolService as any).tools.get('calculator').fn as (args: {
		expression: string;
	}) => Promise<string>;
	let threw = false;
	try {
		await fn({ expression: 'console.log("hacked")' });
	} catch {
		threw = true;
	}
	expect(threw).toBe(true);
});
