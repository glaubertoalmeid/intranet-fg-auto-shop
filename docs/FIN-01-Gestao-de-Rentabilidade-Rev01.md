# FIN-01 — Gestão de Rentabilidade (Rev01)

**Revisão, adequação e preparação para homologação**

- **Data:** 2026-12-10
- **Branch:** `dev-03/gestao-rentabilidade` (criada a partir de `dev-02/rentabilidade-dre`@`493115a`)
- **Commit candidato:** `a03ff3e` — "FIN-01 Gestão de Rentabilidade Rev01: política comercial por canal e renomeação do módulo"
- **Referência:** [FIN-01 — Diagnóstico técnico da precificação FG Auto Shop](FIN-01-Diagnostico-Precificacao.md) (10/12/2026)
- **Status:** implementação local concluída, aguardando revisão e aprovação de implantação. Nenhum deploy, merge, reajuste de preço real ou escrita no Bling/marketplaces foi realizado.

> **Nota sobre a base da branch.** A OS pede uma branch dedicada "considerando a versão
> efetivamente implantada em produção". Não existe tag/commit de produção específico para o
> módulo de Rentabilidade: todo o trabalho das Entregas 1 a 2.1-validação do FG-CL-005 (que
> introduziram o módulo "Central de Rentabilidade e Repasse", a margem de contribuição por
> SKU/canal, a fila de ocorrências e a simulação de preço) está commitado, mas **confirmado
> como não publicado/não deployado** (ver memória `project-fg-cl-005-entrega-2-1`). A branch
> `main` está parada em `1419be5` (16/10/2026), anterior a toda essa funcionalidade — partir
> dela significaria reconstruir do zero algo já pronto e aprovado, o que a própria OS proíbe
> ("não reconstruir o módulo"). Por isso esta entrega parte do HEAD de `dev-02/rentabilidade-dre`
> (`493115a`, que inclui o diagnóstico FIN-01 usado como referência direta desta OS) — a versão
> mais avançada e coerente que existe, já que nada mais recente está em produção para este
> módulo. Fica registrado para Glauber confirmar se esse entendimento está correto antes de
> qualquer merge.

## 1. Funcionalidades existentes e preservadas

Nenhum dos três mecanismos identificados no diagnóstico foi reconstruído ou duplicado — só
foram estendidos de forma aditiva:

| Mecanismo | Arquivo | O que continua exatamente igual |
|---|---|---|
| Motor A — calculadora de marketplaces (tabela fixa) | [lib/pricing-engine.ts](../lib/pricing-engine.ts) | `calculatePrice`/`validatePriceConfig`/`suggestedListPrice` **não foram tocados**. Faixas de peso/cubagem do ML, faixas de preço/comissão da Shopee, divisor cúbico — tudo preservado. |
| Motor B — Inteligência Comercial, preço por taxas reais | [app/api/intelligence/pricing/route.ts](../app/api/intelligence/pricing/route.ts) | O cálculo de `priceMin`/`priceIdeal` com taxas históricas observadas (90 dias) continua existindo sem alteração, agora rotulado como "preço estimado" e preservado como parâmetro anterior. |
| Mecanismo C — precificação por NF-e (Loja física, manual) | [app/api/admin/price-from-nfe/route.ts](../app/api/admin/price-from-nfe/route.ts) | **Zero linhas alteradas.** `apply` continua exigindo markup manual (0–1000%) digitado a cada uso; nenhuma escrita no Bling foi adicionada ou modificada por esta entrega. |
| Decomposição de comissão/frete/desconto/imposto por pedido | [app/api/marketplaces/bling/cmv/route.ts](../app/api/marketplaces/bling/cmv/route.ts) (`loadCmvItems`) | Reaproveitada sem alteração pelo novo cálculo de "margem de contribuição realizada" (ver Seção 3) — nunca recalculada à parte, exatamente a regra que a Entrega 1.1 já tinha estabelecido. |
| Margem bruta / margem de contribuição / markup como 3 conceitos distintos | [lib/cmv-client.ts](../lib/cmv-client.ts) (`consolidateBySkuChannel`) | Inalterado. Reaproveitado (nunca duplicado) pela nova "margem de contribuição realizada" do Motor B. |
| Fila operacional de ocorrências (Pantera/Senhor Barriga) | [lib/cmv-intelligence.ts](../lib/cmv-intelligence.ts), [app/api/marketplaces/bling/cmv/occurrences/route.ts](../app/api/marketplaces/bling/cmv/occurrences/route.ts) | Todas as 8 classificações existentes preservadas; só uma 9ª foi adicionada (`aumento_custo`, ver Seção 2). Contrato OpenClaw (leitura + anotação, nunca decisão automática) inalterado. |
| Configuração de margem por canal (imposto/mínima/ideal) | [app/api/marketplaces/bling/cmv-margin-config/route.ts](../app/api/marketplaces/bling/cmv-margin-config/route.ts) | `tax_rate`/`margin_min`/`margin_ideal` de canais já configurados nunca são sobrescritos — só dois campos novos foram adicionados (ver Seção 2). |

