# Repository Guidelines

## Project Structure & Module Organization

- `src/app.ts`: grammy bot + Hono webhook app (runtime-agnostic: runs on workerd and on Node.js).
- `src/worker.ts`: Cloudflare Workers entrypoint (production); `fetch` enqueues Telegram updates on a Cloudflare Queue and `queue` runs the bot;
  it also exports the `ReminderScheduler` Durable Object (`src/durable/ReminderScheduler.ts`), which stores reminders in SQLite and delivers them from its own alarm (no cron,
  no `scheduled` handler); `wrangler.jsonc` holds the KV, Workers AI, Queue and `REMINDER_SCHEDULER` Durable Object bindings, the `v1` migration (`new_sqlite_classes`), vars and assets.
- `src/main.ts`: local entrypoint (long polling on Node.js through `tsx`).
- `scripts/`: Node.js scripts outside the worker bundle (`copilot-login`, `register-webhook`).
- `src/`: production code
  - `handlers/`: command and model handlers (suffix `Handler`)
  - `service/`: integrations and orchestration (suffix `Service`)
  - `repository/`: persistence via `KeyValueStore` (Workers KV in production, in-memory locally/tests) (suffix `Repository`)
  - `service/systemone/`: System One layer (Clef decision models and Clairic extraction through the Workers AI binding): `SystemOneClient` (binding, validation, telemetry), `MessageTriage`/`TriagePolicy` (one Clef call per message and routing rules), `PayloadExtractor`, `ReminderParser`, `AttachmentExtractor`, `ToolPrefetch`, `ToolResultFilter`, `UserFactsService`, `SystemOneContext`; feature flags, thresholds, limits and `TOOL_CAPABLE_MODEL_COMMANDS` live in `src/config/systemOne.ts`
  - `adapter/`, `config/`, `prototype/`, `util/`: support modules
- `tests/`: mirrors `src/` with `*.test.ts`
- `resources/`: prompt files (not loaded by the code)
- `package.json`: scripts and dependencies; `tsconfig.json`, `biome.json`, `vitest.config.ts`: types, lint/format and tests
- `.hooks/`: git hooks (`.hooks/install.sh` links the pre-commit that runs Biome on staged files)

## Build, Test, and Development Commands

- `npm run dev`: starts `src/main.ts` in long polling with `tsx watch` (reads `.env` if present, restores the Telegram webhook on exit).
- `npm run dev:worker`: runs the worker locally on workerd (`wrangler dev`; the Workers AI binding is remote, so it needs `npx wrangler login` or `CLOUDFLARE_API_TOKEN`); `npm run deploy` deploys to Cloudflare Workers.
- `npm run build`: bundles `src/worker.ts` into `dist/` without deploying (`wrangler deploy --dry-run`).
- `npm test`: runs the Vitest suite inside workerd; `npx vitest run tests/service/TelegramService.test.ts` runs a specific file.
- `npm run test:coverage`: runs the suite with Istanbul coverage over `src/` (text summary plus `coverage/lcov.info`); it fails below the thresholds in `vitest.config.ts` (95% statements, lines and functions; 90% branches).
- `npm run lint` / `npm run format`: Biome check (lint + formatting) and its auto-fix.
- `npm run typecheck`: regenerates `worker-configuration.d.ts` (`wrangler types`) and runs `tsc --noEmit`.
- `npm run verify`: lint, typecheck, tests with coverage and bundle, the same sequence CI runs. Run it before finishing a change.

## Coding Style & Naming Conventions

- Language: TypeScript (`strict` mode). Use TSDoc for all functions; avoid inline `//` comments.
- Formatting: tabs, semicolons, single quotes, line width 160 (see `biome.json`).
- Imports: prefer `@/` alias (maps to `src/`) over relative paths like `../../`. Example: `import { foo } from '@/util/bar.ts'`.
- Naming: files in `src/` use PascalCase and clear suffixes: `*Service.ts`, `*Handler.ts`, `*Repository.ts`.
- Keep functions small, purposeful, and secure; avoid deprecated APIs; handle errors explicitly.

## Testing Guidelines

- Framework: Vitest (`describe`/`test`/`expect`/`vi`) in `tests/`, mirroring `src/` structure; filenames end with `.test.ts`.
- Tests run inside workerd through `@cloudflare/vitest-plugin`, with the bindings from `wrangler.jsonc` (Workers AI is never called: tests inject a stand-in).
- `tests/setup.ts` runs before every test file (it lets the lz4 codec behind `ChatRepository` compile its WebAssembly inside the test pool); shared mocks live in `tests/test_helpers.ts` (`mockEnv` sets `process.env`).
- Run all: `npm test`. Targeted runs: `npx vitest run <file>`. Coverage: `npm run test:coverage` (CI runs it and uploads `coverage/lcov.info` to Coveralls).
- New code must keep coverage above the thresholds; tests assert current behaviour. A known bug is documented with `test.fails` asserting the correct behaviour, never pinned as expected.

## System One (Clef and Clairic)

