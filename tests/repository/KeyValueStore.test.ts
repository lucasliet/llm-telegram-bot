import { describe, expect, test } from 'vitest';
import { CloudflareKeyValueStore, InMemoryKeyValueStore, type KVNamespaceBinding } from '@/repository/KeyValueStore.ts';

class FakeKVNamespace implements KVNamespaceBinding {
	readonly values = new Map<string, string>();
	readonly putOptions = new Map<string, { expiration?: number } | undefined>();

	get(key: string, _type: 'json'): Promise<unknown> {
		const raw = this.values.get(key);
		return Promise.resolve(raw === undefined ? null : JSON.parse(raw));
	}

	put(key: string, value: string, options?: { expiration?: number }): Promise<void> {
		this.values.set(key, value);
		this.putOptions.set(key, options);
		return Promise.resolve();
	}

	delete(key: string): Promise<void> {
		this.values.delete(key);
		return Promise.resolve();
	}
}

describe('InMemoryKeyValueStore', () => {
	test('retorna null para chave inexistente', async () => {
		// Given
		const store = new InMemoryKeyValueStore();

		// When
		const value = await store.get('missing');

		// Then
		expect(value).toBe(null);
	});

	test('armazena cópia defensiva do valor', async () => {
		// Given
		const store = new InMemoryKeyValueStore();
		const original = { triedModels: ['a'] };
		await store.set('state', original);

		// When
		original.triedModels.push('b');
		const value = await store.get<{ triedModels: string[] }>('state');

		// Then
		expect(value).toEqual({ triedModels: ['a'] });
	});

	test('descarta valor expirado', async () => {
		// Given
		const store = new InMemoryKeyValueStore();
		await store.set('session', { ok: true }, { expiresAt: new Date(Date.now() - 1000) });

		// When
		const value = await store.get('session');

		// Then
		expect(value).toBe(null);
	});

	test('remove chave com delete', async () => {
		// Given
		const store = new InMemoryKeyValueStore();
		await store.set('state', { ok: true });

		// When
		await store.delete('state');

		// Then
		expect(await store.get('state')).toBe(null);
	});
});

describe('CloudflareKeyValueStore', () => {
	test('serializa e lê valores como JSON', async () => {
		// Given
		const namespace = new FakeKVNamespace();
		const store = new CloudflareKeyValueStore(namespace);

		// When
		await store.set('state', { currentModel: 'x', triedModels: [] });

		// Then
		expect(namespace.values.get('state')).toBe('{"currentModel":"x","triedModels":[]}');
		expect(await store.get('state')).toEqual({ currentModel: 'x', triedModels: [] });
	});

	test('retorna null para chave inexistente', async () => {
		// Given
		const store = new CloudflareKeyValueStore(new FakeKVNamespace());

		// When
		const value = await store.get('missing');

		// Then
		expect(value).toBe(null);
	});

	test('converte expiração para segundos epoch', async () => {
		// Given
		const namespace = new FakeKVNamespace();
		const store = new CloudflareKeyValueStore(namespace);

		// When
		await store.set('session', { ok: true }, { expiresAt: new Date('2030-01-01T00:00:00.500Z') });

		// Then
		expect(namespace.putOptions.get('session')).toEqual({ expiration: 1893456000 });
	});

	test('remove chave com delete', async () => {
		// Given
		const namespace = new FakeKVNamespace();
		const store = new CloudflareKeyValueStore(namespace);
		await store.set('state', { ok: true });

		// When
		await store.delete('state');

		// Then
		expect(namespace.values.has('state')).toBe(false);
	});
});
