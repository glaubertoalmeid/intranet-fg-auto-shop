# FG Auto Shop — Release consolidada: Central de Devoluções Rev02 + Gestão de Rentabilidade

- **Data:** 2026-12-10
- **Natureza:** preparação de release. **Nenhum deploy, migração aplicada em produção,
  alteração de dado de produção, alteração de credencial, alteração de preço/cadastro ou
  merge na `main` foi executado.** Tudo abaixo está pronto e versionado, aguardando a
  autorização definitiva de Glauber.
- **Branches que esta sessão criou** (nenhuma enviada ao GitHub — só locais, por enquanto):
  `backup/dre-other-fees-incompleto` (item 1) e `release/fg-intranet-devolucoes-rentabilidade`
  (item 2). `main` permanece intacta em `1419be5`, sem nenhum commit novo.

---

## 1. Preservação do trabalho inacabado da DRE (FIN-01A)

O stash de 08/12/2026 (`stash@{0}`, "FIN-01A WIP other_fees na DRE, sem deploy") foi recuperado
para a branch `backup/dre-other-fees-incompleto` (commit `7a5194c`, criada a partir de `6206f59`
— o commit em que o stash foi originalmente feito) via `git stash apply` (não `pop`), para que
o stash original continuasse existindo. **Confirmado**: `git stash list` ainda mostra
`stash@{0}` intacto depois da operação.

**Correção em relação ao levantamento anterior**: ao reabrir o conteúdo, ele se mostrou mais
completo do que a inspeção anterior (feita só por `git show --stat` no commit sintético do
stash) sugeria — **não há marcador de conflito de merge não resolvido** dentro dos arquivos
(confirmado por busca de `<<<<<<<`/`=======`/`>>>>>>>` literal, vazio). O módulo
`lib/dre-other-fees.ts` **existe de fato** (como arquivo não rastreado dentro do stash, não
como referência a algo inexistente) — é uma função pura, sem I/O, com 3 testes próprios em
`tests/dre-other-fees.test.mjs`, **todos passando isoladamente** (verificado agora:
`node --test tests/dre-other-fees.test.mjs` → 3/3). Lint também limpo nos 4 arquivos
(`npx eslint` → 0 problemas).

**Por que, mesmo assim, não entra na release** (confirmando a avaliação anterior no ponto que
importa): o código consome e grava a coluna `cmv_sales.other_fees_status`, que **não existe**
no banco de produção — nem como migração aplicada, nem como arquivo SQL versionado no
repositório (só é citada em comentário dentro do próprio código). Rodar como está contra
produção quebraria em runtime: a leitura em `app/api/marketplaces/bling/dre/route.ts` (select
da coluna inexistente) e a escrita em `app/api/marketplaces/shopee/cmv-fees/route.ts`
(`.update()` com a coluna inexistente) falhariam ambas contra o Postgres real. Por instrução
explícita desta etapa, **não escrevi essa migração nem completei o trabalho** — só preservei o
que já existia.

**Pendência registrada para avaliação futura**: decidir, numa etapa própria (fora desta
release), se esse trabalho (separar desconto comercial de Loja PDV de resíduo de taxa Shopee no
DRE gerencial) deve ser finalizado — exigiria escrever e aplicar `alter table cmv_sales add
column other_fees_status text` como sua própria migração — ou descartado deliberadamente.

---

## 2. Release consolidada

### 2.1 Reconfirmação da versão ativa

Antes de criar a branch, reconfirmei a versão em produção pela mesma técnica do levantamento
anterior (inspeção do bundle JS público, sem credenciais): o arquivo
`Intranet-D0lIjfeB.js` segue com o mesmo tamanho (247.350 bytes) e a mesma assinatura de
conteúdo (`"Central de Devoluções"` presente, `"Gestão de Rentabilidade"` ausente,
`"Rentabilidade e CMV"` presente) — **produção não mudou desde o levantamento anterior**,
confirmado em `deploy-prod/devolucoes-v1` @ **`2ac78cd`**.

