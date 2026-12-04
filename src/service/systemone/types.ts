/**
 * Any JSON value accepted as Clef `state` or inside question instructions/criteria.
 */
export type ClefJson = string | number | boolean | null | ClefJson[] | { [key: string]: ClefJson };

/**
 * Question instructions: a non-empty string, or an object/array holding the question and referenced data.
 */
export type ClefInstructions = string | ClefJson[] | { [key: string]: ClefJson };

/**
 * Yes/no question; the answer is the probability of yes.
 */
export interface ClefNoulQuestion {
	type: 'noul';
	instructions: ClefInstructions;
	criteria?: { true?: ClefJson; false?: ClefJson };
}

/**
 * Pick-one question over 2..255 options.
 */
export interface ClefChoiceQuestion<O extends string = string> {
	type: 'choice';
	instructions: ClefInstructions;
	criteria: Record<O, ClefJson>;
}

/**
 * Ordered rubric question over 2..10 levels, lowest first.
 */
export interface ClefScoreQuestion {
	type: 'score';
	instructions: ClefInstructions;
	criteria: ClefJson[];
}

/**
 * Any Clef question.
 */
export type ClefQuestion = ClefNoulQuestion | ClefChoiceQuestion | ClefScoreQuestion;

/**
 * Map of question id to question (1..64 entries, ids matching `[A-Za-z0-9_.-]{1,100}`).
 */
export type ClefQuestions = Record<string, ClefQuestion>;

/**
 * Embedded media as a content type plus base64 payload.
 */
export interface ClefBase64Media {
	content_type: string;
	base64: string;
}

/**
 * Embedded image: a data URL or a base64 object (no remote URLs).
 */
export type ClefImageInput = `data:${string}` | `Data:${string}` | `DATA:${string}` | ClefBase64Media;

/**
 * Embedded audio (clef-omni only): a data URL or a base64 object.
 */
export type ClefAudioInput = `data:audio/${string}` | ClefBase64Media;

/**
 * Answer to a noul question.
 */
export interface ClefNoulAnswer {
	type: 'noul';
	noul: number;
}

/**
 * Answer to a choice question.
 */
export interface ClefChoiceAnswer<O extends string = string> {
	type: 'choice';
	choice: O;
	probabilities: Record<O, number>;
	confidence: number;
}

/**
 * Answer to a score question.
 */
export interface ClefScoreAnswer {
	type: 'score';
	score: number;
	legend: Record<string, ClefJson>;
	probabilities: Record<string, number>;
	confidence: number;
}

/**
 * Any Clef answer.
 */
export type ClefAnswer = ClefNoulAnswer | ClefChoiceAnswer | ClefScoreAnswer;

/**
 * Maps a question type to its answer type.
 */
export type ClefAnswerFor<Q extends ClefQuestion> = Q extends ClefNoulQuestion
	? ClefNoulAnswer
	: Q extends ClefChoiceQuestion<infer O>
		? ClefChoiceAnswer<O>
		: Q extends ClefScoreQuestion
			? ClefScoreAnswer
			: never;

/**
 * Token usage reported by Clef (output tokens are not billed).
 */
export interface ClefUsage {
	input_tokens: number;
	output_tokens: number;
}

/**
 * Validated Clef response.
 */
export interface ClefOutput<Q extends ClefQuestions = ClefQuestions> {
	model: string;
	answers: { [K in keyof Q]: ClefAnswerFor<Q[K]> };
	usage: ClefUsage;
}

/**
 * Input of {@link runClef}; the `model` selector is added by the client.
 */
export interface ClefRequestInput<Q extends ClefQuestions> {
	state: ClefJson;
	questions: Q;
	images?: ClefImageInput[];
	audio?: ClefAudioInput[];
}

/**
 * Clairic field spec shared fields.
 */
interface ClairicBaseField {
	instructions?: string;
}

/**
 * Clairic text field: a verbatim span of the state. Each text field costs one extra pass.
 */
export interface ClairicTextField extends ClairicBaseField {
	type: 'text';
	nullable?: boolean;
	knowledge?: boolean;
	minLength?: number;
	maxLength?: number;
	pattern?: string;
	enum?: string[];
}

/**
 * Clairic number field.
 */
export interface ClairicNumberField extends ClairicBaseField {
	type: 'number';
	nullable?: boolean;
	unit?: string;
	integer?: boolean;
	decimals?: number;
	knowledge?: boolean;
	source_only?: boolean;
	minimum?: number;
	maximum?: number;
	exclusiveMinimum?: number;
	exclusiveMaximum?: number;
	enum?: number[];
}

/**
 * Clairic computed number field (must be nullable).
 */
export interface ClairicComputeField extends ClairicBaseField {
	type: 'compute';
	nullable?: true;
	unit?: string;
	integer?: boolean;
	decimals?: number;
	null_threshold?: number;
}

/**
 * Clairic date, time or datetime field.
 */
export interface ClairicTemporalField extends ClairicBaseField {
	type: 'date' | 'time' | 'datetime';
	source_only?: boolean;
	null_threshold?: number;
}

/**
 * Units a duration field can use.
 */
export type ClairicDurationUnit = 'seconds' | 'minutes' | 'hours' | 'days' | 'weeks' | 'months' | 'years';

/**
 * Clairic duration field; the value is a number in `unit`.
 */
export interface ClairicDurationField extends ClairicBaseField {
	type: 'duration';
	unit?: ClairicDurationUnit;
	integer?: boolean;
	decimals?: number;
	null_threshold?: number;
}

