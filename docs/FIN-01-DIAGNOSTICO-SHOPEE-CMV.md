# FIN-01 — Diagnóstico da divergência financeira Shopee

Status: **diagnóstico ampliado conforme autorização parcial de Glauber (revisão complementar)**.
Nenhum deploy, alteração em produção, reprocessamento histórico ou mudança de preço foi executado —
só leituras (`SELECT` em produção, só leitura) e, a partir desta revisão, implementação em ambiente
de desenvolvimento ainda pendente da confirmação do item 8 abaixo antes de codificar o nome exato do
campo.

## 1. Evidência operacional usada

- Pedido: `2612163RH0CFU9`
- SKU: `2008038` (Removex 5L), quantidade 2
- Linha correspondente em produção (Supabase `cmv_sales`, `sale_id=27739050147`), consultada via `SELECT`:
  `revenue=113.80`, `cost=30.1075`(/un), `commission=21.17`, `freight_cost=25.73`, `other_fees=0`, `cancelled=false`.

## 2. Causa raiz

A rota responsável por completar comissão/frete/taxas de pedidos Shopee é
[`app/api/marketplaces/shopee/cmv-fees/route.ts`](../app/api/marketplaces/shopee/cmv-fees/route.ts)
(função `syncShopeeFees`, linhas 44-76) — o Bling não preenche essas taxas pra pedidos Shopee, então
essa rota consulta a API da Shopee diretamente (`get_escrow_detail`) e grava em `cmv_sales`.

**Bug 1 — frete pago pelo comprador tratado como despesa do vendedor** (linha 55):

```ts
const freightCost=Math.max(0,num(income.actual_shipping_fee)-num(income.shopee_shipping_rebate)-num(income.shipping_fee_discount_from_3pl));
```

A fórmula desconta o rebate da própria Shopee (`shopee_shipping_rebate`) e o desconto do parceiro
logístico (`shipping_fee_discount_from_3pl`), mas **não desconta a parte que o comprador pagou**
diretamente pelo frete. Resultado, com os valores oficiais do pedido:
`55,73 (cobrado do parceiro) − 30,00 (subsídio Shopee) − 0 (desconto 3PL) = 25,73` — que é
exatamente o "Frete pago pelo comprador" oficial, e não o "Impacto líquido do frete" real (R$0,00).
O campo que falta (nome exato a confirmar num payload bruto antes de implementar, mas o candidato
mais provável no schema `get_escrow_detail` da Shopee é `buyer_paid_shipping_fee`) precisa ser
subtraído também.

**Bug 2 — o resíduo de "outras taxas" é zerado silenciosamente quando o frete vem inflado** (linha 63):

```ts
const otherFees=revenue>0&&escrowAmount>0?Math.max(0,revenue-escrowAmount-commission-freightCost):...
```

Esse resíduo foi desenhado pra sempre fechar a conta contra o valor real que a Shopee deposita
(`escrow_amount`) — uma proteção contra esquecer taxas (comentário do próprio código cita um caso
real anterior, R$0,49 de "taxa de devolução fácil"). Só que o `Math.max(0, …)` quebra essa garantia:
como o Bug 1 já infla `freightCost` em R$25,73, o resíduo
`113,80 − 75,86 (escrow real) − 21,17 (comissão) − 25,73 (frete inflado) = −8,96` fica negativo e é
**zerado** pelo `Math.max(0, …)` — descartando de vez as taxas reais que deveriam estar ali
(taxa de serviço R$16,28 + taxa de devolução fácil R$0,49 = R$16,77), em vez de só sinalizar a
inconsistência.

### Por que o "Repasse estimado" apresenta R$8,96 de divergência