### 2.2 Branch e commit candidato

```
Branch: release/fg-intranet-devolucoes-rentabilidade
Base:   2ac78cd  (deploy-prod/devolucoes-v1 — produção atual)
Candidato final: f21e7d0
```

Construída em 2 merges sobre a base de produção, nessa ordem:

1. `c0098e1` — Merge de `fix/devolucoes-pos-homologacao` (Central de Devoluções Rev02). Avanço
   direto, **sem conflito** — Rev02 não toca nenhum arquivo em comum com a base de produção
   além dos seus próprios 4 arquivos (`app/ReturnsCenterView.tsx`, `lib/returns-client.ts`,
   `tests/returns-client.test.mjs`, `docs/FG-CL-004-CORRECOES-POS-HOMOLOGACAO.md`).
2. `f21e7d0` — Merge de `dev-03/gestao-rentabilidade` (Gestão de Rentabilidade completa,
   FG-CL-005 + FIN-01 Rev01). **4 conflitos**, todos em `app/Intranet.tsx` (produção trocou o
   sistema de ícones do menu e adicionou a entrada "Central de Devoluções" nas mesmas linhas em
   que Rentabilidade renomeou o rótulo do módulo "Rentabilidade e CMV" → "Gestão de
   Rentabilidade") — resolvidos preservando as duas entregas lado a lado (nav, título da
   página, classe de layout full-page, breadcrumb de permissões). `app/globals.css` mesclou sem
   nenhum conflito.

Nenhum merge na `main` foi realizado — `main` segue em `1419be5`, sem commits novos.

### 2.3 Funcionalidades incorporadas

**45 arquivos alterados, 5.391 inserções, 168 remoções**, em relação à base de produção.

**Central de Devoluções Rev02:**
- Regra de "vencido"/"vencendo" unificada entre painel e lista de casos.
- Valor financeiro separado em 3 números distintos (nominal total, nominal de casos ativos,
  confirmado/conciliado) em vez de um "valor envolvido" único.
- Tradução para português dos status já confirmados contra documentação oficial (ML/Shopee),
  preservando o código original do marketplace entre parênteses.

**Gestão de Rentabilidade (FG-CL-005 + FIN-01 Rev01):**
- Renomeação e modernização do módulo ("Rentabilidade e CMV" → "Gestão de Rentabilidade" /
  "Central de Rentabilidade e Repasse").
- Fila operacional de ocorrências com contrato de integração OpenClaw (agentes Pantera e Senhor
  Barriga) — leitura e anotação de ocorrências, nunca mudança de status comercial pelo agente.
- Segurança e integridade de concorrência da fila (RPCs atômicas, histórico de evidências
  preservado, contadores atômicos, idempotência de retry por `sync_run_id`).
- Identidade do agente OpenClaw vinculada à credencial de autenticação (não mais a um campo
  livre do corpo da requisição) quando um segredo dedicado por agente estiver configurado.
- Política comercial aprovada por canal: margem de contribuição ideal 15% (Mercado Livre,
  Shopee) vs. markup 50% sobre custo (Loja PDV, NuvemShop) — 2 métodos de formação de preço
  distintos, cada canal com o seu.
- 6 métricas novas de preço/margem na tela de simulação.
- Nova classificação de ocorrência "aumento de custo".
- Correção de UI que evita que o `margin_min`/`margin_ideal` zerado (placeholder) do NuvemShop
  seja lido como margem de contribuição aprovada.

### 2.4 Resultado dos testes consolidados

```
node --test tests/*.test.mjs
  tests 240
  pass  240
  fail  0
```

**240/240 passam**, incluindo as suítes de Devoluções (base + Rev02), Rentabilidade, DRE base e
Watidy. Nenhum teste quebrado pela combinação das duas entregas.

### 2.5 Lint e build

