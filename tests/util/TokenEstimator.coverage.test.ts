import { describe, expect, test } from 'vitest';
import { estimateTokens, estimateTokensFromString, shouldCompress } from '@/util/TokenEstimator.ts';

describe('TokenEstimator', () => {
	test('estimateTokensFromString rounds up length / 4', () => {
		expect(estimateTokensFromString('')).toBe(0);
		expect(estimateTokensFromString('abcd')).toBe(1);
		expect(estimateTokensFromString('abcde')).toBe(2);
		expect(estimateTokensFromString('x'.repeat(400))).toBe(100);
	});

	test('estimateTokens uses the JSON serialized length', () => {
		// '["abc"]' has 7 chars -> ceil(7/4) = 2
		expect(estimateTokens(['abc'])).toBe(2);
		expect(estimateTokens([])).toBe(1);
	});

	test('shouldCompress triggers strictly above 80% of max', () => {
		expect(shouldCompress(80, 100)).toBe(false);
		expect(shouldCompress(81, 100)).toBe(true);
		expect(shouldCompress(0, 100)).toBe(false);
	});
});
