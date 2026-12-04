import { afterEach, describe, expect, test, vi } from 'vitest';

const repo = vi.hoisted(() => ({
	getChatHistory: vi.fn(),
	getCurrentModel: vi.fn(),
	overwriteChatHistory: vi.fn(),
}));
const compressor = vi.hoisted(() => ({ compressHistoryForce: vi.fn() }));
const factory = vi.hoisted(() => ({ getServiceForCommand: vi.fn() }));

vi.mock('@/repository/ChatRepository.ts', () => repo);
vi.mock('@/service/ContextCompressorService.ts', () => ({ ContextCompressorService: compressor }));
vi.mock('@/util/ServiceFactory.ts', () => factory);

import { handleCompress } from '@/handlers/CompressHandler.ts';

function createCtx(id: number | undefined): any {
	return {
		from: id === undefined ? undefined : { id },
		reply: vi.fn(() => Promise.resolve()),
		startTypingIndicator: vi.fn(() => 42),
	};
}

describe('handleCompress', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	test('responde que não identificou o usuário', async () => {
		const ctx = createCtx(undefined);
		await handleCompress(ctx);
		expect(ctx.reply).toHaveBeenCalledWith('Não foi possível identificar o usuário.');
		expect(ctx.startTypingIndicator).not.toHaveBeenCalled();
		expect(repo.getChatHistory).not.toHaveBeenCalled();
	});

	test('avisa quando não há histórico e limpa o indicador de digitação', async () => {
		const clear = vi.spyOn(globalThis, 'clearInterval');
		repo.getCurrentModel.mockResolvedValue('gpt');
		repo.getChatHistory.mockResolvedValue([]);
		const ctx = createCtx(7);
		await handleCompress(ctx);
		expect(repo.getChatHistory).toHaveBeenCalledWith('user:7');
		expect(clear).toHaveBeenCalledWith(42);
		expect(ctx.reply).toHaveBeenCalledWith('Não há histórico para comprimir. Comece uma conversa primeiro.');
		expect(compressor.compressHistoryForce).not.toHaveBeenCalled();
	});

	test('comprime e informa a redução', async () => {
		const history = [{ role: 'user', content: 'a' }];
		const service = { name: 'svc' };
		repo.getCurrentModel.mockResolvedValue('gemini');
		repo.getChatHistory.mockResolvedValue(history);
		factory.getServiceForCommand.mockReturnValue({ service });
		compressor.compressHistoryForce.mockResolvedValue({ history: [{ role: 'assistant', content: 's' }], tokensBefore: 2000, tokensAfter: 500 });
		const clear = vi.spyOn(globalThis, 'clearInterval');
		const ctx = createCtx(7);
		await handleCompress(ctx);
		expect(factory.getServiceForCommand).toHaveBeenCalledWith('gemini');
		expect(compressor.compressHistoryForce).toHaveBeenCalledWith(history, service, 'user:7');
		expect(repo.overwriteChatHistory).toHaveBeenCalledWith('user:7', [{ role: 'assistant', content: 's' }]);
		expect(clear).toHaveBeenCalledWith(42);
		const [text, opts] = ctx.reply.mock.calls[0];
		expect(opts).toEqual({ parse_mode: 'Markdown' });
		expect(text).toContain('✅ Histórico comprimido com sucesso!');
		expect(text).toContain(`**Antes:** ${(2000).toLocaleString()} tokens`);
		expect(text).toContain(`**Depois:** ${(500).toLocaleString()} tokens`);
		expect(text).toContain(`📉 **Redução:** ${(1500).toLocaleString()} tokens (75.0%)`);
		expect(text).toContain('🤖 **Modelo usado:** gemini');
	});

	test('informa aumento quando a compressão cresce o contexto', async () => {
		repo.getCurrentModel.mockResolvedValue('m');
		repo.getChatHistory.mockResolvedValue([{ role: 'user', content: 'a' }]);
		factory.getServiceForCommand.mockReturnValue({ service: {} });
		compressor.compressHistoryForce.mockResolvedValue({ history: [], tokensBefore: 100, tokensAfter: 150 });
		const ctx = createCtx(1);
		await handleCompress(ctx);
		expect(ctx.reply.mock.calls[0][0]).toContain('📈 **Aumento:** 50 tokens (50%)');
	});

	test('reporta erro de Error com a mensagem', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const clear = vi.spyOn(globalThis, 'clearInterval');
		repo.getCurrentModel.mockRejectedValue(new Error('boom'));
		const ctx = createCtx(1);
		await handleCompress(ctx);
		expect(clear).toHaveBeenCalledWith(42);
		expect(ctx.reply).toHaveBeenCalledWith('❌ Erro ao comprimir histórico: boom');
	});

	test('reporta erro desconhecido quando o valor lançado não é Error', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		repo.getCurrentModel.mockResolvedValue('m');
		repo.getChatHistory.mockRejectedValue('texto');
		const ctx = createCtx(1);
		await handleCompress(ctx);
		expect(ctx.reply).toHaveBeenCalledWith('❌ Erro ao comprimir histórico: Erro desconhecido');
	});
});
