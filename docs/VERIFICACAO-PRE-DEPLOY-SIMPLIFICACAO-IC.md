# Verificação pré-deploy — Simplificação da Inteligência Comercial

Status: **verificação apenas, nenhum deploy executado**. Checklist pedido por Glauber antes de
autorizar a publicação.

## 1. Branch atual

`feature/fg-gestao-suprimentos-sprint02` (mesma branch usada desde o Sprint 02 — ainda não houve
merge pra `main`).

## 2. Commit atualmente publicado em produção

**`9f0ac2a`** (versão de Worker `b1b904c7-107c-48f4-94d5-62206c88a310`), confirmado por
`npx wrangler deployments status --name intranet-fg-auto-shop`, que mostra a versão ativa 100%
como `3070e73d-...` — essa é uma implantação do tipo **"Secret Change"** (mudança só de secret/
binding, sem novo código), criada em cima da mesma base de código de `b1b904c7`/commit `9f0ac2a`.
Ou seja: **o código em produção hoje é exatamente o de `9f0ac2a`**, independente das trocas de
secret feitas depois (inclusive a credencial do Pantera).

Confirmado também que os 3 commits locais depois de `9f0ac2a` (`341cb27`, `1730e28`, `0370aec`) só
alteram `docs/FG-GESTAO-SUPRIMENTOS-SPRINT02-DEPLOY.md` — nenhum mexe em código. Então o HEAD atual
da branch (`0370aec`) ainda é **código-idêntico** ao que está em produção.

## 3. Commits e arquivos que entrariam no próximo deploy

**Nenhum commit novo existe ainda** — as mudanças desta etapa estão só na árvore de trabalho
(working tree), não commitadas:

```
 M app/IntelligenceView.tsx   (simplificação IC: oculta "Concorrentes" e "Estoque e compras")
 M app/Intranet.tsx           (remoção de "Atendimentos e Leads" do menu lateral — entrega anterior)
?? docs/ANALISE-INTELIGENCIA-COMERCIAL-X-SUPRIMENTOS.md
?? docs/FIN-01-DIAGNOSTICO-SHOPEE-CMV.md
?? docs/PROPOSTA-SIMPLIFICACAO-IC-SUPRIMENTOS.md
```

Os 3 arquivos `.md` novos são só documentação (não entram no bundle do Worker). **Os únicos dois
arquivos de código que mudariam o comportamento em produção são `app/IntelligenceView.tsx` e
`app/Intranet.tsx`** — diff completo já apresentado na mensagem anterior desta conversa (11
inserções/5 remoções em IntelligenceView; 1 remoção em Intranet). Nenhuma migração de banco, nenhum
secret, nenhuma mudança de permissão está envolvida.

## 4. Confirmação — nenhuma alteração incompleta/não autorizada do FIN-01

Confirmado por `git status`: **nenhum arquivo relacionado ao FIN-01 está modificado** —
`app/api/marketplaces/shopee/cmv-fees/route.ts`, `app/api/marketplaces/bling/cmv/route.ts` e
`app/CmvReportView.tsx` continuam exatamente como estão em produção. A correção do FIN-01
permanece só documentada (diagnóstico + plano), nunca codificada, como já reportado — nada daquela
investigação seria publicado neste deploy.

## 5. Confirmação — nenhuma outra demanda pendente seria publicada involuntariamente

`git status --short` lista exatamente os 2 arquivos de código acima e os 3 documentos novos — nada
mais. Não há nenhum outro arquivo modificado, de nenhuma outra frente de trabalho, pendente na
árvore de trabalho desta branch.

## 6. Remoção de "Atendimentos e Leads" — está incluída?

**Sim.** A remoção (`app/Intranet.tsx`, linha removida do array `nav`) já está na árvore de
trabalho desde a entrega anterior e **seria publicada junto** neste mesmo deploy, já que as duas
mudanças estão na mesma branch/árvore não commitada. Essa remoção já havia sido verificada
(`tsc`/`eslint` limpos) mas **nunca chegou a ser publicada** — então este seria o primeiro deploy
real dela, junto com a simplificação de IC.

## 7. TypeScript e build de produção

