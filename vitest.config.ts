import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/**
 * Tests run inside workerd, the same runtime as production. Remote bindings (Workers AI) are turned off:
 * tests inject a stand-in for the binding, so they need neither credentials nor network.
 * `tests/setup.ts` lets the lz4 codec behind ChatRepository compile WebAssembly at import time, which workerd only allows
 * during startup, and node-html-parser is pre-bundled because its dependencies only resolve inside workerd that way.
 */
export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: './wrangler.jsonc' },
			remoteBindings: false,
			miniflare: { bindings: { BOT_TOKEN: '1234567890:TEST', ADMIN_USER_IDS: '12345|67890', OPENAI_API_KEY: 'sk-test' } },
		}),
	],
	resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
	test: {
		include: ['tests/**/*.test.ts'],
		setupFiles: ['tests/setup.ts'],
		coverage: {
			provider: 'istanbul',
			include: ['src/**/*.ts'],
			reporter: ['text-summary', 'json-summary', 'lcov'],
			reportOnFailure: true,
			thresholds: { statements: 95, lines: 95, functions: 95, branches: 90 },
		},
		deps: { optimizer: { ssr: { enabled: true, include: ['node-html-parser'] } } },
	},
});
