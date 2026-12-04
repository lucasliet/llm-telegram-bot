import {
	CLAIRIC_SELECTOR,
	CLEF_SELECTOR,
	type ClairicModelId,
	type ClefModelId,
	isSystemOneFeatureEnabled,
	SYSTEM_ONE_MODELS,
	SYSTEM_ONE_TIMEOUTS_MS,
	type SystemOneFeature,
} from '@/config/systemOne.ts';
import type { ClairicRequestInput, ClairicResponse, ClefOutput, ClefQuestion, ClefQuestions, ClefRequestInput } from '@/service/systemone/types.ts';

/**
 * Subset of `env.AI` used by System One (run only).
 */
export interface SystemOneBinding {
	run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

/**
 * Why a System One call returned null.
 */
export type SystemOneFailureReason = 'unavailable' | 'invalid_input' | 'error' | 'timeout' | 'invalid_response';

/**
 * Callback invoked once when a call returns null.
 */
export type SystemOneFailureHandler = (reason: SystemOneFailureReason) => void;

const MAX_CLEF_QUESTIONS = 64;
const MAX_MEDIA_ITEMS = 4;
const QUESTION_ID_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;

let activeBinding: SystemOneBinding | null = null;
const unavailableLogged = new Set<SystemOneFeature>();

class SystemOneTimeoutError extends Error {}

/**
 * Removes empty or undefined media arrays (and any undefined key) so the request only carries keys the model schema accepts.
 *
 * @param body - Request body.
 * @returns The body without empty media arrays or undefined values.
 */
function compactBody(body: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0)));
}

/**
 * Register the binding System One uses. It is separate from the Workers AI registration so existing tests never trigger Clef/Clairic calls.
 * Registering after none was set, or unregistering, resets the "unavailable already logged" memory; re-registering per queue batch does not.
 *
 * @param binding - A binding exposing `run`, or null to unregister it.
 */
export function setSystemOneBinding(binding: SystemOneBinding | null): void {
	if (activeBinding === null || binding === null) unavailableLogged.clear();
	activeBinding = binding;
}

/**
 * Whether a System One binding is registered.
 *
 * @returns True when a binding is registered.
 */
export function hasSystemOneBinding(): boolean {
	return activeBinding !== null;
}

/**
 * Whether a feature can run: binding present and feature enabled by configuration.
 *
 * @param feature - Feature to check.
 * @returns True when calls for the feature may be made.
 */
export function isSystemOneAvailable(feature: SystemOneFeature): boolean {
	return activeBinding !== null && isSystemOneFeatureEnabled(feature);
}

/**
 * Writes the single telemetry line of a call. It never contains message text, only sizes, ids and timings.
 *
 * @param fields - Telemetry fields; `reason` is absent on success.
 */
function logCall(fields: {
	feature: SystemOneFeature;
	model: string;
	ok: boolean;
	ms: number;
	inputTokens?: number;
	passes?: number;
	reason?: SystemOneFailureReason;
}): void {
	console.log('[SystemOne]', JSON.stringify(fields));
}

/**
 * Invokes a failure handler, swallowing anything it throws.
 *
 * @param onFailure - Optional handler.
 * @param reason - Why the call returned null.
 */
function notifyFailure(onFailure: SystemOneFailureHandler | undefined, reason: SystemOneFailureReason): void {
	if (!onFailure) return;
	try {
		onFailure(reason);
	} catch {}
}

/**
 * Logs an unavailable call, at most once per feature until the binding is registered again.
 *
 * @param feature - Feature that was requested.
 * @param model - Model selector that would have been called.
 */
function logUnavailable(feature: SystemOneFeature, model: string): void {
	if (unavailableLogged.has(feature)) return;
	unavailableLogged.add(feature);
	logCall({ feature, model, ok: false, ms: 0, reason: 'unavailable' });
}

/**
 * Runs the binding with a timeout. The timer is always cleared.
 *
 * @param binding - Binding to call.
 * @param model - Full model id.
 * @param body - Request body.
 * @param timeoutMs - Timeout in milliseconds.
 * @returns The raw response.
 * @throws SystemOneTimeoutError on timeout, or whatever the binding throws.
 */
