import { DurableObject } from 'cloudflare:workers';
import { SYSTEM_ONE_LIMITS } from '@/config/systemOne.ts';
import { createTelegramReminderSender, formatReminderMessage, type ReminderSender } from '@/service/ReminderService.ts';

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
 * Data needed to schedule a reminder; the scheduler assigns the id and starts the attempts at zero.
 */
export interface NewReminder {
	userId: number;
	chatId: number;
	text: string;
	dueAt: number;
	createdAt: number;
	timeZone: string;
	isAdmin: boolean;
}

/**
 * Outcome of {@link ReminderScheduler.create}: the stored reminder, or the limit that was hit.
 */
export type ScheduleResult = { kind: 'created'; reminder: Reminder } | { kind: 'limit'; scope: 'user' | 'global' };

/**
 * Counters of one alarm run.
 */
export interface ReminderDispatchReport {
	due: number;
	sent: number;
	failed: number;
	dropped: number;
	deferred: number;
}

/**
 * Maximum pending reminders in the whole bot for non-admin users.
 */
export const REMINDERS_GLOBAL_CAP = SYSTEM_ONE_LIMITS.remindersTotal;

const MAX_PER_ALARM = 30;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 15 * 60_000;
const MISSING_TOKEN_RETRY_MS = 60_000;
const ID_ATTEMPTS = 5;

interface ReminderRow extends Record<string, SqlStorageValue> {
	id: string;
	user_id: number;
	chat_id: number;
	text: string;
	due_at: number;
	created_at: number;
	time_zone: string;
	attempts: number;
	retries: number;
}

/**
 * Converts a stored row to a reminder.
 *
 * @param row - SQL row.
 * @returns The reminder.
 */
function toReminder(row: ReminderRow): Reminder {
	return {
		id: row.id,
		userId: row.user_id,
		chatId: row.chat_id,
		text: row.text,
		dueAt: row.due_at,
		createdAt: row.created_at,
		timeZone: row.time_zone,
		attempts: row.attempts,
	};
}

/**
 * Delay before the next delivery try.
 *
 * @param failures - Failures so far, at least 1.
 * @returns Exponential backoff in milliseconds, capped at 15 minutes.
 */
export function reminderBackoffMs(failures: number): number {
	return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1), BACKOFF_MAX_MS);
}

/**
 * Telegram error code carried by a grammy error, if any.
 *
 * @param error - Error thrown by the sender.
 * @returns The HTTP-like code, or null.
 */
function errorCode(error: unknown): number | null {
	if (!error || typeof error !== 'object') return null;
	const candidate = error as { error_code?: unknown; status?: unknown };
	if (typeof candidate.error_code === 'number') return candidate.error_code;
	return typeof candidate.status === 'number' ? candidate.status : null;
}

/**
 * Single named Durable Object that owns every pending reminder in SQLite and delivers them from its alarm.
 * All state changes run inside one object, so creates, cancels and deliveries are serialized and atomic.
 */
