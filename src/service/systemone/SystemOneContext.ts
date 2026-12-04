import { AsyncLocalStorage } from 'node:async_hooks';
import type { SystemOneRequestContext } from '@/service/systemone/types.ts';

const storage = new AsyncLocalStorage<SystemOneRequestContext>();

/**
 * Runs `fn` with the System One context of the current update, readable through {@link getSystemOneContext} by everything it awaits.
 *
 * @param context - Triage decision, user key and guard level of the update.
 * @param fn - Work to run inside the context.
 * @returns The result of `fn`.
 */
export function runWithSystemOneContext<T>(context: SystemOneRequestContext, fn: () => Promise<T>): Promise<T> {
	return storage.run(context, fn);
}

/**
 * Reads the System One context of the running update.
 *
 * @returns The context, or undefined outside {@link runWithSystemOneContext} (today's behaviour).
 */
export function getSystemOneContext(): SystemOneRequestContext | undefined {
	return storage.getStore();
}
