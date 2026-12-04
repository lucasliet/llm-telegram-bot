export const geminiModels = {
	geminiFlash: 'gemini-3.8-flash',
};

export const perplexityModels = {
	textModel: 'sonar',
	reasoningModel: 'sonar-reasoning-pro',
};

export const openAIModels = {
	gptModel: 'gpt-5-mini',
	imageModel: 'dall-e-3',
	sttModel: 'whisper-1',
};

export const openRouterModels = {
	freeModel: 'openrouter/free',
};

export const cloudflareModels = {
	imageModel: '@cf/black-forest-labs/flux-2-klein-9b',
	textModel: '@cf/deepseek-ai/deepseek-v4.1-flash-1017',
	sttModel: '@cf/openai/whisper-large-v3-turbo',
};

export const copilotModels = {
	gpt5mini: 'gpt-5-mini',
	gpt5: 'gpt-5.2',
	claude: 'claude-sonnet-4.5',
};

export const zaiModels = {
	flash: 'glm-5.3-flash',
	standard: 'glm-5.3',
};

export const opencodeModels = {
	mimo: 'mimo-v2.6-flash',
	museSpark: 'muse-spark-1.3-contributor',
};

export const luaModels = {
	supreme: 'supreme',
};

/**
 * Type definitions
 */
export const MODEL_COMMANDS = [
	'/gpt',
	'/deepseek',
	'/zai',
	'/glm',
	'/glmflash',
	'/free',
	'/opencode',
	'/spark',
	'/gemini',
	'/lua',
] as const;

/**
 * Available model commands
 */
export type ModelCommand = typeof MODEL_COMMANDS[number];
export const modelCommands = [...MODEL_COMMANDS] as ModelCommand[];

/**
 * Commands that were renamed, mapped to their replacement so preferences already stored keep working
 */
export const RENAMED_MODEL_COMMANDS: Record<string, ModelCommand> = {
	'/kimi': '/deepseek',
};

export const WHITELISTED_MODELS: ModelCommand[] = [
	'/free',
];

export const MODELS_USING_RESPONSES_API: string[] = [
	'gpt-5-codex',
	'gpt-5.1-codex',
	'gpt-5.1-codex-mini',
	'gpt-5.1-codex-max',
	'gpt-5.2-codex',
	'gpt-5.4',
	'gpt-5.4-mini',
	'gpt-5.5',
];
