import type OpenAi from 'openai';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { COMPRESSION_WARNING_MSG, ContextCompressorService, TOPIC_RESET_WARNING_MSG } from '@/service/ContextCompressorService.ts';

const bigHistory: OpenAi.ChatCompletionMessageParam[] = [
	{ role: 'user', content: 'x'.repeat(4000) },
	{ role: 'assistant', content: 'y'.repeat(4000) },
];

function fakeOpenAi(summary = 'resumo') {
	return { chat: { completions: { create: vi.fn().mockResolvedValue({ choices: [{ message: { content: summary } }] }) } } };
}

beforeEach(() => {
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

test('exports the fixed topic reset warning', () => {
	expect(TOPIC_RESET_WARNING_MSG).toBe('🔄 Novo assunto detectado: o histórico anterior foi descartado (fatos importantes foram mantidos).');
	expect(TOPIC_RESET_WARNING_MSG).not.toBe(COMPRESSION_WARNING_MSG);
});

test('resetOnTopicChange drops the history without calling the LLM and runs onBeforeReset with the old history', async () => {
	const openai = fakeOpenAi();
	const onBeforeReset = vi.fn().mockResolvedValue(undefined);

	const result = await ContextCompressorService.compressIfNeeded(bigHistory, 100, 'm', openai as any, { resetOnTopicChange: true, onBeforeReset });

	expect(result).toEqual({ history: [], didCompress: true, mode: 'topic_reset' });
	expect(onBeforeReset).toHaveBeenCalledWith(bigHistory);
	expect(openai.chat.completions.create).not.toHaveBeenCalled();
});

test('resetOnTopicChange still resets when onBeforeReset throws', async () => {
	const openai = fakeOpenAi();
	const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

	const result = await ContextCompressorService.compressIfNeeded(bigHistory, 100, 'm', openai as any, {
		resetOnTopicChange: true,
		onBeforeReset: () => Promise.reject(new Error('boom')),
	});

	expect(result).toEqual({ history: [], didCompress: true, mode: 'topic_reset' });
	expect(errSpy).toHaveBeenCalled();
});

test('resetOnTopicChange without onBeforeReset resets directly', async () => {
	const result = await ContextCompressorService.compressIfNeeded(bigHistory, 100, 'm', fakeOpenAi() as any, { resetOnTopicChange: true });
	expect(result.mode).toBe('topic_reset');
	expect(result.history).toEqual([]);
});

test('resetOnTopicChange does nothing when compression is not needed', async () => {
	const onBeforeReset = vi.fn();
	const small: OpenAi.ChatCompletionMessageParam[] = [{ role: 'user', content: 'oi' }];

	const result = await ContextCompressorService.compressIfNeeded(small, 100_000, 'm', fakeOpenAi() as any, { resetOnTopicChange: true, onBeforeReset });

	expect(result).toEqual({ history: small, didCompress: false });
	expect(onBeforeReset).not.toHaveBeenCalled();
});

test('without options the history is summarized and mode is summary', async () => {
	const openai = fakeOpenAi('o resumo');

	const result = await ContextCompressorService.compressIfNeeded(bigHistory, 100, 'm', openai as any);

	expect(result.mode).toBe('summary');
	expect(result.didCompress).toBe(true);
	expect(result.history).toEqual([{ role: 'assistant', content: '[Resumo do contexto anterior]\no resumo' }]);
	expect(openai.chat.completions.create).toHaveBeenCalledTimes(1);
});

test('resetOnTopicChange false keeps the summary mode', async () => {
	const openai = fakeOpenAi();
	const onBeforeReset = vi.fn();

	const result = await ContextCompressorService.compressIfNeeded(bigHistory, 100, 'm', openai as any, { resetOnTopicChange: false, onBeforeReset });

	expect(result.mode).toBe('summary');
	expect(onBeforeReset).not.toHaveBeenCalled();
});
