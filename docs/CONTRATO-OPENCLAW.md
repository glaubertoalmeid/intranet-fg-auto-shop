# Contrato de integração — OpenClaw (Pantera / Senhor Barriga)

FG-CL-005 Entrega 2, item 5. Versão 1 — leitura + anotação auditável, sem alteração comercial.
Atualizado na Entrega 2.1, item 3 (segurança): identidade do agente agora é restrita a uma
allow-list no servidor (não mais texto livre), GET é paginado, e campos de texto têm limite de
tamanho. Atualizado de novo na Entrega 2.1-validação: suporte (não provisionado) a credencial
dedicada por agente, e a rota de escrita passou a **bloquear** (`503`) em vez de usar o caminho
antigo inseguro quando a RPC transacional ainda não está aplicada. Ver seções "Autenticação" e
"Endpoints" abaixo para o que mudou.

## Escopo desta etapa

Este contrato cobre **apenas** a fila operacional de investigação financeira (`cmv_occurrences`,
aba "Alertas e ações" de Gestão de Rentabilidade). Ele permite que um agente OpenClaw
(Pantera, Senhor Barriga ou outro identificado pelo parâmetro `agent`):

- **Leia** as ocorrências detectadas (diagnóstico, evidências, status, histórico).
- **Registre uma nota auditável** (observação, diagnóstico sugerido, ação sugerida) no histórico
  de uma ocorrência específica.

Ele **não permite**, nesta etapa, e por decisão explícita da OS:

- Mudar `status` ou `responsible` de uma ocorrência — isso é exclusivo da pessoa, via PATCH em
  `/api/marketplaces/bling/cmv/occurrences` (rota humana, autenticada por sessão).
- Qualquer reajuste de preço real, publicação em marketplace ou outra ação comercial automática.
- Criar, editar ou apagar qualquer dado fora da tabela `cmv_occurrences`.
- Modificar agentes, cron jobs ou infraestrutura na VPS — isso exige autorização separada de
  Glauber, fora do escopo deste contrato.

## Autenticação

Autenticação por segredo compartilhado, não por sessão de usuário — este é um contrato
agente-a-agente, inspirado no mesmo padrão já usado em `app/api/watidy/webhook/route.ts`.

```
Authorization: Bearer <OPENCLAW_API_KEY>
```

- O segredo é provisionado pelo Glauber: localmente em `.dev.vars` (`OPENCLAW_API_KEY=...`, mínimo
  32 caracteres) e em produção via `wrangler secret put OPENCLAW_API_KEY`. Claude Code não lê nem
  escreve `.dev.vars` — provisionamento é manual, pelo próprio Glauber.
- Requisição sem o header, com segredo incorreto ou com segredo curto (< 32 caracteres) recebe
  `401 Não autorizado.`.
- Não há sessão, cookie ou OAuth nesta etapa — é deliberadamente o mecanismo mais simples que já
  existe no projeto, reaproveitado em vez de criado do zero.
