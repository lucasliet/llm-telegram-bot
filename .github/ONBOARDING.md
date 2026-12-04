# LLM Telegram Bot - Onboarding Guide

## Project Overview

**Name:** llm-telegram-bot

**Languages:** TypeScript, Bash

**Frameworks:** Grammy (Telegram), Hono (HTTP Server), OpenAI SDK

**Runtime:** Cloudflare Workers in production (TypeScript bundled by Wrangler), Node.js locally (`tsx`)

**Description:** A Telegram bot that integrates multiple LLM providers (GitHub Copilot, Vertex AI Gemini, Cloudflare Workers AI, Z.ai, OpenRouter, etc.) with
conversation history and Workers KV storage, running on Cloudflare Workers.

---

## Architecture Layers

### 1. Entry Layer

Application bootstrap, startup scripts, and webhook configuration for the Hono HTTP server and Grammy Telegram bot.

**Key Files:**

- `src/worker.ts` - Cloudflare Workers entrypoint (production): `fetch` serves the Hono webhook app, which only enqueues each Telegram update on a Cloudflare
  Queue; `queue` consumes the updates, registers the KV, Workers AI, System One and `REMINDER_SCHEDULER` bindings and runs the bot; it also exports the `ReminderScheduler` Durable Object
- `src/app.ts` - Runtime-agnostic setup: `createBot` registers every Grammy command and handler, `createWebhookApp` builds the Hono app
- `src/main.ts` - Local entrypoint: runs the bot in long polling on Node.js (no HTTP server)
- `scripts/` - Node.js scripts: `copilot-login.ts` (Copilot device flow) and `register-webhook.ts`
- `wrangler.jsonc` - Worker configuration: KV, Workers AI, Queue and Durable Object (`REMINDER_SCHEDULER`, migration `v1`) bindings, vars, static assets
- `package.json` - npm scripts (`dev`, `dev:worker`, `deploy`, `test`, `test:coverage`, `lint`, `typecheck`, `verify`)

### 2. Handler Layer

Grammy command and message handlers that process user input and route to appropriate LLM services.

**Key Files:**

- `src/handlers/index.ts` - Barrel file that re-exports all LLM provider handlers
- `src/handlers/HandlerUtils.ts` - Factory module providing `createVisionHandler`, `createTextOnlyHandler`, `createHybridHandler`

### 3. Service Layer

LLM provider integrations, Telegram service, tool execution, and utility services for text generation, vision, and audio.

**Key Files:**

- `src/service/openai/OpenAIService.ts` - Base service class for OpenAI API interactions
- `src/service/TelegramService.ts` - Core Telegram bot service handling webhook setup and model routing
- `src/service/ToolService.ts` - Tool service providing web search, URL fetching, YouTube transcription

### 4. Repository Layer

Workers KV storage (via `KeyValueStore`) for chat history and user model preferences with compression.

**Key Files:**

- `src/repository/ChatRepository.ts` - Workers KV-based repository with compression
- `src/repository/KeyValueStore.ts` - Storage abstraction: Workers KV in production, in-memory locally and in tests

### 5. Adapter Layer

Data transformation adapters for tool usage on text-only LLM providers.

**Key Files:**

- `src/adapter/ToolUsageAdapter.ts` - Enables function/tool calling on text-only chatbots (covered by tests, but no service uses it at the moment)

### 6. Utility Layer

Helper functions, prototype extensions, and configuration utilities.

**Key Files:**

- `src/config/models.ts` - Central configuration for all LLM provider model identifiers
- `src/config/KeyboardConfig.ts` - `/help` messages and inline keyboards
- `src/config/systemOne.ts` - System One model ids, feature flags (`SYSTEM_ONE_ENABLED`, `SYSTEM_ONE_DISABLED_FEATURES`), `REMINDER_TIMEZONE`, thresholds, limits and `TOOL_CAPABLE_MODEL_COMMANDS`
- `src/config/WorkersAi.ts` - Holder for the Workers AI binding (`env.AI`) used by `CloudFlareService`
- `src/util/ServiceFactory.ts` - Maps a model command to its service for `/compress` and `fala:`
- `src/prototype/ContextExtensionPrototype.ts` - Grammy Context interface extensions

### 7. System One Layer

Clef (decision) and Clairic (extraction) models called through the Workers AI binding, with its own registration (`setSystemOneBinding`). Only active on the worker; every call falls back to the previous behaviour.

**Key Files:**

