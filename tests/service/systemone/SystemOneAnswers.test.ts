import { describe, expect, test } from 'vitest';
import {
	acceptBoolean,
	acceptChoice,
	acceptEnum,
	acceptList,
	acceptNumber,
	acceptTemporal,
	acceptText,
	chunkText,
	noulValue,
	scoreProbabilityAtLeast,
	toBase64,
	trimForState,
} from '@/service/systemone/SystemOneAnswers.ts';
import type { ClairicAnswer, ClefChoiceAnswer, ClefNoulAnswer, ClefScoreAnswer } from '@/service/systemone/types.ts';

const choice = (value: string, probability: number, confidence: number): ClefChoiceAnswer => ({
	type: 'choice',
	choice: value,
	probabilities: { [value]: probability, other: 1 - probability },
	confidence,
});
const text = (value: unknown, extra: Partial<ClairicAnswer> = {}): ClairicAnswer => ({ type: 'text', value, confidence: 0.9, p_null: 0.01, ...extra });

describe('acceptChoice', () => {
	test('accepts when confidence and probability are at the thresholds', () => {
		expect(acceptChoice(choice('generate_image', 0.7, 0.6), 0.6, 0.7)).toBe('generate_image');
	});
	test('rejects just below either threshold', () => {
		expect(acceptChoice(choice('a', 0.69, 0.9), 0.6, 0.7)).toBeNull();
		expect(acceptChoice(choice('a', 0.9, 0.59), 0.6, 0.7)).toBeNull();
	});
	test('rejects undefined, wrong type, non finite and missing probabilities', () => {
		expect(acceptChoice(undefined, 0, 0)).toBeNull();
		expect(acceptChoice({ type: 'noul', noul: 1 } as unknown as ClefChoiceAnswer, 0, 0)).toBeNull();
		expect(acceptChoice({ ...choice('a', 0.9, 0.9), confidence: Number.NaN }, 0, 0)).toBeNull();
		expect(acceptChoice({ ...choice('a', 0.9, 0.9), choice: 1 as unknown as string }, 0, 0)).toBeNull();
		expect(acceptChoice({ type: 'choice', choice: 'a', probabilities: {}, confidence: 1 }, 0, 0)).toBeNull();
		expect(acceptChoice({ type: 'choice', choice: 'a', probabilities: { a: Number.NaN }, confidence: 1 }, 0, 0)).toBeNull();
		expect(acceptChoice({ type: 'choice', choice: 'a', confidence: 1 } as unknown as ClefChoiceAnswer, 0, 0)).toBeNull();
	});
});

describe('noulValue', () => {
	test('returns finite values within 0..1', () => {
		expect(noulValue({ type: 'noul', noul: 0 })).toBe(0);
		expect(noulValue({ type: 'noul', noul: 0.42 })).toBe(0.42);
		expect(noulValue({ type: 'noul', noul: 1 })).toBe(1);
	});
	test('returns null for undefined, wrong type, NaN, Infinity and out of range', () => {
		expect(noulValue(undefined)).toBeNull();
		expect(noulValue({ type: 'choice' } as unknown as ClefNoulAnswer)).toBeNull();
		expect(noulValue({ type: 'noul', noul: Number.NaN })).toBeNull();
		expect(noulValue({ type: 'noul', noul: Number.POSITIVE_INFINITY })).toBeNull();
		expect(noulValue({ type: 'noul', noul: 1.01 })).toBeNull();
		expect(noulValue({ type: 'noul', noul: -0.01 })).toBeNull();
		expect(noulValue({ type: 'noul', noul: '0.5' as unknown as number })).toBeNull();
	});
});

