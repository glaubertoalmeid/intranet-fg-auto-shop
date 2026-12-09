# FG-CL-005 — Entrega 2.1 — Segurança e Integridade Operacional — Fechamento

Revisão do fechamento da Entrega 2 (commit `84d198b`) pelo ChatGPT Work. Escopo exclusivo FG Auto
Shop. Sem merge, deploy, alteração comercial, reprocessamento financeiro ou intervenção na VPS
nesta entrega — tudo abaixo é local, commitado, não publicado.

## Matriz de conformidade

| # | Requisito da OS | Status | Evidência |
|---|---|---|---|
| 1.1 | Registrar permanentemente no CLAUDE.md a regra de autorização para alteração em produção | ✅ Feito | [CLAUDE.md](../CLAUDE.md) — seção "Produção é sempre produção" |
| 1.2 | Preservar `cmv_occurrences` e os 9 registros existentes até decisão de Glauber | ✅ Preservado | Nenhum `DELETE`/`TRUNCATE` executado. Único acesso ao Supabase nesta etapa foi leitura (`SELECT count(*)`, `SELECT ... from products`) — ver seção "Evidência de não-intervenção" |
| 1.3 | Não executar novas alterações em produção | ✅ Cumprido | Nenhum DDL/DML executado contra produção nesta entrega — só `SELECT` |
| 1.4 | Migrações corretivas como SQL versionado, não aplicado | ✅ Feito | [supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql](../supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql) — **não aplicada** |
| 2 | Solução transacional PostgreSQL/RPC em lote, com as 9 garantias listadas | ✅ Implementado (código) / ⏳ Pendente de aplicação | 3 funções `SECURITY DEFINER` com `FOR UPDATE` na migração acima; wrapper `lib/cmv-occurrences-store.ts` com fallback seguro; ver seção "Garantias de concorrência" abaixo |
| 2.9 | Preservar processamento em lote e teto de sub-requisições do Worker | ✅ Preservado | `syncCmvOccurrences` continua uma chamada por lote de candidatos (RPC) ou um upsert em lote (fallback) — não foi introduzida nenhuma chamada por item |
| 3.1–3.3 | Revisar grants, revogar privilégios desnecessários, restringir RPC a papéis autorizados | ✅ Preparado (não aplicado) | Migração: `revoke truncate, references, trigger ... from anon, authenticated` + `grant execute ... to service_role` apenas |
| 3.4 | Vincular identidade auditável do agente à autenticação | ✅ Feito | `lib/openclaw.ts`'s `isAllowedOpenClawAgent` — allow-list fixa no código, Bearer não basta mais para assumir qualquer `agent` |
| 3.5 | Avaliar reaproveitamento do mecanismo de auth já existente | ✅ Reafirmado | Mesmo padrão Bearer de `app/api/watidy/webhook`, já adotado na Entrega 2 — mantido, documentado em [docs/CONTRATO-OPENCLAW.md](../docs/CONTRATO-OPENCLAW.md) |
| 3.6 | Validação de payload, limites de tamanho, paginação, códigos HTTP | ✅ Feito | Ver seção "Segurança — detalhe" abaixo |
| 3.7 | Não provisionar credenciais em produção | ✅ Cumprido | Allow-list de agentes é uma constante de código, não um segredo/credencial nova |
| 4.1 | Revisar cálculo de desconto percentual (sale price vs cost) | ✅ Corrigido | `lib/pricing-engine.ts`'s `suggestedListPrice()` — nova função, motor original (`calculatePrice`) intocado |
| 4.2 | Preservar motor de precificação existente | ✅ Preservado | `calculatePrice()` não foi alterada |
| 4.3 | Identificar parâmetros estimados/custos não confirmados/taxas desatualizadas | ✅ Feito | `assumptions` no corpo da resposta de `/simulate-price` + exibição em `CmvReportView.tsx` |
| 4.4 | Não apresentar margem projetada como garantia | ✅ Feito | Texto explícito "estimativa... não garantia" na resposta e na UI |
| 4.5 | Não aplicar preços comerciais | ✅ Cumprido | Rota é só simulação — nenhum `PUT /produtos` disparado |
| 5.1–5.4 | Investigar campos de peso/dimensão no Bling, sincronização atual, por que não chegam ao Supabase, correção possível | ✅ Investigado (só leitura/análise) | Ver seção "Item 5 — achados" abaixo |
| 5.5 | Priorizar amostras dos 3 produtos Nitro do piloto PUB-02/PUB-03 | ⚠️ Parcial | Os códigos `PUB-02`/`PUB-03` não existem neste repositório nem em memória desta sessão (grep sem resultado) — usei como amostra os produtos Nitro reais encontrados no catálogo Supabase (10 produtos, nome contém "Nitro"); ver tabela abaixo. Preciso que Glauber confirme/aponte os 3 específicos do piloto se forem outros |
| 5.6 | Só consultas e análise de código nesta etapa | ✅ Cumprido | Nenhum `UPDATE`/`INSERT` em `products`; nenhuma chamada Bling de escrita. Conector Bling MCP estava com token expirado durante a investigação (`invalid_grant` — mesmo problema recorrente já registrado em memória) — achados vieram de leitura no Supabase + leitura do código-fonte de 2 rotas que já fazem read-modify-write contra o Bling |
| 5.7 | Não executar sync em massa/preenchimento automático/alteração cadastral | ✅ Cumprido | — |
| 6.1 | Suíte completa, distinguindo testes unitários da suíte geral | ✅ Feito | Ver seção "Testes" abaixo |
| 6.2 | Testar concorrência/idempotência/autenticação/permissões/simulação isolado ou mockado | ✅ Feito | `tests/cmv-occurrences-store.test.mjs` (19 testes, cliente Supabase e RPC 100% simulados) |
| 6.3 | Entregáveis (commit, código+diff, SQL proposto, testes, plano de homologação, dependências Nitro) | ✅ Nesta entrega | Ver seções abaixo + commit local |

