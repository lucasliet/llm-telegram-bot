import process from 'node:process';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import ToolService from '@/service/ToolService.ts';

const tool = (name: string) => ToolService.tools.get(name)!.fn as (args: any) => Promise<any>;

const WATCH_HTML = '{"INNERTUBE_API_KEY":"key-1"}';
const XML = '<transcript><text start="1.5" dur="2">Hello</text></transcript>';

/**
 * Builds a fetch stub for the transcript flow.
 * @param player - Player JSON to return from the Innertube endpoint.
 * @param extra - Optional overrides per call kind.
 * @returns The spy.
 */
function stubYoutube(player: any, extra: { watch?: Response[]; xml?: Response; playerRes?: Response } = {}) {
	const watch = [...(extra.watch ?? [new Response(WATCH_HTML)])];
	return vi.spyOn(globalThis, 'fetch').mockImplementation((async (input: any) => {
		const url = String(input);
		if (url.includes('/youtubei/v1/player')) return extra.playerRes ?? new Response(JSON.stringify(player));
		if (url.includes('youtube.com/watch')) return watch.shift() ?? new Response(WATCH_HTML);
		return extra.xml ?? new Response(XML);
	}) as any);
}

const tracksPlayer = (tracks: any[], more: any = {}) => ({
	playabilityStatus: { status: 'OK' },
	captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks, ...more } },
});

const VIDEO = 'https://youtu.be/aaaaaaaaaaa';

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
	errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('ToolService search_searx', () => {
	test('queries the first instance with expected url and headers and maps fields only', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response(JSON.stringify({ results: [{ title: 'A', url: 'u', category: 'c', content: 'x', time: 't', extra: 1 }] })));

		const res = await tool('search_searx')({ query: 'olá mundo', num_results: 5 });

		expect(res).toEqual([{ title: 'A', url: 'u', category: 'c', content: 'x', time: 't' }]);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('https://search.lucasliet.com.br/search?q=ol%C3%A1+mundo&format=json&language=pt-BR');
		expect((init.headers as any).Referer).toBe('https://www.google.com/');
		expect((init.headers as any)['Accept-Language']).toContain('pt-BR');
	});

	test('falls back to the second instance when the first responds not ok', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response('x', { status: 500, statusText: 'Boom' }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ results: [{ title: 'B' }] })));

		const res = await tool('search_searx')({ query: 'q', num_results: 3 });

		expect(res).toEqual([{ title: 'B', url: undefined, category: undefined, content: undefined, time: undefined }]);
		expect(String(fetchSpy.mock.calls[1][0])).toContain('http://172.233.16.115:5387/search?');
		expect(errorSpy).toHaveBeenCalledTimes(1);
	});

	test('returns an empty list when the response has no results field', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));

		expect(await tool('search_searx')({ query: 'q', num_results: 2 })).toEqual([]);
	});

	test('throws the last error when every instance fails', async () => {
		vi.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response('x', { status: 500, statusText: 'First' }))
			.mockResolvedValueOnce(new Response('x', { status: 502, statusText: 'Second' }));

		await expect(tool('search_searx')({ query: 'q', num_results: 1 })).rejects.toThrow('SearxNG search failed: Second');
	});
});

describe('ToolService search_tavily', () => {
	const original = process.env.TAVILY_API_KEY;
	afterEach(() => {
		if (original === undefined) delete process.env.TAVILY_API_KEY;
		else process.env.TAVILY_API_KEY = original;
	});

	test('throws a descriptive error without API key', async () => {
		delete process.env.TAVILY_API_KEY;

		await expect(tool('search_tavily')({ query: 'q' })).rejects.toThrow('TAVILY_API_KEY environment variable is not set');
	});

	test('posts the query with default max_results of 5', async () => {
		process.env.TAVILY_API_KEY = 'k';
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ results: [{ title: 'T' }] })));

		const res = await tool('search_tavily')({ query: 'hello' });

		expect(res).toEqual([{ title: 'T' }]);
		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('https://api.tavily.com/search');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual({ api_key: 'k', query: 'hello', max_results: 5 });
	});

	test('throws when Tavily responds not ok', async () => {
		process.env.TAVILY_API_KEY = 'k';
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('x', { status: 401, statusText: 'Unauthorized' }));

		await expect(tool('search_tavily')({ query: 'q' })).rejects.toThrow('Tavily search failed: Unauthorized');
	});
});

describe('ToolService fetch', () => {
	test('throws when the response is not ok', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('x', { status: 404, statusText: 'Not Found' }));

		await expect(tool('fetch')({ url: 'https://x' })).rejects.toThrow('Fetch failed: Not Found');
	});

	test('returns raw text for non-HTML content', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"a":1}', { headers: { 'content-type': 'application/json' } }));

		expect(await tool('fetch')({ url: 'https://x' })).toBe('{"a":1}');
	});

	test('returns raw text when there is no content-type header', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('plain', { headers: {} }));

		expect(await tool('fetch')({ url: 'https://x' })).toBe('plain');
	});

	test('extracts body children text and collapses whitespace', async () => {
		const html = '<html><body><div> Hello \n  world </div><p>Bye</p></body></html>';
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }));

		expect(await tool('fetch')({ url: 'https://x' })).toBe('Hello world Bye');
		expect(fetchSpy).toHaveBeenCalledWith('https://x');
	});
});

