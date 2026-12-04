import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { getChatHistory, getCurrentModel, overwriteChatHistory, setCurrentModel } from '@/repository/ChatRepository.ts';
import { InMemoryKeyValueStore, type KeyValueSetOptions, setKeyValueStore } from '@/repository/KeyValueStore.ts';

describe('ChatRepository.overwriteChatHistory', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
		setKeyValueStore(new InMemoryKeyValueStore());
	});

	test('replaces the stored history and applies a 30 day expiration', async () => {
		const store = new InMemoryKeyValueStore();
		const options: (KeyValueSetOptions | undefined)[] = [];
		const keys: string[] = [];
		const original = store.set.bind(store);
		store.set = ((key: string, value: unknown, opts?: KeyValueSetOptions) => {
			keys.push(key);
			options.push(opts);
			return original(key, value, opts);
		}) as typeof store.set;
		setKeyValueStore(store);

		await overwriteChatHistory('user:1', [{ role: 'user', content: 'old' }]);
		await overwriteChatHistory('user:1', [{ role: 'assistant', content: 'summary' }]);

		expect(await getChatHistory('user:1')).toEqual([{ role: 'assistant', content: 'summary' }]);
		expect(keys).toEqual(['user:1:chat-history', 'user:1:chat-history']);
		expect(options[0]?.expiresAt?.getTime()).toBe(Date.parse('2026-01-31T00:00:00Z'));
	});
});

describe('ChatRepository.setCurrentModel', () => {
	afterEach(() => {
		setKeyValueStore(new InMemoryKeyValueStore());
	});

	test('defaults to /free when no model is given and stores explicit models as is', async () => {
		setKeyValueStore(new InMemoryKeyValueStore());

		await setCurrentModel('user:2');
		expect(await getCurrentModel('user:2')).toBe('/free');

		await setCurrentModel('user:2', '/pro' as never);
		expect(await getCurrentModel('user:2')).toBe('/pro');
	});
});