## Garantias de concorrência (item 2) — como cada uma é cumprida

Implementadas em `fn_sync_cmv_occurrences` (migração SQL, não aplicada) com fallback idêntico em
JS (`lib/cmv-occurrences-store.ts`, ativo hoje):

1. **Redetecção nunca sobrescreve status/responsável humano** — o `UPDATE` de redetecção nunca
   inclui as colunas `status`/`responsible` no `SET`; só o `INSERT` inicial as define (`'aberta'`,
   `''`).
2. **Anotações simultâneas não perdem histórico** — `SELECT ... FOR UPDATE` trava a linha antes de
   ler o array `history`, então duas chamadas concorrentes serializam (uma espera a outra) em vez
   de uma sobrescrever o array lido pela outra.
3. **Atualizações de evidência preservam a versão anterior** — nova coluna `evidence_history`
   (jsonb, append-only) recebe a evidência antiga antes de `evidence` ser sobrescrita.
4. **Contadores atômicos** — `occurrences_count = occurrences_count + 1` dentro da mesma
   transação/lock da linha, não um read-modify-write em dois passos do lado do cliente.
5. **Retries usam idempotência** — `sync_run_id` gerado uma vez por chamada POST
   (`crypto.randomUUID()`) comparado contra o `sync_run_id` da última entrada de histórico; um
   retry com o mesmo id não duplica o incremento nem a entrada de histórico (testado em
   `tests/cmv-occurrences-store.test.mjs`).
6. **Ocorrências resolvidas não reabrem automaticamente** — mesma regra do item 1: a redetecção
   nunca toca `status`, então uma ocorrência `resolvida` permanece `resolvida` até um PATCH humano.
7. **Novas recorrências diferenciadas de eventos antigos** — `evidence_history` + histórico
   cronológico preservam a distinção; o `dedup_key` não muda entre redetecções do mesmo padrão.
8. **Períodos sobrepostos não duplicam** — `dedup_key` de `recorrencia_sku_canal` deixou de incluir
   `periodStart:periodEnd` (bug corrigido em `lib/cmv-intelligence.ts`); duas consultas com janelas
   diferentes mas sobrepostas casam no mesmo registro.
9. **Recorrência conta pedidos distintos, não linhas** — `recurrenceOccurrences()` agora usa
   `Set<string>` de `sale_id` (bug corrigido); um kit com várias linhas no mesmo pedido conta 1,
   não N.

