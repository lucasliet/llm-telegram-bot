const DAY_MS = 24 * 60 * 60 * 1000;

const LOCAL_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Splits an instant into the wall-clock fields it shows in a time zone.
 *
 * @param timeZone - IANA time zone.
 * @param at - Instant to read.
 * @returns Numeric wall-clock fields.
 */
function getWallClockParts(timeZone: string, at: Date): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
	const formatter = new Intl.DateTimeFormat('en-US', {
		timeZone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
	});
	const values: Record<string, number> = {};
	for (const part of formatter.formatToParts(at)) {
		if (part.type !== 'literal') values[part.type] = Number(part.value);
	}
	return { year: values.year, month: values.month, day: values.day, hour: values.hour % 24, minute: values.minute, second: values.second };
}

/**
 * Offset of a time zone from UTC at a given instant.
 *
 * @param timeZone - IANA time zone.
 * @param at - UTC instant.
 * @returns Offset in milliseconds (positive east of UTC).
 */
export function getTimeZoneOffsetMs(timeZone: string, at: Date): number {
	const parts = getWallClockParts(timeZone, at);
	const wallAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
	const instantSeconds = Math.floor(at.getTime() / 1000) * 1000;
	return wallAsUtc - instantSeconds;
}

/**
 * Converts a local wall time in a time zone to epoch milliseconds, using two offset passes to settle DST edges.
 * A wall time that does not exist (spring-forward gap) resolves to the later of the two candidate instants.
 *
 * @param local - `YYYY-MM-DDTHH:MM` or `YYYY-MM-DDTHH:MM:SS`.
 * @param timeZone - IANA time zone.
 * @returns Epoch milliseconds (UTC).
 * @throws Error when the input is malformed or not a real calendar date.
 */
export function zonedLocalToUtc(local: string, timeZone: string): number {
	const match = LOCAL_PATTERN.exec(local.trim());
	if (!match) throw new Error(`Invalid local date time: ${local}`);
	const [year, month, day, hour, minute, second] = match.slice(1).map((value) => Number(value ?? 0));
	const naive = Date.UTC(year, month - 1, day, hour, minute, second);
	const check = new Date(naive);
	if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59 || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
		throw new Error(`Invalid local date time: ${local}`);
	}
	const firstOffset = getTimeZoneOffsetMs(timeZone, new Date(naive));
	const firstGuess = naive - firstOffset;
	const secondOffset = getTimeZoneOffsetMs(timeZone, new Date(firstGuess));
	const resolved = naive - secondOffset;
	if (getTimeZoneOffsetMs(timeZone, new Date(resolved)) === secondOffset) return resolved;
	const before = naive - getTimeZoneOffsetMs(timeZone, new Date(naive - DAY_MS));
	const after = naive - getTimeZoneOffsetMs(timeZone, new Date(naive + DAY_MS));
	return Math.max(before, after);
}

/**
 * Breaks an instant into local date, time and weekday.
 *
 * @param epochMs - Epoch milliseconds (UTC).
 * @param timeZone - IANA time zone.
 * @returns `YYYY-MM-DD`, `HH:MM` and the long pt-BR weekday name.
 */
export function formatZoned(epochMs: number, timeZone: string): { date: string; time: string; weekday: string } {
	const at = new Date(epochMs);
	const parts = getWallClockParts(timeZone, at);
	const pad = (value: number): string => String(value).padStart(2, '0');
	const weekday = new Intl.DateTimeFormat('pt-BR', { timeZone, weekday: 'long' }).format(at);
	return { date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`, time: `${pad(parts.hour)}:${pad(parts.minute)}`, weekday };
}

/**
 * Short human label such as `sex, 05/12 às 15:00`.
 *
 * @param epochMs - Epoch milliseconds (UTC).
 * @param timeZone - IANA time zone.
 * @returns The label in pt-BR.
 */
export function formatReminderWhen(epochMs: number, timeZone: string): string {
	const at = new Date(epochMs);
	const { date, time } = formatZoned(epochMs, timeZone);
	const shortWeekday = new Intl.DateTimeFormat('pt-BR', { timeZone, weekday: 'short' }).format(at).replace('.', '');
	const [, month, day] = date.split('-');
	return `${shortWeekday}, ${day}/${month} às ${time}`;
}
