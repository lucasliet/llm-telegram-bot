import process from 'node:process';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const bot = { start: vi.fn(), stop: vi.fn() };
const setWebhook = vi.fn();

vi.mock('@/app.ts', () => ({ createBot: vi.fn(() => Promise.resolve(bot)) }));
vi.mock('@/service/TelegramService.ts', () => ({ default: { setWebhook: (...args: unknown[]) => setWebhook(...args) } }));

describe('main.ts local entrypoint', () => {
	let handlers: Record<string, () => void>;
	let log: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.resetModules();
		bot.start.mockReset();
		bot.stop.mockReset();
		setWebhook.mockReset();
		handlers = {};
		vi.spyOn(process, 'once').mockImplementation(((event: string, handler: () => void) => {
			handlers[event] = handler;
			return process;
		}) as never);
		log = vi.spyOn(console, 'log').mockImplementation(() => {});
	});

	afterEach(() => vi.restoreAllMocks());

	test('starts long polling, logs the username and restores the webhook on exit', async () => {
		bot.start.mockImplementation(async ({ onStart }: { onStart: (info: { username: string }) => void }) => onStart({ username: 'my_bot' }));

		await import('@/main.ts');

		expect(bot.start).toHaveBeenCalledOnce();
		expect(log).toHaveBeenCalledWith('[BOT] @my_bot running in long-polling mode');
		expect(setWebhook).toHaveBeenCalledOnce();
	});

	test('SIGINT and SIGTERM stop the bot', async () => {
		bot.start.mockResolvedValue(undefined);

		await import('@/main.ts');

		expect(Object.keys(handlers).sort()).toEqual(['SIGINT', 'SIGTERM']);
		handlers.SIGINT();
		handlers.SIGTERM();
		expect(bot.stop).toHaveBeenCalledTimes(2);
	});

	test('restores the webhook even when polling fails, and propagates the error', async () => {
		bot.start.mockRejectedValue(new Error('polling failed'));

		await expect(import('@/main.ts')).rejects.toThrow('polling failed');

		expect(setWebhook).toHaveBeenCalledOnce();
	});
});