## 2. Alterações realizadas

### 2.1 Nomenclatura

"Rentabilidade e CMV" / "Central de Rentabilidade e Repasse" → **"Gestão de Rentabilidade"**
em todos os elementos visíveis ao usuário:

- Menu lateral e título de página: [app/Intranet.tsx:29,127,239](../app/Intranet.tsx)
- Cabeçalho (`h1`/`h2`) da tela: [app/CmvReportView.tsx:434,468](../app/CmvReportView.tsx)
- Texto de orientação no módulo Comercial: [app/ComercialView.tsx:32](../app/ComercialView.tsx)
- Mensagens de dado incompleto nos relatórios: [app/api/intelligence/diagnostics/route.ts:69](../app/api/intelligence/diagnostics/route.ts), [app/api/intelligence/pricing/route.ts:56](../app/api/intelligence/pricing/route.ts)
- Contrato OpenClaw: [docs/CONTRATO-OPENCLAW.md:14](../docs/CONTRATO-OPENCLAW.md)
- Referência de fonte de dados no agente de marketing: [.claude/skills/agente-marketing-fg/SKILL.md:141](../.claude/skills/agente-marketing-fg/SKILL.md)

**Preservado sem alteração:** o identificador interno de seção/rota (`relatorios_cmv`), a
permissão (`relatorios_cmv`), todas as rotas de API e a tabela `cmv_margin_config`/
`cmv_occurrences`. O relatório histórico [FIN-01-Diagnostico-Precificacao.md](FIN-01-Diagnostico-Precificacao.md)
foi deliberadamente **não** alterado — é um registro datado do estado anterior, não uma tela
viva do sistema.

### 2.2 Política comercial por canal

Nova coluna `pricing_method` (`contribution_margin` | `markup_cost`) e `markup_ideal` em
`cmv_margin_config`, implementadas em [lib/pricing-policy.ts](../lib/pricing-policy.ts) (novo
arquivo, funções puras) e consumidas por:

- [app/api/intelligence/pricing/route.ts](../app/api/intelligence/pricing/route.ts) — calcula o preço recomendado, a margem prevista e a margem realizada.
- [app/api/marketplaces/bling/cmv-margin-config/route.ts](../app/api/marketplaces/bling/cmv-margin-config/route.ts) — CRUD aceita e valida os dois campos novos.
- [app/CmvReportView.tsx](../app/CmvReportView.tsx) (aba "Regras e automações") — formulário e listagem mostram o método e o markup ideal, em campos **visualmente separados** de margem mínima/ideal.
- [app/IntelligenceView.tsx](../app/IntelligenceView.tsx) (aba "Preços e margens") — mostra as 6 métricas pedidas na Seção 4 da OS.

**margin_min/margin_ideal de canais já configurados nunca são sobrescritos** — nem pelo código
(upsert sempre envia os valores recebidos do formulário, que por padrão vêm vazios/zero e são
tratados como "não alterar" só na migração; no formulário humano, continuam editáveis como já
eram). A migração (ver Seção 9) só grava `pricing_method`/`markup_ideal`/`updated_by`/`updated_at`
em caso de conflito — nunca `margin_min`/`margin_ideal`/`tax_rate`.

### 2.3 Diferenciação de preços e margens na interface (OS Seção 4)

Em Inteligência Comercial → Preços e margens, para cada produto/canal:

