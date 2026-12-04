import { describe, expect, test } from 'vitest';
import { deriveWebhookSecret, isValidWebhookSecret } from '@/util/WebhookSecret.ts';

describe('WebhookSecret', () => {
	test('deriva um segredo determinístico só com caracteres aceitos pelo Telegram', async () => {
		// Given
		const botToken = '123:abc-DEF';

		// When
		const secret = await deriveWebhookSecret(botToken);

		// Then
		expect(secret).toBe('6e8545153a5a1870c551491068c28b681b65970e39ca26ed6c9bcb819e3338f4');
		expect(secret).toMatch(/^[A-Za-z0-9_-]{1,256}$/);
	});

	test('aceita apenas o segredo idêntico', async () => {
		// Given
		const expected = await deriveWebhookSecret('123:abc-DEF');
		const otherBotSecret = await deriveWebhookSecret('999:other-bot');

		// When / Then
		expect(isValidWebhookSecret(expected, expected)).toBe(true);
		expect(isValidWebhookSecret(otherBotSecret, expected)).toBe(false);
		expect(isValidWebhookSecret(expected.slice(1), expected)).toBe(false);
		expect(isValidWebhookSecret(null, expected)).toBe(false);
		expect(isValidWebhookSecret('', expected)).toBe(false);
	});
});
