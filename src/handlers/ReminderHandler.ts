import { type Context, InlineKeyboard } from 'grammy';
import { isSystemOneFeatureEnabled, SYSTEM_ONE_LIMITS } from '@/config/systemOne.ts';
import { cancelReminder, createReminder, hasReminderScheduler, listReminders } from '@/service/ReminderService.ts';
import { hasSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';
import { formatReminderWhen } from '@/util/TimeZoneUtils.ts';

/**
 * Prefix of the callback data of the inline cancel buttons.
 */
export const REMINDER_CANCEL_CALLBACK_PREFIX = 'reminder:cancel:';

/**
 * Explicit reminder prefix (`lembrete:` or `lembrar:`).
 */
export const REMINDER_PREFIX_PATTERN = /^(lembrete|lembrar):\s*/i;

const UNAVAILABLE_TEXT = 'Lembretes só funcionam no Cloudflare Workers.';
const UNPARSED_TEXT = 'Não entendi quando devo te lembrar. Exemplo: “me lembra amanhã às 15h de ligar pro dentista”.';
const NOT_REMINDER_TEXT = 'Isso não parece um pedido de lembrete. Exemplo: “me lembra amanhã às 15h de ligar pro dentista”.';
const STORAGE_ERROR_TEXT = 'Não consegui salvar o lembrete agora. Tente novamente.';
const BUTTON_TEXT_CHARS = 30;

/**
 * Cuts text to a short label.
 *
 * @param text - Original text.
 * @param max - Maximum length.
 * @returns The text, with an ellipsis when cut.
 */
function shorten(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Creates a reminder from a message and replies with the outcome.
 *
 * @param ctx - Grammy context.
 * @param text - Message text, with or without the explicit prefix.
 * @param options - `explicit` is true for the `lembrete:` prefix, which always replies.
 * @returns True when a reply was sent; false (default path only) so the caller falls back to chat.
 * It also returns false without replying when `ctx.from` is missing, in both the default and the explicit paths.
 */
export async function handleReminderRequest(ctx: Context, text: string, options: { explicit?: boolean } = {}): Promise<boolean> {
	const explicit = options.explicit === true;
	const userId = ctx.from?.id;
	if (!userId) return false;
	const body = text.replace(REMINDER_PREFIX_PATTERN, '').trim();
	if (explicit && !body) {
		await ctx.reply(UNPARSED_TEXT);
		return true;
	}

	const result = await createReminder({ userId, chatId: ctx.chat?.id ?? userId, text: body, now: new Date() });
	switch (result.kind) {
		case 'created':
			await ctx.reply(`⏰ Lembrete criado para ${formatReminderWhen(result.reminder.dueAt, result.reminder.timeZone)}: ${result.reminder.text}`, {
				reply_markup: new InlineKeyboard().text('Cancelar', `${REMINDER_CANCEL_CALLBACK_PREFIX}${result.reminder.id}`),
			});
			return true;
		case 'recurring':
			await ctx.reply('Lembretes recorrentes ainda não são suportados.');
			return true;
		case 'past':
			await ctx.reply('Esse horário já passou. Me diga uma data futura.');
			return true;
		case 'unparsed':
			await ctx.reply(UNPARSED_TEXT);
			return true;
		case 'limit':
			await ctx.reply(
				result.scope === 'user'
					? `Você já tem ${SYSTEM_ONE_LIMITS.remindersPerUser} lembretes pendentes (limite por usuário). Cancele algum com /lembretes.`
					: 'O limite global de lembretes do bot foi atingido. Tente novamente mais tarde.',
			);
			return true;
		case 'error':
			await ctx.reply(STORAGE_ERROR_TEXT);
			return true;
		case 'unavailable':
			if (!explicit) return false;
			await ctx.reply(UNAVAILABLE_TEXT);
			return true;
		default:
			if (!explicit) return false;
			await ctx.reply(NOT_REMINDER_TEXT);
			return true;
	}
}

/**
 * Lists the user's pending reminders created for the current chat, with one cancel button each.
 *
 * @param ctx - Grammy context.
 */
export async function handleListReminders(ctx: Context): Promise<void> {
	const userId = ctx.from?.id;
	if (!userId) return;
	if (!hasReminderScheduler() || !hasSystemOneBinding() || !isSystemOneFeatureEnabled('reminders')) {
		await ctx.reply(UNAVAILABLE_TEXT);
		return;
	}
	const reminders = await listReminders(userId, ctx.chat?.id ?? userId);
	if (reminders.length === 0) {
		await ctx.reply('Você não tem lembretes pendentes.');
		return;
	}
	const keyboard = new InlineKeyboard();
	const lines = reminders.map((reminder, index) => {
		if (index > 0) keyboard.row();
		keyboard.text(`Cancelar ${index + 1}: ${shorten(reminder.text, BUTTON_TEXT_CHARS)}`, `${REMINDER_CANCEL_CALLBACK_PREFIX}${reminder.id}`);
		return `${index + 1}. ${formatReminderWhen(reminder.dueAt, reminder.timeZone)}: ${reminder.text} (${reminder.id})`;
	});
	await ctx.reply(`⏰ Seus lembretes:\n${lines.join('\n')}`, { reply_markup: keyboard });
}

/**
 * Handles `/cancelarlembrete <id>`.
 *
 * @param ctx - Grammy context.
 */
export async function handleCancelReminderCommand(ctx: Context): Promise<void> {
	const userId = ctx.from?.id;
	if (!userId) return;
	const id = (ctx.message?.text ?? '').trim().split(/\s+/)[1];
	if (!id) {
		await ctx.reply('Use /cancelarlembrete <id>. Veja os ids em /lembretes.');
		return;
	}
	await ctx.reply((await cancelReminder(userId, id)) ? 'Lembrete cancelado.' : 'Lembrete não encontrado.');
}

/**
 * Handles the callback `reminder:cancel:<id>` of the inline buttons, answering the callback query exactly once on every path.
 *
 * @param ctx - Grammy context.
 */
export async function handleCancelReminderCallback(ctx: Context): Promise<void> {
	const userId = ctx.from?.id;
	const data = ctx.callbackQuery?.data ?? '';
	if (!userId || !data.startsWith(REMINDER_CANCEL_CALLBACK_PREFIX)) {
		await ctx.answerCallbackQuery();
		return;
	}
	const cancelled = await cancelReminder(userId, data.slice(REMINDER_CANCEL_CALLBACK_PREFIX.length));
	await ctx.answerCallbackQuery({ text: cancelled ? 'Lembrete cancelado.' : 'Lembrete não encontrado.' });
	if (cancelled) {
		try {
			await ctx.editMessageReplyMarkup({ reply_markup: new InlineKeyboard() });
		} catch {
			return;
		}
	}
}
