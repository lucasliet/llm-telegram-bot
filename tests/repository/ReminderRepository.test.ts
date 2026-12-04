import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { InMemoryKeyValueStore, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import {
	addReminder,
	listUserReminders,
	loadReminderIndex,
	REMINDER_INDEX_KEY,
	type Reminder,
	removeReminders,
	updateReminders,
} from '@/repository/ReminderRepository.ts';

const make = (id: string, userId: number, dueAt: number): Reminder => ({
	id,
	userId,
	chatId: userId,
	text: `t-${id}`,
	dueAt,
	createdAt: 1,
	timeZone: 'UTC',
	attempts: 0,
});

/** Counts writes made to the store. */
function countWrites(store: InMemoryKeyValueStore): { count: () => number } {
	let writes = 0;
	const original = store.set.bind(store);
	store.set = ((key: string, value: unknown, options?: never) => {
		writes++;
		return original(key, value, options);
	}) as typeof store.set;
	return { count: () => writes };
}

describe('ReminderRepository', () => {
	let store: InMemoryKeyValueStore;

	beforeEach(() => {
		store = new InMemoryKeyValueStore();
		setKeyValueStore(store);
	});

	afterEach(() => {
		setKeyValueStore(new InMemoryKeyValueStore());
	});

	test('returns an empty index when missing', async () => {
		expect(await loadReminderIndex()).toEqual({ version: 1, reminders: [] });
	});

	test('returns an empty index when the stored value is malformed', async () => {
		await store.set(REMINDER_INDEX_KEY, { version: 2, reminders: [] });
		expect(await loadReminderIndex()).toEqual({ version: 1, reminders: [] });
		await store.set(REMINDER_INDEX_KEY, { version: 1, reminders: 'x' });
		expect(await loadReminderIndex()).toEqual({ version: 1, reminders: [] });
	});

	test('drops malformed entries but keeps valid ones', async () => {
		await store.set(REMINDER_INDEX_KEY, { version: 1, reminders: [make('a', 1, 5), null, 'x', { id: 'b' }] });
		expect((await loadReminderIndex()).reminders.map((r) => r.id)).toEqual(['a']);
	});

	test('addReminder appends and sorts by dueAt', async () => {
		await addReminder(make('late', 1, 300));
		await addReminder(make('early', 2, 100));
		await addReminder(make('mid', 1, 200));
		expect((await loadReminderIndex()).reminders.map((r) => r.id)).toEqual(['early', 'mid', 'late']);
	});

	test('listUserReminders filters by user', async () => {
		await addReminder(make('a', 1, 100));
		await addReminder(make('b', 2, 50));
		await addReminder(make('c', 1, 10));
		expect((await listUserReminders(1)).map((r) => r.id)).toEqual(['c', 'a']);
		expect(await listUserReminders(3)).toEqual([]);
	});

	test('removeReminders returns the removed count and skips the write when nothing changed', async () => {
		await addReminder(make('a', 1, 100));
		await addReminder(make('b', 1, 200));
		expect(await removeReminders(['a', 'zzz'])).toBe(1);
		expect((await loadReminderIndex()).reminders.map((r) => r.id)).toEqual(['b']);

		const writes = countWrites(store);
		expect(await removeReminders(['nope'])).toBe(0);
		expect(writes.count()).toBe(0);
	});

	test('removeReminders with a userId only removes entries owned by that user', async () => {
		await addReminder(make('a', 1, 100));
		await addReminder(make('a', 2, 200));
		const writes = countWrites(store);
		expect(await removeReminders(['a'], 3)).toBe(0);
		expect(writes.count()).toBe(0);
		expect(await removeReminders(['a'], 2)).toBe(1);
		expect((await loadReminderIndex()).reminders.map((r) => r.userId)).toEqual([1]);
	});

	test('updateReminders replaces by id, ignores unknown ids and skips the write when nothing matches', async () => {
		await addReminder(make('a', 1, 100));
		await updateReminders([{ ...make('a', 1, 100), attempts: 2 }, make('ghost', 1, 1)]);
		const reminders = (await loadReminderIndex()).reminders;
		expect(reminders).toHaveLength(1);
		expect(reminders[0].attempts).toBe(2);

		const writes = countWrites(store);
		await updateReminders([make('ghost', 1, 1)]);
		expect(writes.count()).toBe(0);
	});
});
