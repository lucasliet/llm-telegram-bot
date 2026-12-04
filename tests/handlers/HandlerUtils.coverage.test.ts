import { afterEach, describe, expect, test, vi } from 'vitest';
import { createHybridHandler, createTextOnlyHandler, createVisionHandler, DEFAULT_IMAGE_PROMPT, replyWithNothingToProcess } from '@/handlers/HandlerUtils.ts';
import { FileUtils } from '@/util/FileUtils.ts';

function createCtx(keys: Record<string, unknown>): any {
	return {
		extractContextKeys: vi.fn(() => Promise.resolve({ userKey: 'user:1', ...keys })),
		replyWithQuote: vi.fn(() => Promise.resolve()),
		replyWithVisionNotSupportedByModel: vi.fn(() => Promise.resolve()),
		replyWithPhoto: vi.fn(() => Promise.resolve()),
		streamReply: vi.fn(() => Promise.resolve()),
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('replyWithNothingToProcess', () => {
	test('responde com citação listando mídias suportadas', async () => {
		const ctx = createCtx({});
		await replyWithNothingToProcess(ctx);
		expect(ctx.replyWithQuote).toHaveBeenCalledWith('consigo ler apenas texto, foto ou imagem anexada como arquivo');
	});
});

describe('createVisionHandler', () => {
	const makeService = (): any => ({ generateText: vi.fn(() => Promise.resolve('T')), generateTextFromImage: vi.fn(() => Promise.resolve('I')) });

	test('texto usa o modelo do mapa e faz stream', async () => {
		const service = makeService();
		const createService = vi.fn((_model?: string): any => service);
		const handler = createVisionHandler({ modelMap: { a: 'model-a' }, createService });
		const ctx = createCtx({ contextMessage: 'a: Oi', quote: 'q' });
		await handler(ctx);
		expect(createService).toHaveBeenCalledWith('model-a');
		expect(service.generateText).toHaveBeenCalledWith('user:1', 'q', 'Oi');
		expect(ctx.streamReply).toHaveBeenCalledWith('T');
	});

	test('commandMessage tem prioridade e quote ausente vira string vazia', async () => {
		const service = makeService();
		const handler = createVisionHandler({ modelMap: { a: 'model-a' }, createService: () => service });
		const ctx = createCtx({ contextMessage: 'b: x' });
		await handler(ctx, 'a: override');
		expect(service.generateText).toHaveBeenCalledWith('user:1', '', 'override');
	});

	test('sem prompt responde nada para processar', async () => {
		const service = makeService();
		const handler = createVisionHandler({ createService: () => service });
		const ctx = createCtx({ contextMessage: undefined });
		await handler(ctx);
		expect(ctx.replyWithQuote).toHaveBeenCalledWith('consigo ler apenas texto, foto ou imagem anexada como arquivo');
		expect(service.generateText).not.toHaveBeenCalled();
		expect(ctx.streamReply).not.toHaveBeenCalled();
	});

	test('foto com legenda usa a legenda como prompt', async () => {
		const service = makeService();
		const createService = vi.fn((_model?: string): any => service);
		const urls = [Promise.resolve('u')];
		const spy = vi.spyOn(FileUtils, 'getTelegramFilesUrl').mockReturnValue(urls);
		const photos = [{ file_id: 'x' }];
		const handler = createVisionHandler({ defaultCommand: 'lua', modelMap: { lua: 'm' }, createService });
		const ctx = createCtx({ photos, caption: 'o que é isto?', quote: 'q' });
		await handler(ctx);
		expect(spy).toHaveBeenCalledWith(ctx, photos);
		expect(createService).toHaveBeenCalledWith('m');
		expect(service.generateTextFromImage).toHaveBeenCalledWith('user:1', 'q', urls, 'o que é isto?');
		expect(ctx.streamReply).toHaveBeenCalledWith('I');
	});

	test('foto sem legenda usa o prompt padrão', async () => {
		const service = makeService();
		vi.spyOn(FileUtils, 'getTelegramFilesUrl').mockReturnValue([]);
		const handler = createVisionHandler({ createService: () => service });
		const ctx = createCtx({ photos: [{}] });
		await handler(ctx);
		expect(service.generateTextFromImage.mock.calls[0]).toEqual(['user:1', undefined, [], DEFAULT_IMAGE_PROMPT]);
	});

	test('visionModels bloqueia foto em modelo sem visão', async () => {
		const createService = vi.fn(() => makeService());
		const handler = createVisionHandler({ modelMap: { a: 'm-a', b: 'm-b' }, visionModels: ['m-b'], createService });
		const ctx = createCtx({ photos: [{}], contextMessage: 'a: x' });
		await handler(ctx);
		expect(ctx.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(1);
		expect(createService).not.toHaveBeenCalled();
	});

	test('visionModels bloqueia foto com comando desconhecido e permite modelo com visão', async () => {
		const service = makeService();
		vi.spyOn(FileUtils, 'getTelegramFilesUrl').mockReturnValue([]);
		const handler = createVisionHandler({ modelMap: { b: 'm-b' }, visionModels: ['m-b'], createService: () => service });
		const blocked = createCtx({ photos: [{}], contextMessage: 'zzz: x' });
		await handler(blocked);
		expect(blocked.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(1);
		const ok = createCtx({ photos: [{}], contextMessage: 'b: x' });
		await handler(ok);
		expect(ok.replyWithVisionNotSupportedByModel).not.toHaveBeenCalled();
		expect(service.generateTextFromImage).toHaveBeenCalledTimes(1);
	});
});

describe('createTextOnlyHandler', () => {
	test('gera texto removendo o prefixo do comando', async () => {
		const service: any = { generateText: vi.fn(() => Promise.resolve('R')) };
		const createService = vi.fn((_model?: string): any => service);
		const handler = createTextOnlyHandler({ modelMap: { x: 'mx' }, createService });
		const ctx = createCtx({ contextMessage: 'x: hello', quote: 'q' });
		await handler(ctx);
		expect(createService).toHaveBeenCalledWith('mx');
		expect(service.generateText).toHaveBeenCalledWith('user:1', 'q', ' hello');
		expect(ctx.streamReply).toHaveBeenCalledWith('R');
	});

	// Known bug: command is lowercased but the prefix replace is case-sensitive, so 'X:' stays in the prompt.
	test.fails('prefixo em maiúsculas deveria ser removido do prompt (bug conhecido)', async () => {
		const service: any = { generateText: vi.fn(() => Promise.resolve('R')) };
		const handler = createTextOnlyHandler({ modelMap: { x: 'mx' }, createService: () => service });
		await handler(createCtx({ contextMessage: 'X: hello' }));
		expect(service.generateText.mock.calls[0][2]).not.toContain('X:');
	});

	test('foto com legenda não é suportada', async () => {
		const createService = vi.fn();
		const handler = createTextOnlyHandler({ createService });
		const ctx = createCtx({ photos: [{}], caption: 'c' });
		await handler(ctx);
		expect(ctx.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(1);
		expect(createService).not.toHaveBeenCalled();
	});

	test('usa defaultCommand e commandMessage', async () => {
		const service: any = { generateText: vi.fn(() => Promise.resolve('R')) };
		const createService = vi.fn((_model?: string): any => service);
		const handler = createTextOnlyHandler({ modelMap: { d: 'md' }, defaultCommand: 'd', createService });
		const ctx = createCtx({ contextMessage: 'ignored' });
		await handler(ctx, '');
		expect(createService).toHaveBeenCalledWith(undefined);
		await handler(createCtx({ contextMessage: undefined }), 'd: yo');
		expect(createService).toHaveBeenLastCalledWith('md');
	});
});

describe('createHybridHandler', () => {
	const makeService = (): any => ({ generateText: vi.fn(() => Promise.resolve('R')), generateImage: vi.fn(() => Promise.resolve('http://img')) });

	test('comando de imagem responde com foto', async () => {
		const service = makeService();
		const handler = createHybridHandler({ imageCommands: ['img'], createService: () => service });
		const ctx = createCtx({ contextMessage: 'img: a cat' });
		await handler(ctx);
		expect(service.generateImage).toHaveBeenCalledWith(' a cat');
		expect(ctx.replyWithPhoto).toHaveBeenCalledWith('http://img');
		expect(service.generateText).not.toHaveBeenCalled();
	});

	// Known bug: same case-sensitive prefix replace as the other handlers.
	test.fails('prefixo de imagem em maiúsculas deveria ser removido (bug conhecido)', async () => {
		const service = makeService();
		const handler = createHybridHandler({ imageCommands: ['img'], createService: () => service });
		await handler(createCtx({ contextMessage: 'IMG: a cat' }));
		expect(service.generateImage.mock.calls[0][0]).not.toContain('IMG:');
	});

	test('outro comando gera texto em stream', async () => {
		const service = makeService();
		const handler = createHybridHandler({ imageCommands: ['img'], createService: () => service });
		const ctx = createCtx({ contextMessage: 'chat: hi', quote: 'q' });
		await handler(ctx);
		expect(service.generateText).toHaveBeenCalledWith('user:1', 'q', ' hi');
		expect(ctx.streamReply).toHaveBeenCalledWith('R');
		expect(ctx.replyWithPhoto).not.toHaveBeenCalled();
	});

	test('commandMessage tem prioridade e quote ausente vira vazio', async () => {
		const service = makeService();
		const handler = createHybridHandler({ imageCommands: [], createService: () => service });
		await handler(createCtx({ contextMessage: 'zzz' }), 'plain');
		expect(service.generateText).toHaveBeenCalledWith('user:1', '', 'plain');
	});

	test('foto com legenda não é suportada', async () => {
		const service = makeService();
		const handler = createHybridHandler({ imageCommands: [], createService: () => service });
		const ctx = createCtx({ photos: [{}], caption: 'c' });
		await handler(ctx);
		expect(ctx.replyWithVisionNotSupportedByModel).toHaveBeenCalledTimes(1);
		expect(service.generateText).not.toHaveBeenCalled();
	});
});