- Architecture: `TelegramService.replyTextContent` triages the default path (explicit prefixes skip it), resolves a route and wraps the model handler in `runWithSystemOneContext`, an `AsyncLocalStorage` (`node:async_hooks`) that `OpenAiService`, `AgentLoopExecutor` and `ContextCompressorService` read with `getSystemOneContext()` instead of new parameters. Outside a context everything behaves as before.
- The binding has its own registration: `worker.ts` calls `setSystemOneBinding(...)` in `queue`, separate from `setWorkersAi`, so tests that fake `WorkersAiBinding` never trigger Clef/Clairic calls. Without a binding (`main.ts`, tests) every feature is off; `isSystemOneAvailable(feature)` checks binding plus flags.
- Rules: every System One call must fall back and never throw (the client returns `null`, features return `null`/`[]`/unchanged and the caller runs the previous code path). User text goes only in Clef/Clairic `state`, never in `instructions`. Never log message text: only sizes, scores and ids (one `[SystemOne]` line per call). Keep every threshold outside the 0.4-0.6 uncertain band.
- New model commands that attach tools must be added to `TOOL_CAPABLE_MODEL_COMMANDS` in `src/config/systemOne.ts`.
- Testing: inject a fake with `setSystemOneBinding(fake)` and reset it with `setSystemOneBinding(null)` in `afterEach`; never call the network. Reset `setWorkersAi` too when a test sets it.
- KV keys: `user:<id>:user-facts` (user facts, 180 days TTL, deleted by `/clear`). KV no longer holds reminders: they live in the `ReminderScheduler` Durable Object (SQLite table `reminders`, indexes on `due_at` and `user_id`). Existing keys `user:<id>:chat-history` and `user:<id>:current_model` are unchanged.
- Env vars (optional, read lazily, not declared in `wrangler.jsonc`): `SYSTEM_ONE_ENABLED` (default on; `false`, `0` or `off` disables), `SYSTEM_ONE_DISABLED_FEATURES` (comma separated: `routing`, `toolGating`, `toolPrefetch`, `toolResults`, `topicReset`, `userFacts`, `complexity`, `guardrail`, `voiceTriage`, `attachments`, `reminders`) and `REMINDER_TIMEZONE` (IANA, default `America/Sao_Paulo`). `worker-configuration.d.ts` is generated and gitignored.
- Reminders: `ReminderService` keeps the public API (`createReminder`, `cancelReminder`, `listReminders`, `formatReminderMessage`, `createTelegramReminderSender`) and delegates to the single `global` Durable Object registered with `setReminderScheduler(env.REMINDER_SCHEDULER)` in the queue handler (absent binding, e.g. long polling, means 'unavailable'). Limits: 20 pending per user, 5000 in total for non-admin users. Delivery: 403 drops, 401/404 or a missing `BOT_TOKEN` do not consume attempts (retry with backoff), anything else drops after 3 attempts in total. Delivery is at-least-once: a cancel that arrives while a send is in flight cannot stop it, and an eviction between a successful send and the row delete can resend the reminder once. The global cap lives in `SYSTEM_ONE_LIMITS.remindersTotal` (`REMINDERS_GLOBAL_CAP`).
- Local alarm test: `npm run dev:worker` runs the Durable Object and its alarms in the local workerd, so a reminder created through the bot fires on time; tests use `runDurableObjectAlarm` from `cloudflare:test`.

## Commit & Pull Request Guidelines

- Commits: prefer Conventional Commits (e.g., `feat:`, `fix:`, `docs:`, `test:`, `refactor:`). Write concise, imperative messages.
- PRs: include clear description, rationale, test steps, and any env/config changes. Link related issues.

## Security & Configuration Tips

- Read env vars via `process.env` (`import process from 'node:process'`), never at module scope: production runs on Workers with `nodejs_compat`, and tests
  set variables after the modules are imported.
- Never commit secrets. Store provider keys and tokens in `.env` (e.g., `BOT_TOKEN`, `SERVER_URL`, `ADMIN_USER_IDS`, provider API keys).
- Validate inputs and sanitize outputs when interacting with external providers.
- **Never read env var values into context** - only check if they are filled. Use `$VAR` directly in bash commands or `process.env.VAR` in code to avoid
  exposing secrets in AI context. Example: `echo ${VAR:+preenchida}` prints only whether it is set, not the actual value.

## Code Conventions

### Do not add comments on code

When writing code, do not add // comments. Just write the code.

### Ensure proper formatting

Maintain consistent indentation and spacing throughout the code.

### TSDocs on functions

When writing functions, always include TSDoc comments to describe the function's purpose, parameters, and return value. since its typescript, there is no need
to add types in the function signature. unless the code is javascript.

### Clean code

Write clean, readable code. Avoid unnecessary complexity and ensure that the code is easy to understand. Follow best practices for clean code and the
programming language being used.

### Avoid using deprecated APIs

Avoid using deprecated APIs or methods. If a newer alternative is available, use that instead.

### Security best practices

Always keep security implications of the code in mind. Implement security best practices to protect against vulnerabilities and attacks.

### Ensure proper error handling

Implement proper error handling to manage exceptions and provide meaningful feedback to users.

### Avoid hardcoding sensitive information

Do not hardcode sensitive information such as API keys, passwords, or tokens in the code. Use environment variables or secure storage solutions instead.

### More Rules

- Code should be easy to read and understand.
- Keep the code as simple as possible. Avoid unnecessary complexity.
- Use meaningful names for variables, functions, etc. Names should reveal intent.
- Prefer writing functions that are small and do one thing well. They should not exceed a few lines.
- Function names should describe the action being performed.
- Prefer fewer arguments in functions. Ideally, aim for no more than two or three.
- Strive to make the code self-explanatory.
- When comments are used, they should add useful information that is not readily apparent from the code itself.
- Properly handle errors and exceptions to ensure the software's robustness.
- Use exceptions rather than error codes for handling errors.
- Prefer Composition over Inheritance unless you have a good reason to use inheritance.
