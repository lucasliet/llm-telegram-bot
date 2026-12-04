# Instruções para Claude Code

## Detecção de ambiente Claude Code Web

Para verificar se está rodando no Claude Code Web (ambiente remoto em nuvem):

```bash
# A variável CLAUDE_CODE_ENTRYPOINT será "remote" no ambiente web
[ "$CLAUDE_CODE_ENTRYPOINT" = "remote" ] && echo "Claude Code Web"
```

## Ambiente no Claude Code Web

O projeto usa Node.js 22, npm, Wrangler, Biome e Vitest; não há mais Deno. O ambiente web já vem com Node.js:

```bash
npm ci
npm run verify   # lint, tipos, testes com cobertura e empacotamento do worker
```

> **Nota:** O acesso de rede do ambiente depende da política configurada. Com a política padrão, `registry.npmjs.org` e `npm.jsr.io` (usado pelos pacotes
> `@std/*` e `@lucasliet/textcompress`, veja o `.npmrc`) são alcançáveis. Os testes rodam no workerd local e não precisam de rede nem de credenciais; os lembretes usam o Durable Object `ReminderScheduler` (SQLite, sem cron), testado com `runInDurableObject` e `runDurableObjectAlarm` de `cloudflare:test`.

## Formatação

- Use `npm run format` (Biome) para formatar e aplicar as correções seguras; `npm run lint` apenas verifica
- O Biome cobre `src/`, `tests/`, `scripts/` e os arquivos `.ts`/`.json`/`.jsonc` da raiz (veja `biome.json`); Markdown e YAML não são formatados

## System One

Os testes da camada System One (Clef/Clairic) usam fakes injetados com `setSystemOneBinding` e não precisam de rede. A flag `SYSTEM_ONE_ENABLED=false` desliga a camada
(detalhes em [AGENTS.md](./AGENTS.md)).

## Referência do projeto

Consulte o [AGENTS.md](./AGENTS.md) para diretrizes completas do repositório.
