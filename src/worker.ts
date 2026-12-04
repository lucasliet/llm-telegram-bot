import type { Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { createBot, createWebhookApp, type MyContext } from '@/app.ts';
import { setWorkersAi } from '@/config/WorkersAi.ts';
import { CloudflareKeyValueStore, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import { createTelegramReminderSender, dispatchDueReminders } from '@/service/ReminderService.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';

let bot: Promise<Bot<MyContext>> | null = null;

/**
 * Create the bot once per isolate. A failed initialization (e.g. Telegram unreachable)
 * is not cached, so the next batch retries it.
 * @returns The initialized bot
 */
export function loadBot(): Promise<Bot<MyContext>> {
	bot ??= createBot().catch((error) => {
		bot = null;
		throw error;
	});
	return bot;
}

/**
 * Handle one queued update and acknowledge it even on failure: a retry could send a duplicated (partial) reply,
 * and handlers already report model errors to the user.
 * @param initializedBot - Bot that processes the update
 * @param message - Queue message carrying the Telegram update
 */
async function processQueuedUpdate(initializedBot: Bot<MyContext>, message: Message<Update>): Promise<void> {
	try {
		await initializedBot.handleUpdate(message.body);
	} catch (error) {
		console.error(`[QUEUE] Failed to handle update ${message.body.update_id} (attempt ${message.attempts}):`, error);
	}
	message.ack();
}

/**
 * Cloudflare Workers entrypoint with three handlers: the webhook enqueues updates, the queue consumer runs the bot
 * (queue consumers can run for minutes while work left after an HTTP response is cancelled) and the cron trigger delivers due reminders.
 */
export default {
	fetch(request, env, ctx) {
		const app = createWebhookApp(async (update) => {
			await env.UPDATES_QUEUE.send(update);
		});
		return app.fetch(request, env, ctx);
	},

	async queue(batch, env) {
		setKeyValueStore(new CloudflareKeyValueStore(env.KV));
		setWorkersAi({
			run: (model, inputs) => env.AI.run(model as keyof AiModels, inputs),
			toMarkdown: (files) => env.AI.toMarkdown(files),
		});
		setSystemOneBinding({ run: (model, inputs) => env.AI.run(model as keyof AiModels, inputs) });
		const initializedBot = await loadBot();
		for (const message of batch.messages) {
			await processQueuedUpdate(initializedBot, message);
		}
	},

	async scheduled(controller, env, _ctx) {
		try {
			setKeyValueStore(new CloudflareKeyValueStore(env.KV));
			const report = await dispatchDueReminders(controller.scheduledTime, createTelegramReminderSender(process.env.BOT_TOKEN as string));
			console.log('[CRON] reminders', report);
		} catch (error) {
			console.error('[CRON] Failed to dispatch reminders:', error);
		}
	},
} satisfies ExportedHandler<Env, Update>;
