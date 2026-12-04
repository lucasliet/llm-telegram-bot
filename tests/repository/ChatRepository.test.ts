import { assertEquals } from 'asserts';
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

Deno.test('ChatRepository', async (t) => {
	const {
		getChatHistory,
		addContentToChatHistory,
		clearChatHistory,
		setCurrentModel,
		getCurrentModel,
	} = await import('../../src/repository/ChatRepository.ts');

	/** Resets the KV store */
	const resetKv = () => {
		setKeyValueStore(new InMemoryKeyValueStore());
	};

	await t.step(
		'getChatHistory should return empty array for new users',
		async () => {
			resetKv();

			const history = await getChatHistory(userKey);
			assertEquals(history, []);
		},
	);

	await t.step(
		'addContentToChatHistory should add messages to history',
		async () => {
			resetKv();

			let history = await getChatHistory(userKey);
			assertEquals(history, []);

			await addContentToChatHistory(history, 'Hello', 'Hi there!', userKey);

			history = await getChatHistory(userKey);
			assertEquals(history.length, 2);
			assertEquals(history[0].role, 'user');
			assertEquals((history[0] as any).content, 'Hello');
			assertEquals(history[1].role, 'assistant');
			assertEquals((history[1] as any).content, 'Hi there!');

			await addContentToChatHistory(
				history,
				'quote: "Previous message"\n\nFollow-up',
				'Response to follow-up',
				userKey,
			);

			history = await getChatHistory(userKey);
			assertEquals(history.length, 4);
			assertEquals(history[2].role, 'user');
			assertEquals((history[2] as any).content, 'quote: "Previous message"\n\nFollow-up');
			assertEquals(history[3].role, 'assistant');
			assertEquals((history[3] as any).content, 'Response to follow-up');
		},
	);

	await t.step('clearChatHistory should remove all messages', async () => {
		resetKv();

		let history = await getChatHistory(userKey);
		await addContentToChatHistory(history, 'Hello', 'Hi there!', userKey);

		history = await getChatHistory(userKey);
		assertEquals(history.length, 2);

		await clearChatHistory(userKey);

		history = await getChatHistory(userKey);
		assertEquals(history, []);
	});

	await t.step(
		'setCurrentModel and getCurrentModel should manage model preference',
		async () => {
			resetKv();

			let model = await getCurrentModel(userKey);
			assertEquals(model, '/free');

			await setCurrentModel(userKey, testModel);

			model = await getCurrentModel(userKey);
			assertEquals(model, testModel);
		},
	);

	await t.step('getCurrentModel should follow renamed commands and drop unknown ones', async () => {
		resetKv();

		await setCurrentModel(userKey, '/kimi' as never);
		assertEquals(await getCurrentModel(userKey), '/deepseek');

		await setCurrentModel(userKey, '/removed' as never);
		assertEquals(await getCurrentModel(userKey), '/free');
	});

	await t.step('addContentToChatHistory should expire chat history in 30 days', async () => {
		const store = new RecordingKeyValueStore();
		setKeyValueStore(store);
		const before = Date.now();

		await addContentToChatHistory([], 'Hello', 'Hi there!', userKey);

		const expiresAt = store.writes.get(`${userKey}:chat-history`)?.expiresAt?.getTime() ?? 0;
		const thirtyDays = 30 * 24 * 60 * 60 * 1000;
		assertEquals(expiresAt >= before + thirtyDays && expiresAt <= Date.now() + thirtyDays, true);
	});

	setKeyValueStore(new InMemoryKeyValueStore());
});
