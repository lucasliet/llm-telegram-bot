import process from 'node:process';
import { expect, type Mock, vi } from 'vitest';

type Spy = Mock<(...args: any[]) => any>;

export function assertSpyCalls(spy: Spy, expectedCalls: number): void {
	expect(spy).toHaveBeenCalledTimes(expectedCalls);
}

export interface MockContext {
	reply: Spy;
	extractContextKeys: Spy;
	startTypingIndicator?: Spy;
	from?: {
		id: number;
	};
	message?: {
		text?: string;
		message_id?: number;
		from?: {
			id: number;
		};
	};
	msg?: {
		message_id?: number;
		from?: {
			id: number;
		};
	};
	callbackQuery?: {
		data?: string;
	};
}

export function createMockContext(options: {
	userId?: number;
	userKey?: string;
	message?: string;
	messageId?: number;
	callbackData?: string;
} = {}): MockContext {
	const userId = options.userId ?? 12345;
	const userKey = options.userKey ?? `user:${userId}`;
	const message = options.message ?? 'Test message';
	const messageId = options.messageId ?? 1;

	const mockContext = {
		reply: vi.fn(),
		extractContextKeys: vi.fn(() =>
			Promise.resolve({
				userId,
				userKey,
				contextMessage: message,
			})
		),
		from: {
			id: userId,
		},
		message: {
			text: message,
			message_id: messageId,
			from: {
				id: userId,
			},
		},
		msg: {
			message_id: messageId,
			from: {
				id: userId,
			},
		},
	} as MockContext;

	if (options.callbackData) {
		mockContext.callbackQuery = {
			data: options.callbackData,
		};
	}

	return mockContext;
}

export class MockKvStore {
	private store = new Map<string, unknown>();

	get(key: unknown): { value: unknown } {
		const keyStr = this.stringifyKey(key);
		return { value: this.store.get(keyStr) };
	}

	set(key: unknown, value: unknown, _options = {}): { ok: true } {
		const keyStr = this.stringifyKey(key);
		this.store.set(keyStr, value);
		return { ok: true };
	}

	delete(key: unknown): { ok: true } {
		const keyStr = this.stringifyKey(key);
		this.store.delete(keyStr);
		return { ok: true };
	}

	close(): void {
		this.store.clear();
	}

	private stringifyKey(key: unknown): string {
		if (Array.isArray(key)) {
			return JSON.stringify(key);
		}
		return String(key);
	}
}

/**
 * Set environment variables for the code under test, which reads them lazily from `process.env`.
 * @param envVars - Variables to define
 */
export function mockEnv(envVars: Record<string, string>): void {
	Object.assign(process.env, envVars);
}
