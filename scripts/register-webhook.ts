import process from 'node:process';
import TelegramService from '../src/service/TelegramService.ts';

/**
 * Points the Telegram webhook to SERVER_URL. Run it after the first deploy or whenever the URL changes: `npm run webhook`.
 */
if (!process.env.BOT_TOKEN) {
	console.error('[WEBHOOK] BOT_TOKEN não definido (configure no .env)');
	process.exit(1);
}

const response = await TelegramService.setWebhook();
console.log(`[WEBHOOK] ${response.status} ${await response.text()}`);
if (!response.ok) process.exit(1);
