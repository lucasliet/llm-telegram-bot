# LLM Telegram Bot - Onboarding Guide

## Project Overview

**Name:** llm-telegram-bot

**Languages:** TypeScript, Bash

**Frameworks:** Grammy (Telegram), Hono (HTTP Server), OpenAI SDK

**Runtime:** Cloudflare Workers in production (bundled from Deno sources with `deno bundle`), Deno locally

**Description:** A Telegram bot that integrates multiple LLM providers (GitHub Copilot, Vertex AI Gemini, Cloudflare Workers AI, Z.ai, OpenRouter, etc.) with
conversation history and Workers KV storage, running on Cloudflare Workers.

---

## Architecture Layers

### 1. Entry Layer

Application bootstrap, startup scripts, and webhook configuration for the Hono HTTP server and Grammy Telegram bot.

**Key Files:**

- `worker.ts` - Cloudflare Workers entrypoint (production): `fetch` serves the Hono webhook app, which only enqueues each Telegram update on a Cloudflare
  Queue; `queue` consumes the updates, registers the KV and Workers AI bindings and runs the bot
- `src/app.ts` - Runtime-agnostic setup: `createBot` registers every Grammy command and handler, `createWebhookApp` builds the Hono app
- `main.ts` - Local entrypoint: runs the bot in long polling (no HTTP server) or the `copilot-login` flow
- `wrangler.jsonc` - Worker configuration: KV, Workers AI and Queue bindings, vars, static assets
- `devrun.sh` - Development runner script with environment setup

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
- `src/config/WorkersAi.ts` - Holder for the Workers AI binding (`env.AI`) used by `CloudFlareService`
- `src/util/ServiceFactory.ts` - Maps a model command to its service for `/compress` and `fala:`
- `src/prototype/ContextExtensionPrototype.ts` - Grammy Context interface extensions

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

### Agent Loop Pattern

`AgentLoopExecutor` implements an iterative execution pattern where tool calls are processed until the model returns a final response, with token-aware
summarization.

---

## Guided Tour

### Step 1: Start at the App Entry

Learn how the Hono HTTP server and Grammy Telegram bot are initialized.

- `worker.ts`
- `src/app.ts`
- `main.ts`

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
| `worker.ts`    | Workers entrypoint: webhook + queue consumer | Moderate   |
| `src/app.ts`   | Grammy bot setup, command routes, Hono app   | Complex    |
| `main.ts`      | Local long polling and `copilot-login`       | Simple     |
| `devrun.sh`    | Development runner with env setup           | Simple     |
| `run_tests.sh` | Test runner with coverage                   | Simple     |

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
# Install Deno (if not installed)
curl -fsSL https://deno.land/install.sh | sh

# Clone and setup
git clone <repo-url>
cd llm-telegram-bot

# Create environment file
touch .env
# Edit .env with your API keys

# Run in development (long polling)
deno task dev

# Run the worker locally on workerd
deno task dev:worker

# Run tests
./run_tests.sh
```

---

_Generated from knowledge graph on 2026-03-24, manually revised on 2026-12-04_