describe('scoreProbabilityAtLeast', () => {
	const score = (probabilities: Record<string, number>): ClefScoreAnswer => ({ type: 'score', score: 1, legend: {}, probabilities, confidence: 1 });
	test('sums the levels at or above the minimum', () => {
		const answer = score({ '0': 0.1, '1': 0.2, '2': 0.3, '3': 0.4 });
		expect(scoreProbabilityAtLeast(answer, 2)).toBeCloseTo(0.7);
		expect(scoreProbabilityAtLeast(answer, 0)).toBeCloseTo(1);
		expect(scoreProbabilityAtLeast(answer, 3)).toBeCloseTo(0.4);
		expect(scoreProbabilityAtLeast(answer, 4)).toBe(0);
	});
	test('returns null for undefined, wrong type, missing or non finite probabilities', () => {
		expect(scoreProbabilityAtLeast(undefined, 1)).toBeNull();
		expect(scoreProbabilityAtLeast({ type: 'noul' } as unknown as ClefScoreAnswer, 1)).toBeNull();
		expect(scoreProbabilityAtLeast({ type: 'score' } as unknown as ClefScoreAnswer, 1)).toBeNull();
		expect(scoreProbabilityAtLeast(score({ '0': Number.NaN }), 0)).toBeNull();
	});
});

describe('acceptText', () => {
	test('returns the trimmed value, using value and never guess', () => {
		expect(acceptText(text('  gato astronauta  '))).toBe('gato astronauta');
		expect(acceptText(text(null, { guess: 'INV-1', confidence: 0.99, p_null: 1 }))).toBeNull();
	});
	test('applies the default gates: p_null below 0.5 and confidence at least 0.6', () => {
		expect(acceptText(text('x', { confidence: 0.6, p_null: 0.49 }))).toBe('x');
		expect(acceptText(text('x', { confidence: 0.59 }))).toBeNull();
		expect(acceptText(text('x', { p_null: 0.5 }))).toBeNull();
	});
	test('honours overrides and minLength after trimming', () => {
		expect(acceptText(text('abc', { confidence: 0.3, p_null: 0.7 }), { minConfidence: 0.3, maxPNull: 0.8 })).toBe('abc');
		expect(acceptText(text(' ab '), { minLength: 3 })).toBeNull();
		expect(acceptText(text('   '))).toBeNull();
		expect(acceptText(text('abc'), { minLength: 3 })).toBe('abc');
	});
	test('rejects invalid answers, missing confidence, non finite p_null and wrong shapes', () => {
		expect(acceptText(undefined)).toBeNull();
		expect(acceptText({ type: 'number', value: 'x', confidence: 1 })).toBeNull();
		expect(acceptText(text(5))).toBeNull();
		expect(acceptText(text('x', { valid: false }))).toBeNull();
		expect(acceptText({ type: 'text', value: 'x' })).toBeNull();
		expect(acceptText(text('x', { confidence: Number.NaN }))).toBeNull();
		expect(acceptText(text('x', { p_null: Number.NaN }))).toBeNull();
		expect(acceptText({ type: 'text', value: 'x', confidence: 0.9 })).toBe('x');
	});
});

describe('acceptList', () => {
	const list = (value: unknown, confidences?: number[]): ClairicAnswer => ({ type: 'list', value, confidences });
	test('drops null, non string, blank and low confidence items, dedupes and keeps order', () => {
		const answer = list(['b', null, ' a ', 'b', '', 7, 'low', 'a'], [0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.49, 0.9]);
		expect(acceptList(answer, 0.5)).toEqual(['b', 'a']);
	});
	test('keeps an item exactly at the threshold and items without a reported confidence', () => {
		expect(acceptList(list(['a', 'b'], [0.5]), 0.5)).toEqual(['a', 'b']);
		expect(acceptList(list(['a']), 0.9)).toEqual(['a']);
		expect(acceptList(list(['a'], [Number.NaN]), 0.9)).toEqual(['a']);
	});
	test('returns an empty list for undefined, wrong type and non array values', () => {
		expect(acceptList(undefined, 0.5)).toEqual([]);
		expect(acceptList({ type: 'text', value: ['a'] }, 0.5)).toEqual([]);
		expect(acceptList(list('a'), 0.5)).toEqual([]);
	});
});

