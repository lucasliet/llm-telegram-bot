import process from 'node:process';
import { createBot } from '@/app.ts';
import TelegramService from '@/service/TelegramService.ts';

/**
 * Local entrypoint (Node.js): runs the bot in long-polling mode, which removes the webhook,
 * and restores the production webhook on exit. Production runs on Cloudflare Workers through `worker.ts`.
 * There is no Workers AI binding here, so the Cloudflare models only answer under `npm run dev:worker`.
 */
async function startLocalBot(): Promise<void> {
	const bot = await createBot();

	const stop = () => void bot.stop();
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);

	try {
		await bot.start({ onStart: (botInfo) => console.log(`[BOT] @${botInfo.username} running in long-polling mode`) });
	} finally {
		await TelegramService.setWebhook();
	}
}

await startLocalBot();
