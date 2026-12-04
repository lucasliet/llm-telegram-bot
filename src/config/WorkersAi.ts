/**
 * File handed to the Workers AI markdown conversion.
 */
export interface MarkdownSourceFile {
	name: string;
	blob: Blob;
}

/**
 * Result of converting one file to markdown; `format` is `error` when the conversion failed.
 */
export interface MarkdownConversion {
	name: string;
	format: string;
	data?: string;
	error?: string;
}

/**
 * Subset of the Cloudflare Workers AI binding (`env.AI`) used by this project.
 */
export interface WorkersAiBinding {
	run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
	toMarkdown(files: MarkdownSourceFile[]): Promise<MarkdownConversion[]>;
}

let activeBinding: WorkersAiBinding | null = null;

/**
 * Get the Workers AI binding registered by the worker entrypoint.
 *
 * @returns The active Workers AI binding.
 * @throws When running outside Workers (e.g. local long polling), where the binding does not exist.
 */
export function getWorkersAi(): WorkersAiBinding {
	if (!activeBinding) {
		throw new Error('Workers AI indisponível: o binding AI só existe no Cloudflare Workers (use `deno task dev:worker` localmente)');
	}
	return activeBinding;
}

/**
 * Register the Workers AI binding used by the Cloudflare services.
 *
 * @param binding - The `env.AI` binding, or null to unregister it.
 */
export function setWorkersAi(binding: WorkersAiBinding | null): void {
	activeBinding = binding;
}
