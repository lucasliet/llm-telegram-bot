import { afterEach, beforeEach, expect, test } from 'vitest';
import { InMemoryKeyValueStore, type KeyValueSetOptions, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import { clearUserFacts, getUserFacts, saveUserFacts, type UserFacts, userFactsKey } from '@/repository/UserFactsRepository.ts';

class RecordingStore extends InMemoryKeyValueStore {
	readonly writes: { key: string; options?: KeyValueSetOptions }[] = [];

	override set<T>(key: string, value: T, options?: KeyValueSetOptions): Promise<void> {
		this.writes.push({ key, options });
		return super.set(key, value, options);
	}
}

const facts: UserFacts = { name: 'Ana', language: 'pt', preferences: ['curto'], currentTopic: 'KV', decisions: ['usar KV'], updatedAt: 1 };
let store: RecordingStore;

beforeEach(() => {
	store = new RecordingStore();
	setKeyValueStore(store);
});

afterEach(() => {
	setKeyValueStore(new InMemoryKeyValueStore());
});

test('userFactsKey appends the record name', () => {
	expect(userFactsKey('user:42')).toBe('user:42:user-facts');
});

test('getUserFacts returns null when nothing is stored', async () => {
	expect(await getUserFacts('user:42')).toBeNull();
});

test('saveUserFacts round trips and sets a 180-day expiration', async () => {
	const before = Date.now();
	await saveUserFacts('user:42', facts);
	const after = Date.now();
	expect(await getUserFacts('user:42')).toEqual(facts);
	const write = store.writes[0];
	expect(write.key).toBe('user:42:user-facts');
	const ttl = 180 * 24 * 3600 * 1000;
	const expires = write.options?.expiresAt?.getTime() ?? 0;
	expect(expires).toBeGreaterThanOrEqual(before + ttl);
	expect(expires).toBeLessThanOrEqual(after + ttl);
});

test('clearUserFacts removes the record and isolates users', async () => {
	await saveUserFacts('user:42', facts);
	await saveUserFacts('user:43', { ...facts, name: 'Bia' });
	await clearUserFacts('user:42');
	expect(await getUserFacts('user:42')).toBeNull();
	expect((await getUserFacts('user:43'))?.name).toBe('Bia');
});