describe('ToolService calculator and current_date', () => {
	test('evaluates expressions with decimals and parentheses', async () => {
		expect(await tool('calculator')({ expression: '1.5 * (2 + 2)' })).toBe('6');
	});

	test('rejects letters', async () => {
		expect(() => tool('calculator')({ expression: '2 + a' })).toThrow('Invalid characters in expression');
	});

	test('current_date returns the faked clock as ISO string', async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date('2026-01-02T03:04:05.000Z'));
			expect(await tool('current_date')({})).toBe('2026-01-02T03:04:05.000Z');
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('ToolService responsesSchemas', () => {
	test('has one entry per chat schema', () => {
		expect(ToolService.responsesSchemas).toHaveLength(ToolService.schemas.length);
	});
});

describe('ToolService transcript_yt', () => {
	test('returns null and does not fetch for an invalid url', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');

		expect(await tool('transcript_yt')({ videoUrl: 'https://example.com/x' })).toBeNull();
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(errorSpy).toHaveBeenCalledWith('Invalid YouTube URL');
	});

	test('returns parsed transcript segments in milliseconds and strips fmt=srv3', async () => {
		const spy = stubYoutube(tracksPlayer([{ languageCode: 'en', baseUrl: 'https://cap/en?x=1&fmt=srv3' }]));

		const res = await tool('transcript_yt')({ videoUrl: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', preferredLanguages: ['en'] });

		expect(res).toEqual([{ text: 'Hello', startInMs: 1500, duration: 2000 }]);
		const urls = spy.mock.calls.map((c) => String(c[0]));
		expect(urls).toEqual(['https://www.youtube.com/watch?v=aaaaaaaaaaa', 'https://www.youtube.com/youtubei/v1/player?key=key-1', 'https://cap/en?x=1']);
		const playerInit = spy.mock.calls[1][1] as RequestInit;
		expect(playerInit.method).toBe('POST');
		expect(JSON.parse(playerInit.body as string).videoId).toBe('aaaaaaaaaaa');
	});

	test('returns null when the API key cannot be extracted', async () => {
		stubYoutube({}, { watch: [new Response('no key here')] });

		expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toBeNull();
		expect(errorSpy).toHaveBeenCalledWith('Failed to extract Innertube API key');
	});

	test('returns null when the watch page request fails', async () => {
		stubYoutube({}, { watch: [new Response('x', { status: 500 })] });

		expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toBeNull();
	});

	describe('consent handling', () => {
		const consent = 'action="https://consent.youtube.com/s" <input name="v" value="abc">';

		test('retries with the consent cookie', async () => {
			const spy = stubYoutube(tracksPlayer([{ languageCode: 'en', baseUrl: 'https://cap' }]), {
				watch: [new Response(consent), new Response(WATCH_HTML)],
			});

			const res = await tool('transcript_yt')({ videoUrl: VIDEO });

			expect(res).toHaveLength(1);
			expect((spy.mock.calls[1][1] as any).headers.Cookie).toBe('CONSENT=YES+abc');
		});

		test('returns null when the consent value is missing', async () => {
			stubYoutube({}, { watch: [new Response('action="https://consent.youtube.com/s"')] });

			expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toBeNull();
		});

		test('returns null when consent is still requested after the cookie', async () => {
			const spy = stubYoutube({}, { watch: [new Response(consent), new Response(consent)] });

			expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toBeNull();
			expect(spy).toHaveBeenCalledTimes(2);
		});
	});

	test('returns null on HTTP 429 from the player', async () => {
		stubYoutube({}, { playerRes: new Response('', { status: 429 }) });

		expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toBeNull();
	});

	test('returns null on other non-ok player responses', async () => {
		stubYoutube({}, { playerRes: new Response('', { status: 500 }) });

		expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toBeNull();
	});

	for (const playability of [
		{ status: 'LOGIN_REQUIRED', reason: 'Sign in: not a bot' },
		{ status: 'LOGIN_REQUIRED', reason: 'inappropriate for some users' },
		{ status: 'LOGIN_REQUIRED', reason: 'other' },
		{ status: 'ERROR', reason: 'Video unavailable' },
		{ status: 'ERROR', reason: 'other' },
		{ status: 'UNPLAYABLE' },
	]) {
		test(`returns null for playability ${JSON.stringify(playability)}`, async () => {
			stubYoutube({
				playabilityStatus: playability,
				captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en', baseUrl: 'https://c' }] } },
			});

			expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toBeNull();
		});
	}

	test('continues when playabilityStatus is missing', async () => {
		stubYoutube({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ languageCode: 'en', baseUrl: 'https://c' }] } } });

		expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toHaveLength(1);
	});

	test('returns null when there are no captions', async () => {
		stubYoutube({ playabilityStatus: { status: 'OK' } });

		expect(await tool('transcript_yt')({ videoUrl: VIDEO })).toBeNull();
		expect(errorSpy).toHaveBeenCalledWith('No captions found');
	});

	describe('track selection', () => {
		const run = async (player: any, preferredLanguages?: string[]) => {
			const spy = stubYoutube(player);
			const res = await tool('transcript_yt')({ videoUrl: VIDEO, preferredLanguages });
			return { res, captionUrl: String(spy.mock.calls[2]?.[0]) };
		};

		test('prefers a manual track over ASR for the same language', async () => {
			const { captionUrl } = await run(
				tracksPlayer([
					{ languageCode: 'en', kind: 'asr', baseUrl: 'https://asr' },
					{ languageCode: 'en', baseUrl: 'https://manual' },
				]),
				['en'],
			);
			expect(captionUrl).toBe('https://manual');
		});

		test('uses ASR when only ASR matches the preferred language', async () => {
			const { captionUrl } = await run(
				tracksPlayer([
					{ languageCode: 'en', baseUrl: 'https://manual-en' },
					{ languageCode: 'pt-BR', kind: 'asr', baseUrl: 'https://asr-pt' },
				]),
				['PT'],
			);
			expect(captionUrl).toBe('https://asr-pt');
		});

		test('falls back to defaultCaptionTrackIndex from audio tracks', async () => {
			const { captionUrl } = await run(
				{
					...tracksPlayer(
						[
							{ languageCode: 'en', baseUrl: 'https://first' },
							{ languageCode: 'es', baseUrl: 'https://second' },
						],
						{ audioTracks: [{ defaultCaptionTrackIndex: 1 }] },
					),
				},
				['fr'],
			);
			expect(captionUrl).toBe('https://second');
		});

		test('falls back to defaultTranslationSourceTrackIndices skipping tracks without baseUrl', async () => {
			const { captionUrl } = await run(
				tracksPlayer([{ languageCode: 'en', baseUrl: 'https://first' }, { languageCode: 'es' }, { languageCode: 'de', baseUrl: 'https://third' }], {
					audioTracks: [{ defaultCaptionTrackIndex: 1 }],
					defaultTranslationSourceTrackIndices: [1, 2],
				}),
			);
			expect(captionUrl).toBe('https://third');
		});

		test('falls back to the first manual track', async () => {
			const { captionUrl } = await run(
				tracksPlayer([
					{ languageCode: 'es', kind: 'asr', baseUrl: 'https://asr' },
					{ languageCode: 'de', baseUrl: 'https://manual' },
				]),
				['fr'],
			);
			expect(captionUrl).toBe('https://manual');
		});

		test('falls back to the first ASR track when no manual exists', async () => {
			const { captionUrl } = await run(tracksPlayer([{ languageCode: 'es', kind: 'asr', baseUrl: 'https://asr' }]));
			expect(captionUrl).toBe('https://asr');
		});

		test('ignores a non-numeric defaultCaptionTrackIndex and tracks without languageCode when matching', async () => {
			const { captionUrl } = await run(
				tracksPlayer([{ baseUrl: 'https://nolang' }, { languageCode: 'en', baseUrl: 'https://en' }], { audioTracks: [{ defaultCaptionTrackIndex: 'x' }] }),
				['en'],
			);
			expect(captionUrl).toBe('https://en');
		});

		test('ignores a default caption index whose track has no baseUrl', async () => {
			const { captionUrl } = await run(
				tracksPlayer([{ languageCode: 'es' }, { languageCode: 'de', baseUrl: 'https://de' }], { audioTracks: [{ defaultCaptionTrackIndex: 0 }] }),
				['fr'],
			);
			expect(captionUrl).toBe('https://de');
		});

		test('returns null when no track has a baseUrl', async () => {
			const { res } = await run(tracksPlayer([{ languageCode: 'en' }]));
			expect(res).toBeNull();
			expect(errorSpy).toHaveBeenCalledWith('No suitable track found');
		});
	});

	describe('caption parsing', () => {
		const player = tracksPlayer([{ languageCode: 'en', baseUrl: 'https://cap' }]);
		const parse = async (xml: string) => {
			stubYoutube(player, { xml: new Response(xml) });
			return tool('transcript_yt')({ videoUrl: VIDEO });
		};

		test('handles a single transcript text node and defaults missing dur to 0', async () => {
			expect(await parse('<transcript><text start="2">Solo</text></transcript>')).toEqual([{ text: 'Solo', startInMs: 2000, duration: 0 }]);
		});

		test('skips empty transcript entries', async () => {
			expect(await parse('<transcript><text start="1" dur="1">  </text><text start="2" dur="1">Ok</text></transcript>')).toEqual([
				{ text: 'Ok', startInMs: 2000, duration: 1000 },
			]);
		});

		test('returns null when no segments are found', async () => {
			expect(await parse('<other/>')).toBeNull();
			expect(errorSpy).toHaveBeenCalledWith('No segments found');
		});
	});
});
