# Repository Guidelines

## Project Structure & Module Organization

- `src/app.ts`: grammy bot + Hono webhook app (runtime-agnostic, no Deno-only APIs).
- `worker.ts`: Cloudflare Workers entrypoint (production); `fetch` enqueues Telegram updates on a Cloudflare Queue and `queue` runs the bot;
  `wrangler.jsonc` holds the KV, Workers AI and Queue bindings, vars and assets.
- `main.ts`: local entrypoint (long polling) and `copilot-login`.
- `src/`: production code
  - `handlers/`: command and model handlers (suffix `Handler`)
  - `service/`: integrations and orchestration (suffix `Service`)
  - `repository/`: persistence via `KeyValueStore` (Workers KV in production, in-memory locally/tests) (suffix `Repository`)
  - `adapter/`, `config/`, `prototype/`, `scripts/`, `util/`: support modules
- `tests/`: mirrors `src/` with `*.test.ts`
- `resources/`: prompt files (not loaded by the code)
- `deno.json`: tasks, formatting, linting, and **centralized imports** (all external dependencies must be declared here)
- `devrun.sh`, `run_tests.sh`: local dev and test helpers

## Build, Test, and Development Commands

- `deno task dev`: runs `devrun.sh` (loads `.env`, starts `main.ts` in long polling with `deno run --watch`, restores the Telegram webhook on exit).
- `deno task build`: bundles `worker.ts` into `dist/worker.js` (wrangler runs it automatically on `dev:worker`/`deploy`).
- `deno task deploy`: deploys to Cloudflare Workers (`npx wrangler@4.143.1 deploy`); `deno task dev:worker` runs it locally on workerd.
- `./run_tests.sh`: full suite + coverage (**run the script directly instead of `deno task test`**).
- `deno test -A tests/service/TelegramService.test.ts`: run a specific test.
- `deno fmt 'src/**/*.ts' 'tests/**/*.ts' 'main.ts' 'worker.ts'`, `deno lint`: format and lint the codebase.
- **IMPORTANTE:** NÃO rode `deno fmt` sem argumentos: o `exclude` do `deno.json` cobre `.md`, `.yml` e `.yaml` apenas fora de diretórios ocultos, então os Markdown e
  YAML em `.github/` e `.agents/` e os arquivos JSON/JSONC continuam no escopo do formatter. Use sempre globs para formatar apenas código-fonte
  TypeScript.

## Coding Style & Naming Conventions

- Language: TypeScript (`strict` mode). Use TSDoc for all functions; avoid inline `//` comments.
- Formatting: tabs, semicolons, single quotes, line width 160 (see `deno.json`).
- Imports: prefer `@/` alias (maps to `src/`) over relative paths like `../../`. Example: `import { foo } from '@/util/bar.ts'`.
- Naming: files in `src/` use PascalCase and clear suffixes: `*Service.ts`, `*Handler.ts`, `*Repository.ts`.
- Keep functions small, purposeful, and secure; avoid deprecated APIs; handle errors explicitly.

## Testing Guidelines

- Framework: Deno tests in `tests/`, mirroring `src/` structure; filenames end with `.test.ts`.
- Run all: `./run_tests.sh`. Coverage is generated automatically.
- Targeted runs: `deno test -A <file>`.

## Commit & Pull Request Guidelines

- Commits: prefer Conventional Commits (e.g., `feat:`, `fix:`, `docs:`, `test:`, `refactor:`). Write concise, imperative messages.
- PRs: include clear description, rationale, test steps, and any env/config changes. Link related issues.

## Security & Configuration Tips

- Read env vars via `process.env` (`import process from 'node:process'`), never `Deno.*` APIs in `src/`: production runs on Workers with `nodejs_compat`.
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
