import { expect, test } from 'vitest';
import { getSystemOneContext, runWithSystemOneContext } from '@/service/systemone/SystemOneContext.ts';
import type { SystemOneRequestContext } from '@/service/systemone/types.ts';

const ctxA: SystemOneRequestContext = { userKey: 'user:1', decision: null, guard: 'allow' };
const ctxB: SystemOneRequestContext = { userKey: 'user:2', decision: null, guard: 'caution' };

test('getSystemOneContext is undefined outside a context', () => {
	expect(getSystemOneContext()).toBeUndefined();
});

test('the context is visible synchronously and across awaits and timers', async () => {
	const seen = await runWithSystemOneContext(ctxA, async () => {
		const before = getSystemOneContext();
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 5));
		return [before, getSystemOneContext()];
	});
	expect(seen[0]).toBe(ctxA);
	expect(seen[1]).toBe(ctxA);
	expect(getSystemOneContext()).toBeUndefined();
});

test('nested contexts shadow the outer one and restore it afterwards', async () => {
	await runWithSystemOneContext(ctxA, async () => {
		const inner = await runWithSystemOneContext(ctxB, async () => {
			await Promise.resolve();
			return getSystemOneContext();
		});
		expect(inner).toBe(ctxB);
		expect(getSystemOneContext()).toBe(ctxA);
	});
});

test('concurrent contexts do not leak into each other', async () => {
	const run = (context: SystemOneRequestContext, delay: number) =>
		runWithSystemOneContext(context, async () => {
			await new Promise((resolve) => setTimeout(resolve, delay));
			return getSystemOneContext();
		});
	const [a, b] = await Promise.all([run(ctxA, 10), run(ctxB, 1)]);
	expect(a).toBe(ctxA);
	expect(b).toBe(ctxB);
});

test('the context reaches the start callback of a ReadableStream created inside it', async () => {
	let seenInStart: SystemOneRequestContext | undefined;
	let seenAfterAwait: SystemOneRequestContext | undefined;
	let seenInPull: SystemOneRequestContext | undefined;
	const reader = await runWithSystemOneContext(ctxA, async () => {
		const stream = new ReadableStream<string>({
			async start(controller) {
				seenInStart = getSystemOneContext();
				await new Promise((resolve) => setTimeout(resolve, 2));
				seenAfterAwait = getSystemOneContext();
				controller.enqueue('x');
				controller.close();
			},
			pull() {
				seenInPull = getSystemOneContext();
			},
		});
		return stream.getReader();
	});
	expect((await reader.read()).value).toBe('x');
	expect(seenInStart).toBe(ctxA);
	expect(seenAfterAwait).toBe(ctxA);
	expect(seenInPull === undefined || seenInPull === ctxA).toBe(true);
});

test('the context reaches a stream callback that runs after the outer function has returned', async () => {
	let seen: SystemOneRequestContext | undefined;
	const reader = await runWithSystemOneContext(ctxB, async () => {
		return new ReadableStream<string>({
			start(controller) {
				setTimeout(() => {
					seen = getSystemOneContext();
					controller.enqueue('late');
					controller.close();
				}, 5);
			},
		}).getReader();
	});
	await reader.read();
	expect(seen).toBe(ctxB);
});

test('runWithSystemOneContext propagates rejections of fn', async () => {
	await expect(
		runWithSystemOneContext(ctxA, async () => {
			throw new Error('boom');
		}),
	).rejects.toThrow('boom');
	expect(getSystemOneContext()).toBeUndefined();
});