O relatório de CMV ([`app/api/marketplaces/bling/cmv/route.ts:289`](../app/api/marketplaces/bling/cmv/route.ts#L289))
calcula `netPayout = revenue − commission − freight − discount`, exatamente como deveria — o bug
não está aqui, é downstream do erro de origem:

`113,80 − 21,17 − 25,73 − 0 = 66,90` (valor atualmente armazenado/exibido)
`75,86` (valor oficial Shopee) `− 66,90 = 8,96` ✓ bate exatamente com a divergência reportada.

Confirmado também que, corrigindo `freightCost` para R$0,00 e `otherFees` para R$16,77, todos os
critérios de aceitação do FIN-01 reconciliam sem nenhuma diferença de centavo: Taxas totais R$37,94,
Frete líquido R$0,00, Repasse R$75,86, e (com CMV R$60,22 e imposto R$6,83 mantidos, que não são
afetados por este bug) Resultado R$8,81 e Margem 7,74% — todos batendo com o critério de aceitação.

### Sobre a diferença aritmética de R$0,01

Não consegui isolar essa divergência a partir dos valores oficiais fornecidos — eles são
internamente consistentes até o centavo (taxas somam 37,94 exato; frete do comprador + subsídio
= frete cobrado exato; resultado bate exato com os valores-alvo). Pode ser arredondamento interno da
própria Shopee entre os campos do escrow que só aparece no payload bruto, não nos totais já
arredondados. Recomendo confirmar isso com o payload JSON bruto do `get_escrow_detail` desse pedido
(ver seção 5) antes de considerar resolvido.

## 3. Campos de origem (API Shopee `get_escrow_detail`, objeto `order_income`)

| Campo armazenado em `cmv_sales` | Campo(s) de origem Shopee | Situação |
|---|---|---|
| `commission` | `commission_fee` | ✅ correto (bate com R$21,17 oficial) |
| `freight_cost` | `actual_shipping_fee − shopee_shipping_rebate − shipping_fee_discount_from_3pl` | ❌ falta subtrair o frete pago pelo comprador |
| `other_fees` | resíduo `revenue − escrow_amount − commission − freightCost`, clampado em 0 | ❌ o clamp descarta taxas reais quando `freight_cost` vem inflado |

## 4. Arquivos afetados

- [`app/api/marketplaces/shopee/cmv-fees/route.ts`](../app/api/marketplaces/shopee/cmv-fees/route.ts) — origem do bug (`syncShopeeFees`, linhas 44-76).
- [`app/api/marketplaces/bling/cmv/route.ts`](../app/api/marketplaces/bling/cmv/route.ts) — consome os valores já errados; nenhuma alteração necessária aqui (confirmado que a lógica de rateio por pedido/item, linhas 255-299, está correta — este pedido tem um único item, `share=1`, então não há distorção adicional de rateio).
- `app/CmvReportView.tsx` — só exibe o que a API devolve; nenhuma alteração necessária.
- Nenhum impacto encontrado em DRE ou outro relatório que agregue esses campos de novo (não há um campo separado "Taxas do marketplace" em nenhum outro lugar do código — grep não encontrou nenhuma outra agregação).
- **Escopo incorporado em 2026-12-17** (decisão de Glauber, ver seção 7.1): também leem
  `commission`/`freight_cost`/`other_fees` de `cmv_sales` e por isso também carregam o mesmo viés
  até a correção ser aplicada — nenhuma alteração própria necessária neles, só validação pós-fix:
  [`app/api/intelligence/pricing/route.ts:68-76`](../app/api/intelligence/pricing/route.ts#L68)
  (aba "Preços e margens" da Inteligência Comercial) e
  [`app/api/intelligence/diagnostics/route.ts:63-66`](../app/api/intelligence/diagnostics/route.ts#L63)
  (aba "Anúncios"/diagnóstico da Inteligência Comercial).

## 5. Alcance do problema (consulta somente leitura, produção)

Dos 511 pedidos Shopee já sincronizados (`commission>0`):
- **9 pedidos** apresentam o sintoma mais visível (resíduo zerado: `other_fees=0` com `freight_cost>0`) — mesmo padrão exato deste caso.
- Os outros **502** têm `other_fees>0` (o clamp não disparou), mas como o Bug 1 é estrutural (falta subtrair o frete pago pelo comprador em **todo** pedido Shopee, não só neste), é provável que a maioria tenha `freight_cost` superestimado e `other_fees`/`repasse` levemente distorcidos sem o sintoma "zerado" aparecer — isso só se confirma pedido a pedido comparando contra o payload bruto da Shopee, o que não fiz aqui (seria necessário uma consulta real à API da Shopee, fora do escopo de diagnóstico somente leitura no banco).
- Soma atual de `freight_cost` nesses 511 pedidos: R$14.146,52. Soma atual de `other_fees`: R$14.601,54. Não dá pra saber o tamanho exato da correção agregada sem reprocessar (que está fora do escopo desta entrega, por restrição explícita).

## 6. Proposta de correção (não aplicada)

Em `app/api/marketplaces/shopee/cmv-fees/route.ts`, linha 55, adicionar o termo que falta (nome do
campo a confirmar num payload bruto real antes de codificar):

```ts
const freightCost=Math.max(0,num(income.actual_shipping_fee)-num(income.shopee_shipping_rebate)-num(income.shipping_fee_discount_from_3pl)-num(income.buyer_paid_shipping_fee));
```

E, pra não repetir o mesmo tipo de erro (resíduo mascarado por um clamp), trocar o `Math.max(0, …)`
por um valor que não descarta um resíduo negativo pequeno — por exemplo, logar o caso no `audit`
quando o resíduo vier negativo além de uma tolerância de centavos, em vez de simplesmente zerá-lo.

**Teste de regressão solicitado pelo FIN-01**: a sugestão é um teste unitário isolado da fórmula de
`freightCost`/`otherFees` com os valores reais deste pedido como fixture (sem bater na API da
Shopee nem no banco), junto dos testes já existentes (`tests/openclaw-auth.test.mjs` é o padrão de
teste isolado já usado no projeto).

## 7. Próximos passos — aguardando decisão de Glauber

1. Confirmar o nome exato do campo de frete pago pelo comprador num payload bruto real do
   `get_escrow_detail` (chamada de leitura, sem gravar nada) antes de codificar a correção.
2. Aprovar a correção proposta na seção 6.
3. Decidir se/quando reprocessar o histórico (os 511 pedidos já sincronizados) — isso é
   reprocessamento de produção e, pela diretriz permanente do projeto, exige autorização
   específica e separada.

### 7.1 — Escopo de homologação ampliado (2026-12-17, incorporado à FIN-01 existente)

Decisão de Glauber, a partir da análise comparativa Inteligência Comercial × Gestão de Suprimentos
(ver `docs/PROPOSTA-SIMPLIFICACAO-IC-SUPRIMENTOS.md`, achado 9): a homologação da correção do FIN-01
passa a cobrir explicitamente, **sem abrir uma demanda nova** — é o mesmo bug, mais telas afetadas:

- Relatório de CMV e Rentabilidade (`app/CmvReportView.tsx` / `app/api/marketplaces/bling/cmv/route.ts`) — já coberto desde a seção 2.
- Aba "Preços e margens" da Inteligência Comercial (`app/api/intelligence/pricing/route.ts`).
- Aba "Anúncios" (diagnóstico) da Inteligência Comercial (`app/api/intelligence/diagnostics/route.ts`).

Validação pós-fix deve conferir os indicadores que usam `commission`, `freight_cost` e
`other_fees` de `cmv_sales` nessas três telas, não só no relatório de CMV.

---

## 8. Revisão complementar (autorização parcial de Glauber)

### 8.1 — Payload bruto do `get_escrow_detail` (pendente de dado, não de código)

Existe uma rota **já em produção**, somente leitura, feita exatamente pra esse tipo de investigação:
[`app/api/marketplaces/shopee/order-lookup/route.ts`](../app/api/marketplaces/shopee/order-lookup/route.ts)
(linha 9: *"Investigação pontual: busca os pedidos... pra descobrir onde comissão/frete moram na
API da própria Shopee"*). Ela não grava nada, só consulta a Shopee e devolve o JSON. Eu não tenho
uma sessão autenticada na intranet pra chamá-la sozinho (ela exige login com permissão
`relatorios_cmv`), então preciso que Glauber (ou alguém logado) abra esta URL e me devolva o JSON —
não contém nenhum dado sensível/credencial, só os campos financeiros do pedido:

```
https://intranet-fg-auto-shop.glaubertoalmeid.workers.dev/api/marketplaces/shopee/order-lookup?orderSn=2612163RH0CFU9
```

Com esse payload bruto eu confirmo (sem assumir) os nomes reais de: frete pago pelo comprador,
frete logístico, subsídio Shopee, desconto logístico, comissão, taxa de serviço, taxa de devolução
fácil e escrow amount — e só então ajusto o nome do campo na correção proposta (seção 6), que por
ora usa `buyer_paid_shipping_fee` como **hipótese**, não como fato confirmado.

### 8.2 — Fórmula downstream (`netPayout`) — não há dupla contabilização

Investigado a fundo: `discount` em `app/api/marketplaces/bling/cmv/route.ts:281` **é** o campo
`other_fees` — só está com outro nome na variável local. A linha
`const commission=num(row.commission)*share,freight=num(row.freight_cost)*share,discount=num(row.other_fees)*share;`
deixa isso explícito. Então `netPayout = revenue − commission − freight − discount` **já desconta**
`other_fees` corretamente; não existe dupla contabilização nem omissão nessa fórmula. O bug está
inteiramente na origem (seção 2), não aqui.

Achado secundário (não é bug, é confusão de nomenclatura que vale limpar na mesma correção): a
coluna `cmv_sales.other_fees` serve dois propósitos diferentes dependendo do canal — pra pedidos
vindos do Bling (ML, PDV) ela é populada como desconto comercial normal
(`detail.desconto.valor + detail.outrasDespesas`, linha 115), mas pra Shopee ela é reaproveitada
pra guardar o resíduo de "outras taxas da Shopee" (serviço + devolução fácil). É o mesmo campo de
banco com dois significados diferentes por canal — funciona matematicamente (a fórmula downstream
é cega a isso), mas é confuso pra quem for mexer de novo nesse código no futuro.

### 8.3 — Precisão decimal: hipótese confirmada

Reproduzi a conta exata em ponto flutuante com os valores reais do pedido:

```
cmv = 2 × 30.1075 = 60.215 (exato)
netPayout = 75.86 (exato, com os valores corrigidos)
result = 75.86 − 6.83 − 60.215 = 8.814999999999998   ← erro de representação binária do IEEE-754
Intl.NumberFormat('pt-BR') desse valor → "R$ 8,81"
```

**Confirmado**: a hipótese de Glauber está certa, mas o mecanismo exato é este — o app carrega os
valores em ponto flutuante de dupla precisão SEM arredondar nenhum valor intermediário (nem o CMV
unitário de 4 casas decimais, nem o imposto), arredondando só uma vez, no momento de exibir
(`money()`, `app/CmvReportView.tsx:33`, via `Intl.NumberFormat`). O resultado matemático exato aqui
é exatamente 8,815 — bem em cima da fronteira entre R$8,81 e R$8,82 — e a imprecisão binária do
IEEE-754 (0,1075, 0,86 e 6,83 não são representáveis exatamente em binário) faz esse valor cair um
fiapo abaixo de 8,815, arredondando pra baixo.

**Política de arredondamento documentada**: o app arredonda **só uma vez, no display final**,
nunca nos valores intermediários. Essa é a prática correta pra cálculos financeiros em cadeia
(arredondar a cada etapa acumula mais erro, não menos) — **não recomendo mudar essa política**,
só documentá-la explicitamente. Quando o resultado exato cai bem na fronteira de meio centavo
(como neste pedido), pode haver uma diferença de R$0,01 entre o valor exibido pelo app e uma conta
manual feita com os valores já arredondados — isso é esperado e não é um bug a corrigir, é uma
característica conhecida de qualquer cálculo financeiro em ponto flutuante arredondado uma única
vez no fim.

### 8.4 — Clamp de resíduo: proposta de classificação (sem mascarar)

Em vez do `Math.max(0, …)` atual (seção 2, Bug 2), a correção vai classificar o resíduo
`revenue − escrowAmount − commission − freightCost` em três faixas, sem nunca descartar
silenciosamente um valor negativo:

- **Resíduo positivo pequeno/moderado** → taxas adicionais da Shopee (serviço, devolução fácil
  etc.) — comportamento atual, mantido.
- **Resíduo negativo, dentro de uma tolerância de centavos** (ex.: até R$0,05) → arredondamento,
  registrado como tal, não como taxa.
- **Resíduo fora da tolerância (positivo grande ou negativo)** → não assumir automaticamente que é
  "taxa de marketplace": gravar um aviso no `audit` com o valor bruto e o `order_sn`, pra
  investigação manual — pode ser crédito legítimo (reembolso, cupom, ajuste), erro de integração
  (campo novo da Shopee não mapeado) ou, como neste caso, um bug na própria fórmula de frete.
  Nenhum resíduo fora da tolerância deve ser silenciosamente absorvido em `other_fees` sem esse
  registro.

### 8.5 — DRE "Taxas do marketplace" — achado relevante, não descartado por ausência de nome no código

Investigado via `SELECT` em `bling_expenses` (a tabela do DRE, completamente separada de
`cmv_sales` — `app/api/marketplaces/bling/dre/route.ts` nunca lê `cmv_sales`, e vice-versa — não
há sobreposição *de código*). Mas a pergunta de Glauber era sobre sobreposição *financeira*, e aí
o achado é relevante:

- Categoria `Taxas do marketplace` (grupo DRE 9) tem 18 lançamentos, somando R$50.162,80, de
  2025-09-29 a 2027-10-30.
- **13 desses lançamentos são de R$3.313,94 cada, idênticos até o centavo, mensais, de
  2026-10-30 a 2027-10-30, sem nenhum `historico` preenchido.** Taxa/comissão real de marketplace
  varia com o volume de vendas do mês — um valor fixo idêntico por 13 meses seguidos **não tem
  cara de comissão de venda**; parece mais um financiamento, parcelamento ou assinatura recorrente
  classificado (possivelmente por engano) nessa mesma categoria do Bling. Eu não tenho como saber
  o que é essa cobrança sem Glauber confirmar a origem real dela.
- Os outros 5 lançamentos (R$454,79 + R$2.182,19 + R$678,24 + R$383,00 + R$3.383,36 = R$7.081,58),
  de set/2025 a jan/2026, **esses sim** têm cara de fatura real de marketplace (`historico` cita
  "Ref. a NF nº ...").
- Comparando com `cmv_sales`: nos últimos ~4 meses (ago–dez/2026), a soma de
  comissão+frete+outras taxas só de Shopee+Mercado Livre já modeladas no CMV chega a
  R$79.820,33 — maior que o total inteiro da categoria do DRE, e os períodos não se alinham
  (DRE tem lançamentos futuros até out/2027; CMV só tem dados até dez/2026). Não dá pra provar
  nem descartar dupla contabilização com esses dados — dá pra afirmar com segurança que a maior
  parte do saldo da categoria (os 13 lançamentos de R$3.313,94) **não parece ser comissão de
  marketplace de verdade**, o que já é, por si só, uma inconsistência no DRE que vale a atenção de
  Glauber, independente do resultado final do FIN-01.
- **Não considero esse ponto encerrado** — só o que deu pra verificar com leitura direta no banco.
  Confirmar a origem dos 13 lançamentos de R$3.313,94 exige o próprio Glauber (ou quem lança essas
  despesas no Bling), não é algo que eu consiga resolver só com os dados já sincronizados.

### 8.6 — Pendências antes de prosseguir com código/testes/dry-run (seções 5, 6, 8, 9 do pedido)

Aguardando especificamente o payload do item 8.1 antes de:
- Codificar o nome final do campo de frete pago pelo comprador na correção.
- Escrever os testes de regressão com valores reais (os cenários sintéticos — frete 100% subsidiado,
  parcial, 100% do vendedor, múltiplos produtos, cupons, taxas extras, resíduo negativo,
  cancelamento, campo ausente, nova sincronização idempotente — já estão mapeados e serão
  implementados como função pura extraída de `syncShopeeFees`, testável sem bater na API da
  Shopee nem no banco).
- Montar a rotina de simulação dry-run dos 511 pedidos (não grava nada, só compara valor atual vs.
  recalculado) — a execução em massa continua dependendo de autorização separada, como já
  combinado; só a preparação do código está liberada.
