[![Coverage Status](https://coveralls.io/repos/github/lucasliet/llm-telegram-bot/badge.svg?branch=main)](https://coveralls.io/github/lucasliet/llm-telegram-bot?branch=main)

# Instruções

acesse o bot via telegram [@llm_gemini_bot](https://t.me/llm_gemini_bot)

esse bot utiliza o modelo gratuito do OpenRouter para responder as mensagens por padrão, para uso de outros modelos é necessário implantar código no seu
[próprio bot](https://core.telegram.org/bots/tutorial), rodando localmente ou em um servidor, e configurando o seu ID do telegram como a variável ambiente
`ADMIN_USER_IDS`

um histórico da conversa é mantido para mensagens encadiadas, porém com expiração de 1 dia após a ultima mensagem, também pode ser apagado manualmente com o
commando `/clear`

esse projeto roda no [Cloudflare Workers](https://developers.cloudflare.com/workers/) (entrada `worker.ts`, bundle gerado com `deno bundle`) e usa o
[Workers KV](https://developers.cloudflare.com/kv/) para armazenamento persistente de chaves. Localmente, o `main.ts` roda o bot em long polling com estado em
memória.

### Deploy (Cloudflare Workers)

```bash
npx wrangler@4.143.1 login
npx wrangler@4.143.1 secret put BOT_TOKEN   # repita para ADMIN_USER_IDS e cada api key usada
deno task deploy
```

- `SERVER_URL` já vem definido em `vars` no `wrangler.jsonc` (`https://llm-telegram-bot.lucasliet.workers.dev/webhook`); qualquer `GET` no worker reaplica o
  webhook no Telegram.
- `static/` é publicado como static assets (ex.: `/robots.txt`).

## Provedores e Modelos Disponíveis

| Provedor       | Comando Inline                           | Modelo                                   | Ferramentas |
| -------------- | ---------------------------------------- | ---------------------------------------- | ----------- |
| OpenRouter     | `free:`                                  | Gratuito (varia)                         | Sim         |
| OpenCode Zen   | `opencode:`                              | Mimo v2.5 (gratuito)                     | Sim         |
| GitHub Copilot | `gpt:` / `gpt5:` / `claude:`             | GPT 5 mini / GPT 5.2 / Claude Sonnet 4.5 | Sim         |
| Cloudflare     | `gemma:` / `qwen:`                       | Gemma 4 26B / Qwen 3.8 27B (visão)       | Sim         |
| Vertex AI      | `gemini:`                                | Gemini 3.8 Flash                         | Sim         |
| Perplexity     | `perplexity:` / `search:`                | Sonar                                    | Nao         |
| Perplexity     | `reasonSearch:`                          | Sonar Reasoning Pro                      | Nao         |
| OpenWebUI      | `pgpt:` / `pgrok:` / `po3:` / `pclaude:` | PPLX models                              | Nao         |
| Zai            | `zai:` / `glmflash:` / `glm:`            | GLM 5.3 Flash (visão) / GLM 5.3          | Sim         |
| DALL-E         | `gptImage:`                              | DALL-E 3                                 | -           |
| Cloudflare     | `cloudflareImage:`                       | FLUX.2 klein 9B                          | -           |
| ElevenLabs     | `fala:`                                  | TTS                                      | -           |

## Uso Local

- um script para execução local da aplicação está disponível em [devrun.sh](./devrun.sh), esse script já configura as variaveis de ambiente necessárias e
  executa o comando `curl` em seguida para configurar novamente o bot para uso por servidor, caso o deno não esteja instalado, será executado seu script de
  instalação

- variáveis de ambiente necessárias para execução local:
  - `SERVER_URL` - url do servidor em que esse código está rodando, exemplo: `https://seu-servidor.com/webhook`
  - `BOT_TOKEN` - token do bot criado pelo [@BotFather](https://t.me/BotFather)
  - `ADMIN_USER_IDS` - [id do seu usuário no telegram](https://core.telegram.org/api/bots/ids#user-ids), para uso dos modelos pagos, aceito lista no formato
    `123456789|987654321`
- variaveis opcionais, para uso dos diferentes modelos de linguagem:
  - os modelos da Cloudflare (`gemma:`, `qwen:`, `cloudflareImage:`, fallback de transcrição de áudio) usam o binding `AI` do
    [Workers AI](https://developers.cloudflare.com/workers-ai/configuration/bindings/) declarado no `wrangler.jsonc`, sem api key; por isso só funcionam no
    worker (`deno task dev:worker` ou deploy), não no long polling local
  - `OPENCODE_API_KEY` - api key obrigatória do [OpenCode Go](https://opencode.ai/zen) para uso dos modelos pagos (`/opencode`, `/spark`), restritos a admins
  - `GITHUB_TOKEN` - token do [Github](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) para
    uso do modelo gpt gratuitamente
  - `OPENAI_API_KEY` - api key da [OpenAI](https://platform.openai.com/api-keys) para uso do modelo pago
  - `PERPLEXITY_API_KEY` - api key da [Perplexity](https://docs.perplexity.ai/guides/getting-started) para uso do modelo pago
  - `GEMINI_API_KEY` - api key da [Google](https://aistudio.google.com/app/apikey?hl=pt-br) para uso do modelo pago
  - `OPENROUTER_API_KEY` - api key da [OpenRouter](https://openrouter.ai/settings/keys) para uso do modelo pago
  - `COPILOT_GITHUB_TOKEN` - token do [Copilot](https://github.com/features/copilot) para uso do modelo pago. Para obter o token, configure a extensão do
    Copilot no [neovim](https://github.com/zbirenbaum/copilot.lua) e extraia o token do arquivo `~/.config/github-copilot/apps.json`.
  - `VERTEX_CREDENTIALS_BASE64` - credenciais do [Vertex AI](https://cloud.google.com/vertex-ai) em base64 (service account ou ADC)
  - `VERTEX_PROJECT_ID` - ID do projeto GCP para o Vertex AI
  - `VERTEX_LOCATION` - região do Vertex AI (padrão: `global`)
  - `OPENWEBUI_API_KEY` - api key do [OpenWebUI](https://openwebui.com/)

- crie um arquivo .env na raiz do projeto e configure as variaveis de ambiente nele, no formato `VARIAVEL=valor`
  ```bash
  ./devrun.sh
  ```

## Mudando a Fonte de um Modelo para Outro Provedor

Para mudar a fonte de um modelo para outro provedor disponível, consulte o arquivo [CHANGE_PROVIDER.md](./.github/CHANGE_PROVIDER.md).

## Uso de Ferramentas com Provedores Compatíveis com OpenAI

Provedores compatíveis com OpenAI que estendem a classe `openai` e suportam o uso de ferramentas podem utilizar o `searxng` para obter respostas atualizadas.
Para mais informações, consulte o arquivo [TOOL_USAGE.md](./.github/TOOL_USAGE.md).

## Testes

Este projeto inclui um conjunto abrangente de testes automatizados para garantir a qualidade e estabilidade do código.

### Executando testes

Para executar todos os testes:

```bash
deno task test
```

Para executar um teste específico:

```bash
deno test -A tests/service/TelegramService.test.ts
```

### Estrutura de testes

Os testes estão organizados na pasta `tests/` e seguem a mesma estrutura do código:

- `tests/service/` - Testes para os serviços que interagem com APIs externas
- `tests/repository/` - Testes para o acesso e armazenamento de dados
- `tests/handlers/` - Testes para os handlers que processam comandos específicos

### Integração Contínua

Este projeto utiliza GitHub Actions para executar testes automaticamente em cada push para a branch `main` e em pull requests. O workflow está configurado em
`.github/workflows/tests.yml`.

Para verificar o status das execuções de CI, consulte a aba "Actions" no repositório do GitHub.