describe('acceptBoolean', () => {
	test('returns the value at or above the confidence', () => {
		expect(acceptBoolean({ type: 'boolean', value: true, confidence: 0.7 }, 0.7)).toBe(true);
		expect(acceptBoolean({ type: 'boolean', value: false, confidence: 0.9 }, 0.7)).toBe(false);
	});
	test('returns null when low confidence, invalid, null, missing or wrong type', () => {
		expect(acceptBoolean({ type: 'boolean', value: true, confidence: 0.69 }, 0.7)).toBeNull();
		expect(acceptBoolean({ type: 'boolean', value: true, confidence: 1, valid: false }, 0.7)).toBeNull();
		expect(acceptBoolean({ type: 'boolean', value: null, confidence: 1 }, 0.7)).toBeNull();
		expect(acceptBoolean({ type: 'boolean', value: true }, 0.7)).toBeNull();
		expect(acceptBoolean({ type: 'text', value: true, confidence: 1 }, 0.7)).toBeNull();
		expect(acceptBoolean(undefined, 0.7)).toBeNull();
	});
});

describe('acceptEnum', () => {
	const allowed = ['pt', 'en'] as const;
	test('returns an allowed value with enough confidence', () => {
		expect(acceptEnum({ type: 'enum', value: 'pt', confidence: 0.6 }, allowed, 0.6)).toBe('pt');
	});
	test('returns null for values outside the list, low confidence, invalid or wrong shapes', () => {
		expect(acceptEnum({ type: 'enum', value: 'fr', confidence: 1 }, allowed, 0.6)).toBeNull();
		expect(acceptEnum({ type: 'enum', value: 'pt', confidence: 0.59 }, allowed, 0.6)).toBeNull();
		expect(acceptEnum({ type: 'enum', value: 'pt', confidence: 1, valid: false }, allowed, 0.6)).toBeNull();
		expect(acceptEnum({ type: 'enum', value: 1, confidence: 1 }, allowed, 0.6)).toBeNull();
		expect(acceptEnum({ type: 'text', value: 'pt', confidence: 1 }, allowed, 0.6)).toBeNull();
		expect(acceptEnum(undefined, allowed, 0.6)).toBeNull();
	});
});

describe('acceptTemporal', () => {
	test('accepts date, time and datetime values passing the gates', () => {
		expect(acceptTemporal({ type: 'datetime', value: '2026-12-05T15:00:00', confidence: 0.7, p_null: 0.49 }, 0.7, 0.5)).toBe('2026-12-05T15:00:00');
		expect(acceptTemporal({ type: 'date', value: '2026-12-05', confidence: 0.9 }, 0.7, 0.5)).toBe('2026-12-05');
		expect(acceptTemporal({ type: 'time', value: '15:00', confidence: 0.9, p_null: 0 }, 0.7, 0.5)).toBe('15:00');
	});
	test('rejects null values, guess only, high p_null, low confidence and wrong types', () => {
		expect(acceptTemporal({ type: 'datetime', value: null, guess: '2026-12-05T15:00:00', confidence: 0.99 }, 0.7, 0.5)).toBeNull();
		expect(acceptTemporal({ type: 'datetime', value: '2026-12-05T15:00:00', confidence: 0.99, p_null: 0.5 }, 0.7, 0.5)).toBeNull();
		expect(acceptTemporal({ type: 'datetime', value: '2026-12-05T15:00:00', confidence: 0.69 }, 0.7, 0.5)).toBeNull();
		expect(acceptTemporal({ type: 'datetime', value: '', confidence: 1 }, 0.7, 0.5)).toBeNull();
		expect(acceptTemporal({ type: 'text', value: '2026-12-05', confidence: 1 }, 0.7, 0.5)).toBeNull();
		expect(acceptTemporal(undefined, 0.7, 0.5)).toBeNull();
	});
});