- `src/service/systemone/SystemOneClient.ts` - binding registration, request validation, timeouts, telemetry (no message text)
- `src/service/systemone/MessageTriage.ts` and `TriagePolicy.ts` - the single Clef call per message (text or voice with `clef-omni`) and the routing, guard and gating rules
- `src/service/systemone/PayloadExtractor.ts`, `ReminderParser.ts`, `AttachmentExtractor.ts` - Clairic extraction for routed requests, reminders and photo/PDF questions
- `src/service/systemone/ToolPrefetch.ts` and `ToolResultFilter.ts` - tool prefetch, result filtering and injection guard (used by `OpenAIService` and `AgentLoopExecutor`)
- `src/service/systemone/UserFactsService.ts` - user facts memory (`user:<id>:user-facts`)
- `src/service/systemone/SystemOneContext.ts` - `AsyncLocalStorage` carrying the triage decision to the model services
- `src/service/ReminderService.ts`, `src/durable/ReminderScheduler.ts`, `src/handlers/ReminderHandler.ts` - reminders (SQLite Durable Object with an alarm), `/lembretes`, `/cancelarlembrete`
- `src/service/DocumentService.ts` - PDF to markdown for the regular model path

---

## Key Concepts

### Handler Factory Pattern

The project uses a factory pattern for creating handlers. `HandlerUtils.ts` provides three factory functions:

- `createVisionHandler` - For models that support image input
- `createTextOnlyHandler` - For text-only models
- `createHybridHandler` - Text plus image generation chosen by command (currently unused)

### OpenAI-Compatible Architecture

Most LLM providers extend `OpenAiService` (`src/service/openai/`), providing a consistent interface for:

- Streaming text generation
- Image generation (DALL-E, Flux, etc.)
- Audio transcription
- Tool/function calling

Exceptions that do not extend it: `LuaVisionService` (LUA Chat: chat, vision and TTS) and `ElevenLabsService` (speech-to-text and TTS).

### Request Flow with System One

```
update -> queue consumer (setWorkersAi + setSystemOneBinding) -> grammY
  explicit prefix (gpt:, search:, lembrete:...) -> its handler, no triage
  default path -> TelegramService.replyTextContent
    voice -> triageVoice (clef-omni)   text/photo/pdf -> triageMessage (clef-flash)
    -> /free guard -> resolveRoute: generate_image | web_search | reply_audio (admins),
                      set_reminder | extract_from_attachment (all), or chat
    chat -> runWithSystemOneContext -> model handler -> OpenAiService
            (facts prompt, topic reset, tool gating, prefetch, AgentLoopExecutor result filter)
ReminderScheduler alarm (exact due time) -> send due reminders -> re-arm for the next one
```

Environment variables: `SYSTEM_ONE_ENABLED` (default on), `SYSTEM_ONE_DISABLED_FEATURES` (comma separated feature names, see `src/config/systemOne.ts`) and
`REMINDER_TIMEZONE` (default `America/Sao_Paulo`). There is no cron: reminders live in the `ReminderScheduler` Durable Object (SQLite), one `global` instance, and its alarm fires at the exact due time and re-arms for
the next reminder. To test reminders locally, run `npm run dev:worker`: wrangler runs the Durable Object and its alarms in the local workerd, so a short reminder
created through the bot is delivered on time (the local state is under `.wrangler/state`). Automated tests use `runDurableObjectAlarm` from `cloudflare:test`.

### Agent Loop Pattern

`AgentLoopExecutor` implements an iterative execution pattern where tool calls are processed until the model returns a final response, with token-aware
summarization.

---

## Guided Tour

### Step 1: Start at the App Entry

Learn how the Hono HTTP server and Grammy Telegram bot are initialized.

- `src/worker.ts`
- `src/app.ts`
- `src/main.ts`

### Step 2: Explore the Handler Layer

Discover how Grammy handlers process commands and route to LLM services.

- `src/handlers/index.ts`
- `src/handlers/HandlerUtils.ts`

### Step 3: Understand the Service Architecture

Explore how LLM providers are integrated with streaming and tool support.

- `src/service/openai/OpenAIService.ts`
- `src/service/TelegramService.ts`

### Step 4: Data Persistence Layer

Understand how Workers KV stores chat history with compression.

- `src/repository/ChatRepository.ts`

### Step 5: Tool Execution System

Explore how function calling and external tools are implemented.

- `src/service/ToolService.ts`
- `src/adapter/ToolUsageAdapter.ts`

