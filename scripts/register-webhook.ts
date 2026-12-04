import TelegramService from '../src/service/TelegramService.ts';

// Points the Telegram webhook to SERVER_URL. Run it after the first deploy or whenever the URL changes: `npm run webhook`.
const response = await TelegramService.setWebhook();
console.log(`[WEBHOOK] ${response.status} ${await response.text()}`);