```
npm run build  →  Build complete. Validated Sites artifact: ESM Worker default.fetch
                   and hosting manifest are present.
npx eslint . --ignore-pattern dist --ignore-pattern .next
  →  106 problems (89 errors, 17 warnings)
```

**Sem regressão de lint**: rodei o mesmo comando, com os mesmos filtros de `package.json`'s
`npm run lint`, contra a própria produção (`2ac78cd`, checkout temporário, só leitura, voltei
imediatamente para a release depois) e obtive **exatamente os mesmos 106 problemas (89 erros,
17 avisos)** — é a baseline pré-existente da base de código, não algo introduzido por esta
consolidação. (A primeira tentativa, sem os filtros corretos, contou 3.201 problemas porque
incluiu por engano a pasta `dist/` gerada pelo build rodado minutos antes — corrigido ao
reproduzir exatamente o comando de `npm run lint`.)

### 2.6 Preservação das funcionalidades existentes em produção

Verificado por diff direto entre `2ac78cd` e a release, arquivo por arquivo:

| Área | Resultado |
|---|---|
| DRE (`app/api/marketplaces/bling/dre/`, `dre-sync/`) | **Zero diferença** — bytes idênticos aos de produção. |
| Watidy (`app/api/watidy/`, `lib/watidy/`, `app/watidy/`) | **Zero diferença** — bytes idênticos aos de produção. |
| Permissões (`lib/auth.ts`) | **Zero diferença** — `PERMISSIONS`, `requirePermission`, `role==="master"` idênticos. |
| Integrações Bling/ML/Shopee/NuvemShop (`lib/bling.ts`, `lib/mercado-livre.ts`, `lib/shopee.ts`, `lib/nuvemshop.ts`) | **Zero diferença.** |
| `worker/index.ts` | Só mudanças aditivas: 2 variáveis de ambiente novas e opcionais (`OPENCLAW_API_KEY_PANTERA`/`OPENCLAW_API_KEY_SENHOR_BARRIGA`), `try/catch` mais defensivo nos 3 crons existentes. Nenhuma credencial, binding ou rota de OAuth existente é removida ou renomeada. |

A Central de Devoluções (base, já em produção) continua presente e funcionando — a Rev02 só
estende os mesmos arquivos, não os substitui.

### 2.7 Compatibilidade da migração da Gestão de Rentabilidade

Duas migrações, ambas **ainda não aplicadas**, sem sobreposição de tabela entre si:

**(a) `supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql`**
— adiciona `evidence_history jsonb` à tabela `cmv_occurrences` **já existente** em produção
(migração `20261209155452_create_cmv_occurrences` já aplicada) e cria 3 funções RPC
(`fn_sync_cmv_occurrences`, `fn_append_cmv_occurrence_note`, `fn_update_cmv_occurrence`) com
bloqueio de linha (`for update`), preservação estrutural de `status`/`responsible` humanos (as
funções de sincronização automática nunca incluem essas colunas no `UPDATE SET`) e idempotência
de retry via `sync_run_id`. **Nenhum `CREATE TABLE`** — confirmado por busca no arquivo e em
todo o diretório de migrações: a tabela é reaproveitada, nunca duplicada. O próprio código das
rotas (`app/api/marketplaces/bling/cmv/occurrences/route.ts`,
`app/api/integrations/openclaw/occurrences/route.ts`) tem fallback automático pro comportamento
antigo caso as funções RPC ainda não existam — por isso é seguro publicar o código desta
release antes desta migração ser aplicada (a ordem inversa também funciona).

