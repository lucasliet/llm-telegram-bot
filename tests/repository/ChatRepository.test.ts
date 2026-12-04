import { afterAll, describe, expect, test } from 'vitest';
import { addContentToChatHistory, clearChatHistory, getChatHistory, getCurrentModel, setCurrentModel } from '@/repository/ChatRepository.ts';
import { InMemoryKeyValueStore, KeyValueSetOptions, setKeyValueStore } from '@/repository/KeyValueStore.ts';

class RecordingKeyValueStore extends InMemoryKeyValueStore {
	readonly writes = new Map<string, KeyValueSetOptions | undefined>();

	override set<T>(key: string, value: T, options?: KeyValueSetOptions): Promise<void> {
		this.writes.set(key, options);
		return super.set(key, value, options);
	}
}

const userKey = 'user:12345';
const testModel = '/free';

describe('ChatRepository', () => {
	afterAll(() => {
		setKeyValueStore(new InMemoryKeyValueStore());
	});

	/** Resets the KV store */
	const resetKv = () => {
		setKeyValueStore(new InMemoryKeyValueStore());
	};

	test(
		'getChatHistory should return empty array for new users',
		async () => {
			resetKv();

			const history = await getChatHistory(userKey);
			expect(history).toEqual([]);
		},
	);

	test(
		'addContentToChatHistory should add messages to history',
		async () => {
			resetKv();

			let history = await getChatHistory(userKey);
			expect(history).toEqual([]);

			await addContentToChatHistory(history, 'Hello', 'Hi there!', userKey);

			history = await getChatHistory(userKey);
			expect(history.length).toBe(2);
			expect(history[0].role).toBe('user');
			expect((history[0] as any).content).toBe('Hello');
			expect(history[1].role).toBe('assistant');
			expect((history[1] as any).content).toBe('Hi there!');

			await addContentToChatHistory(
				history,
				'quote: "Previous message"\n\nFollow-up',
				'Response to follow-up',
				userKey,
			);

			history = await getChatHistory(userKey);
			expect(history.length).toBe(4);
			expect(history[2].role).toBe('user');
			expect((history[2] as any).content).toBe('quote: "Previous message"\n\nFollow-up');
			expect(history[3].role).toBe('assistant');
			expect((history[3] as any).content).toBe('Response to follow-up');
		},
	);

	test('clearChatHistory should remove all messages', async () => {
		resetKv();

		let history = await getChatHistory(userKey);
		await addContentToChatHistory(history, 'Hello', 'Hi there!', userKey);

		history = await getChatHistory(userKey);
		expect(history.length).toBe(2);

		await clearChatHistory(userKey);

		history = await getChatHistory(userKey);
		expect(history).toEqual([]);
	});

	test(
		'setCurrentModel and getCurrentModel should manage model preference',
		async () => {
			resetKv();

			let model = await getCurrentModel(userKey);
			expect(model).toBe('/free');

			await setCurrentModel(userKey, testModel);

			model = await getCurrentModel(userKey);
			expect(model).toEqual(testModel);
		},
	);

	test('getCurrentModel should return a stored command that is no longer available as is', async () => {
		resetKv();

		await setCurrentModel(userKey, '/removed' as never);
		expect(await getCurrentModel(userKey)).toEqual('/removed' as never);
	});

	test('addContentToChatHistory should expire chat history in 30 days', async () => {
		const store = new RecordingKeyValueStore();
		setKeyValueStore(store);
		const before = Date.now();

		await addContentToChatHistory([], 'Hello', 'Hi there!', userKey);

		const expiresAt = store.writes.get(`${userKey}:chat-history`)?.expiresAt?.getTime() ?? 0;
		const thirtyDays = 30 * 24 * 60 * 60 * 1000;
		expect(expiresAt >= before + thirtyDays && expiresAt <= Date.now() + thirtyDays).toBe(true);
	});
});
