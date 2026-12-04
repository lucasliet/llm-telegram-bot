import type OpenAi from 'openai';
import { expect, test } from 'vitest';
import { ContextCompressorService } from '@/service/ContextCompressorService.ts';

test('ContextCompressorService.compressHistory should use the correct prompt and return summary', async () => {
	const history: OpenAi.ChatCompletionMessageParam[] = [
		{ role: 'user', content: 'Oi, meu nome é Lucas.' },
		{ role: 'assistant', content: 'Olá Lucas!' },
		{ role: 'user', content: 'Gosto de TypeScript.' },
	];
	const mockResponseContent = '- Lucas gosta de TypeScript.';

	const mockService = {
		generateText: (_userKey: string, _quote: string, prompt: string) => {
			expect(prompt).toContain('You are an expert context compressor');
			expect(prompt).toContain('Output the summary in Portuguese (pt-BR)');
			expect(prompt).toContain('Oi, meu nome é Lucas.');

			const encoder = new TextEncoder();
			const chunk = JSON.stringify({ choices: [{ delta: { content: mockResponseContent } }] });
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(encoder.encode(`${chunk}\n`));
					controller.close();
				},
			});

			return {
				reader: stream.getReader(),
				responseMap: (body: string) => {
					try {
						return JSON.parse(body).choices[0]?.delta?.content || '';
					} catch {
						return '';
					}
				},
			};
		},
	};

	const result = await ContextCompressorService.compressHistory(history, mockService as any, 'test-user-key');

	expect(result.role).toBe('assistant');
	expect((result as any).content).toEqual(`[Resumo do contexto anterior]\n${mockResponseContent}`);
});

test('ContextCompressorService.compressIfNeeded should return false if tokens are below threshold', async () => {
	const history: OpenAi.ChatCompletionMessageParam[] = [{ role: 'user', content: 'Short message' }];
	const maxTokens = 10000;
	const model = 'gpt-4o';
	const mockOpenAi = {} as unknown as OpenAi;

	const result = await ContextCompressorService.compressIfNeeded(history, maxTokens, model, mockOpenAi);

	expect(result.didCompress).toBe(false);
	expect(result.history).toEqual(history);
});

test('ContextCompressorService.compressIfNeeded should return true and compressed history if tokens exceed threshold', async () => {
	const longText = 'A'.repeat(1000);
	const history: OpenAi.ChatCompletionMessageParam[] = [{ role: 'user', content: longText }];
	const maxTokens = 100;
	const model = 'gpt-4o';
	const mockResponseContent = 'Compressed summary';

	const mockOpenAi = {
		chat: {
			completions: {
				create: () =>
					Promise.resolve({
						choices: [{ message: { content: mockResponseContent } }],
					}),
			},
		},
	} as unknown as OpenAi;

	const result = await ContextCompressorService.compressIfNeeded(history, maxTokens, model, mockOpenAi);

	expect(result.didCompress).toBe(true);
	expect(result.history.length).toBe(1);
	expect((result.history[0] as any).content).toEqual(`[Resumo do contexto anterior]\n${mockResponseContent}`);
});