## Segurança — detalhe (item 3)

- **Identidade do agente**: `lib/openclaw.ts`'s `isAllowedOpenClawAgent()` — allow-list fixa
  (`pantera`, `senhor_barriga`). Um `agent` fora da lista recebe `403`, não `200`.
- **Payload/tamanho**: notas do OpenClaw (`note`/`diagnosis`/`suggestedAction`) e do PATCH humano
  (`note`/`responsible`) limitadas a 2000/200 caracteres — `400` acima disso.
- **Paginação**: GET de `/api/marketplaces/bling/cmv/occurrences` e
  `/api/integrations/openclaw/occurrences` agora aceitam `limit`/`offset` (máx. 200/página) e
  retornam `total` via `count: "exact"` do PostgREST, em vez de um `.limit(500)`/`.limit(fixo)`
  fixo sem paginação real.
- **Códigos HTTP**: `status`/`classification` inválidos → `400` (antes: silenciosamente
  ignorados ou só detectados no banco); agente fora da allow-list → `403` (antes: aceito como
  texto livre); ocorrência inexistente em PATCH/nota → `404` consistente nos dois caminhos
  (RPC e fallback) — corrigido um bug introduzido e já corrigido nesta própria etapa, ver
  "Nota de auto-revisão" abaixo.
- **Grants**: migração revoga `TRUNCATE`/`REFERENCES`/`TRIGGER` de `anon`/`authenticated` em
  `cmv_occurrences` e restringe `EXECUTE` das 3 funções RPC a `service_role` — não aplicada.
- **Credenciais**: nenhuma nova credencial/segredo provisionado — a allow-list é uma constante de
  código, revisável via PR, não um valor de ambiente.

**Nota de auto-revisão**: ao desenhar `fn_append_cmv_occurrence_note`/`fn_update_cmv_occurrence`
para retornar `boolean`, a primeira versão usava `false` tanto para "ocorrência não encontrada"
quanto para "nada a mudar/duplicata" — o que faria o wrapper JS devolver `404` nunca, mesmo para um
id inexistente, via o caminho RPC. Corrigido antes do fechamento: as funções agora retornam `null`
para "não encontrada", distinto de `false`. Cobertura de teste específica para essa distinção foi
adicionada (`tests/cmv-occurrences-store.test.mjs`).

## Simulação de preços (item 4)

`extraCost += cost * avgDiscountRate` modelava um desconto sobre o **preço de venda** como um termo
proporcional ao **custo** — magnitudes diferentes, já que preço de venda = custo + taxas + margem,
sempre maior que o custo. Substituído por `suggestedListPrice()`, que calcula o preço de TABELA
necessário para que, após o desconto médio, o preço líquido recebido mantenha a margem configurada:
`preçoTabela = preçoLíquidoCalculado / (1 - taxaDesconto)`. A função `calculatePrice()` do motor
original não foi tocada. A resposta da rota e a UI agora expõem explicitamente: origem do custo
(manual/catálogo/indisponível), origem das dimensões, se embalagem/custo-extra foram confirmados ou
assumidos como zero, e a data/autor da última configuração de taxas (ou se está no padrão de
fábrica) — e o texto deixa explícito que a margem é estimativa, nunca garantia.

## Item 5 — achados (Bling → Supabase, peso/dimensões)

Confirmado ao vivo no Supabase de produção (só `SELECT`): **922 produtos, 0 com
peso+largura+altura+comprimento todos preenchidos** — mesmo número já reportado na Entrega 2,
reconfirmado nesta data.

Amostra de produtos "Nitro" encontrados (busca por nome, já que `brand` está vazio nestes — ver
achado abaixo):

| SKU | Nome | brand (Supabase) | weight/width/height/length |
|---|---|---|---|
| 0000000241 | SANITIZANTE BOM AR 200ML NITRO | `""` | 0/0/0/0 |
| 0000000287 | RESTAURADOR DE PLASTICOS - RENOVEX 500ML NITRO | `""` | 0/0/0/0 |
| 258 | LIMPADOR MULTIUSO DESENGRAXANTE - HT7 500ML NITRO | `""` | 0/0/0/0 |

