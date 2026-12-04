# Mudando a Fonte de um Comando para Outro Provedor

Para mudar a fonte de um comando para outro provedor disponível, siga as instruções abaixo:

1. Identifique o comando que deseja alterar e o provedor atual. Por exemplo, o comando `/gpt` (e o inline `gpt:`) usa o provedor GitHub Copilot
   (`handleGithubCopilot`).
2. Verifique se o provedor de destino oferece o modelo desejado e se já existe um handler para ele em `src/handlers/`. Por exemplo, o OpenRouter
   (`handleOpenRouter`) e o OpenCode Go (`handleOpencode`) já têm handler.
3. Aponte o comando para o handler do novo provedor nos pontos descritos abaixo.

## Instruções Detalhadas

Os exemplos abaixo movem o comando `gpt` do GitHub Copilot para o OpenRouter.

### No arquivo `src/service/TelegramService.ts`:

1. Localize a função `replyTextContent` e modifique o mapeamento do comando em `modelHandlers`. O prefixo passado ao handler precisa ser um que ele reconheça
   (veja o passo do handler):

   ```typescript
   '/gpt': () => handleOpenRouter(ctx, `gpt: ${promptText ?? ''}`),
   ```

### No arquivo `src/app.ts`:

1. Localize os comandos inline registrados em `registerBotCommands` e mova o prefixo para o regex do novo provedor. Por exemplo, remova `gpt` de
   `bot.hears(/^(gpt|gpt5|claude):/gi, (ctx) => TelegramService.callAdminModel(ctx, TelegramService.callGithubCopilotModel));` e adicione-o ao regex que chama
   `TelegramService.callOpenRouterModel`.

### No handler do novo provedor (`src/handlers/OpenRouterHandler.ts`):

1. O `OpenRouterHandler` hoje não tem `modelMap` e o `createService` dele ignora o modelo: adicione um `modelMap` com a chave `gpt` (em minúsculas, pois o
   handler converte o prefixo antes da busca) e troque para `createService: (model) => new OpenrouterService(model)`, como em
   `src/handlers/GithubCopilotHandler.ts`. Sem isso o comando continua respondendo com `openrouter/free`.
2. O `OpenrouterService` desabilita ferramentas por padrão (`supportTools = false`); passe `true` como segundo argumento se o comando deve continuar usando
   ferramentas.
3. Declare o id do modelo em `src/config/models.ts`.

### No arquivo `src/util/ServiceFactory.ts`:

1. Atualize o `case` do comando em `getServiceForCommand`, usado pelo `/compress` e pelo `fala:` para gerar texto com o modelo atual do usuário
   (comandos sem `case` caem no modelo gratuito do OpenRouter).

### Textos para o usuário:

1. Atualize a linha do comando em `src/config/KeyboardConfig.ts` (mensagem do `/help` e botão, se houver), a tabela de provedores do `README.md` e a
   lista de provedores com ferramentas em `.github/TOOL_USAGE.md`.

Seguindo essas instruções, você poderá alterar a fonte de um comando para outro provedor disponível no projeto. Para adicionar um provedor que ainda não existe,
veja a skill [provider-builder](../.agents/skills/provider-builder/SKILL.md).

## Caminho dos Arquivos Citados

- `src/service/TelegramService.ts`
- `src/app.ts`
- `src/handlers/OpenRouterHandler.ts`
- `src/handlers/GithubCopilotHandler.ts`
- `src/config/models.ts`
- `src/util/ServiceFactory.ts`
- `src/config/KeyboardConfig.ts`
