import { expect, test, vi } from 'vitest';
import { mockEnv } from '../test_helpers.ts';

test('TelegramService.getUsage replies formatted for admin', async () => {
	mockEnv({
		BOT_TOKEN: 't',
		ADMIN_USER_IDS: '12345|678',
		COPILOT_GITHUB_TOKEN: 'ct',
	});
	const originalFetch = globalThis.fetch;
	try {
		globalThis.fetch = vi.fn(() =>
			Promise.resolve(
				new Response(
					JSON.stringify({
						copilot_plan: 'pro',
						access_type_sku: 'sku_value',
						chat_enabled: true,
						assigned_date: new Date().toISOString(),
						quota_reset_date: new Date().toISOString(),
						quota_snapshots: {
							chat: {
								entitlement: 100,
								remaining: 50,
								overage_permitted: false,
								overage_count: 0,
							},
							completions: {
								entitlement: 100,
								remaining: 100,
								overage_permitted: false,
								overage_count: 0,
							},
							premium_interactions: {
								percent_remaining: 80,
								overage_permitted: true,
								overage_count: 1,
							},
						},
					}),
					{ status: 200 },
				),
			),
		) as any;
		const mod = await import('../../src/service/TelegramService.ts');
		const ctx: any = {
			reply: vi.fn(() => Promise.resolve()),
			extractContextKeys: vi.fn(() => Promise.resolve({ userId: 12345 })),
		};
		await (mod.default as any).getUsage(ctx);
		expect(ctx.reply).toHaveBeenCalledTimes(1);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