| Conceito pedido pela OS | Campo | Fonte |
|---|---|---|
| Preço recomendado pela política comercial | `priceRecommended` | NOVO — `recommendedPrice()` |
| Preço estimado com base nas taxas históricas | `priceIdeal` (+`priceMin`, parâmetro anterior) | já existia (Motor B) |
| Preço atualmente praticado | `currentChannelPrice` | já existia (Bling `/produtos/lojas`) |
| Markup efetivo | `markupEfetivo` | NOVO — `effectiveMarkup()` |
| Margem de contribuição prevista | `contributionMarginProjetada` | NOVO — `projectedContributionMarginPct()` |
| Margem de contribuição realizada | `contributionMarginRealizada` | NOVO — reaproveita `consolidateBySkuChannel` sobre vendas reais dos últimos 90 dias |

Também expostos: `divergenciaPrecoPraticado` (praticado − recomendado) e `abaixoDaPolitica`
(booleano, tolerância de 2%) — a base do "produto abaixo da política" pedido na Seção 7.

### 2.4 Nova ocorrência "aumento de custo" (OS Seção 7)

[lib/cmv-intelligence.ts](../lib/cmv-intelligence.ts) — compara o custo atual do produto
(Supabase, hoje) com o custo médio registrado nas vendas confirmadas do período analisado;
sinaliza quando o atual é >10% maior. Nunca entra em canais de custo estimado/ausente (que já
têm ocorrência própria). Adicionada à fila operacional existente — mesma trilha de
status/responsável/histórico, mesma allow-list OpenClaw, sem nenhuma automação de ação.

## 3. Fórmulas validadas

Implementadas em `lib/pricing-policy.ts`, cobertas por 11 testes automatizados
(`tests/pricing-policy.test.mjs`):

```
contribution_margin (Mercado Livre, Shopee):
  preço = (custo + despesas fixas) ÷ (1 − comissão% − frete% − outras despesas% − imposto% − margem ideal%)

markup_cost (Loja física, Nuvemshop):
  preço = custo final × (1 + markup ideal%)
  [nunca função de despesas variáveis — literal à Seção 3 da OS]

margem de contribuição PREVISTA (qualquer método):
  margem% = (preço − comissão − frete − outras despesas − imposto − custo) ÷ preço × 100
  [recalculada do preço e das taxas reais — nunca assumida igual ao markup ou à margem ideal]
```

A prova de que markup ≠ margem de contribuição está no próprio teste automatizado
(`projectedContributionMarginPct: markup_cost pode gerar margem prevista BEM diferente do
markup`) e no cenário real S7 (Seção 5): um markup de 50% sobre um produto real resultou em
margem de contribuição prevista de 23,54% — nem 50%, nem negativa, um número genuinamente
distinto calculado a partir das taxas reais do canal.

## 4. Parâmetros comerciais aplicados

| Canal | Método (novo) | % ideal aplicado | Observação |
|---|---|---:|---|
| Mercado Livre | Margem de contribuição | 15% | igual ao já configurado (`margin_ideal`), agora com método explícito |
| Shopee | Margem de contribuição | 15% | canal ganha linha própria (antes herdava de "geral") |
| Loja PDV (Loja física) | Markup sobre custo | 50% | `margin_min`/`margin_ideal` antigos (20%/30%) preservados como referência de análise, nunca como condutor de preço |
| NuvemShop | Markup sobre custo | 50% | canal nunca teve política própria antes |

**Limites mínimos (`margin_min`) não foram alterados nem aprovados nesta entrega** — continuam
exatamente como estavam, rotulados na interface como "(parâmetro anterior)".

## 5. Evidências dos testes (OS Seção 8)

Todos os cenários abaixo chamam **o mesmo código que vai para produção**
(`lib/pricing-engine.ts`, `lib/pricing-policy.ts` — nunca uma reimplementação da fórmula para o
teste) contra **custos e taxas reais** lidos do Supabase em 2026-12-10. Script de verificação
mantido fora do repositório (scratchpad da sessão), não é parte da entrega.

### S1/S2 — Mercado Livre Clássico e Premium
Produto real: **FOXY 1L** (SKU `2050018`), custo real **R$ 40,12**. Peso/dimensões **assumidos**
(0,6 kg / 8×8×20 cm) — ver achado na Seção 6 sobre a ausência desse dado no catálogo sincronizado.

