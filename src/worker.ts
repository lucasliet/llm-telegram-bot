import type { Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { createBot, createWebhookApp, type MyContext } from '@/app.ts';
import { setWorkersAi } from '@/config/WorkersAi.ts';
import { CloudflareKeyValueStore, setKeyValueStore } from '@/repository/KeyValueStore.ts';
import { type ReminderSchedulerNamespace, setReminderScheduler } from '@/service/ReminderService.ts';
import { setSystemOneBinding } from '@/service/systemone/SystemOneClient.ts';

export { ReminderScheduler } from '@/durable/ReminderScheduler.ts';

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
 * Cloudflare Workers entrypoint with two handlers: the webhook enqueues updates and the queue consumer runs the bot
 * (queue consumers can run for minutes while work left after an HTTP response is cancelled). Reminders live in the `ReminderScheduler` Durable Object, which delivers them from its own alarm.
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
		setReminderScheduler(env.REMINDER_SCHEDULER as unknown as ReminderSchedulerNamespace | undefined);
		const initializedBot = await loadBot();
		for (const message of batch.messages) {
			await processQueuedUpdate(initializedBot, message);
		}
	},
} satisfies ExportedHandler<Env, Update>;
