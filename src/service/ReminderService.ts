import { Api } from 'grammy';
import { getReminderTimezone, isSystemOneFeatureEnabled } from '@/config/systemOne.ts';
import type { NewReminder, Reminder, ScheduleResult } from '@/durable/ReminderScheduler.ts';
import { parseReminder, type ReminderParseResult } from '@/service/systemone/ReminderParser.ts';
import { hasSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';

export type { Reminder } from '@/durable/ReminderScheduler.ts';

/**
 * Sends a reminder text to a chat.
 */
export type ReminderSender = (chatId: number, text: string) => Promise<void>;

/**
 * Remote API of the reminder scheduler Durable Object.
 */
export interface ReminderSchedulerStub {
	create(input: NewReminder): Promise<ScheduleResult>;
	list(userId: number, chatId?: number): Promise<Reminder[]>;
	cancel(userId: number, id: string): Promise<boolean>;
}

/**
 * Durable Object namespace that resolves the scheduler stub by name.
 */
export interface ReminderSchedulerNamespace {
	getByName(name: string): ReminderSchedulerStub;
}

/**
 * Result of {@link createReminder}.
 */
export type CreateReminderResult =
	| { kind: 'created'; reminder: Reminder }
	| { kind: 'limit'; scope: 'user' | 'global' }
	| Exclude<ReminderParseResult, { kind: 'ok' }>
	| { kind: 'unavailable' }
	| { kind: 'error' };

/**
 * Name of the single scheduler Durable Object instance.
 */
export const REMINDER_SCHEDULER_NAME = 'global';

let reminderScheduler: ReminderSchedulerNamespace | null = null;

/**
 * Registers the Durable Object namespace that stores reminders (done by the queue handler on every batch).
 *
 * @param namespace - The `REMINDER_SCHEDULER` binding; null or undefined removes it.
 */
export function setReminderScheduler(namespace: ReminderSchedulerNamespace | null | undefined): void {
	reminderScheduler = namespace ?? null;
}

/**
 * Whether reminders can be stored, which requires the Durable Object binding (absent on long polling).
 *
 * @returns True when the scheduler binding is registered.
 */
export function hasReminderScheduler(): boolean {
	return reminderScheduler !== null;
}

/**
 * Resolves the single scheduler instance.
 *
 * @returns The stub, or null without a binding.
 */
function getScheduler(): ReminderSchedulerStub | null {
	return reminderScheduler?.getByName(REMINDER_SCHEDULER_NAME) ?? null;
}

/**
 * Whether the user is listed in ADMIN_USER_IDS (read lazily).
 *
 * @param userId - Telegram user id.
 * @returns True for admins.
 */
function isAdminUser(userId: number): boolean {
	return (process.env.ADMIN_USER_IDS ?? '')
		.split('|')
		.map((id) => Number.parseInt(id, 10))
		.includes(userId);
}

/**
 * Parses a message and stores the reminder it describes.
 *
 * @param params - Owner, chat, message text and current instant.
 * @returns The created reminder or the reason it was not created; `error` means the storage failed.
 */
export async function createReminder(params: { userId: number; chatId: number; text: string; now: Date }): Promise<CreateReminderResult> {
	if (!hasReminderScheduler() || !hasSystemOneBinding() || !isSystemOneFeatureEnabled('reminders')) return { kind: 'unavailable' };
	const timeZone = getReminderTimezone();
	const parsed = await parseReminder(params.text, params.now, timeZone);
	if (!parsed) return { kind: 'unavailable' };
	if (parsed.kind !== 'ok') return parsed;

	try {
		const scheduler = getScheduler();
		if (!scheduler) return { kind: 'unavailable' };
		return await scheduler.create({
			userId: params.userId,
			chatId: params.chatId,
			text: parsed.reminder.text,
			dueAt: parsed.reminder.dueAt,
			createdAt: params.now.getTime(),
			timeZone,
			isAdmin: isAdminUser(params.userId),
		});
	} catch (error) {
		console.error('[ReminderService] Failed to store reminder:', error);
		return { kind: 'error' };
	}
}

/**
 * Lists the pending reminders of a user created for one chat, so private reminders never show up in groups.
 *
 * @param userId - Owner.
 * @param chatId - Chat where the list was requested.
 * @returns Reminders sorted by due time; empty when the scheduler is unavailable or fails.
 */
export async function listReminders(userId: number, chatId: number): Promise<Reminder[]> {
	try {
		return (await getScheduler()?.list(userId, chatId)) ?? [];
	} catch (error) {
		console.error('[ReminderService] Failed to list reminders:', error);
		return [];
	}
}

/**
 * Cancels a reminder; only its owner may do so.
 *
 * @param userId - User asking for the cancellation.
 * @param id - Reminder id.
 * @returns True when a reminder was removed.
 */
export async function cancelReminder(userId: number, id: string): Promise<boolean> {
	try {
		return (await getScheduler()?.cancel(userId, id)) ?? false;
	} catch (error) {
		console.error('[ReminderService] Failed to cancel reminder:', error);
		return false;
	}
}

/**
 * Builds a sender that posts through the Telegram Bot API.
 *
 * @param token - Bot token.
 * @returns A sender using grammy's `Api.sendMessage`.
 */
export function createTelegramReminderSender(token: string): ReminderSender {
	const api = new Api(token);
	return async (chatId, text) => {
		await api.sendMessage(chatId, text);
	};
}

/**
 * Text delivered when a reminder fires.
 *
 * @param reminder - Reminder that is due.
 * @returns The message.
 */
export function formatReminderMessage(reminder: Reminder): string {
	return `⏰ Lembrete: ${reminder.text}`;
}