| Modalidade | Preço (sistema) | Lucro | Margem | Tarifa fixa da faixa |
|---|---:|---:|---:|---:|
| Clássico (comissão 12%) | R$ 71,75 | R$ 10,77 | 15,00% | R$ 7,95 |
| Premium (comissão 17%) | R$ 77,54 | R$ 11,64 | 15,01% | R$ 7,95 |

### S3 — Mercado Livre e Shopee pela política nova (Motor B, taxas reais observadas)
Mesmo produto (FOXY, custo R$ 40,12). Taxas reais dos últimos 90 dias (até 2026-12-10):
ML comissão 15,97%/frete 14,37%; Shopee comissão 13,01%/frete 12,14%/outras 12,52%.

| Canal | Preço recomendado | Margem de contribuição prevista |
|---|---:|---:|
| Mercado Livre | R$ 82,45 | 15,00% |
| Shopee | R$ 97,07 | 15,00% |

### S4 — Loja física (markup 50%)
Produto real: **PISTAO C/ANEIS AP2000 GAS** (SKU `SPEA9111000`), custo real **R$ 150,06**.

- Preço recomendado = R$ 150,06 × 1,5 = **R$ 225,09**
- Margem de contribuição PREVISTA (taxas reais da Loja PDV: outras despesas 3,79%, imposto 6%, comissão/frete 0%) = **23,54%** — nem 50%, prova direta de que markup ≠ margem.

### S5 — NuvemShop (markup 50%)
Mesmo produto FOXY (custo R$ 40,12). Amostra real de apenas 8 pedidos nos últimos 90 dias —
taxas do canal tratadas como 0% por falta de histórico representativo (sinalizado como
`incomplete` pelo endpoint).

- Preço recomendado = **R$ 60,18**; margem de contribuição prevista (só imposto 6%, sem
  comissão/frete reais conhecidos) = **27,33%** — número a tratar com cautela pela amostra thin.

### S6 — Produto sem custo cadastrado
Produto real: **"Kit Couro Vonixx Limpeza e Hidratação Higicouro"**, `cost = 0` no Supabase.

- `recommendedPrice` (ambos os métodos) → **`null`**, nunca um número fabricado. O endpoint
  devolve `incomplete: ["Produto sem custo cadastrado no Bling — preço mínimo não pode ser
  calculado."]`.

### S7 — Produto real com margem de contribuição negativa
Produto real: **APLICADOR ESPUMA ZACS** (SKU `2050129`), Loja PDV.

| Campo | Valor real |
|---|---:|
| Custo atual (Supabase/Bling) | R$ 13,83 |
| Preço praticado hoje (Bling) | R$ 3,90 |
| Markup efetivo | **0,282×** (política exige 1,5×) |
| Preço recomendado pela política | R$ 20,75 |
| Margem de contribuição prevista nesse preço | 23,54% |
| Margem de contribuição REALIZADA (77 vendas reais, 90 dias) | receita R$ 331,60 − CMV R$ 2.427,34 − desconto rateado R$ 3,73 − imposto R$ 19,90 = **R$ -2.119,37 (-639,14%)** |
| Divergência preço praticado − recomendado | **R$ -16,85 → abaixo da política** |

**Achado colateral (hipótese, não confirmado):** o custo médio das 77 vendas reais
(≈ R$ 31,52/venda) é mais do dobro do custo atual cadastrado (R$ 13,83), e o preço de venda
(R$ 3,90) já está abaixo do custo atual — padrão consistente com erro de unidade de custo
(ex.: custo lançado por caixa/kit, vendido por unidade) ou produto usado como brinde/bônus em
kit. Não foi possível confirmar a causa raiz sem acesso à ficha do produto no Bling — fica como
pendência de investigação (não é uma correção que esta entrega deveria fazer por conta própria).

### S8 — Cenário simulado de promoção
O Bling não expõe, nesta consulta, um indicador de "promoção ativa" separado do preço líquido —
por isso este cenário é **simulado**, não um dado real de promoção. Usa `suggestedListPrice()`
já existente (Motor A), sem reimplementar a conta: preço líquido alvo R$ 82,45 (ML, Seção S3) +
10% de desconto médio simulado no checkout → preço de tabela sugerido **R$ 91,62**.

### S9 — Faixas de tarifa diferentes
Produto real: **PISTAO C/ANEIS AP2000** (custo R$ 150,06), peso assumido 2,5 kg / 30×20×15 cm —
cai numa faixa de frete do ML ("De 2 a 3 kg") e numa faixa de comissão da Shopee (>R$100, 14%)
diferentes das do FOXY ("De 0,5 a 1 kg", Shopee <R$80, 20%), confirmando que o sistema realmente
seleciona faixas distintas por peso/preço, não um valor fixo.

