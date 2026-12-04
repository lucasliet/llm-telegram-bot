import { InlineKeyboard } from 'grammy';

/**
 * Helper command buttons for inline keyboard - Admin version (all models)
 */
const adminCommandButtons = [
	[['Modelo Atual', '/currentmodel']],
	[
		['Openrouter Free', '/free'],
		['Gemma 4 26B', '/gemma'],
	],
	[
		['Gemini 3.8 Flash', '/gemini'],
		['LUA Chat', '/lua'],
	],
	[
		['GLM 5.3', '/glm'],
		['GLM 5.3 Flash', '/glmflash'],
	],
	[['Limpar Histórico', '/clear']],
];

/**
 * Helper command buttons for inline keyboard - Regular user version (whitelisted models only)
 */
const userCommandButtons = [[['Modelo Atual', '/currentmodel']], [['Free Models Router', '/free']], [['Limpar Histórico', '/clear']]];

export const adminKeyboard = InlineKeyboard.from(adminCommandButtons.map((row) => row.map(([label, data]) => InlineKeyboard.text(label, data))));

export const userKeyboard = InlineKeyboard.from(userCommandButtons.map((row) => row.map(([label, data]) => InlineKeyboard.text(label, data))));

/**
 * Help message for admin users (all commands)
 */
export const adminHelpMessage = `*Comandos inline*:
\\- \`cloudflareImage:\` mensagem \\- Gera imagens com __FLUX\\.2 klein__
\\- \`gptImage:\` mensagem \\- Gera imagens com __DALL\\-e__
\\- \`gemma:\` mensagem \\- Faz uma pergunta usando o modelo __Gemma 4 26B__ pela __Cloudflare__
\\- \`qwen:\` mensagem \\- Faz uma pergunta usando o modelo __Qwen 3\\.8 27B__ pela __Cloudflare__
\\- \`gpt:\` mensagem \\- Gera texto com __GPT 5 mini__ pelo __Copilot__
\\- \`free:\` mensagem \\- Faz uma pergunta usando o modelo gratuito do *OpenRouter*
\\- \`opencode:\` mensagem \\- Faz uma pergunta usando o __MiMo V2\\.6 Flash__ pelo __OpenCode Go__
\\- \`spark:\` mensagem \\- Faz uma pergunta usando o __Muse Spark 1\\.3__ pelo __OpenCode Go__
\\- \`gemini:\` mensagem \\- Faz uma pergunta usando o __Gemini 3\\.8 Flash__ pelo __Vertex AI__
\\- \`lua:\` mensagem \\- Faz uma pergunta usando o __LUA Chat__ \\(8th\\.vision\\)
\\- \`search:\` mensagem \\- Faz uma pergunta usando o __Sonar__ pela __Perplexity__
\\- \`reasonSearch:\` mensagem \\- Faz uma pergunta usando o __Sonar Reasoning Pro__
\\- \`zai:\` mensagem \\- Faz uma pergunta usando o __GLM 5\\.3 Flash__ pelo __Zai__
\\- \`glm:\` mensagem \\- Faz uma pergunta usando o __GLM 5\\.3__ pelo __Zai__
\\- \`glmflash:\` mensagem \\- Faz uma pergunta usando o __GLM 5\\.3 Flash__ pelo __Zai__
\\- \`fala:\` mensagem \\- Faz uma pergunta usando __LUA / Elevenlabs__ para TTS

\\- \`lembrete:\` mensagem \\- Cria um lembrete, por exemplo "lembrete: reunião amanhã às 15h"
\\- /lembretes \\- Lista seus lembretes pendentes
\\- /cancelarlembrete \\- Cancela um lembrete
\\- Roteamento automático: peça uma imagem, busca, áudio ou lembrete em linguagem natural
\\- Com o modelo \`/zai\` selecionado, a escolha entre __GLM 5\\.3__ e __GLM 5\\.3 Flash__ é automática conforme a complexidade

*Seleção de modelos de linguagem*:`;

/**
 * Help message for regular users (limited commands)
 */
export const userHelpMessage = `*Comandos inline*:
\\- \`free:\` mensagem \\- Faz uma pergunta usando o modelo gratuito do *OpenRouter*

\\- \`lembrete:\` mensagem \\- Cria um lembrete, por exemplo "lembrete: reunião amanhã às 15h"
\\- /lembretes \\- Lista seus lembretes pendentes
\\- /cancelarlembrete \\- Cancela um lembrete
\\- Perguntas sobre fotos ou PDFs anexados são respondidas automaticamente

*Seleção de modelos de linguagem*:`;
