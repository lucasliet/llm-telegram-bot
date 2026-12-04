import { getKeyValueStore } from '@/repository/KeyValueStore.ts';

const USER_FACTS_TTL_MS = 60 * 60 * 24 * 1000 * 180;

/**
 * Persistent facts about a user, extracted from the conversation by System One.
 */
export interface UserFacts {
	name: string | null;
	language: string | null;
	preferences: string[];
	currentTopic: string | null;
	decisions: string[];
	updatedAt: number;
}

/**
 * Build the storage key of the user facts record.
 *
 * @param userKey - User scoped key prefix (for example `user:123`).
 * @returns The storage key.
 */
export function userFactsKey(userKey: string): string {
	return `${userKey}:user-facts`;
}

/**
 * Read the stored facts of a user.
 *
 * @param userKey - User scoped key prefix.
 * @returns The stored facts, or null when none exist or they expired.
 */
export function getUserFacts(userKey: string): Promise<UserFacts | null> {
	return getKeyValueStore().get<UserFacts>(userFactsKey(userKey));
}

/**
 * Store the facts of a user with a 180-day expiration, renewed on every save.
 *
 * @param userKey - User scoped key prefix.
 * @param facts - Facts to store.
 */
export async function saveUserFacts(userKey: string, facts: UserFacts): Promise<void> {
	await getKeyValueStore().set(userFactsKey(userKey), facts, { expiresAt: new Date(Date.now() + USER_FACTS_TTL_MS) });
}

/**
 * Delete the stored facts of a user.
 *
 * @param userKey - User scoped key prefix.
 */
export async function clearUserFacts(userKey: string): Promise<void> {
	await getKeyValueStore().delete(userFactsKey(userKey));
}