async function runWithTimeout(binding: SystemOneBinding, model: string, body: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new SystemOneTimeoutError('System One timeout')), timeoutMs);
	});
	try {
		return await Promise.race([binding.run(model, body), timeout]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Whether the value is a plain object.
 *
 * @param value - Value to check.
 * @returns True for non-null, non-array objects.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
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
 * Whether every value of a probability map is a finite number.
 *
 * @param value - Candidate probability map.
 * @returns True when it is an object of finite numbers.
 */
function isProbabilityMap(value: unknown): boolean {
	return isRecord(value) && Object.values(value).every(isFiniteNumber);
}

/**
 * Validates one question definition locally (option and level counts).
 *
 * @param question - Question to validate.
 * @returns True when Clef would accept it.
 */
function isValidQuestion(question: ClefQuestion): boolean {
	if (!isRecord(question)) return false;
	if (question.type === 'noul') return true;
	if (question.type === 'choice') {
		const options = isRecord(question.criteria) ? Object.keys(question.criteria).length : 0;
		return options >= 2 && options <= 255;
	}
	if (question.type === 'score') {
		return Array.isArray(question.criteria) && question.criteria.length >= 2 && question.criteria.length <= 10;
	}
	return false;
}

/**
 * Validates a Clef request locally before spending a call.
 *
 * @param model - Model id.
 * @param input - Request input.
 * @returns True when the request is well formed.
 */
function isValidClefInput(model: ClefModelId, input: ClefRequestInput<ClefQuestions>): boolean {
	const ids = Object.keys(input.questions ?? {});
	if (ids.length === 0 || ids.length > MAX_CLEF_QUESTIONS) return false;
	if (!ids.every((id) => QUESTION_ID_PATTERN.test(id) && isValidQuestion(input.questions[id]))) return false;
	if ((input.images?.length ?? 0) > MAX_MEDIA_ITEMS) return false;
	const audioCount = input.audio?.length ?? 0;
	if (audioCount > 0 && (model !== SYSTEM_ONE_MODELS.clefOmni || audioCount > MAX_MEDIA_ITEMS)) return false;
	return true;
}

/**
 * Whether a raw Clef answer matches its question: same type and finite numbers.
 *
 * @param question - The question that was asked.
 * @param answer - The raw answer.
 * @returns True when the answer is usable.
 */
function isValidClefAnswer(question: ClefQuestion, answer: unknown): boolean {
	if (!isRecord(answer) || answer.type !== question.type) return false;
	if (question.type === 'noul') return isFiniteNumber(answer.noul);
	if (question.type === 'choice') {
		return typeof answer.choice === 'string' && isFiniteNumber(answer.confidence) && isProbabilityMap(answer.probabilities);
	}
	return isFiniteNumber(answer.score) && isFiniteNumber(answer.confidence) && isProbabilityMap(answer.probabilities);
}

/**
 * Validates a raw Clef response against the questions that were sent.
 *
 * @param raw - Raw binding response.
 * @param questions - Questions sent.
 * @returns True when every requested id has a well formed answer.
 */
function isValidClefResponse(raw: unknown, questions: ClefQuestions): boolean {
	if (!isRecord(raw) || !isRecord(raw.answers)) return false;
	const answers = raw.answers;
	return Object.entries(questions).every(([id, question]) => isValidClefAnswer(question, answers[id]));
}

/**
 * Validates one Clairic answer: same type as the field, lists carry arrays, estimates carry finite values.
 *
 * @param field - The field spec that was sent.
 * @param answer - The raw answer.
 * @returns True when the answer is usable.
 */
function isValidClairicAnswer(field: ClairicRequestInput['fields'][string], answer: unknown): boolean {
	if (!isRecord(answer) || answer.type !== field.type || !('value' in answer)) return false;
	if (field.type === 'list' || field.type === 'forecast') return Array.isArray(answer.value);
	if (field.type === 'estimate') return isFiniteNumber(answer.value);
	return true;
}

/**
 * Validates a raw Clairic response against the fields that were sent.
 *
 * @param raw - Raw binding response.
 * @param fields - Fields sent.
 * @returns True when every requested field has a well formed answer.
 */
function isValidClairicResponse(raw: unknown, fields: ClairicRequestInput['fields']): boolean {
	if (!isRecord(raw) || !isRecord(raw.answers)) return false;
	const answers = raw.answers;
	return Object.entries(fields).every(([name, field]) => isValidClairicAnswer(field, answers[name]));
}

/**
 * Shared call pipeline: availability, local validation, timeout, response validation and telemetry. Never throws.
 *
 * @param params - Call parameters.
 * @returns The raw response when valid, otherwise null.
 */
async function execute(params: {
	feature: SystemOneFeature;
	modelId: string;
	selector: string;
	body: () => Record<string, unknown>;
	validInput: boolean;
	timeoutMs: number;
	validate: (raw: unknown) => boolean;
	onFailure?: SystemOneFailureHandler;
}): Promise<unknown | null> {
	const { feature, modelId, selector } = params;
	const binding = activeBinding;
	if (!binding || !isSystemOneFeatureEnabled(feature)) {
		logUnavailable(feature, selector);
		notifyFailure(params.onFailure, 'unavailable');
		return null;
	}
	const started = Date.now();
	const fail = (reason: SystemOneFailureReason): null => {
		logCall({ feature, model: selector, ok: false, ms: Date.now() - started, reason });
		notifyFailure(params.onFailure, reason);
		return null;
	};
	if (!params.validInput) return fail('invalid_input');
	let raw: unknown;
	try {
		raw = await runWithTimeout(binding, modelId, params.body(), params.timeoutMs);
	} catch (error) {
		return fail(error instanceof SystemOneTimeoutError ? 'timeout' : 'error');
	}
	if (!params.validate(raw)) return fail('invalid_response');
	const usage = isRecord(raw) && isRecord(raw.usage) ? raw.usage : {};
	logCall({
		feature,
		model: selector,
		ok: true,
		ms: Date.now() - started,
		inputTokens: isFiniteNumber(usage.input_tokens) ? usage.input_tokens : undefined,
		passes: isFiniteNumber(usage.passes) ? usage.passes : undefined,
	});
	return raw;
}

/**
 * Runs a Clef decision call. Never throws. Returns null when: the feature is unavailable; the input is invalid locally (0 or more than 64 questions,
 * bad id, bad option/level counts, more than 4 images, audio on a non-omni model); the binding throws; the call times out; the response lacks an
 * `answers` object or any requested id; an answer `type` differs from the question type; or numbers are not finite.
 *
 * @param feature - Feature making the call (flags and telemetry).
 * @param model - Clef model id.
 * @param input - State, questions and optional media.
 * @param timeoutMs - Timeout; defaults to the model's entry in SYSTEM_ONE_TIMEOUTS_MS.
 * @param onFailure - Optional callback invoked once with the reason when the call returns null.
 * @returns The validated output, or null.
 */
export async function runClef<Q extends ClefQuestions>(
	feature: SystemOneFeature,
	model: ClefModelId,
	input: ClefRequestInput<Q>,
	timeoutMs?: number,
	onFailure?: SystemOneFailureHandler,
): Promise<ClefOutput<Q> | null> {
	try {
		const raw = await execute({
			feature,
			modelId: model,
			selector: CLEF_SELECTOR[model],
			body: () => compactBody({ ...input, model: CLEF_SELECTOR[model] }),
			validInput: isValidClefInput(model, input),
			timeoutMs: timeoutMs ?? (model === SYSTEM_ONE_MODELS.clefOmni ? SYSTEM_ONE_TIMEOUTS_MS.clefOmni : SYSTEM_ONE_TIMEOUTS_MS.clef),
			validate: (response) => isValidClefResponse(response, input.questions),
			onFailure,
		});
		return raw as ClefOutput<Q> | null;
	} catch {
		notifyFailure(onFailure, 'error');
		return null;
	}
}

/**
 * Runs a Clairic extraction call. Never throws. Same null rules as {@link runClef}; it validates that `answers` is an object containing every
 * requested field with a `type` matching the field type (lists carry an array, estimates a finite value). Missing fields give null.
 *
 * @param feature - Feature making the call (flags and telemetry).
 * @param model - Clairic model id.
 * @param input - State, fields and optional media.
 * @param timeoutMs - Timeout; defaults to the model's entry in SYSTEM_ONE_TIMEOUTS_MS.
 * @param onFailure - Optional callback invoked once with the reason when the call returns null.
 * @returns The validated response, or null.
 */
export async function runClairic(
	feature: SystemOneFeature,
	model: ClairicModelId,
	input: ClairicRequestInput,
	timeoutMs?: number,
	onFailure?: SystemOneFailureHandler,
): Promise<ClairicResponse | null> {
	try {
		const fieldCount = Object.keys(input.fields ?? {}).length;
		const raw = await execute({
			feature,
			modelId: model,
			selector: CLAIRIC_SELECTOR[model],
			body: () => compactBody({ ...input, model: CLAIRIC_SELECTOR[model] }),
			validInput: fieldCount > 0 && (input.images?.length ?? 0) <= MAX_MEDIA_ITEMS && (input.documents?.length ?? 0) <= MAX_MEDIA_ITEMS,
			timeoutMs: timeoutMs ?? (model === SYSTEM_ONE_MODELS.clairicFlash ? SYSTEM_ONE_TIMEOUTS_MS.clairicFlash : SYSTEM_ONE_TIMEOUTS_MS.clairic),
			validate: (response) => isValidClairicResponse(response, input.fields),
			onFailure,
		});
		return raw as ClairicResponse | null;
	} catch {
		notifyFailure(onFailure, 'error');
		return null;
	}
}
