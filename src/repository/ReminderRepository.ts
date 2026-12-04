import { getKeyValueStore } from '@/repository/KeyValueStore.ts';

/**
 * A pending reminder.
 */
export interface Reminder {
	id: string;
	userId: number;
	chatId: number;
	text: string;
	dueAt: number;
	createdAt: number;
	timeZone: string;
	attempts: number;
}

/**
 * Persisted index of every pending reminder, sorted by `dueAt`.
 */
export interface ReminderIndex {
	version: 1;
	reminders: Reminder[];
}

/**
 * KV key of the reminder index.
 */
export const REMINDER_INDEX_KEY = 'reminders:index';

/**
 * Checks the shape of a stored reminder.
 *
 * @param value - Unknown stored value.
 * @returns True when it is a well formed reminder.
 */
function isReminder(value: unknown): value is Reminder {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Record<string, unknown>;
	return (
		typeof candidate.id === 'string' &&
		typeof candidate.userId === 'number' &&
		typeof candidate.chatId === 'number' &&
		typeof candidate.text === 'string' &&
		typeof candidate.dueAt === 'number' &&
		typeof candidate.createdAt === 'number' &&
		typeof candidate.timeZone === 'string' &&
		typeof candidate.attempts === 'number'
	);
}

/**
 * Persists the index.
 *
 * @param reminders - Reminders to store; they are sorted by `dueAt`.
 */
async function saveReminders(reminders: Reminder[]): Promise<void> {
	const sorted = [...reminders].sort((a, b) => a.dueAt - b.dueAt);
	await getKeyValueStore().set<ReminderIndex>(REMINDER_INDEX_KEY, { version: 1, reminders: sorted });
}

/**
 * Reads the reminder index.
 *
 * @returns The stored index, or an empty one when missing or malformed (malformed entries are dropped).
 */
export async function loadReminderIndex(): Promise<ReminderIndex> {
	const stored = await getKeyValueStore().get<ReminderIndex>(REMINDER_INDEX_KEY);
	if (stored?.version !== 1 || !Array.isArray(stored.reminders)) return { version: 1, reminders: [] };
	return { version: 1, reminders: stored.reminders.filter(isReminder) };
}

/**
 * Appends a reminder (re-reads the index first).
 *
 * @param reminder - Reminder to add.
 */
export async function addReminder(reminder: Reminder): Promise<void> {
	const index = await loadReminderIndex();
	await saveReminders([...index.reminders, reminder]);
}

/**
 * Lists the pending reminders of a user.
 *
 * @param userId - Telegram user id.
 * @returns Reminders sorted by `dueAt`.
 */
export async function listUserReminders(userId: number): Promise<Reminder[]> {
	const index = await loadReminderIndex();
	return index.reminders.filter((reminder) => reminder.userId === userId);
}

/**
 * Removes reminders by id (re-reads the index first and writes only when something changed).
 *
 * @param ids - Ids to remove.
 * @param userId - When given, only reminders owned by this user are removed.
 * @returns How many reminders were removed.
 */
export async function removeReminders(ids: readonly string[], userId?: number): Promise<number> {
	const index = await loadReminderIndex();
	const remaining = index.reminders.filter((reminder) => !(ids.includes(reminder.id) && (userId === undefined || reminder.userId === userId)));
	const removed = index.reminders.length - remaining.length;
	if (removed > 0) await saveReminders(remaining);
	return removed;
}

/**
 * Replaces reminders by id (used for attempt counters); unknown ids are ignored and nothing is written when no id matches.
 *
 * @param updated - Replacement reminders.
 */
export async function updateReminders(updated: readonly Reminder[]): Promise<void> {
	const index = await loadReminderIndex();
	const byId = new Map(updated.map((reminder) => [reminder.id, reminder]));
	let changed = false;
	const reminders = index.reminders.map((reminder) => {
		const replacement = byId.get(reminder.id);
		if (!replacement) return reminder;
		changed = true;
		return replacement;
	});
	if (changed) await saveReminders(reminders);
}