(Os identificadores `PUB-02`/`PUB-03` citados na OS não aparecem em nenhum arquivo deste
repositório nem em nenhuma memória desta sessão — provavelmente são códigos internos do
planejamento do ChatGPT Work, fora deste repo. Usei como amostra representativa os 3 primeiros
produtos Nitro reais do catálogo; se os 3 do piloto forem outros, preciso do SKU/nome exato deles
para repetir a mesma verificação.)

**Causa raiz identificada para largura/altura/comprimento (confiança alta — confirmada por
código, não só hipótese):** `lib/products.ts`'s `mapProduct()` lê `p.largura`, `p.altura` e
`p.profundidade` como campos **soltos** no nível raiz do produto:

```ts
width:num(p.largura),height:num(p.altura),length:num(p.profundidade||p.comprimento),
```

Mas o schema real da API do Bling v3 aninha esses campos sob um objeto `dimensoes` — confirmado por
**duas rotas administrativas já existentes e independentes** neste mesmo repositório, que fazem
leitura completa de um produto (`GET /produtos/{id}`) e precisam devolver o payload inteiro de
volta (Bling não tem PATCH parcial):

- `app/api/admin/update-bling-product-cost/route.ts:26`: `dimensoes:detail.dimensoes`
- `app/api/admin/set-bling-brand/route.ts:30`: `dimensoes:detail.dimensoes`

Ambas tratam `dimensoes` como um objeto a ser repassado inteiro, nunca como `largura`/`altura`/
`profundidade` soltos. Isso **explica totalmente e por si só** o 0/922 de largura/altura/
comprimento, independente de qualquer lacuna de cadastro no Bling: mesmo que o Bling tivesse esses
valores preenchidos para todo produto, o código atual nunca os leria, porque procura no lugar
errado do objeto.

**Peso (`weight`) é um caso diferente, não totalmente resolvido nesta etapa (confiança média):**
`mapProduct()` lê `p.pesoBruto||p.pesoLiquido` como campos soltos — e isso **bate** com o schema
real (as duas rotas acima também tratam `pesoLiquido`/`pesoBruto` como campos soltos, não aninhados
sob `dimensoes`). Então o mapeamento em si parece correto para peso. Duas hipóteses concorrentes
para por que ainda assim está 0/922, que não pude desambiguar nesta etapa:

1. O endpoint de **listagem em lote** (`GET /produtos?pagina=N&limite=100`, usado por
   `syncAllProducts()`) devolve um schema reduzido que omite `pesoBruto`/`pesoLiquido` — o mesmo
   padrão já documentado no próprio código (`lib/products.ts:47-48`) para `marca`/`categoria`, que
   só vêm completos no `GET /produtos/{id}` individual.
2. O cadastro no Bling genuinamente nunca teve peso preenchido para nenhum produto — uma lacuna de
   dado na origem, não um defeito de sincronização.

**Não consegui confirmar qual das duas é a causa real nesta etapa**: o conector MCP do Bling usado
para checar isso ao vivo estava com token expirado (`invalid_grant` — mesmo problema recorrente já
registrado em memória, não é algo que eu resolva sozinho) no momento da investigação. Fica como
impedimento técnico real para fechar esse ponto, não uma omissão deliberada.

**Qual correção poderia alimentar o catálogo existente (proposta, não aplicada)**:
- Width/height/length: trocar `p.largura`/`p.altura`/`p.profundidade` por
  `record(p.dimensoes).largura`/`.altura`/`.profundidade` em `mapProduct()` — mudança de 1 linha,
  mas é uma alteração de código de sincronização, fora do "somente consultas e análise" desta
  etapa; proponho para autorização explícita em uma próxima entrega.
- Peso: primeiro confirmar com uma chamada real a `GET /produtos/{id}` (não a listagem) se o campo
  vem preenchido lá — só depois decidir entre "ler do detalhe por produto" (custa 1 sub-requisição
  extra por produto, relevante para o teto do Worker) ou "aceitar que é lacuna de cadastro, fora do
  controle do código".
- Em qualquer dos dois casos: **nenhuma sincronização em massa, preenchimento automático ou
  alteração cadastral foi executada nesta etapa**, conforme a restrição explícita da OS.

## Testes