| Modalidade/canal | Preço | Margem | Tarifa fixa |
|---|---:|---:|---:|
| ML Clássico | R$ 263,15 | 15,00% | R$ 26,25 |
| ML Premium | R$ 284,38 | 15,00% | R$ 26,25 |
| Shopee | R$ 270,87 | 15,00% | R$ 26,00 |

### Testes automatizados, lint e build

```
node --test tests/*.test.mjs   → 161 testes, 161 passam, 0 falham (16 novos: 11 em
                                   pricing-policy.test.mjs + 5 em cmv-client.test.mjs)
npx eslint <arquivos tocados>  → mesma contagem de problemas da baseline (12+13 pré-
                                   existentes, nenhum novo introduzido por esta entrega)
npm run build                  → sucesso ("Build complete" + "Validated Sites artifact")
```

## 6. Evidências técnicas e achados de integridade (OS Seção 5)

- **Custo final**: continua vindo exclusivamente de `precoCusto` do Bling
  ([lib/bling-cost.ts](../lib/bling-cost.ts)), sem decomposição automática de ICMS-ST/frete de
  compra/seguro — já documentado no diagnóstico, confirmado ainda verdadeiro.
- **Produtos sem custo cadastrado**: **257 de 922 produtos (27,9%)** no Supabase têm
  `cost <= 0` hoje (`select count(*) filter(where cost<=0 or cost is null) from products`).
- **Custo de embalagem/despesa extra**: a tabela `product_settings` tem **0 linhas** — ou seja,
  **nenhum produto** tem embalagem/despesa extra configurada hoje. Na prática, `fixedCost` do
  Motor B equivale sempre a `cost` puro, para todo o catálogo, até que alguém configure isso.
- **Investigação da Shopee — "outras taxas" de 12,55% (agora 12,52% na janela atual)**: lida a
  fundo em [app/api/marketplaces/shopee/cmv-fees/route.ts:50-63](../app/api/marketplaces/shopee/cmv-fees/route.ts).
  **Não há sobreposição com comissão/frete.** O valor é calculado como resíduo ancorado no
  `escrow_amount` real devolvido pela Shopee: `outras_taxas = receita − escrow_amount −
  comissão − frete_líquido`. O comentário do próprio código explica a escolha: a Shopee tem
  dezenas de taxas possíveis (devolução, cross-border, parcelamento, proteção ao vendedor…) e
  somar campo por campo já causou repasse errado por esquecer uma taxa específica (R$0,49 de
  `shipping_seller_protection_fee_amount` num pedido real) — ancorar no valor líquido realmente
  depositado garante que o resíduo sempre bate, nunca dá dupla contagem. **Achado confirmado:
  é taxa real sendo capturada corretamente, não erro de cálculo.**
- **Taxas de pagamento (gateway/maquininha) na Loja física**: não há **nenhum** campo ou coluna
  no sistema dedicado a isso (`grep` por `taxa_pagamento`/`payment_fee`/`maquininha`/`cartao`
  não encontrou nada). Se a FG Auto paga taxa de cartão/maquininha na Loja PDV, ela **não está**
  sendo capturada em `other_fees` nem em nenhum outro campo — fica embutida (sem visibilidade)
  no resultado financeiro real da loja física. Achado novo, não constava no diagnóstico original.
- **Descontos concedidos**: continuam capturados via `desconto.valor + outrasDespesas` do
  pedido Bling (campo `other_fees`), ratados por item proporcionalmente à receita — confirmado
  via consulta real no cenário S7 (desconto bruto do pedido R$93,93 correspondia a R$3,73
  depois do rateio correto por item, mostrando a diferença real entre valor bruto do pedido e
  valor atribuído a um SKU específico).
