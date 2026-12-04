---
name: provider-builder
description: Guide for adding new LLM providers to the LLM Telegram Bot ecosystem. Use when asked to integrate a new provider like Groq, Anthropic, or any OpenAI-compatible service.
---

# Provider Builder Skill

Expert guide for adding new LLM providers to the telegram bot ecosystem.

## Workflow

### 1. Config (`src/config/models.ts`)

Add the model IDs to a new constant. Example:

```typescript
export const myNewProviderModels = {
	modelA: 'provider-id-a',
	modelB: 'provider-id-b',
};
```

Also update `MODEL_COMMANDS` (and `WHITELISTED_MODELS` only if non-admin users may select it) if these are user-facing commands.

### 2. Service Layer (`src/service/openai/`)

Extend `OpenAiService` for OpenAI-compatible APIs.

```typescript
import process from 'node:process';
import OpenAi from 'openai';
import OpenAiService from './OpenAIService.ts';

const getMyProviderApiKey = () => process.env.MY_PROVIDER_API_KEY as string;

export default class MyProviderService extends OpenAiService {
	public constructor(model: string, maxTokens: number = 131072) {
		super(
			new OpenAi({
				apiKey: getMyProviderApiKey(),
				baseURL: 'https://api.my-provider.com/v1',
			}),
			model,
			true,
			maxTokens,
		);
	}
}
```

Read env vars through `process.env` inside a function, never at module scope: tests and local runs set the variables after the
modules are imported.

### 3. Handler Layer (`src/handlers/`)

Create a new `*Handler.ts` using `createTextOnlyHandler` or `createVisionHandler`.

```typescript
import MyProviderService from '@/service/openai/MyProviderService.ts';
import { createTextOnlyHandler } from './HandlerUtils.ts';
import { myNewProviderModels } from '@/config/models.ts';

const modelMap = {
	'cmda': myNewProviderModels.modelA,
	'cmdb': myNewProviderModels.modelB,
};

export const handleMyProvider = createTextOnlyHandler({
	modelMap,
	createService: (model) => new MyProviderService(model!),
});
```

`modelMap` keys must be lowercase: the handler lowercases the message prefix before the lookup, and without a matching key the service receives `undefined` and
falls back to its default model.

Export it in `src/handlers/index.ts`.

### 4. Integration (`src/service/TelegramService.ts`)

- Add mapping to `modelHandlers` in `replyTextContent`.
- Create `callMyProviderModel(ctx: Context, commandMessage?: string): Promise<void>` helper.
- Add a case to `getServiceForCommand` in `src/util/ServiceFactory.ts`, otherwise `/compress` and `fala:` fall back to OpenRouter for the new command.

### 5. Bot Routes (`src/app.ts`)

Add `bot.hears` for command prefixes inside `registerBotCommands`:

```typescript
bot.hears(
	/^(cmda|cmdb):/gi,
	(ctx) => TelegramService.callAdminModel(ctx, TelegramService.callMyProviderModel),
);
```

### 6. System One tool gating

If the new provider's service attaches ToolService schemas (`supportTools` is `true`), add its model command to `TOOL_CAPABLE_MODEL_COMMANDS` in `src/config/systemOne.ts`.
Tool gating, prefetch and result filtering then apply through `OpenAiService` without extra code. Also add its prefix to `EXPLICIT_PREFIX_PATTERN` in the same file so
messages with it skip System One triage.

### 7. User-facing Texts

- Add the button and help line in `src/config/KeyboardConfig.ts`.
- Add the provider row and its env var to `README.md`.

## Standards

- **No Comments**: Write self-documenting code.
- **TSDocs**: Required for all classes and functions.
- **Verify**: Always run `npm run verify` (Biome, types, tests with coverage thresholds, bundle) before finalizing.
- **Surgical Edits**: Use `replace` to modify existing files.
