import { describe, expect, test } from 'vitest';
import { formatReminderWhen, formatZoned, getTimeZoneOffsetMs, zonedLocalToUtc } from '@/util/TimeZoneUtils.ts';

const HOUR = 3_600_000;

describe('TimeZoneUtils', () => {
	test('offset of Sao Paulo is -3h and UTC is 0', () => {
		const at = new Date('2026-12-04T17:20:00Z');
		expect(getTimeZoneOffsetMs('America/Sao_Paulo', at)).toBe(-3 * HOUR);
		expect(getTimeZoneOffsetMs('UTC', at)).toBe(0);
	});

	test('offset ignores milliseconds of the instant', () => {
		expect(getTimeZoneOffsetMs('America/Sao_Paulo', new Date('2026-12-04T17:20:00.750Z'))).toBe(-3 * HOUR);
	});

	test('offset of New York changes across DST', () => {
		expect(getTimeZoneOffsetMs('America/New_York', new Date('2026-03-08T06:00:00Z'))).toBe(-5 * HOUR);
		expect(getTimeZoneOffsetMs('America/New_York', new Date('2026-03-08T08:00:00Z'))).toBe(-4 * HOUR);
		expect(getTimeZoneOffsetMs('America/New_York', new Date('2026-11-01T05:30:00Z'))).toBe(-4 * HOUR);
		expect(getTimeZoneOffsetMs('America/New_York', new Date('2026-11-01T07:00:00Z'))).toBe(-5 * HOUR);
	});

	test('zonedLocalToUtc converts Sao Paulo and UTC wall times', () => {
		expect(zonedLocalToUtc('2026-12-05T15:00:00', 'America/Sao_Paulo')).toBe(Date.parse('2026-12-05T18:00:00Z'));
		expect(zonedLocalToUtc('2026-12-05T15:00', 'America/Sao_Paulo')).toBe(Date.parse('2026-12-05T18:00:00Z'));
		expect(zonedLocalToUtc('2026-12-05T15:00:30', 'UTC')).toBe(Date.parse('2026-12-05T15:00:30Z'));
	});

	test('zonedLocalToUtc handles New York DST edges', () => {
		expect(zonedLocalToUtc('2026-03-08T12:00', 'America/New_York')).toBe(Date.parse('2026-03-08T16:00:00Z'));
		expect(zonedLocalToUtc('2026-03-07T12:00', 'America/New_York')).toBe(Date.parse('2026-03-07T17:00:00Z'));
		expect(zonedLocalToUtc('2026-11-01T12:00', 'America/New_York')).toBe(Date.parse('2026-11-01T17:00:00Z'));
		expect(zonedLocalToUtc('2026-03-08T03:30', 'America/New_York')).toBe(Date.parse('2026-03-08T07:30:00Z'));
		expect(zonedLocalToUtc('2026-03-08T02:30', 'America/New_York')).toBe(Date.parse('2026-03-08T07:30:00Z'));
		expect(zonedLocalToUtc('2026-03-08T02:00', 'America/New_York')).toBe(Date.parse('2026-03-08T07:00:00Z'));
	});

	test('zonedLocalToUtc throws on malformed or impossible input', () => {
		expect(() => zonedLocalToUtc('amanhã', 'UTC')).toThrow();
		expect(() => zonedLocalToUtc('2026-12-05', 'UTC')).toThrow();
		expect(() => zonedLocalToUtc('2026-02-30T10:00', 'UTC')).toThrow();
		expect(() => zonedLocalToUtc('2026-13-01T10:00', 'UTC')).toThrow();
		expect(() => zonedLocalToUtc('2026-12-05T24:00', 'UTC')).toThrow();
		expect(() => zonedLocalToUtc('2026-12-05T10:60', 'UTC')).toThrow();
	});

	test('formatZoned returns local date, time and pt-BR weekday', () => {
		expect(formatZoned(Date.parse('2026-12-04T17:20:00Z'), 'America/Sao_Paulo')).toEqual({ date: '2026-12-04', time: '14:20', weekday: 'sexta-feira' });
		expect(formatZoned(Date.parse('2026-12-05T02:05:00Z'), 'America/Sao_Paulo')).toEqual({ date: '2026-12-04', time: '23:05', weekday: 'sexta-feira' });
		expect(formatZoned(Date.parse('2026-12-05T00:00:00Z'), 'UTC')).toEqual({ date: '2026-12-05', time: '00:00', weekday: 'sábado' });
	});

	test('formatReminderWhen builds the short label', () => {
		expect(formatReminderWhen(Date.parse('2026-12-05T18:00:00Z'), 'America/Sao_Paulo')).toBe('sáb, 05/12 às 15:00');
		expect(formatReminderWhen(Date.parse('2026-12-04T18:00:00Z'), 'America/Sao_Paulo')).toBe('sex, 04/12 às 15:00');
	});
});