---

## File Map by Layer

### Entry Layer

| File           | Purpose                                     | Complexity |
| -------------- | ------------------------------------------- | ---------- |
| `src/worker.ts` | Workers entrypoint: webhook + queue consumer | Moderate   |
| `src/app.ts`   | Grammy bot setup, command routes, Hono app   | Complex    |
| `src/main.ts`  | Local long polling on Node.js                | Simple     |
| `scripts/`     | `copilot-login` and `register-webhook`       | Simple     |
| `package.json` | npm scripts and dependencies                 | Simple     |

### Handler Layer

| File                      | Purpose                    | Complexity |
| ------------------------- | -------------------------- | ---------- |
| `HandlerUtils.ts`         | Handler factory functions  | Moderate   |
| `OpenAIHandler.ts`        | OpenAI/GPT handler         | Moderate   |
| `GeminiHandler.ts`        | Gemini API handler (unrouted) | Simple  |
| `VertexHandler.ts`        | Vertex AI Gemini handler   | Simple     |
| `GithubCopilotHandler.ts` | GitHub Copilot handler     | Simple     |
| `PerplexityHandler.ts`    | Perplexity search handler  | Simple     |
| `OpenRouterHandler.ts`    | OpenRouter handler         | Simple     |
| `OpencodeHandler.ts`      | OpenCode Go handler        | Simple     |
| `OpenWebUIHandler.ts`     | OpenWebUI handler          | Simple     |
| `ZaiHandler.ts`           | Z.ai GLM handler           | Simple     |
| `LuaVisionHandler.ts`     | LUA Chat handler           | Simple     |
| `CloudflareHandler.ts`    | Cloudflare AI handler      | Moderate   |
| `ElevenlabsHandler.ts`    | TTS handler (`fala:`)      | Moderate   |
| `CompressHandler.ts`      | `/compress` handler        | Moderate   |

### Service Layer

| File                    | Purpose                   | Complexity |
| ----------------------- | ------------------------- | ---------- |
| `OpenAIService.ts`      | Base OpenAI service       | Complex    |
| `TelegramService.ts`    | Core bot service          | Complex    |
| `ToolService.ts`        | Tool execution service    | Complex    |
| `CloudFlareService.ts`  | Cloudflare Workers AI     | Moderate   |
| `LuaVisionService.ts`   | LUA Chat (chat/vision/TTS) | Complex    |
| `ContextCompressorService.ts` | Chat history compression | Moderate |
| `AgentLoopExecutor.ts`  | Agent loop orchestrator   | Complex    |
| `VertexAiService.ts`    | Google Vertex AI          | Complex    |

### Repository Layer

| File                | Purpose         | Complexity |
| ------------------- | --------------- | ---------- |
| `ChatRepository.ts` | Workers KV storage | Moderate   |

### Adapter Layer

| File                  | Purpose              | Complexity |
| --------------------- | -------------------- | ---------- |
| `ToolUsageAdapter.ts` | Tool calling adapter | Complex    |

---

## Complexity Hotspots

Approach these files carefully - they contain the most complex logic:

### Complex Files

1. **`src/app.ts`** - Bot setup with every command route and the webhook app
2. **`src/service/openai/OpenAIService.ts`** - Base class with streaming, tools, and agent loop
3. **`src/service/TelegramService.ts`** - Webhook setup, model routing, admin controls
4. **`src/service/ToolService.ts`** - Multiple external API integrations
5. **`src/service/openai/agent/AgentLoopExecutor.ts`** - Iterative tool execution with summarization
6. **`src/service/openai/VertexAiService.ts`** - OAuth2 with ADC and service account support
7. **`src/service/LuaVisionService.ts`** - LUA Chat login, chat, vision and TTS
8. **`src/adapter/ToolUsageAdapter.ts`** - Tool calling for text-only models
9. **`src/prototype/ContextExtensionPrototype.ts`** - Grammy context extensions

---

## Quick Start

```bash
# Requires Node.js 22.9+
git clone <repo-url>
cd llm-telegram-bot
npm ci

# Create environment file
cp .env.example .env
# Edit .env with your API keys

# Run in development (long polling)
npm run dev

# Run the worker locally on workerd
npm run dev:worker

# Tests with coverage report
npm run test:coverage

# Lint, typecheck, tests with coverage and bundle
npm run verify
```

---

_Generated from knowledge graph on 2026-03-24, manually revised on 2026-12-04_