- **`npx tsc --noEmit -p tsconfig.json`**: roda com erros, mas **nenhum nos dois arquivos alterados**
  (`app/IntelligenceView.tsx`, `app/Intranet.tsx`) — ver seção 8 para a lista completa dos erros
  pré-existentes e por que não bloqueiam o build real.
- **`npm run build`** (vinext/vite, o build real usado em produção): **concluído com sucesso**,
  sem nenhum erro — `Build complete. Run 'vinext start' to start the production server.` seguido de
  `Validated Sites artifact: ESM Worker default.fetch and hosting manifest are present.` Todas as
  rotas de API foram listadas e compiladas, incluindo as páginas afetadas.

## 8. Erros pré-existentes (não bloqueiam o build, não relacionados a esta mudança)

O `tsc --noEmit` isolado relata ~40 erros espalhados por arquivos que **esta entrega não tocou**:
`app/CmvReportView.tsx`, `app/CnpjLookupView.tsx`, `lib/leads.ts`, `lib/shopee-publish.ts`,
`db/runtime.ts`, `worker/index.ts`, `app/api/marketplaces/bling/products/route.ts`,
`app/api/marketplaces/shopee/metrics-lookup/route.ts`,
`app/api/marketplaces/shopee/publish/route.ts`, `app/api/tasks/route.ts`,
`lib/supabase.ts`. A maioria é da mesma natureza do erro já catalogado anteriormente nesta sessão
(`app/Intranet.tsx(69,36)`/`app/ReturnsCenterView.tsx(307,16)`: `ImportMeta.env`) — o `tsc` isolado
não carrega os tipos do Cloudflare Workers/Vite que o build real usa (por isso `D1Database`,
`R2Bucket`, `Fetcher` e `cloudflare:workers` aparecem como "não encontrados" só nessa checagem
isolada, mas **não** no build de verdade, que passou limpo). Nenhum desses erros está nos dois
arquivos desta entrega.

## 9. Procedimento de rollback

Esta mudança **não envolve migração de banco** (D1 ou Supabase) — é só código de interface. Isso
simplifica o rollback ao caso mais simples possível:

1. **Rollback imediato via Cloudflare**: `npx wrangler rollback --name intranet-fg-auto-shop` (ou
   `wrangler deployments status`/`list` pra identificar a versão anterior e usar
   `wrangler rollback <version-id>`), voltando pro código hoje em produção (`9f0ac2a` /
   `3070e73d` de binding). Como não há migração, o rollback é instantâneo e sem risco de dado —
   nenhuma tabela, coluna ou secret muda neste deploy.
2. Nenhuma ação em Supabase ou D1 é necessária em nenhuma direção (nem antes, nem depois, nem num
   eventual rollback).
3. Se o rollback for necessário, nenhuma automação (Pantera/OpenClaw) ou integração marketplace é
   afetada — nenhum contrato de API muda nesta entrega.

## Resumo objetivo

| Verificação | Resultado |
|---|---|
| Branch | `feature/fg-gestao-suprimentos-sprint02` |
| Commit em produção | `9f0ac2a` (versão `b1b904c7`; secret binding atualizado depois, código inalterado) |
| Mudanças a publicar | 2 arquivos de código (`IntelligenceView.tsx`, `Intranet.tsx`), ainda não commitados |
| FIN-01 | Nenhuma alteração de código presente — confirmado |
| Outras demandas pendentes | Nenhuma — só os 2 arquivos acima + 3 documentos |
| "Atendimentos e Leads" | Incluída neste deploy (pendente de publicação desde a entrega anterior) |
| `tsc` | Erros pré-existentes, nenhum nos arquivos alterados |
| `npm run build` | Sucesso, sem erros |
| Migração de banco | Nenhuma — rollback trivial |
| Pantera / atendimento IA / integrações / permissões | Preservados — nenhum tocado nesta mudança |

**Publicação tecnicamente pronta.** Não executei o deploy — aguardando autorização final de
Glauber. Se autorizado, o passo seguinte seria: `git add`/`git commit` dos 2 arquivos de código (e,
se Glauber quiser, dos 3 documentos), e então `CLOUDFLARE_API_TOKEN=... bash scripts/deploy-cloudflare.sh`.