/**
 * Clairic boolean field.
 */
export interface ClairicBooleanField extends ClairicBaseField {
	type: 'boolean';
	nullable?: boolean;
}

/**
 * Clairic enum field.
 */
export interface ClairicEnumField extends ClairicBaseField {
	type: 'enum';
	nullable?: boolean;
	enum: (string | number)[];
}

/**
 * Property spec inside an object field or an object list item.
 */
export type ClairicObjectPropertySpec =
	| Omit<ClairicTextField, 'knowledge'>
	| Omit<ClairicNumberField, 'source_only' | 'knowledge'>
	| ClairicBooleanField
	| ClairicEnumField;

/**
 * Clairic object field.
 */
export interface ClairicObjectField extends ClairicBaseField {
	type: 'object';
	nullable?: boolean;
	properties: Record<string, ClairicObjectPropertySpec>;
}

/**
 * Clairic list field. Prefer a list over several text fields: it costs one pass.
 */
export interface ClairicListField extends ClairicBaseField {
	type: 'list';
	items: 'text' | 'number' | 'date' | { type: 'object'; properties: Record<string, ClairicObjectPropertySpec> };
	max_items?: number;
	unit?: string;
	integer?: boolean;
	decimals?: number;
	knowledge?: boolean;
	source_only?: boolean;
	enum?: (string | number)[];
}

/**
 * Clairic estimate field (always returns a distribution).
 */
export interface ClairicEstimateField extends ClairicBaseField {
	type: 'estimate';
	min: number | string;
	max: number | string;
	step?: number | 'month' | 'year';
	scale?: 'linear' | 'log';
	unit?: string;
}

/**
 * Clairic forecast field.
 */
export interface ClairicForecastField extends ClairicBaseField {
	type: 'forecast';
	min: number | string;
	max: number | string;
	step?: number | 'month' | 'year';
	scale?: 'linear' | 'log';
	unit?: string;
	horizon?: number;
	interval?: 'step' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';
}

/**
 * Any Clairic field spec.
 */
export type ClairicField =
	| ClairicTextField
	| ClairicNumberField
	| ClairicComputeField
	| ClairicTemporalField
	| ClairicDurationField
	| ClairicBooleanField
	| ClairicEnumField
	| ClairicObjectField
	| ClairicListField
	| ClairicEstimateField
	| ClairicForecastField;

/**
 * Embedded image for Clairic: a data URL or a base64 object.
 */
export type ClairicImage = string | { content_type: string; base64: string; rotation?: 0 | 90 | 180 | 270 };

/**
 * Embedded PDF for Clairic: a data URL or a base64 object.
 */
export type ClairicDocument = string | { content_type: 'application/pdf'; base64: string };

/**
 * Character offsets of an answer in the state.
 */
export type ClairicSpan = [start: number, end: number];

/**
 * One Clairic answer. Scalar answers carry `value`, `confidence` and `p_null`; lists carry parallel `confidences`.
 * Use `value`, never `guess`, unless `p_null` was checked.
 */
export interface ClairicAnswer {
	type: string;
	value: unknown;
	confidence?: number;
	p_null?: number;
	guess?: unknown;
	valid?: boolean;
	confidences?: number[];
	p_nulls?: number[];
	span?: ClairicSpan | null;
	spans?: (ClairicSpan | null)[];
	[extra: string]: unknown;
}

/**
 * Validated Clairic response.
 */
export interface ClairicResponse<A extends Record<string, ClairicAnswer> = Record<string, ClairicAnswer>> {
	model: string;
	answers: A;
	truncated: boolean;
	state_text?: string;
	usage: {
		state_tokens?: number;
		image_tokens?: number;
		schema_tokens?: number;
		input_tokens: number;
		output_tokens: number;
		passes?: number;
	};
}

/**
 * Input of {@link runClairic}; the `model` selector is added by the client.
 */
export interface ClairicRequestInput {
	state?: string;
	fields: Record<string, ClairicField>;
	images?: ClairicImage[];
	documents?: ClairicDocument[];
	reference_date?: string;
	options?: { include_quantiles?: boolean; return_state_text?: boolean };
}

/**
 * What the assistant should do with a message.
 */
export type SystemOneIntent = 'chat' | 'generate_image' | 'web_search' | 'reply_audio' | 'set_reminder' | 'extract_from_attachment' | 'other';

/**
 * First tool worth running before the LLM call.
 */
export type ToolHint = 'none' | 'web_search' | 'fetch_url' | 'youtube_transcript' | 'calculator' | 'current_date';

/**
 * Normalized result of the single per-message Clef call (text) or the clef-omni call (voice). Null fields mean the question was not asked or the answer was invalid.
 */
export interface TriageDecision {
	source: 'text' | 'voice';
	intent: SystemOneIntent;
	intentConfidence: number;
	intentProbability: number;
	needsTools: number | null;
	toolHint: ToolHint | null;
	toolHintConfidence: number | null;
	topicChange: number | null;
	complexityScore: number | null;
	complexityHighProbability: number | null;
	jailbreak: number | null;
	abuseSevereProbability: number | null;
	isSpeech: number | null;
	latencyMs: number;
}

/**
 * Value carried by AsyncLocalStorage for the current update.
 */
export interface SystemOneRequestContext {
	userKey: string;
	decision: TriageDecision | null;
	guard: 'allow' | 'caution';
}

/**
 * Tool executed before the first LLM call.
 */
export interface PrefetchedToolResult {
	toolName: string;
	arguments: Record<string, unknown>;
	result: unknown;
}
