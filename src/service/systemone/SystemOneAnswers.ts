import { encodeBase64 } from '@std/encoding/base64';
import { SYSTEM_ONE_THRESHOLDS } from '@/config/systemOne.ts';
import type { ClairicAnswer, ClefChoiceAnswer, ClefNoulAnswer, ClefScoreAnswer } from '@/service/systemone/types.ts';

/**
 * Options of {@link acceptText}.
 */
export interface AcceptTextOptions {
	maxPNull?: number;
	minConfidence?: number;
	minLength?: number;
}

/**
 * Whether the value is a finite number.
 *
 * @param value - Value to check.
 * @returns True for finite numbers.
 */
function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Whether a scalar Clairic answer passes the `p_null` and `confidence` gates. A missing `p_null` passes; a missing `confidence` does not.
 *
 * @param answer - The answer.
 * @param minConfidence - Minimum confidence (inclusive).
 * @param maxPNull - Maximum `p_null` (exclusive).
 * @returns True when the answer is trustworthy enough.
 */
function passesScalarGates(answer: ClairicAnswer, minConfidence: number, maxPNull: number): boolean {
	if (answer.valid === false) return false;
	if (!isFiniteNumber(answer.confidence) || answer.confidence < minConfidence) return false;
	if (answer.p_null !== undefined && !(isFiniteNumber(answer.p_null) && answer.p_null < maxPNull)) return false;
	return true;
}

/**
 * Accepts a Clef choice only when its confidence and the probability of the chosen option clear the thresholds.
 *
 * @param answer - Choice answer.
 * @param minConfidence - Minimum confidence (inclusive).
 * @param minProbability - Minimum probability of the chosen option (inclusive).
 * @returns The chosen option, or null.
 */
export function acceptChoice<O extends string>(answer: ClefChoiceAnswer<O> | undefined, minConfidence: number, minProbability: number): O | null {
	if (answer?.type !== 'choice' || typeof answer.choice !== 'string') return null;
	if (!isFiniteNumber(answer.confidence) || answer.confidence < minConfidence) return null;
	const probability = answer.probabilities?.[answer.choice];
	if (!isFiniteNumber(probability) || probability < minProbability) return null;
	return answer.choice;
}

/**
 * Reads a Clef noul answer.
 *
 * @param answer - Noul answer.
 * @returns The probability of yes when finite and within 0..1, otherwise null.
 */
export function noulValue(answer: ClefNoulAnswer | undefined): number | null {
	if (answer?.type !== 'noul') return null;
	return isFiniteNumber(answer.noul) && answer.noul >= 0 && answer.noul <= 1 ? answer.noul : null;
}

/**
 * Sums the probability of every score level at or above `minLevel`.
 *
 * @param answer - Score answer.
 * @param minLevel - Lowest level counted.
 * @returns The summed probability, or null when the answer has no usable probabilities.
 */
export function scoreProbabilityAtLeast(answer: ClefScoreAnswer | undefined, minLevel: number): number | null {
	if (answer?.type !== 'score' || !answer.probabilities || typeof answer.probabilities !== 'object') return null;
	let total = 0;
	for (const [level, probability] of Object.entries(answer.probabilities)) {
		if (!isFiniteNumber(probability)) return null;
		if (Number(level) >= minLevel) total += probability;
	}
	return total;
}

/**
 * Accepts a Clairic text answer: uses `value` (never `guess`), requires `p_null < maxPNull`, `confidence >= minConfidence` and a trimmed length of `minLength`.
 *
 * @param answer - Text answer.
 * @param opts - Overrides for the defaults (0.5, 0.6 and 1).
 * @returns The trimmed text, or null.
 */
export function acceptText(answer: ClairicAnswer | undefined, opts: AcceptTextOptions = {}): string | null {
	if (answer?.type !== 'text' || typeof answer.value !== 'string') return null;
	const maxPNull = opts.maxPNull ?? SYSTEM_ONE_THRESHOLDS.clairicMaxPNull;
	const minConfidence = opts.minConfidence ?? SYSTEM_ONE_THRESHOLDS.clairicMinConfidence;
	if (!passesScalarGates(answer, minConfidence, maxPNull)) return null;
	const text = answer.value.trim();
	return text.length >= (opts.minLength ?? 1) ? text : null;
}

/**
 * Accepts the items of a Clairic text list: drops non-strings, blanks and items whose confidence is below the minimum, then dedupes keeping order.
 * An item without a reported confidence is kept.
 *
 * @param answer - List answer.
 * @param minItemConfidence - Minimum per-item confidence (inclusive).
 * @returns The accepted items.
 */