describe('acceptNumber', () => {
	test('accepts number, duration and compute answers passing the gates', () => {
		expect(acceptNumber({ type: 'duration', value: 30, confidence: 0.8, p_null: 0.1 }, 0.7, 0.5)).toBe(30);
		expect(acceptNumber({ type: 'number', value: 0, confidence: 0.8 }, 0.7, 0.5)).toBe(0);
		expect(acceptNumber({ type: 'compute', value: -2.5, confidence: 0.8 }, 0.7, 0.5)).toBe(-2.5);
	});
	test('rejects NaN, Infinity, strings, high p_null, low confidence and wrong types', () => {
		expect(acceptNumber({ type: 'number', value: Number.NaN, confidence: 1 }, 0.7, 0.5)).toBeNull();
		expect(acceptNumber({ type: 'number', value: Number.POSITIVE_INFINITY, confidence: 1 }, 0.7, 0.5)).toBeNull();
		expect(acceptNumber({ type: 'number', value: '3', confidence: 1 }, 0.7, 0.5)).toBeNull();
		expect(acceptNumber({ type: 'duration', value: 3, confidence: 1, p_null: 0.6 }, 0.7, 0.5)).toBeNull();
		expect(acceptNumber({ type: 'duration', value: 3, confidence: 0.5 }, 0.7, 0.5)).toBeNull();
		expect(acceptNumber({ type: 'text', value: 3, confidence: 1 }, 0.7, 0.5)).toBeNull();
		expect(acceptNumber(undefined, 0.7, 0.5)).toBeNull();
	});
});

describe('trimForState', () => {
	test('returns short text unchanged and cuts long text to the limit with an ellipsis', () => {
		expect(trimForState('abc', 3)).toBe('abc');
		expect(trimForState('abcdef', 4)).toBe('abc…');
		expect(trimForState('abcdef', 4)).toHaveLength(4);
	});
	test('returns an empty string for a non positive limit', () => {
		expect(trimForState('abc', 0)).toBe('');
		expect(trimForState('abc', -1)).toBe('');
	});
});

describe('chunkText', () => {
	test('returns a single chunk when the text fits and nothing for empty text or bad limits', () => {
		expect(chunkText('abc', 10, 4)).toEqual(['abc']);
		expect(chunkText('', 10, 4)).toEqual([]);
		expect(chunkText('abc', 0, 4)).toEqual([]);
		expect(chunkText('abc', 10, 0)).toEqual([]);
	});
	test('prefers paragraph boundaries, then line boundaries, then a hard cut', () => {
		expect(chunkText('aaaa\n\nbbbb\n\ncccc', 11, 5)).toEqual(['aaaa\n\n', 'bbbb\n\ncccc']);
		expect(chunkText('aaaa\nbbbb\ncccc', 10, 5)).toEqual(['aaaa\nbbbb\n', 'cccc']);
		expect(chunkText('abcdefghij', 4, 5)).toEqual(['abcd', 'efgh', 'ij']);
	});
	test('every chunk respects the limit and chunks concatenate back to the text', () => {
		const long = Array.from({ length: 30 }, (_, i) => `linha ${i}`).join('\n');
		const chunks = chunkText(long, 40, 100);
		expect(chunks.every((chunk) => chunk.length <= 40)).toBe(true);
		expect(chunks.join('')).toBe(long);
	});
	test('drops everything past maxChunks', () => {
		const chunks = chunkText('a'.repeat(50), 10, 4);
		expect(chunks).toHaveLength(4);
		expect(chunks.join('')).toBe('a'.repeat(40));
	});
});

test('toBase64 encodes bytes', () => {
	expect(toBase64(new TextEncoder().encode('System One'))).toBe('U3lzdGVtIE9uZQ==');
	expect(toBase64(new Uint8Array())).toBe('');
});