- **Peso/dimensões**: `select count(*) filter(where weight>0), count(*) filter(where width>0
  and height>0 and length>0) from products` → **0 produtos** têm peso ou dimensão sincronizados
  do Bling para o Supabase hoje. Isso **bloqueia** qualquer cálculo real do Motor A para ML
  (exige peso/dimensão > 0, ver `lib/pricing-engine.ts:33`) com dado do catálogo — por isso os
  cenários S1/S2/S9 usaram valores **assumidos manualmente**, exatamente como o próprio
  `simulate-price` já precisa fazer na prática (`assumptions.dimsSource`). Esse gap já era
  mencionado como pendência técnica em memória de sessões anteriores
  (bloqueado pelo token Bling expirado); continua não resolvido e **fora do escopo** desta
  entrega (corrigi-lo seria uma mudança estrutural de sincronização, não de política de preço).
- **Divergência entre configuração oficial e calculadora standalone (Pantera)**: confirmada e
  documentada no diagnóstico original —
  [lib/precificador.html:824-853](../lib/precificador.html) permite editar margem/comissão
  **só no navegador**, sem persistir em `/api/pricing-config`. Esta entrega **não construiu**
  uma ferramenta de diff ao vivo para isso (ver Seção 8, impedimentos) — ficou documentado, não
  implementado, por ser uma funcionalidade nova fora do que a OS pede centralmente.
- **Interface vs. backend**: todas as fórmulas novas (`lib/pricing-policy.ts`) são puras e
  compartilhadas por toda chamada de servidor; não existe nenhum cálculo de preço duplicado no
  cliente — `app/IntelligenceView.tsx` só exibe o que a API devolve, nunca recalcula.

## 7. Arquivos modificados

```
.claude/skills/agente-marketing-fg/SKILL.md          (rename)
app/CmvReportView.tsx                                 (rename + UI de método/markup)
app/ComercialView.tsx                                 (rename)
app/IntelligenceView.tsx                               (6 métricas novas na UI)
app/Intranet.tsx                                       (rename, 3 ocorrências)
app/api/intelligence/diagnostics/route.ts              (rename)
app/api/intelligence/pricing/route.ts                  (preço recomendado + 5 métricas novas)
app/api/marketplaces/bling/cmv-margin-config/route.ts   (aceita método/markup)
app/api/marketplaces/bling/cmv/occurrences/route.ts     (classificação aumento_custo)
app/globals.css                                         (rename comentário + .panel.risk)
docs/CONTRATO-OPENCLAW.md                               (rename + classificação nova)
lib/cmv-intelligence.ts                                 (aumento_custo)
lib/pricing-policy.ts                                   (NOVO)
supabase/migrations/20261210120000_...sql               (NOVO — não aplicada)
tests/cmv-client.test.mjs                               (5 testes novos)
tests/pricing-policy.test.mjs                           (NOVO — 11 testes)
```

**Nenhum arquivo de DRE, despesas fixas, credenciais, permissões, Watidy ou IA de atendimento
foi tocado.**

## 8. Impedimentos e pendências

1. **Migração de banco aguardando autorização** (ver Seção 9) — sem ela, salvar
   método/markup em "Regras e automações" falha com erro do Postgres (coluna inexistente); o
   resto do app continua funcionando normalmente, pois nenhuma rota lê essas colunas sem
   primeiro verificar se vieram preenchidas.
2. **Peso/dimensão ausentes para 100% do catálogo sincronizado** — bloqueia o uso do Motor A
   com dado real do catálogo para ML; contorno já documentado (informar manualmente), mas a
   causa raiz (sync Bling→Supabase) não foi investigada nesta entrega, por ser fora do escopo
   de política de preço.
3. **Taxa de pagamento/gateway na Loja física não é capturada em nenhum lugar do sistema** —
   achado novo, nenhuma ação tomada (exigiria decisão de produto sobre onde/como capturar).
4. **Divergência Pantera-calculadora standalone**: documentada, não instrumentada com alerta
   automático — ferramenta nova, fora do núcleo desta OS.
5. **Divergência preço recomendado vs. praticado em lote, para a fila de Pantera**: implementada
   só como consulta **por produto** (`/api/intelligence/pricing`), não como item automático da
   fila de ocorrências. Calcular isso para todo o catálogo exigiria uma chamada ao Bling
   (`/produtos/lojas`) por produto, e o Worker tem um teto de 50 sub-requisições por execução
   (documentado em CLAUDE.md) — rodar em lote sobre centenas de SKUs estouraria esse teto. Decisão
   arquitetural, não omissão: a verificação por produto já está disponível para o Pantera (mesma
   permissão de hoje) sempre que ele precisar checar um SKU específico.
