import { expect, test } from 'vitest';
import { mockEnv } from './test_helpers.ts';

test('Key components load correctly', async () => {
	mockEnv({
		'BOT_TOKEN': 'test_token',
		'ADMIN_USER_IDS': '12345|67890',
		'PORT': '3333',
	});

	try {
		console.log('Testing key component loading...');

		const telegramService = await import('../src/service/TelegramService.ts');
		expect(typeof telegramService.default, 'TelegramService should be loadable').toBe('object');

		const chatRepository = await import('../src/repository/ChatRepository.ts');
		expect(typeof chatRepository.clearChatHistory, 'ChatRepository should be loadable').toBe('function');

		const models = await import('../src/config/models.ts');
		expect(Array.isArray(models.modelCommands), 'models config should be loadable').toBe(true);

		console.log('All key components load correctly');
	} catch (err) {
		console.error('Error loading key components:', err);
		throw err;
	}
});