export class ReminderScheduler extends DurableObject<Env> {
	/**
	 * Creates the table and its indexes when missing.
	 *
	 * @param ctx - Durable Object state.
	 * @param env - Worker bindings.
	 */
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.ctx.storage.sql.exec(
			`CREATE TABLE IF NOT EXISTS reminders (
				id TEXT PRIMARY KEY,
				user_id INTEGER NOT NULL,
				chat_id INTEGER NOT NULL,
				text TEXT NOT NULL,
				due_at INTEGER NOT NULL,
				created_at INTEGER NOT NULL,
				time_zone TEXT NOT NULL,
				attempts INTEGER NOT NULL DEFAULT 0,
				retries INTEGER NOT NULL DEFAULT 0,
				next_at INTEGER NOT NULL
			)`,
		);
		this.ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS reminders_due_at ON reminders (due_at)');
		this.ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS reminders_user_id ON reminders (user_id)');
		this.ctx.storage.sql.exec('CREATE INDEX IF NOT EXISTS reminders_next_at ON reminders (next_at)');
	}

	/**
	 * Stores a reminder when no limit is hit (20 pending per user for everyone; 5000 in total for non-admin users)
	 * and arms the alarm if the new reminder is the earliest one.
	 *
	 * @param input - Reminder data.
	 * @returns The stored reminder or the limit that blocked it.
	 */
	async create(input: NewReminder): Promise<ScheduleResult> {
		const sql = this.ctx.storage.sql;
		const own = sql.exec<{ total: number }>('SELECT COUNT(*) AS total FROM reminders WHERE user_id = ?', input.userId).one().total;
		if (own >= SYSTEM_ONE_LIMITS.remindersPerUser) return { kind: 'limit', scope: 'user' };
		if (!input.isAdmin) {
			const all = sql.exec<{ total: number }>('SELECT COUNT(*) AS total FROM reminders').one().total;
			if (all >= REMINDERS_GLOBAL_CAP) return { kind: 'limit', scope: 'global' };
		}
		let id = crypto.randomUUID().slice(0, 8);
		for (let attempt = 0; attempt < ID_ATTEMPTS; attempt++) {
			if (sql.exec('SELECT 1 FROM reminders WHERE id = ?', id).toArray().length === 0) break;
			id = crypto.randomUUID().slice(0, 8);
		}
		sql.exec(
			'INSERT INTO reminders (id, user_id, chat_id, text, due_at, created_at, time_zone, attempts, retries, next_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)',
			id,
			input.userId,
			input.chatId,
			input.text,
			input.dueAt,
			input.createdAt,
			input.timeZone,
			input.dueAt,
		);
		await this.armAlarm();
		return {
			kind: 'created',
			reminder: {
				id,
				userId: input.userId,
				chatId: input.chatId,
				text: input.text,
				dueAt: input.dueAt,
				createdAt: input.createdAt,
				timeZone: input.timeZone,
				attempts: 0,
			},
		};
	}

	/**
	 * Lists the pending reminders of a user.
	 *
	 * @param userId - Owner.
	 * @param chatId - When given, only reminders created for this chat.
	 * @returns Reminders sorted by due time.
	 */
	list(userId: number, chatId?: number): Reminder[] {
		const sql = this.ctx.storage.sql;
		const rows =
			chatId === undefined
				? sql.exec<ReminderRow>('SELECT * FROM reminders WHERE user_id = ? ORDER BY due_at, id', userId)
				: sql.exec<ReminderRow>('SELECT * FROM reminders WHERE user_id = ? AND chat_id = ? ORDER BY due_at, id', userId, chatId);
		return rows.toArray().map(toReminder);
	}

	/**
	 * Cancels a reminder owned by the user. The delete is a single statement, so a cancelled reminder never fires afterwards.
	 *
	 * @param userId - Owner.
	 * @param id - Reminder id.
	 * @returns True when a reminder was removed.
	 */
	cancel(userId: number, id: string): boolean {
		return this.ctx.storage.sql.exec('DELETE FROM reminders WHERE id = ? AND user_id = ?', id, userId).rowsWritten > 0;
	}

	/**
	 * Sends the reminders that are due and re-arms the alarm for the next one.
	 * A missing BOT_TOKEN, a 401/404 (bad token) or a failed re-arm never consume delivery attempts.
	 */
	async alarm(): Promise<void> {
		try {
			await this.dispatchDue(Date.now());
		} catch (error) {
			console.error('[ReminderScheduler] Alarm failed:', error);
		}
		try {
			await this.armAlarm(true);
		} catch (error) {
			console.error('[ReminderScheduler] Failed to re-arm alarm:', error);
		}
	}

	/**
	 * Delivers up to a batch of due reminders, one at a time, checking that each still exists right before sending it.
	 *
	 * @param nowMs - Current instant.
	 * @returns Counters of the run.
	 */
	async dispatchDue(nowMs: number): Promise<ReminderDispatchReport> {
		const report: ReminderDispatchReport = { due: 0, sent: 0, failed: 0, dropped: 0, deferred: 0 };
		const sql = this.ctx.storage.sql;
		const due = sql.exec<ReminderRow>('SELECT * FROM reminders WHERE next_at <= ? ORDER BY next_at LIMIT ?', nowMs, MAX_PER_ALARM).toArray();
		report.due = due.length;
		if (due.length === 0) return report;

		const token = process.env.BOT_TOKEN;
		if (!token) {
			console.error('[ReminderScheduler] BOT_TOKEN is missing; reminders are kept and retried');
			sql.exec('UPDATE reminders SET next_at = ? WHERE next_at <= ?', nowMs + MISSING_TOKEN_RETRY_MS, nowMs);
			report.deferred = due.length;
			return report;
		}
		const send: ReminderSender = createTelegramReminderSender(token);
		for (const row of due) {
			if (sql.exec('SELECT 1 FROM reminders WHERE id = ?', row.id).toArray().length === 0) continue;
			await this.deliver(row, send, report);
		}
		return report;
	}

	/**
	 * Sends one reminder and records the outcome.
	 *
	 * @param row - Reminder to deliver.
	 * @param send - Delivery function.
	 * @param report - Counters to update.
	 */
	private async deliver(row: ReminderRow, send: ReminderSender, report: ReminderDispatchReport): Promise<void> {
		const sql = this.ctx.storage.sql;
		try {
			await send(row.chat_id, formatReminderMessage(toReminder(row)));
			sql.exec('DELETE FROM reminders WHERE id = ?', row.id);
			report.sent++;
		} catch (error) {
			const code = errorCode(error);
			const nowMs = Date.now();
			if (code === 403) {
				sql.exec('DELETE FROM reminders WHERE id = ?', row.id);
				report.dropped++;
			} else if (code === 401 || code === 404) {
				console.error(`[ReminderScheduler] Telegram rejected the bot token (HTTP ${code}); reminder ${row.id} will be retried`);
				sql.exec('UPDATE reminders SET retries = retries + 1, next_at = ? WHERE id = ?', nowMs + reminderBackoffMs(row.retries + 1), row.id);
				report.deferred++;
			} else if (row.attempts + 1 >= SYSTEM_ONE_LIMITS.reminderMaxAttempts) {
				sql.exec('DELETE FROM reminders WHERE id = ?', row.id);
				report.dropped++;
			} else {
				sql.exec('UPDATE reminders SET attempts = attempts + 1, next_at = ? WHERE id = ?', nowMs + reminderBackoffMs(row.attempts + 1), row.id);
				report.failed++;
			}
		}
	}

	/**
	 * Sets the alarm to the earliest pending delivery time.
	 *
	 * @param replace - When true the alarm is moved even if it is currently earlier (used after a run); otherwise it is only moved earlier.
	 */
	private async armAlarm(replace = false): Promise<void> {
		const next = this.ctx.storage.sql.exec<{ at: number | null }>('SELECT MIN(next_at) AS at FROM reminders').one().at;
		if (next === null) return;
		const target = Math.max(next, Date.now());
		const current = await this.ctx.storage.getAlarm();
		if (replace || current === null || target < current) await this.ctx.storage.setAlarm(target);
	}
}