**(b) `supabase/migrations/20261210120000_cmv_margin_config_pricing_method.sql`** — adiciona
`pricing_method text` e `markup_ideal numeric` à tabela `cmv_margin_config` **já existente**.
Não sobrescreve `tax_rate`/`margin_min`/`margin_ideal` de canais já configurados (não aparecem
no `ON CONFLICT ... DO UPDATE SET`). Constraint `UNIQUE(channel)` completa (não parcial) já
confirmada via `pg_constraint` em sessão anterior — o `ON CONFLICT (channel)` do `INSERT` é
idempotente, pode ser reaplicada sem duplicar linhas. Compatível com a versão de código hoje em
produção, que faz `select("*")` (ignora colunas desconhecidas) e nunca grava
`pricing_method`/`markup_ideal` no seu próprio `PUT` (não reseta os valores novos).

### 2.8 Reuso da tabela `cmv_occurrences` sem duplicação

**Confirmado, não só assumido**: busquei por qualquer `CREATE TABLE` envolvendo
`cmv_occurrences` em todo `supabase/migrations/` — só existe uma, a já aplicada
(`20261209155452_create_cmv_occurrences`). A migração desta release (2.7a) e todo o código da
fila (`lib/openclaw.ts`, as duas rotas de ocorrências) operam exclusivamente via `ALTER TABLE`,
`INSERT`/`UPDATE`/`SELECT` e funções RPC sobre essa mesma tabela — nunca recriam, nunca
duplicam.

### 2.9 Componentes do Pantera ainda pendentes de implantação/configuração

O código da fila (item 2.3) está pronto, mas **3 coisas continuam fora do alcance desta
release**, nenhuma delas de código:

1. **O segredo compartilhado `OPENCLAW_API_KEY`** precisa ser provisionado via `wrangler
   secret put OPENCLAW_API_KEY` no Worker de produção. Sem ele, `openClawConfig()` retorna
   string vazia e **toda** autenticação OpenClaw falha (`verifyOpenClawRequestToken` exige pelo
   menos 32 caracteres) — ou seja, sem este passo, nenhuma chamada do Pantera funciona, mesmo
   depois do deploy do código.
2. **Os segredos dedicados por agente** (`OPENCLAW_API_KEY_PANTERA`,
   `OPENCLAW_API_KEY_SENHOR_BARRIGA`) são opcionais, mas recomendados — sem eles, a identidade
   de quem está escrevendo uma nota cai no "modo transitório" (segredo compartilhado + campo
   `agent` do corpo da requisição, sem vínculo de autenticação real), documentado como tal no
   próprio código (`lib/openclaw.ts`) e em `docs/CONTRATO-OPENCLAW.md`.