export function acceptList(answer: ClairicAnswer | undefined, minItemConfidence: number): string[] {
	if (answer?.type !== 'list' || !Array.isArray(answer.value)) return [];
	const accepted: string[] = [];
	answer.value.forEach((item: unknown, index: number) => {
		if (typeof item !== 'string') return;
		const text = item.trim();
		if (!text || accepted.includes(text)) return;
		const confidence = answer.confidences?.[index];
		if (isFiniteNumber(confidence) && confidence < minItemConfidence) return;
		accepted.push(text);
	});
	return accepted;
}

/**
 * Accepts a Clairic boolean answer.
 *
 * @param answer - Boolean answer.
 * @param minConfidence - Minimum confidence (inclusive).
 * @returns The boolean, or null when missing, null or not confident enough.
 */
export function acceptBoolean(answer: ClairicAnswer | undefined, minConfidence: number): boolean | null {
	if (answer?.type !== 'boolean' || typeof answer.value !== 'boolean') return null;
	if (answer.valid === false || !isFiniteNumber(answer.confidence) || answer.confidence < minConfidence) return null;
	return answer.value;
}

/**
 * Accepts a Clairic enum answer.
 *
 * @param answer - Enum answer.
 * @param allowed - Allowed values.
 * @param minConfidence - Minimum confidence (inclusive).
 * @returns The value when allowed and confident enough, otherwise null.
 */
export function acceptEnum<T extends string>(answer: ClairicAnswer | undefined, allowed: readonly T[], minConfidence: number): T | null {
	if (answer?.type !== 'enum' || typeof answer.value !== 'string') return null;
	if (answer.valid === false || !isFiniteNumber(answer.confidence) || answer.confidence < minConfidence) return null;
	const value = answer.value;
	return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

/**
 * Accepts a Clairic date, time or datetime answer.
 *
 * @param answer - Temporal answer.
 * @param minConfidence - Minimum confidence (inclusive).
 * @param maxPNull - Maximum `p_null` (exclusive).
 * @returns The value string, or null.
 */
export function acceptTemporal(answer: ClairicAnswer | undefined, minConfidence: number, maxPNull: number): string | null {
	if (!answer || !['date', 'time', 'datetime'].includes(answer.type) || typeof answer.value !== 'string' || !answer.value) return null;
	return passesScalarGates(answer, minConfidence, maxPNull) ? answer.value : null;
}

/**
 * Accepts a Clairic number, duration or compute answer.
 *
 * @param answer - Numeric answer.
 * @param minConfidence - Minimum confidence (inclusive).
 * @param maxPNull - Maximum `p_null` (exclusive).
 * @returns The finite number, or null.
 */
export function acceptNumber(answer: ClairicAnswer | undefined, minConfidence: number, maxPNull: number): number | null {
	if (!answer || !['number', 'duration', 'compute'].includes(answer.type) || !isFiniteNumber(answer.value)) return null;
	return passesScalarGates(answer, minConfidence, maxPNull) ? answer.value : null;
}

/**
 * Cuts text to at most `maxChars` characters, keeping the head and ending with an ellipsis when something was removed.
 *
 * @param text - Text to trim.
 * @param maxChars - Maximum result length.
 * @returns The original text, or its head plus `…`.
 */
export function trimForState(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	if (maxChars <= 0) return '';
	return `${text.slice(0, maxChars - 1)}…`;
}

/**
 * Splits text into chunks of at most `maxChars`, preferring paragraph breaks, then line breaks, then a hard cut. Text beyond `maxChunks` is dropped.
 *
 * @param text - Text to split.
 * @param maxChars - Maximum chunk length.
 * @param maxChunks - Maximum number of chunks.
 * @returns The chunks, in order.
 */
export function chunkText(text: string, maxChars: number, maxChunks: number): string[] {
	const chunks: string[] = [];
	if (!text || maxChars <= 0) return chunks;
	let position = 0;
	while (position < text.length && chunks.length < maxChunks) {
		const end = Math.min(position + maxChars, text.length);
		let cut = end - position;
		if (end < text.length) {
			const window = text.slice(position, end);
			const paragraph = window.lastIndexOf('\n\n');
			const line = window.lastIndexOf('\n');
			if (paragraph > 0) cut = paragraph + 2;
			else if (line > 0) cut = line + 1;
		}
		chunks.push(text.slice(position, position + cut));
		position += cut;
	}
	return chunks;
}

/**
 * Encodes bytes as base64 for Clef and Clairic media payloads.
 *
 * @param bytes - Bytes to encode.
 * @returns The base64 string.
 */
export function toBase64(bytes: Uint8Array): string {
	return encodeBase64(bytes);
}
