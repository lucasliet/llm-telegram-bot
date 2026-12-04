# Instruções

[![Coverage Status](https://coveralls.io/repos/github/lucasliet/llm-telegram-bot/badge.svg?branch=main)](https://coveralls.io/github/lucasliet/llm-telegram-bot?branch=main)

acesse o bot via telegram [@llm_gemini_bot](https://t.me/llm_gemini_bot)

esse bot utiliza o modelo gratuito do OpenRouter para responder as mensagens por padrão, para uso de outros modelos é necessário implantar código no seu
[próprio bot](https://core.telegram.org/bots/tutorial), rodando localmente ou em um servidor, e configurando o seu ID do telegram como a variável ambiente
`ADMIN_USER_IDS`

um histórico da conversa é mantido para mensagens encadiadas, porém com expiração de 30 dias após a ultima mensagem, também pode ser apagado manualmente com
o commando `/clear` ou resumido com `/compress`

esse projeto roda no [Cloudflare Workers](https://developers.cloudflare.com/workers/) (entrada `src/worker.ts`, empacotada diretamente pelo Wrangler) e usa o
[Workers KV](https://developers.cloudflare.com/kv/) para armazenamento persistente de chaves. O webhook apenas enfileira cada update numa
[Cloudflare Queue](https://developers.cloudflare.com/queues/) e o consumidor da fila executa o bot, já que respostas de modelos podem demorar mais do que o
Telegram espera pelo webhook. Localmente, o `src/main.ts` roda o bot em long polling no Node.js, com estado em memória.

### Deploy (Cloudflare Workers)

```bash
npm ci
npx wrangler login
npx wrangler queues create llm-telegram-bot-updates   # apenas na primeira vez
npx wrangler secret put BOT_TOKEN   # repita para ADMIN_USER_IDS e cada api key usada
npm run deploy
```

- em outra conta Cloudflare, crie um namespace KV e troque o `id` em `kv_namespaces` no `wrangler.jsonc`; os bindings `KV`, `AI` (Workers AI) e
  `UPDATES_QUEUE` são declarados nesse arquivo.
- pushes na branch `main` fazem o deploy automaticamente pelo GitHub Actions, depois que os testes passam.

- `SERVER_URL` já vem definido em `vars` no `wrangler.jsonc` (`https://llm-telegram-bot.lucasliet.workers.dev/webhook`); qualquer `GET` que não seja um
  asset estático reaplica o webhook no Telegram.
- `static/` é publicado como static assets (ex.: `/robots.txt`).

## Provedores e Modelos Disponíveis

| Provedor       | Comando Inline                           | Modelo                                   | Ferramentas |
| -------------- | ---------------------------------------- | ---------------------------------------- | ----------- |
| OpenRouter     | `free:`                                  | Gratuito (varia)                         | Nao         |
| OpenCode Go    | `opencode:` / `spark:`                   | MiMo V2.6 Flash / Muse Spark 1.3         | Sim         |
| GitHub Copilot | `gpt:` / `gpt5:` / `claude:`             | GPT 5 mini / GPT 5.2 / Claude Sonnet 4.5 | Sim         |
| Cloudflare     | `gemma:` / `qwen:`                       | Gemma 4 26B / Qwen 3.8 27B (visão)       | Sim         |
| Vertex AI      | `gemini:`                                | Gemini 3.8 Flash                         | Sim         |
| Perplexity     | `perplexity:` / `search:`                | Sonar                                    | Nao         |
| Perplexity     | `reasonSearch:`                          | Sonar Reasoning Pro                      | Nao         |
| OpenWebUI      | `pgpt:` / `pgrok:` / `po3:` / `pclaude:` | Grok 3 Beta Search (todos os comandos)   | Sim         |
| Zai            | `zai:` / `glmflash:` / `glm:`            | GLM 5.3 Flash (visão) / GLM 5.3          | Sim         |
| DALL-E         | `gptImage:`                              | DALL-E 3                                 | -           |
| Cloudflare     | `cloudflareImage:`                       | FLUX.2 klein 9B                          | -           |
| LUA Chat       | `lua:`                                   | LUA Supreme (visão)                      | Nao         |
| LUA / ElevenLabs | `fala:`                                | TTS (texto gerado pelo modelo atual*)    | -           |

\* `fala:` e `/compress` usam o modelo selecionado quando ele é `/gemini`, `/gpt`, `/zai`, `/glm`, `/glmflash` ou `/lua`; para os demais caem no modelo
gratuito do OpenRouter.

Apenas `free:` está disponível para todos os usuários; os demais comandos são restritos aos ids em `ADMIN_USER_IDS` (para os outros usuários, qualquer prefixo
é respondido pelo modelo gratuito). Além dos comandos inline, o modelo usado
nas mensagens sem prefixo pode ser escolhido pelos botões do `/help` ou digitando `/gpt`, `/gemma`, `/qwen`, `/zai`, `/glm`, `/glmflash`, `/free`, `/opencode`,
`/spark`, `/gemini` ou `/lua`.

Outros comandos: `/start` e `/help` (ajuda e botões), `/currentmodel` (modelo selecionado), `/clear` (apaga o histórico), `/compress` (resume o histórico) e `/usage` (uso do GitHub Copilot,
apenas admins).

## Uso Local

- requer [Node.js](https://nodejs.org/) 22.9 ou superior; instale as dependências com `npm ci`
- `npm run dev` roda o `src/main.ts` em long polling com [tsx](https://tsx.is/) (recarrega a cada alteração e lê o `.env`, se existir); ao encerrar, o
  webhook de produção é registrado de novo no Telegram
- `npm run dev:worker` roda o worker localmente no workerd (`wrangler dev`), com os bindings do `wrangler.jsonc`; os segredos locais ficam em `.dev.vars`. O binding do Workers AI é sempre remoto, então é preciso estar autenticado na Cloudflare (`npx wrangler login` ou `CLOUDFLARE_API_TOKEN`)
- `npm run webhook` registra o webhook em `SERVER_URL` manualmente

- variáveis de ambiente necessárias para execução local:
  - `SERVER_URL` - (opcional, o padrão é a url de produção) url do webhook do servidor em produção, restaurada no Telegram quando o script local encerra, exemplo:
    `https://seu-servidor.com/webhook`
  - `BOT_TOKEN` - token do bot criado pelo [@BotFather](https://t.me/BotFather)
  - `ADMIN_USER_IDS` - [id do seu usuário no telegram](https://core.telegram.org/api/bots/ids#user-ids), para uso dos modelos pagos, aceito lista no formato
    `123456789|987654321`
- variaveis opcionais, para uso dos diferentes modelos de linguagem:
  - os modelos da Cloudflare (`gemma:`, `qwen:`, `cloudflareImage:`, fallback de transcrição de áudio) usam o binding `AI` do
    [Workers AI](https://developers.cloudflare.com/workers-ai/configuration/bindings/) declarado no `wrangler.jsonc`, sem api key; por isso só funcionam no
    worker (`npm run dev:worker` ou deploy), não no long polling local
  - `OPENCODE_API_KEY` - api key obrigatória do [OpenCode Go](https://opencode.ai/zen) para uso dos modelos pagos (`/opencode`, `/spark`), restritos a admins
    (`OPENCODE_BASE_URL` troca a url base, opcional)
  - `OPENAI_API_KEY` - api key da [OpenAI](https://platform.openai.com/api-keys) para geração de imagens com `gptImage:`
  - `PERPLEXITY_API_KEY` - api key da [Perplexity](https://docs.perplexity.ai/guides/getting-started) para uso do modelo pago
  - `OPENROUTER_API_KEY` - api key da [OpenRouter](https://openrouter.ai/settings/keys) para uso do modelo gratuito (`free:`)
  - `COPILOT_GITHUB_TOKEN` - token do [Copilot](https://github.com/features/copilot) para uso do modelo pago. Para obter o token, rode
    `npm run copilot-login` e siga o fluxo de login do GitHub, ou configure a extensão do Copilot no [neovim](https://github.com/zbirenbaum/copilot.lua) e
    extraia o token do arquivo `~/.config/github-copilot/apps.json`.
  - `ZHIPU_API_KEY` - api key da [Z.ai](https://z.ai/) para uso dos modelos GLM (`zai:`, `glm:`, `glmflash:`)
  - `LUA_CHAT_EMAIL` e `LUA_CHAT_PASSWORD` - conta do [LUA Chat](https://chat.8th.vision) para `lua:` e para o TTS do `fala:`
  - `TAVILY_API_KEY` - api key da [Tavily](https://tavily.com/) para a ferramenta de busca `search_tavily`
  - `VERTEX_CREDENTIALS_BASE64` - credenciais do [Vertex AI](https://cloud.google.com/vertex-ai) em base64 (service account ou ADC, ex.: `base64 < ~/.config/gcloud/application_default_credentials.json`)
  - `VERTEX_PROJECT_ID` - ID do projeto GCP para o Vertex AI
  - `VERTEX_LOCATION` - região do Vertex AI (padrão: `global`)
  - `OPENWEBUI_API_KEY` - api key do [OpenWebUI](https://openwebui.com/)

- crie um arquivo .env na raiz do projeto (há um modelo em [.env.example](./.env.example)) e configure as variaveis de ambiente nele, no formato
  `VARIAVEL=valor`
  ```bash
  npm run dev
  ```

## Mudando a Fonte de um Modelo para Outro Provedor

Para mudar a fonte de um modelo para outro provedor disponível, consulte o arquivo [CHANGE_PROVIDER.md](./.github/CHANGE_PROVIDER.md).

## Uso de Ferramentas com Provedores Compatíveis com OpenAI

Provedores compatíveis com OpenAI que estendem a classe `OpenAiService` e suportam o uso de ferramentas podem buscar na web (`searxng`, Tavily), abrir urls e
transcrever vídeos do YouTube para obter respostas atualizadas. Para mais informações, consulte o arquivo [TOOL_USAGE.md](./.github/TOOL_USAGE.md).

## Testes

Este projeto inclui um conjunto abrangente de testes automatizados para garantir a qualidade e estabilidade do código.

### Executando testes

Para executar todos os testes:

```bash
npm test
```

Para executar um teste específico:

```bash
npx vitest run tests/service/TelegramService.test.ts
```

Para gerar o relatório de cobertura (Istanbul; resumo no terminal e `coverage/lcov.info`):

```bash
npm run test:coverage
```

A suíte falha se a cobertura de `src/` cair abaixo de 95% em statements, linhas e funções ou de 90% em branches (`coverage.thresholds` no
`vitest.config.ts`). O CI envia o relatório ao [Coveralls](https://coveralls.io/github/lucasliet/llm-telegram-bot).

Os testes usam [Vitest](https://vitest.dev/) e rodam dentro do workerd, o mesmo runtime de produção. `npm run verify` executa lint, checagem de
tipos, testes com cobertura e o empacotamento do worker, a mesma sequência do CI.

### Estrutura de testes

Os testes estão organizados na pasta `tests/` e seguem a mesma estrutura do código:

- `tests/service/` - Testes para os serviços que interagem com APIs externas
- `tests/repository/` - Testes para o acesso e armazenamento de dados
- `tests/handlers/` - Testes para os handlers que processam comandos específicos
- `tests/prototype/`, `tests/util/` e `tests/adapter/` - Testes para as extensões de contexto, utilitários e adaptadores
- `tests/worker*.test.ts`, `tests/app*.test.ts` e `tests/main*.test.ts` - Testes dos pontos de entrada
- Arquivos `*.coverage.test.ts` complementam os testes de cada módulo com os casos que faltavam para a cobertura; bugs conhecidos ficam registrados
  com `test.fails`, que descreve o comportamento correto e passa a falhar quando o bug é corrigido

### Integração Contínua

Este projeto utiliza GitHub Actions para executar testes automaticamente em cada push para a branch `main` e em pull requests para ela; em pushes na `main`, o mesmo
workflow faz o deploy no Cloudflare Workers depois que os testes passam. O workflow está configurado em `.github/workflows/tests.yml` e envia o relatório de cobertura ao Coveralls.

Para verificar o status das execuções de CI, consulte a aba "Actions" no repositório do GitHub.