- **Entrega 2.1**: o Bearer prova só "é um chamador autorizado deste contrato" — ele não prova
  por si só qual agente está chamando. A identidade do agente (`by: "openclaw:<agent>"` gravado no
  histórico e no `audit_log`) é vinculada a uma allow-list fixa no código
  (`lib/openclaw.ts`'s `isAllowedOpenClawAgent`: `pantera`, `senhor_barriga`), não mais ao texto
  livre do campo `agent` do corpo. Isso foi decidido explicitamente para não exigir provisionar
  uma credencial por agente em produção (proibido pela OS) — adicionar um 3º agente autorizado
  exige uma mudança de código revisada, não um campo de formulário. Um `agent` fora da lista
  recebe `403`.

- **Entrega 2.1-validação — honestidade sobre o que isso prova de fato**: uma allow-list de nomes
  aceitos não é a mesma coisa que identidade vinculada à autenticação — ela só restringe QUAIS
  nomes um chamador autenticado pode escolher, continua sendo o próprio chamador quem escolhe.
  Pra realmente vincular, o código agora suporta (mas **nenhuma credencial foi provisionada em
  produção nesta etapa** — proibido pela OS) um segredo Bearer **dedicado por agente**:

  ```
  OPENCLAW_API_KEY_PANTERA=<segredo só do Pantera, >= 32 caracteres>
  OPENCLAW_API_KEY_SENHOR_BARRIGA=<segredo só do Senhor Barriga, >= 32 caracteres>
  ```

  Quando (e se) Glauber decidir emitir esses segredos (`wrangler secret put
  OPENCLAW_API_KEY_PANTERA` / `..._SENHOR_BARRIGA`, mesmo processo manual do `OPENCLAW_API_KEY`
  hoje), `POST /api/integrations/openclaw/occurrences` passa a identificar o agente **só pelo
  Bearer usado** (`lib/openclaw.ts`'s `identifyOpenClawAgent`) — o campo `agent` do corpo se torna
  opcional e, se enviado, precisa bater com a credencial usada (senão `400`). **Enquanto nenhum
  segredo dedicado existir** (estado atual), a rota continua no modo de hoje: Bearer compartilhado
  + `agent` do corpo restrito à allow-list — um modo deliberadamente mais fraco, registrado como
  tal em cada nota gravada por este caminho (`audit_log` ganha o sufixo "identidade via allow-list
  (sem credencial dedicada)") para que nenhum consumidor deste contrato leia essas notas como tendo
  identidade garantida por autenticação quando não têm.

## Base URL

- Produção: `https://intranet-fg-auto-shop.glaubertoalmeid.workers.dev`
- Local (dev): `http://localhost:5173` (ou a porta ativa do `npx vite`)

## Endpoints

### `GET /api/integrations/openclaw/occurrences`

Lista as ocorrências da fila, mais recentes primeiro, **paginada** (Entrega 2.1 — antes retornava
até 500 de uma vez, sem paginação).

Query params (opcionais, combináveis):

| Param | Valores |
|---|---|
| `status` | `aberta` \| `em_investigacao` \| `aprovada` \| `rejeitada` \| `resolvida` — valor fora da lista recebe `400` |
| `classification` | `negativa_confirmada` \| `negativa_provisoria` \| `abaixo_piso` \| `abaixo_ideal` \| `custo_ausente` \| `custo_estimado` \| `taxa_pendente` \| `inconsistencia_financeira` \| `recorrencia_sku_canal` \| `aumento_custo` (FIN-01 Gestão de Rentabilidade Rev01) — valor fora da lista recebe `400` |
| `limit` | inteiro > 0, máx. 200; padrão 100 |
| `offset` | inteiro >= 0; padrão 0 |

Exemplo:

```bash
curl -H "Authorization: Bearer $OPENCLAW_API_KEY" \
  "https://intranet-fg-auto-shop.glaubertoalmeid.workers.dev/api/integrations/openclaw/occurrences?status=aberta&limit=50&offset=0"
```

Resposta `200`:

```json
{
  "items": [
    {
      "id": 42,
      "dedup_key": "negativa_confirmada:SALE123:ITEM1",
      "classification": "negativa_confirmada",
      "severity": "alta",
      "sku": "KIT9293",
      "product_name": "Par de Pinceis Detalhamento Interno e Externo N14",
      "channel": "Shopee - Via APP Bling 14/04/2025 12:49:59",
      "channel_order_ref": "261209E7Q1F2F4",
      "data_source": "bling_cmv_sync",
      "evidence": [{"label": "Margem calculada", "value": "-8,0%"}],
      "diagnosis": "Resultado negativo com custo confirmado e nenhuma taxa pendente — hipótese de prejuízo real neste pedido, a confirmar por quem investigar.",
      "diagnosis_confidence": "hipotese",
      "suggested_action": "Revisar o preço de venda ou o custo cadastrado deste SKU no canal.",
      "status": "aberta",
      "responsible": "",
      "history": [{"at": "2026-12-09T14:19:00.000Z", "event": "criada", "by": "Teste Dev", "note": "Detectada automaticamente..."}],
      "occurrences_count": 1,
      "first_seen_at": "2026-12-09T14:19:00.000Z",
      "last_seen_at": "2026-12-09T14:19:00.000Z",
      "period_start": "2026-11-01",
      "period_end": "2026-12-09",
      "created_by": "Teste Dev",
      "updated_at": "2026-12-09T14:19:00.000Z"
    }
  ],
  "total": 9,
  "limit": 100,
  "offset": 0
}
```

`total` é a contagem total de linhas que casam com o filtro (não só as retornadas nesta página) —
use com `limit`/`offset` para paginar o restante.

`diagnosis_confidence` é **sempre** `"hipotese"` nesta versão — mesmo para a classificação
`negativa_confirmada`, que só confirma o número da margem (custo confirmado, sem taxa pendente),
nunca a causa raiz. Nenhum consumidor deste contrato deve tratar qualquer ocorrência como
diagnóstico definitivo.

### `POST /api/integrations/openclaw/occurrences`

Acrescenta uma nota auditável ao histórico de uma ocorrência. Não aceita (e ignora silenciosamente,
por não existirem no corpo esperado) qualquer tentativa de mudar `status` ou `responsible`.

Corpo:

```json
{
  "id": 42,
  "agent": "pantera",
  "note": "Verifiquei o pedido no Shopee Seller Center — desconto de frete grátis não refletido no Bling ainda.",
  "diagnosis": "opcional — diagnóstico sugerido pelo agente",
  "suggestedAction": "opcional — ação sugerida pelo agente"
}
```

- `id` (obrigatório): id numérico da ocorrência (de um `GET` anterior).
- `agent`: **obrigatório e precisa estar na allow-list do servidor** (`pantera` ou
  `senhor_barriga`) SE a chamada usar o Bearer compartilhado (modo de hoje). Se a chamada usar um
  Bearer dedicado de agente (quando/se provisionado — ver "Autenticação" acima), `agent` é
  **opcional**: a identidade já vem da credencial, e se `agent` for enviado mesmo assim precisa
  bater com ela (senão `400`). Usado para rotular a entrada no histórico (`by: "openclaw:<agent>"`)
  e na auditoria (`audit_log`, ação `cmv.occurrence_openclaw_note`).
- Pelo menos um de `note`, `diagnosis`, `suggestedAction` é obrigatório.
- `note`, `diagnosis` e `suggestedAction` têm limite de **2000 caracteres cada** (Entrega 2.1);
  acima disso a requisição é rejeitada com `400` antes de tocar no banco.

**Proteção contra duplicidade**: se a nota (`note`+`diagnosis`+`suggestedAction` concatenados) for
idêntica à última entrada de histórico já registrada pelo mesmo `agent` nessa ocorrência, a rota
não cria uma segunda entrada — responde `200 {"ok": true, "duplicate": true}` sem escrever no
banco. Só a última entrada é comparada: uma recorrência real do mesmo texto dias depois (após
outras entradas no meio) é registrada normalmente, nunca descartada como duplicata. Essa checagem
roda sob lock de linha no Postgres (`fn_append_cmv_occurrence_note`, ver
`supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql` — **ainda não
aplicada em produção**). **Entrega 2.1-validação**: enquanto a migração não for aplicada, a rota
**não grava nenhuma nota** — responde `503` (ver "Erros" abaixo) em vez de usar o caminho antigo em
JavaScript (sem lock de linha), que ficou reconhecido como inseguro sob concorrência real e por
isso foi desativado como fallback automático.

Resposta `200`: `{"ok": true}` (ou `{"ok": true, "duplicate": true}` quando a nota foi ignorada por já
estar registrada).

Erros: `400` (id/agent/conteúdo ausente, campo de texto acima de 2000 caracteres, ou `agent`
informado não bate com a credencial dedicada usada), `401` (bearer inválido), `403` (agente fora
da allow-list), `404` (ocorrência não encontrada), `500` (falha de banco), `503` (gravação
bloqueada — RPC transacional não aplicada ainda; ver "Segurança transacional" no relatório de
fechamento).

Exemplo:

```bash
curl -X POST \
  -H "Authorization: Bearer $OPENCLAW_API_KEY" \
  -H "content-type: application/json" \
  -d '{"id":42,"agent":"senhor_barriga","note":"Confirmado: custo do produto nunca foi lançado no Bling."}' \
  "https://intranet-fg-auto-shop.glaubertoalmeid.workers.dev/api/integrations/openclaw/occurrences"
```

## Trilha de auditoria

Toda nota do OpenClaw gera, nesta ordem: (1) uma entrada em `history` da própria ocorrência
(visível na UI, aba "Alertas e ações" → "Fila de investigação (persistida)" → histórico), e (2)
uma entrada em `audit_log` (D1), ação `cmv.occurrence_openclaw_note`, usuário `openclaw:<agent>`.
Nenhuma das duas pode ser apagada pelo contrato — é só leitura/apêndice.

## O que este contrato explicitamente NÃO cobre

- Simulação de preço (`/api/marketplaces/bling/cmv/simulate-price`) — não exposta ao OpenClaw
  nesta etapa; é uma ferramenta da UI humana.
- Qualquer rota de sincronização Bling/Shopee/Mercado Livre.
- Qualquer escrita em `products`, `cmv_sales`, `marketplace_settings` ou tokens OAuth.
- Reconexão ou configuração de credenciais do próprio OpenClaw — isso é feito por Glauber,
  manualmente, fora deste contrato.

## Próximas etapas (fora desta entrega)

Permitir alteração comercial automática (ex.: o próprio OpenClaw aprovar um reajuste simulado)
exigiria uma nova OS explícita, com autorização separada de Glauber — não está implícito neste
contrato nem deve ser inferido dele.