Suíte específica desta entrega (mock completo, sem tocar produção):
`node --test tests/cmv-occurrences-store.test.mjs` → **19/19 passando** — cobre: criação,
preservação de status/responsável na redetecção, preservação de evidência anterior, idempotência
de `sync_run_id` (retry não duplica / run id diferente aplica normalmente), fallback RPC-ausente
com as mesmas garantias, erro de RPC genuíno propaga (não mascarado como fallback), nota
OpenClaw (duplicata/primeira vez/ocorrência inexistente) nos dois caminhos, PATCH humano
(mudança real/"nada mudou"/ocorrência inexistente) nos dois caminhos.

Suíte geral do projeto: `node --test tests/*.mjs` → **127/127 passando** (inclui os 19 acima + os
68 de `tests/cmv-client.test.mjs`, incluindo os 5 novos testes de `suggestedListPrice` e os 3 de
recorrência por pedido distinto, + as suítes pré-existentes de Watidy/OpenClaw-dedup/cost-endpoint/
rendered-html).

`npm run build` → sucesso, artefato validado (ESM Worker `default.fetch` + hosting manifest
presentes).

`npx eslint .` → 106 problemas (89 erros, 17 warnings) — **idêntico ao baseline já estabelecido**
antes desta entrega (nenhuma regressão introduzida; todos pré-existentes em arquivos não tocados
nesta etapa, ex. `lib/leads.ts`, `app/watidy/page.tsx`).

## Plano seguro de homologação (aplicação futura da migração)

A migração SQL (`20261209160000_cmv_occurrences_concurrency_and_security.sql`) **não foi aplicada
em produção** — segue proposta, versionada, aguardando autorização específica de Glauber, conforme
a OS. Quando autorizada:

1. **Ordem de aplicação não importa para o código já commitado**: `lib/cmv-occurrences-store.ts`
   tenta a RPC primeiro e cai automaticamente no caminho antigo (idêntico ao que já roda hoje) se a
   função ainda não existir — não há necessidade de coordenar deploy de código com aplicação de
   migração. O código pode ir para produção antes, durante ou depois da migração, sem janela de
   quebra.
2. **Aplicar a migração isoladamente primeiro**, fora de qualquer deploy de código, e confirmar via
   `list_migrations`/`execute_sql` (leitura) que as 3 funções e a coluna nova existem e que os
   grants/revokes foram aplicados como esperado.
3. **Verificar os 9 registros existentes continuam intactos** (`select count(*), status, id from
   cmv_occurrences` antes e depois) — a migração só faz `ALTER TABLE ADD COLUMN IF NOT EXISTS` e
   `CREATE OR REPLACE FUNCTION`/`REVOKE`/`GRANT`, nenhum DML contra linhas existentes.
4. **Smoke test manual pós-aplicação** (não automatizado, porque depende do banco real): 1 POST de
   sync com uma ocorrência já existente (confirmar `viaRpc:true` na resposta e que status/
   responsável não mudaram), 1 PATCH humano, 1 nota OpenClaw — todos contra um registro de teste
   dedicado, não um dos 9 reais, para não gerar ruído na fila real.
5. **Rollback documentado** (não executado): já descrito dentro do próprio arquivo de migração —
   `DROP FUNCTION`/reverter grants — a ser executado manualmente só se o smoke test falhar.

Este projeto não tem ambiente de homologação separado (regra agora registrada no CLAUDE.md) — por
isso o smoke test do passo 4 precisa ser feito com dado de teste dedicado dentro do próprio banco
de produção, nunca contra os 9 registros reais.

## Evidência de não-intervenção em produção

Único acesso ao Supabase de produção nesta etapa foi leitura, para evidência do item 5:
- `select count(*), count(*) filter (where weight>0 and height>0 and width>0 and length>0) from products;`
- `select ... from products where name ilike '%nitro%' ... limit 10;`

Nenhum `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/DDL foi executado contra o Supabase ou o D1 de
produção nesta entrega. A migração SQL foi escrita como arquivo no repositório e não aplicada.

## Commit local

Este fechamento, junto com todo o código desta entrega, está no commit local (ver `git log` após
este arquivo ser commitado) — diff completo disponível via `git show`/`git diff` contra
`84d198b`.
