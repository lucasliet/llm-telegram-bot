# Uso de Ferramentas com Provedores Compatíveis com OpenAI

Provedores compatíveis com OpenAI que estendem a classe `OpenAiService` e suportam o uso de ferramentas podem chamá-las durante a resposta para obter
informações atualizadas. As ferramentas ficam em `src/service/ToolService.ts` e o ciclo de chamadas é conduzido pelo `AgentLoopExecutor`
(`src/service/openai/agent/AgentLoopExecutor.ts`).

## Ferramentas disponíveis

- `search_searx` - busca na web por uma instância do `searxng`
- `search_tavily` - busca na web pela Tavily (requer `TAVILY_API_KEY`)
- `fetch` - lê o conteúdo de uma url
- `transcript_yt` - obtém a transcrição de um vídeo do YouTube
- `current_date` - data e hora atuais
- `calculator` - cálculos matemáticos
- `base64_encode` / `base64_decode` - codificação e decodificação em base64

## Utilização

1. Envie uma mensagem para o bot usando um comando de um provedor com ferramentas habilitadas. Por exemplo: `gpt: quanto está o dolar hoje?`

2. O modelo decide quando chamar uma ferramenta (por exemplo, a busca), o bot a executa e devolve o resultado ao modelo, que então escreve a resposta final.

## Provedores com ferramentas habilitadas no projeto

- GitHub Copilot `src/service/openai/GithubCopilotService.ts` (`gpt:`, `gpt5:`, `claude:`)
- OpenCode Go `src/service/openai/OpencodeService.ts` (`opencode:`, `spark:`)
- Vertex AI `src/service/openai/VertexAiService.ts` (`gemini:`)
- Zai `src/service/openai/ZaiService.ts` (`zai:`, `glm:`, `glmflash:`)
- Cloudflare Workers AI `src/service/openai/CloudFlareService.ts` (`gemma:`, `qwen:`)
- OpenWebUI `src/service/openai/OpenWebUIService.ts` (`pgpt:`, `pgrok:`, `po3:`, `pclaude:`)

Sem ferramentas: OpenRouter (`free:`, o `OpenrouterService` só as habilita quando construído com `supportTools = true`), Perplexity (`perplexity:`,
`search:`, `reasonSearch:`) e LUA Chat (`lua:`).

## Observações

- O suporte é definido pelo terceiro argumento (`supportTools`) passado ao construtor do `OpenAiService`; certifique-se de que o modelo escolhido aceita
  function calling antes de habilitá-lo.

> Para mais informações sobre o uso de ferramentas com a OpenAI, consulte a documentação oficial:
> [OpenAI Function Calling](https://platform.openai.com/docs/guides/function-calling?api-mode=chat)
