import { afterEach, describe, expect, test, vi } from 'vitest';
import { parseReminder } from '@/service/systemone/ReminderParser.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';

const NOW = new Date('2026-12-04T17:20:00Z');
const TZ = 'America/Sao_Paulo';

type Answers = Record<string, unknown>;

const bool = (value: boolean, confidence = 0.95) => ({ type: 'boolean', value, confidence });
const datetime = (value: string | null, confidence = 0.95, p_null = 0.01) => ({ type: 'datetime', value, confidence, p_null });
const duration = (value: number | null, confidence = 0.95, p_null = 0.01) => ({ type: 'duration', value, confidence, p_null, unit: 'minutes' });
const text = (value: string | null, confidence = 0.95, p_null = 0.01) => ({ type: 'text', value, confidence, p_null });

/** Registers a fake binding returning the given answers on top of neutral defaults. */
function fake(overrides: Answers) {
	const answers = {
		is_reminder: bool(true),
		is_recurring: bool(false),
		remind_at: datetime(null, 0.1, 0.99),
		delay: duration(null, 0.1, 0.99),
		reminder_text: text('ligar pro dentista'),
		...overrides,
	};
	const run = vi.fn(async () => ({ model: 'clairic', answers, truncated: false, usage: { input_tokens: 10, output_tokens: 5 } }));
	setSystemOneBinding({ run });
	return run;
}

describe('parseReminder', () => {
	afterEach(() => {
		setSystemOneBinding(null);
	});

	test('sends the clairic selector, reference_date, local Now line and exact fields', async () => {
		const run = fake({ remind_at: datetime('2026-12-05T15:00:00') });
		await parseReminder('  me lembra amanhã às 15h de ligar pro dentista  ', NOW, TZ);
		expect(run).toHaveBeenCalledTimes(1);
		const [model, body] = run.mock.calls[0] as unknown as [string, Record<string, any>];
		expect(model).toBe('@cf/cloudflare/clairic');
		expect(body.model).toBe('clairic');
		expect(body.reference_date).toBe('2026-12-04');
		expect(body.state).toBe('Now: 2026-12-04T14:20 (Friday, America/Sao_Paulo)\nMessage: me lembra amanhã às 15h de ligar pro dentista');
		expect(Object.keys(body.fields)).toEqual(['is_reminder', 'is_recurring', 'remind_at', 'delay', 'reminder_text']);
		expect(body.fields.remind_at).toMatchObject({ type: 'datetime', null_threshold: 0.5 });
		expect(body.fields.delay).toMatchObject({ type: 'duration', unit: 'minutes', integer: true, null_threshold: 0.5 });
		expect(body.fields.reminder_text).toMatchObject({ type: 'text', nullable: true });
	});

	test('trims the message in the state to 1000 chars', async () => {
		const run = fake({ remind_at: datetime('2026-12-05T15:00:00') });
		await parseReminder('x'.repeat(1500), NOW, TZ);
		const body = (run.mock.calls[0] as unknown as [string, Record<string, any>])[1];
		expect(body.state.split('Message: ')[1]).toHaveLength(1000);
	});

	test('ok with remind_at converts the local time to UTC and uses the extracted text', async () => {
		fake({ remind_at: datetime('2026-12-05T15:00:00') });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'ok', reminder: { dueAt: Date.parse('2026-12-05T18:00:00Z'), text: 'ligar pro dentista' } });
	});

	test('remind_at wins over delay', async () => {
		fake({ remind_at: datetime('2026-12-05T15:00:00'), delay: duration(10) });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok', reminder: { dueAt: Date.parse('2026-12-05T18:00:00Z') } });
	});

	test('delay is used when remind_at is null', async () => {
		fake({ delay: duration(90) });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok', reminder: { dueAt: NOW.getTime() + 90 * 60_000 } });
	});

	test('delay is used when remind_at has low confidence or high p_null', async () => {
		fake({ remind_at: datetime('2026-12-05T15:00:00', 0.69), delay: duration(60) });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok', reminder: { dueAt: NOW.getTime() + 3_600_000 } });
		fake({ remind_at: datetime('2026-12-05T15:00:00', 0.95, 0.5), delay: duration(60) });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok', reminder: { dueAt: NOW.getTime() + 3_600_000 } });
	});

	test('delay is used when remind_at is malformed', async () => {
		fake({ remind_at: datetime('amanhã'), delay: duration(60) });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok', reminder: { dueAt: NOW.getTime() + 3_600_000 } });
	});

	test('malformed remind_at without delay is unparsed', async () => {
		fake({ remind_at: datetime('amanhã') });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'unparsed' });
	});

	test('non-positive delay is unparsed', async () => {
		fake({ delay: duration(0) });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'unparsed' });
		fake({ delay: duration(-5) });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'unparsed' });
	});

	test('neither remind_at nor delay is unparsed', async () => {
		fake({});
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'unparsed' });
	});

	test('is_reminder false with confidence >= 0.7 is not_reminder; below it the parse continues', async () => {
		fake({ is_reminder: bool(false, 0.7), remind_at: datetime('2026-12-05T15:00:00') });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'not_reminder' });
		fake({ is_reminder: bool(false, 0.69), remind_at: datetime('2026-12-05T15:00:00') });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok' });
	});

	test('is_recurring true with confidence >= 0.7 is recurring; below it the parse continues', async () => {
		fake({ is_recurring: bool(true, 0.7), remind_at: datetime('2026-12-05T15:00:00') });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'recurring' });
		fake({ is_recurring: bool(true, 0.69), remind_at: datetime('2026-12-05T15:00:00') });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok' });
	});

	test('not_reminder takes precedence over recurring', async () => {
		fake({ is_reminder: bool(false), is_recurring: bool(true) });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'not_reminder' });
	});

	test('past when due within 30 seconds or earlier, ok just after', async () => {
		fake({ remind_at: datetime('2026-12-04T14:20:30') });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'past' });
		fake({ remind_at: datetime('2026-12-04T10:00:00') });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'past' });
		fake({ remind_at: datetime('2026-12-04T14:20:31') });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok' });
	});

	test('horizon: exactly 366 days is ok, beyond is unparsed', async () => {
		fake({ delay: duration(366 * 24 * 60) });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok' });
		fake({ delay: duration(366 * 24 * 60 + 1) });
		expect(await parseReminder('msg', NOW, TZ)).toEqual({ kind: 'unparsed' });
	});

	test('falls back to the trimmed message (500 chars) when reminder_text is rejected', async () => {
		fake({ delay: duration(60), reminder_text: text('lixo', 0.3) });
		expect(await parseReminder(`  ${'a'.repeat(700)}  `, NOW, TZ)).toMatchObject({ kind: 'ok', reminder: { text: 'a'.repeat(500) } });
		fake({ delay: duration(60), reminder_text: text(null, 0.9, 0.9) });
		expect(await parseReminder(' tomar remédio ', NOW, TZ)).toMatchObject({ kind: 'ok', reminder: { text: 'tomar remédio' } });
	});

	test('caps an extracted reminder_text at 500 chars', async () => {
		fake({ delay: duration(60), reminder_text: text('b'.repeat(800)) });
		expect(await parseReminder('msg', NOW, TZ)).toMatchObject({ kind: 'ok', reminder: { text: 'b'.repeat(500) } });
	});

	test('null when there is no binding or the binding throws', async () => {
		setSystemOneBinding(null);
		expect(await parseReminder('msg', NOW, TZ)).toBeNull();
		setSystemOneBinding({ run: vi.fn().mockRejectedValue(new Error('boom')) });
		expect(await parseReminder('msg', NOW, TZ)).toBeNull();
	});
});