3. **A configuração do lado do próprio agente Pantera/OpenClaw (na VPS)** — apontar para os
   endpoints novos e enviar o header `Authorization: Bearer <segredo>` correto. Isso está
   explicitamente fora do código deste repositório (comentário em `lib/openclaw.ts`: "nenhum
   agente foi modificado na VPS").

Nenhum desses 3 passos foi executado nesta sessão — são ações de credencial/infraestrutura, e
provisionar segredos de produção é exatamente o tipo de ação que esta etapa não deve realizar
sem autorização separada.

---

## 3. Preparação para implantação

### 3.1 Branch e commit definitivo candidato

```
release/fg-intranet-devolucoes-rentabilidade @ f21e7d0b05c897ee07a369d46930e485225d7c70
base: deploy-prod/devolucoes-v1 @ 2ac78cd1e8c8e85e588a48774f45160663d6088e
```

### 3.2 SQL da migração

Os 2 arquivos completos já estão versionados no repositório, inalterados por esta sessão:
- `supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql`
- `supabase/migrations/20261210120000_cmv_margin_config_pricing_method.sql`

Nenhuma delas foi aplicada. Nenhuma `CREATE TABLE` — ambas são `ALTER TABLE` + funções/dados
aditivos, sem risco de sobrescrever ou apagar registro existente (detalhado em 2.7).

### 3.3 Procedimento de backup do Supabase

Mesma ressalva honesta já registrada na verificação pré-implantação anterior: **esta sessão não
tem acesso de leitura ao painel do Supabase para confirmar o plano/política de PITR em vigor.**
Antes de aplicar qualquer migração, peço que Glauber confirme no painel (Database → Backups)
que existe um snapshot/PITR recente, ou solicite um backup manual antes de prosseguir.

### 3.4 Sequência de implantação recomendada

1. Confirmar o backup do Supabase (3.3).
2. Aplicar as 2 migrações (2.7a e 2.7b) — podem ser aplicadas em qualquer ordem entre si
   (tabelas diferentes) e em qualquer ordem em relação ao passo 3 (código com fallback seguro).
3. Fazer merge/deploy do código desta release (`release/fg-intranet-devolucoes-rentabilidade`)
   para produção via `scripts/deploy-cloudflare.sh`.
4. Validar manualmente: Central de Devoluções (status traduzidos, valores separados), os 4
   canais de margem na tela de Gestão de Rentabilidade, a fila de ocorrências (sem Pantera ainda
   — só a UI/API respondendo).
5. Quando autorizado separadamente: provisionar os segredos OpenClaw (2.9) e configurar o agente
   Pantera na VPS — este passo é independente dos passos 1-4 e pode acontecer depois, sem
   bloquear o restante da release.

### 3.5 Procedimento de rollback

**Código**: reverter o deploy para o commit de produção anterior (`2ac78cd`) — nenhuma tela
hoje em produção depende de qualquer arquivo novo desta release, reversão é limpa.

**Migração `cmv_occurrences` (2.7a)**: a própria migração já inclui o SQL de rollback completo
no seu rodapé (`drop function`/`drop column`/restaura `grant` de anon/authenticated) — seguro
porque o código tem fallback pro caminho antigo.

**Migração `cmv_margin_config` (2.7b)**:
```sql
alter table public.cmv_margin_config
  drop column if exists pricing_method,
  drop column if exists markup_ideal;
-- opcional, só se quiser remover também as 2 linhas novas (Shopee/NuvemShop) inseridas por ela:
-- delete from public.cmv_margin_config where channel in ('NuvemShop') and updated_by='FIN-01 Gestão de Rentabilidade Rev01';
```

### 3.6 Roteiro de homologação pós-deploy pelo Pantera

1. Confirmar que `OPENCLAW_API_KEY` foi provisionado (`wrangler secret list` mostra a chave,
   sem expor o valor).
2. Com o segredo em mãos (fora deste repositório/sessão), fazer uma chamada de teste
   `GET /api/integrations/openclaw/occurrences` com `Authorization: Bearer <segredo>` e
   confirmar `200` com a lista de ocorrências abertas.
3. Provisionar (se desejado) os segredos dedicados por agente e repetir o teste, confirmando
   que a resposta/histórico passa a registrar `viaDedicatedCredential:true`.
4. Testar uma anotação (`POST` de nota) pelo agente Pantera real e confirmar no histórico da
   ocorrência (`app/CmvReportView.tsx`, fila de ocorrências) que a entrada aparece atribuída a
   `openclaw:pantera`, sem alterar `status`/`responsible` (essas colunas continuam só editáveis
   pela rota humana `PATCH`).
5. Validar que uma redetecção (nova sincronização da inteligência financeira encontrando a
   mesma ocorrência) **não** reabre uma ocorrência já marcada como resolvida por um humano —
   é a garantia estrutural da migração 2.7a, vale confirmar no ambiente real.

---

## 4. Restrições observadas nesta sessão

Nenhum deploy, nenhuma migração aplicada em produção, nenhuma alteração de dado de produção,
nenhuma alteração de credencial, nenhuma alteração de preço/cadastro, nenhum merge na `main`,
nenhum desenvolvimento novo (toda a "Gestão de Rentabilidade" e a "Central de Devoluções Rev02"
já existiam, prontas, em branches próprias — esta etapa só as consolidou) e o stash original de
FIN-01A não foi descartado. Aguardando autorização definitiva de Glauber para seguir com a
sequência da Seção 3.4.
