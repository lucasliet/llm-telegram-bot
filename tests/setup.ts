import { env } from 'cloudflare:workers';

interface UnsafeEvalBinding {
	newWasmModule(bytes: BufferSource): WebAssembly.Module;
}

/**
 * The lz4 codec behind `ChatRepository` compiles WebAssembly from bytes when imported. Production allows it during
 * worker startup, but Vitest evaluates modules after startup, where workerd forbids it, so compilation is routed
 * through the test pool's unsafe-eval binding.
 */
const unsafeEval = (env as unknown as { __VITEST_POOL_WORKERS_UNSAFE_EVAL: UnsafeEvalBinding }).__VITEST_POOL_WORKERS_UNSAFE_EVAL;

WebAssembly.Module = new Proxy(WebAssembly.Module, {
	construct: (_target, [bytes]: [BufferSource]) => unsafeEval.newWasmModule(bytes),
});
