import { Api } from 'grammy';
import { getReminderTimezone, isSystemOneFeatureEnabled, SYSTEM_ONE_LIMITS } from '@/config/systemOne.ts';
import { addReminder, listUserReminders, loadReminderIndex, type Reminder, removeReminders, updateReminders } from '@/repository/ReminderRepository.ts';
import { parseReminder, type ReminderParseResult } from '@/service/systemone/ReminderParser.ts';
import { hasSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';

/**
 * Sends a reminder text to a chat.
 */
export type ReminderSender = (chatId: number, text: string) => Promise<void>;

/**
 * Counters of one dispatch run.
 */
export interface ReminderDispatchReport {
	due: number;
	sent: number;
	failed: number;
	dropped: number;
}

/**
 * Result of {@link createReminder}.
 */
export type CreateReminderResult =
	| { kind: 'created'; reminder: Reminder }
	| { kind: 'limit' }
	| Exclude<ReminderParseResult, { kind: 'ok' }>
	| { kind: 'unavailable' }
	| { kind: 'error' };

/**
 * Whether a send error means the bot can never deliver to that chat (blocked, kicked, chat gone).
 *
 * @param error - Error thrown by the sender.
 * @returns True for Telegram 403 errors.
 */
function isForbiddenError(error: unknown): boolean {
	if (!error || typeof error !== 'object') return false;
	const candidate = error as { error_code?: unknown; status?: unknown };
	return candidate.error_code === 403 || candidate.status === 403;
}

/**
 * Parses a message and stores the reminder it describes.
 *
 * @param params - Owner, chat, message text and current instant.
 * @returns The created reminder or the reason it was not created; `error` means the storage failed.
 */
export async function createReminder(params: { userId: number; chatId: number; text: string; now: Date }): Promise<CreateReminderResult> {
	if (!hasSystemOneBinding() || !isSystemOneFeatureEnabled('reminders')) return { kind: 'unavailable' };
	const timeZone = getReminderTimezone();
	const parsed = await parseReminder(params.text, params.now, timeZone);
	if (!parsed) return { kind: 'unavailable' };
	if (parsed.kind !== 'ok') return parsed;

	try {
		const index = await loadReminderIndex();
		const own = index.reminders.filter((reminder) => reminder.userId === params.userId).length;
		if (own >= SYSTEM_ONE_LIMITS.remindersPerUser || index.reminders.length >= SYSTEM_ONE_LIMITS.remindersTotal) return { kind: 'limit' };
		let id = crypto.randomUUID().slice(0, 8);
		while (index.reminders.some((existing) => existing.id === id)) id = crypto.randomUUID().slice(0, 8);
		const reminder: Reminder = {
			id,
			userId: params.userId,
			chatId: params.chatId,
			text: parsed.reminder.text,
			dueAt: parsed.reminder.dueAt,
			createdAt: params.now.getTime(),
			timeZone,
			attempts: 0,
		};
		await addReminder(reminder);
		return { kind: 'created', reminder };
	} catch (error) {
		console.error('[ReminderService] Failed to store reminder:', error);
		return { kind: 'error' };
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
		const owned = await listUserReminders(userId);
		if (!owned.some((reminder) => reminder.id === id)) return false;
		return (await removeReminders([id], userId)) > 0;
	} catch (error) {
		console.error('[ReminderService] Failed to cancel reminder:', error);
		return false;
	}
}

/**
 * Sends every reminder due at `nowMs`. Sent reminders are removed; failures increment `attempts`
 * and the reminder is dropped after the maximum attempts or at once on a 403.
 *
 * @param nowMs - Current instant in epoch milliseconds.
 * @param send - Delivery function.
 * @returns Counters of the run.
 */
export async function dispatchDueReminders(nowMs: number, send: ReminderSender): Promise<ReminderDispatchReport> {
	const report: ReminderDispatchReport = { due: 0, sent: 0, failed: 0, dropped: 0 };
	try {
		const index = await loadReminderIndex();
		const due = index.reminders.filter((reminder) => reminder.dueAt <= nowMs);
		report.due = due.length;
		if (due.length === 0) return report;

		const finished: string[] = [];
		const retry: Reminder[] = [];
		for (const reminder of due) {
			try {
				await send(reminder.chatId, formatReminderMessage(reminder));
				report.sent++;
				finished.push(reminder.id);
			} catch (error) {
				const attempts = reminder.attempts + 1;
				if (isForbiddenError(error) || attempts >= SYSTEM_ONE_LIMITS.reminderMaxAttempts) {
					report.dropped++;
					finished.push(reminder.id);
				} else {
					report.failed++;
					retry.push({ ...reminder, attempts });
				}
			}
		}
		if (retry.length > 0) await updateReminders(retry);
		if (finished.length > 0) await removeReminders(finished);
	} catch (error) {
		console.error('[ReminderService] Dispatch failed:', error);
	}
	return report;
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
