import { expect, test, vi } from 'vitest';
import { buildOpencodeHeaders, newOpencodeOperationId, OPENCODE_SESSION_HEADER, OPENCODE_USER_AGENT } from '../../src/service/openai/OpencodeService.ts';
import { opencodeModels } from '../../src/config/models.ts';

test('buildOpencodeHeaders identifies client and operation', () => {
	const headers = buildOpencodeHeaders('op-123');
	expect(headers['User-Agent']).toEqual(OPENCODE_USER_AGENT);
	expect(headers[OPENCODE_SESSION_HEADER]).toBe('op-123');
});

test('newOpencodeOperationId generates unique ids', () => {
	const first = newOpencodeOperationId();
	const second = newOpencodeOperationId();
	expect(first).toMatch(/^[0-9a-f-]{36}$/i);
	expect(first).not.toBe(second);
});

test('OpencodeService defaults to the Go mimo model', async () => {
	const { default: OpencodeService } = await import('../../src/service/openai/OpencodeService.ts');
	const service = new OpencodeService() as any;
	expect(service.model).toEqual(opencodeModels.mimo);
});

test('OpencodeService sends User-Agent and x-opencode-session', async () => {
	const { default: OpencodeService } = await import('../../src/service/openai/OpencodeService.ts');
	const service = new OpencodeService('mimo-v2.6-flash', 'fixed-operation-id') as any;
	const defaultHeaders = service.openai._options.defaultHeaders;
	expect(defaultHeaders['User-Agent']).toEqual(OPENCODE_USER_AGENT);
	expect(defaultHeaders[OPENCODE_SESSION_HEADER]).toBe('fixed-operation-id');
	expect(service.getOperationId()).toBe('fixed-operation-id');
});

test('OpencodeService.setOperationId reapplies headers', async () => {
	const { default: OpencodeService } = await import('../../src/service/openai/OpencodeService.ts');
	const service = new OpencodeService('mimo-v2.6-flash', 'op-1') as any;
	service.setOperationId('op-2');
	const defaultHeaders = service.openai._options.defaultHeaders;
	expect(defaultHeaders[OPENCODE_SESSION_HEADER]).toBe('op-2');
	expect(service.getOperationId()).toBe('op-2');
});

test('OpencodeService.generateText reuses the stable in-memory session', async () => {
	const OpenAiService = (await import('../../src/service/openai/OpenAIService.ts')).default;
	const original = OpenAiService.prototype.generateText;
	(OpenAiService.prototype as any).generateText = function () {
		return Promise.resolve({ reader: new ReadableStream().getReader(), onComplete: () => Promise.resolve(), responseMap: (s: string) => s });
	};
	try {
		const { default: OpencodeService } = await import('../../src/service/openai/OpencodeService.ts');
		const service = new OpencodeService('mimo-v2.6-flash', 'op-before') as any;
		await service.generateText('user:1', '', 'hi');
		const after = service.getOperationId();
		const second = new OpencodeService('mimo-v2.6-flash') as any;
		expect(after).toEqual(second.getOperationId());
		const defaultHeaders = service.openai._options.defaultHeaders;
		expect(defaultHeaders['User-Agent']).toEqual(OPENCODE_USER_AGENT);
		expect(defaultHeaders[OPENCODE_SESSION_HEADER]).toEqual(after);
	} finally {
		OpenAiService.prototype.generateText = original;
	}
});

test('OpencodeService does not generate random values when the module is imported', async () => {
	const randomUUID = vi.spyOn(crypto, 'randomUUID');
	vi.resetModules();

	try {
		const freshModule = await import('../../src/service/openai/OpencodeService.ts');

		expect(randomUUID).toHaveBeenCalledTimes(0);
		const service = new freshModule.default();
		expect(randomUUID).toHaveBeenCalledTimes(1);
		expect(new freshModule.default().getOperationId()).toBe(service.getOperationId());
	} finally {
		randomUUID.mockRestore();
	}
});
