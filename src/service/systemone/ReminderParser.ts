import { SYSTEM_ONE_LIMITS, SYSTEM_ONE_MODELS, SYSTEM_ONE_THRESHOLDS } from '@/config/systemOne.ts';
import { acceptBoolean, acceptNumber, acceptTemporal, acceptText } from '@/service/systemone/SystemOneAnswers.ts';
import { runClairic } from '@/service/systemone/SystemOneClient.ts';
import { formatZoned, zonedLocalToUtc } from '@/util/TimeZoneUtils.ts';

/**
 * A reminder understood from free text.
 */
export interface ParsedReminder {
	dueAt: number;
	text: string;
}

/**
 * Outcome of parsing a message as a reminder request.
 */
export type ReminderParseResult =
	| { kind: 'ok'; reminder: ParsedReminder }
	| { kind: 'recurring' }
	| { kind: 'past' }
	| { kind: 'not_reminder' }
	| { kind: 'unparsed' };

const MESSAGE_STATE_CHARS = 1000;
const REMINDER_TEXT_CHARS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Resolves the due instant from the Clairic answers: `remind_at` first, then `delay`.
 *
 * @param remindAt - Accepted local datetime, or null.
 * @param delayMinutes - Accepted delay in minutes, or null.
 * @param now - Current instant.
 * @param timeZone - IANA time zone of the user.
 * @returns Epoch milliseconds, or null when neither answer is usable.
 */
function resolveDueAt(remindAt: string | null, delayMinutes: number | null, now: Date, timeZone: string): number | null {
	if (remindAt) {
		try {
			return zonedLocalToUtc(remindAt, timeZone);
		} catch {
			return resolveDelay(delayMinutes, now);
		}
	}
	return resolveDelay(delayMinutes, now);
}

/**
 * Converts an accepted delay into an instant.
 *
 * @param delayMinutes - Delay in minutes, or null.
 * @param now - Current instant.
 * @returns Epoch milliseconds, or null when the delay is missing or not positive.
 */
function resolveDelay(delayMinutes: number | null, now: Date): number | null {
	if (delayMinutes === null || delayMinutes <= 0) return null;
	return now.getTime() + delayMinutes * 60_000;
}

/**
 * Parses a message as a reminder request with Clairic (`reminders` feature).
 *
 * @param text - Message text (without the explicit prefix).
 * @param now - Current instant.
 * @param timeZone - IANA time zone used to read and resolve local times.
 * @returns The parse outcome, or null when System One is unavailable or the call failed.
 */
export async function parseReminder(text: string, now: Date, timeZone: string): Promise<ReminderParseResult | null> {
	const local = formatZoned(now.getTime(), timeZone);
	const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(now);
	const message = text.trim().slice(0, MESSAGE_STATE_CHARS);
	const response = await runClairic('reminders', SYSTEM_ONE_MODELS.clairic, {
		reference_date: local.date,
		state: `Now: ${local.date}T${local.time} (${weekday}, ${timeZone})\nMessage: ${message}`,
		fields: {
			is_reminder: { type: 'boolean', instructions: 'Whether the message asks to be reminded of something' },
			is_recurring: { type: 'boolean', instructions: 'Whether the reminder repeats (every day, every week, todo dia, toda segunda...)' },
			remind_at: {
				type: 'datetime',
				null_threshold: 0.5,
				instructions: 'Local date and time when the reminder should fire, resolved against Now; if only a day is given use 09:00',
			},
			delay: {
				type: 'duration',
				unit: 'minutes',
				integer: true,
				null_threshold: 0.5,
				instructions: 'Delay from Now when the message says in X minutes/hours/days (daqui a X)',
			},
			reminder_text: { type: 'text', nullable: true, instructions: 'What the user wants to be reminded of, without the scheduling words' },
		},
	});
	if (!response) return null;

	const minConfidence = SYSTEM_ONE_THRESHOLDS.reminderMinConfidence;
	const answers = response.answers;
	if (acceptBoolean(answers.is_reminder, minConfidence) === false) return { kind: 'not_reminder' };
	if (acceptBoolean(answers.is_recurring, minConfidence) === true) return { kind: 'recurring' };

	const dueAt = resolveDueAt(
		acceptTemporal(answers.remind_at, minConfidence, SYSTEM_ONE_THRESHOLDS.clairicMaxPNull),
		acceptNumber(answers.delay, minConfidence, SYSTEM_ONE_THRESHOLDS.clairicMaxPNull),
		now,
		timeZone,
	);
	if (dueAt === null) return { kind: 'unparsed' };
	if (dueAt <= now.getTime() + SYSTEM_ONE_LIMITS.reminderMinLeadMs) return { kind: 'past' };
	if (dueAt > now.getTime() + SYSTEM_ONE_LIMITS.reminderMaxHorizonDays * DAY_MS) return { kind: 'unparsed' };

	const reminderText = acceptText(answers.reminder_text)?.slice(0, REMINDER_TEXT_CHARS) ?? text.trim().slice(0, REMINDER_TEXT_CHARS);
	return { kind: 'ok', reminder: { dueAt, text: reminderText } };
}