6. **SKU real do produto "APLICADOR ESPUMA ZACS" (S7) com indício de erro de custo** — ver
   Seção 5, hipótese não confirmada, requer checagem manual no Bling.
7. **Contrato OpenClaw não foi estendido** a `/api/intelligence/pricing` — Pantera continua
   restrito à fila de ocorrências (agora com `aumento_custo`), por decisão deliberada: ampliar
   o alcance do Bearer dedicado a uma rota nova seria uma mudança de permissão, que a OS proíbe
   fazer sem autorização separada.

## 9. Migração de banco de dados — aguardando autorização

Arquivo versionado, **não aplicado**:
[supabase/migrations/20261210120000_cmv_margin_config_pricing_method.sql](../supabase/migrations/20261210120000_cmv_margin_config_pricing_method.sql)

O que faz: adiciona `pricing_method` (texto, com CHECK, default `'contribution_margin'`) e
`markup_ideal` (numérico, nulo) a `cmv_margin_config`; insere/atualiza 4 linhas (Mercado Livre,
Shopee, Loja PDV, NuvemShop) com o método e o markup ideal da política aprovada — **nunca**
sobrescrevendo `tax_rate`/`margin_min`/`margin_ideal` de canais já configurados.

**Por que é necessária:** sem as duas colunas novas, não há lugar no banco para guardar qual
método cada canal usa, nem o markup ideal — e misturar esse número em `margin_ideal` é
exatamente o erro conceitual que a OS pede para evitar ("não interpretar markup de 50% como
margem de contribuição de 50%").

**Risco de não aplicar:** o código novo (`pricing_method`/`markup_ideal` em
`cmv-margin-config/route.ts` e `intelligence/pricing/route.ts`) depende dessas colunas. Até a
migração ser aplicada, qualquer tentativa de salvar essa configuração pela tela "Regras e
automações" falha (erro do Postgres, nenhum dado é corrompido) — comportamento seguro por
padrão, igual ao fallback já usado na Entrega 2.1 para a RPC de ocorrências.

**Aguardando autorização específica de Glauber antes de execução em produção**, conforme regra
permanente do CLAUDE.md ("Produção é sempre produção").

## 10. Procedimento de implantação e rollback

**Implantação (nesta ordem, só após aprovação separada de cada etapa):**
1. Aplicar a migração `20261210120000_...sql` no Supabase de produção (único ambiente —
   não há homologação separada).
2. Mesclar `dev-03/gestao-rentabilidade` na branch que for a base de deploy (hoje `main`, salvo
   indicação em contrário — ver nota sobre a base da branch, no topo deste relatório).
3. Publicar via `scripts/deploy-cloudflare.sh`, com `CLOUDFLARE_API_TOKEN` configurado.
4. Validar manualmente: abrir "Gestão de Rentabilidade" → "Regras e automações" e confirmar que
   as 4 linhas (Mercado Livre, Shopee, Loja PDV, NuvemShop) aparecem com método/markup
   corretos; abrir "Inteligência Comercial" → "Preços e margens" e repetir ao menos os cenários
   S1, S4 e S7 deste relatório contra o sistema ao vivo.

**Rollback:**
- **Código:** reverter o commit `a03ff3e` (ou não mesclar a branch) — nenhuma outra tela depende
  dos campos novos; o app volta a funcionar exatamente como antes.
- **Banco:** a migração é só aditiva (`ADD COLUMN`); revertê-la exige um `ALTER TABLE ... DROP
  COLUMN pricing_method, DROP COLUMN markup_ideal` (não incluído neste arquivo — pedir
  autorização específica antes de preparar/executar um rollback de schema, pelo mesmo motivo da
  aplicação). As 4 linhas inseridas/atualizadas também podem ser restauradas aos valores
  anteriores a partir do histórico do Supabase (point-in-time recovery), já que o upsert não
  apaga nenhuma linha existente.

## 11. Roteiro de homologação para o Pantera

1. **Fila de ocorrências** (`GET /api/marketplaces/bling/cmv/occurrences`): confirmar que a
   nova classificação `aumento_custo` aparece ao rodar `POST` (detectar/atualizar fila) sobre um
   período com produtos reais de custo recém-alterado — comparar contra o cálculo manual
   (custo atual vs. médio das vendas do período).
2. **Checagem por produto** (`GET /api/intelligence/pricing?productId=...&channel=...`):
   para cada um dos 4 canais, confirmar que `pricingMethod` retorna o método certo, que
   `priceRecommended` bate com a fórmula da Seção 3, e que `abaixoDaPolitica`/
   `divergenciaPrecoPraticado` refletem corretamente o preço praticado real.
3. **Nunca** usar essas informações para ajustar preço automaticamente — o contrato
   (`docs/CONTRATO-OPENCLAW.md`) continua restrito a leitura + anotação auditável na fila de
   ocorrências; nenhuma rota de escrita de preço foi liberada para o Pantera nesta entrega.
4. Reportar a Glauber qualquer `aumento_custo` ou `abaixo_da_politica` de alta recorrência como
   candidato a revisão manual — nunca como decisão já tomada.

## 12. Matriz de conformidade

| # | Requisito da OS | Status | Evidência |
|---|---|---|---|
| 2 | Renomear para "Gestão de Rentabilidade" em todos os elementos visíveis, preservando rotas/APIs/permissões | ✅ | Seção 2.1 |
| 3 | Fórmulas de política por canal (contribuição 15% ML/Shopee; markup 50% Loja física/Nuvemshop), preservando faixas/comissões/fretes existentes, nunca confundindo markup com margem | ✅ | Seções 2.2, 3, 5 |
| 3 | Limites mínimos preservados, identificados separadamente como parâmetro anterior | ✅ | Seções 2.2, 4 |
| 4 | Preservar Motores A/B/C sem reconstrução/duplicação | ✅ | Seção 1 |
| 4 | Diferenciar na interface as 6 métricas (recomendado/estimado/praticado/markup efetivo/margem prevista/margem realizada) | ✅ | Seção 2.3 |
| 5 | Validar origem/integridade do custo, custos ausentes, comissões/tarifas, fretes/despesas extras, embalagem, impostos, descontos, taxas de pagamento, duplicidade de despesas variáveis | ✅ | Seção 6 |
| 5 | Investigar especificamente os 12,55% de "outras taxas" da Shopee | ✅ | Seção 6 — confirmado sem sobreposição |
| 5 | Não alterar percentuais/taxas sem evidência e aprovação | ✅ | Nenhum valor de `tax_rate`/comissão/frete foi alterado |
| 6 | Verificar configurabilidade individual por canal (método/ideal/mínimo/impostos/taxas) | ✅ | Seção 2.2 (taxas variáveis deliberadamente mantidas só como dado real observado — justificativa na Seção 8) |
| 6 | Loja física/Nuvemshop usam markup como referência, mas mostram margem de contribuição efetiva | ✅ | Seção 2.3 |
| 6 | Identificar divergências config oficial × calculadora standalone | ✅ (documentado, não instrumentado) | Seções 6, 8 |
| 6 | Não modificar preços reais | ✅ | Nenhuma escrita realizada |
| 7 | Preparar APIs/alertas para o Pantera (abaixo da política, margem negativa, aumento de custo, revisão de preço, dados incompletos, divergência recomendado×praticado, rentabilidade por produto/canal), sem reajuste automático | ✅ | Seções 2.3, 2.4, 8, 11 |
| 8 | Testes com produtos reais nos 5 canais + cenários obrigatórios, com memória de cálculo | ✅ | Seção 5 (S1–S9) |
| 8 | Testes automatizados, lint e build | ✅ | Seção 5 — 161 testes, lint sem regressão, build ok |
| 9 | Não reconstruir módulo / não alterar DRE / não reajustar preço / não escrever no Bling / não alterar credenciais / não interferir em IA-Watidy / não fazer deploy ou merge sem autorização / não ampliar escopo | ✅ | Confirmado em todo o relatório; zero escrita externa |
| 9 | Migração de banco apresentada para aprovação antes de executar | ✅ | Seção 9 |
| 10 | Relatório com todos os itens pedidos | ✅ | Este documento |

**Nenhum requisito obrigatório foi omitido.** Os itens 5 (divergência config×standalone) e 7
(divergência em lote) foram resolvidos de forma mais limitada do que uma reconstrução completa
exigiria — por decisão arquitetural documentada (Seção 8), não por omissão.

---

**Aguardando aprovação de Glauber antes de qualquer implantação em produção**, incluindo a
aplicação da migração de banco.
