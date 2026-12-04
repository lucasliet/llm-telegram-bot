import type OpenAi from 'openai';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { COMPRESSION_WARNING_MSG, ContextCompressorService } from '@/service/ContextCompressorService.ts';

function streamOf(chunks: string[]): ReadableStreamDefaultReader<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const c of chunks) controller.enqueue(encoder.encode(c));
			controller.close();
		},
	}).getReader();
}

describe('ContextCompressorService', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('Given a service without responseMap, When compressing, Then raw chunks are concatenated and prompt carries formatted history', async () => {
		const history: OpenAi.ChatCompletionMessageParam[] = [
			{ role: 'user', content: 'pergunta' },
			{ role: 'assistant', content: [{ type: 'text', text: 'parts' }] },
		];
		const generateText = vi.fn().mockResolvedValue({ reader: streamOf(['parte 1, ', 'parte 2']) });

		const result = await ContextCompressorService.compressHistory(history, { generateText }, 'u1');

		expect(result).toEqual({ role: 'assistant', content: '[Resumo do contexto anterior]\nparte 1, parte 2' });
		expect(generateText).toHaveBeenCalledTimes(1);
		const [userKey, quote, prompt] = generateText.mock.calls[0];
		expect(userKey).toBe('u1');
		expect(quote).toBe('');
		expect(prompt).toContain('user: pergunta\n\nassistant: ');
		expect(prompt).not.toContain('parts');
		expect(prompt).not.toContain('{HISTORY}');
	});

	test('Given an empty stream, When compressing, Then uses the fallback message', async () => {
		const generateText = vi.fn().mockResolvedValue({ reader: streamOf([]) });

		const result = await ContextCompressorService.compressHistory([{ role: 'user', content: 'x' }], { generateText }, 'u1');

		expect((result as { content: string }).content).toBe('[Resumo do contexto anterior]\nNão foi possível gerar resumo.');
	});

	test('Given a responseMap, When compressing, Then each chunk is mapped before concatenation', async () => {
		const responseMap = vi.fn((s: string) => s.toUpperCase());
		const generateText = vi.fn().mockResolvedValue({ reader: streamOf(['ab', 'cd']), responseMap });

		const result = await ContextCompressorService.compressHistory([{ role: 'user', content: 'x' }], { generateText }, 'u1');

		expect((result as { content: string }).content).toContain('ABCD');
		expect(responseMap).toHaveBeenCalledTimes(2);
	});

	test('compressHistoryForce returns single compressed entry with token stats', async () => {
		const history: OpenAi.ChatCompletionMessageParam[] = [{ role: 'user', content: 'a'.repeat(4000) }];
		const generateText = vi.fn().mockResolvedValue({ reader: streamOf(['resumo curto']) });

		const result = await ContextCompressorService.compressHistoryForce(history, { generateText }, 'u2');

		expect(result.history).toEqual([{ role: 'assistant', content: '[Resumo do contexto anterior]\nresumo curto' }]);
		expect(result.tokensBefore).toBeGreaterThan(result.tokensAfter);
		expect(result.tokensAfter).toBeGreaterThan(0);
	});

	test('compressIfNeeded calls OpenAI with prompt, max_tokens 2000, temperature 0', async () => {
		const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: 'resumo' } }] });
		const openai = { chat: { completions: { create } } } as unknown as OpenAi;
		vi.spyOn(console, 'log').mockImplementation(() => {});

		const result = await ContextCompressorService.compressIfNeeded([{ role: 'user', content: 'A'.repeat(1000) }], 100, 'gpt-x', openai);

		expect(result.didCompress).toBe(true);
		expect(create).toHaveBeenCalledTimes(1);
		const args = create.mock.calls[0][0];
		expect(args.model).toBe('gpt-x');
		expect(args.max_tokens).toBe(2000);
		expect(args.temperature).toBe(0);
		expect(args.messages).toHaveLength(1);
		expect(args.messages[0].role).toBe('user');
		expect(args.messages[0].content).toContain(`user: ${'A'.repeat(1000)}`);
	});

	test('compressIfNeeded falls back to truncated history text when OpenAI returns no content', async () => {
		const create = vi.fn().mockResolvedValue({ choices: [] });
		const openai = { chat: { completions: { create } } } as unknown as OpenAi;
		vi.spyOn(console, 'log').mockImplementation(() => {});

		const result = await ContextCompressorService.compressIfNeeded([{ role: 'user', content: 'B'.repeat(10000) }], 100, 'm', openai);

		const content = (result.history[0] as { content: string }).content;
		expect(content).toBe(`[Resumo do contexto anterior]\n${`user: ${'B'.repeat(10000)}`.substring(0, 4000)}`);
	});

	test('compressIfNeeded logs the threshold message when compressing', async () => {
		const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: 's' } }] });
		const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

		await ContextCompressorService.compressIfNeeded([{ role: 'user', content: 'C'.repeat(1000) }], 100, 'm', {
			chat: { completions: { create } },
		} as unknown as OpenAi);

		expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Context exceeds 80% limit'));
	});

	test('COMPRESSION_WARNING_MSG is the user-facing notice', () => {
		expect(COMPRESSION_WARNING_MSG).toBe('⚠️ Contexto comprimido para economizar espaço.');
	});
});
