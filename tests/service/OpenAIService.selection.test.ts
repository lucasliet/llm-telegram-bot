import { describe, expect, test, vi } from 'vitest';
import { MODELS_USING_RESPONSES_API } from '../../src/config/models.ts';
import OpenAiService from '../../src/service/openai/OpenAIService.ts';

describe('OpenAIService selects Responses API for configured models', () => {
	const modelUsingResponses = MODELS_USING_RESPONSES_API[0];
	const userKey = 'test-user';
	const prompt = 'hello';

	const mockResponsesCreate = vi.fn(() =>
		Promise.resolve({
			toReadableStream: () =>
				new ReadableStream({
					start(controller) {
						controller.close();
					},
				}),
		}),
	);

	const mockChatCreate = vi.fn(() =>
		Promise.resolve({
			toReadableStream: () =>
				new ReadableStream({
					start(controller) {
						controller.close();
					},
				}),
		}),
	);

	const mockOpenAi = {
		responses: {
			create: mockResponsesCreate,
		},
		chat: {
			completions: {
				create: mockChatCreate,
			},
		},
	} as any;

	test('calls generateTextWithResponses (responses.create) when model is in list', async () => {
		const service = new OpenAiService(mockOpenAi, modelUsingResponses, false);

		await service.generateText(userKey, '', prompt);

		expect(mockResponsesCreate).toHaveBeenCalledTimes(1);
		expect(mockChatCreate).toHaveBeenCalledTimes(0);
	});

	test('calls standard chat completions when model is NOT in list', async () => {
		const standardModel = 'gpt-5-mini';
		const service = new OpenAiService(mockOpenAi, standardModel, false);
		const responsesCallsBefore = mockResponsesCreate.mock.calls.length;
		const chatCallsBefore = mockChatCreate.mock.calls.length;

		await service.generateText(userKey, '', prompt);

		expect(mockResponsesCreate).toHaveBeenCalledTimes(responsesCallsBefore);
		expect(mockChatCreate).toHaveBeenCalledTimes(chatCallsBefore + 1);
	});
});
