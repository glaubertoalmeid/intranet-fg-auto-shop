# FIN-01 — Diagnóstico técnico da precificação FG Auto Shop

Levantamento read-only. Nenhum código, fórmula, preço, configuração ou registro de banco foi
alterado nesta entrega — só consultas `SELECT` (Supabase e D1) para obter os valores
**realmente configurados**, em vez de presumi-los. Datas de referência das consultas: 2026-12-10.

## Achado principal, antes de qualquer detalhe

**Não existe UMA calculadora de precificação — existem três mecanismos de cálculo
independentes, com fórmulas matematicamente diferentes**, cada um cobrindo canais distintos:

| Mecanismo | Arquivo-fonte | Canais cobertos | Margem é % sobre |
|---|---|---|---|
| **A. Motor "pricing-engine"** | [lib/pricing-engine.ts](../lib/pricing-engine.ts) | Mercado Livre, Shopee | **preço de venda** (markup divisor) |
| **B. "Rentabilidade e CMV" / Intelligence** | [app/api/intelligence/pricing/route.ts](../app/api/intelligence/pricing/route.ts) | Mercado Livre, Shopee, Loja PDV (qualquer canal com dado) | **preço de venda**, mas com taxas **observadas**, não configuradas |
| **C. Precificação por NF-e (admin)** | [app/api/admin/price-from-nfe/route.ts](../app/api/admin/price-from-nfe/route.ts) | Loja física / qualquer loja Bling (uso manual, pontual) | **custo** (markup clássico) |

Isso significa: a mesma pergunta — "qual preço mínimo para vender com 15% de margem?" — pode ter
3 respostas diferentes dependendo de qual tela/endpoint foi usado, porque (A) usa taxas de
comissão/frete **configuradas manualmente numa tabela**, (B) usa a **média real observada nas
vendas dos últimos 90 dias**, e (C) nem calcula margem — aplica um markup sobre custo escolhido
na hora pelo usuário. Nenhum dos três é "errado" isoladamente — mas não há garantia de que
produzam o mesmo preço para o mesmo produto, e nada no código avisa o usuário dessa divergência
quando ele consulta mais de uma tela para o mesmo produto.

---

## 1. Estrutura atual

### 1.1 Módulos e arquivos

**A. Motor de precificação (ML/Shopee):**
- [lib/pricing-engine.ts](../lib/pricing-engine.ts) — `calculatePrice()`, `validatePriceConfig()`, `suggestedListPrice()`. Função pura, sem I/O.
- [lib/pricing-server.ts](../lib/pricing-server.ts) — `serverPrice()`, injeta a config gravada em D1 (ou o default) antes de chamar `calculatePrice`.
- [lib/pricing-defaults.json](../lib/pricing-defaults.json) — valores-padrão de fábrica (nunca usados sozinhos em produção — ver 1.2).
- **Consumidores** (todos chamam a mesma função, nunca reimplementam):
  - [app/ListingCatalogView.tsx:192-202](../app/ListingCatalogView.tsx) — calculadora embutida na tela "Catálogo de Anúncios" (roda `calculatePrice` **no navegador**, com a config buscada em `/api/listings/pricing-config`).
  - [app/api/pricing/route.ts](../app/api/pricing/route.ts), [app/api/pricing/[id]/route.ts](../app/api/pricing/%5Bid%5D/route.ts), [app/api/pricing/calculate/route.ts](../app/api/pricing/calculate/route.ts) — CRUD de simulações salvas (tabela D1 `pricing_products`), tela própria por trás da permissão `preco_ecommerce`.
  - [app/api/pricing-config/route.ts](../app/api/pricing-config/route.ts) — GET/PUT das taxas (tabela D1 `pricing_settings`).
  - [app/api/preco-ecommerce/route.ts](../app/api/preco-ecommerce/route.ts) + [lib/precificador.html](../lib/precificador.html) — calculadora HTML **standalone**, servida para a conta Pantera (comentário no código: `PANTERA_SHARED_PRICING`). As funções `calculatePrice`/`validatePriceConfig` são **serializadas e injetadas** no HTML — não há duplicação de fórmula, é literalmente o mesmo código. **Mas o CONFIG dessa página é editável localmente no navegador** ([lib/precificador.html:842-853](../lib/precificador.html)) e **nunca grava de volta** em `pricing_settings` — é um override só daquela sessão, que não aparece em nenhum outro lugar do sistema.
  - [app/api/marketplaces/bling/cmv/simulate-price/route.ts](../app/api/marketplaces/bling/cmv/simulate-price/route.ts) — "Simulação de reajustes" (FG-CL-005 Entrega 2), reaproveita `serverPrice` sem recriar o cálculo.

**B. "Rentabilidade e CMV" — preço mínimo/ideal e margem de contribuição:**
- [app/api/intelligence/pricing/route.ts](../app/api/intelligence/pricing/route.ts) — endpoint de cálculo.
- [app/IntelligenceView.tsx:199-220](../app/IntelligenceView.tsx) — tela "Preços e Margens", dropdown de canal **hardcoded** com 3 opções (`Mercado Livre`, `Shopee - Via APP Bling 14/04/2025 12:49:59`, `Loja PDV` — ver 1.3).
- [app/api/marketplaces/bling/cmv-margin-config/route.ts](../app/api/marketplaces/bling/cmv-margin-config/route.ts) — CRUD da tabela Supabase `cmv_margin_config` (imposto/margem mínima/margem ideal por canal).
- [app/CmvReportView.tsx:598-611](../app/CmvReportView.tsx) — formulário de configuração desses parâmetros, dentro da tela "Rentabilidade e CMV".
- [lib/cmv-client.ts:71-110](../lib/cmv-client.ts) — `consolidateBySkuChannel()`, onde `contributionMargin`/`grossProfit`/`markup` são calculados e **explicitamente separados** (ver seção 4).
- [app/api/marketplaces/bling/cmv/route.ts:237-343](../app/api/marketplaces/bling/cmv/route.ts) — cálculo por item de venda (`result`, `margin`) que alimenta o consolidado acima.

**C. Precificação por NF-e (Loja física/PDV) — admin, manual, pontual:**
- [app/api/admin/price-from-nfe/route.ts](../app/api/admin/price-from-nfe/route.ts) — `action=preview` (lê a NF-e e casa produtos por SKU) e `action=apply` (grava `preco = custo × (1+markup)` no Bling e, opcionalmente, no vínculo de uma loja).
- Endpoints auxiliares no mesmo arquivo: `action=store-prices` (ajusta só o preço já vinculado numa loja, sem criar vínculo) e `action=supplier-notes` (lista NF-es de um fornecedor).
- Não tem tela própria na intranet — é **invocado via `fetch()` colado no console do navegador**, pelo usuário Master, igual ao padrão documentado no `CLAUDE.md` para `app/api/admin/*`.
- Outros endpoints adjacentes, mas que **não calculam preço** (só leem/gravam valores já decididos por fora): [app/api/admin/update-bling-prices-pdv](../app/api/admin/update-bling-prices-pdv/route.ts) (aplica uma lista de preços de um JSON), [app/api/marketplaces/bling/price-table-lookup/route.ts](../app/api/marketplaces/bling/price-table-lookup/route.ts) (investigação pontual da API do Bling, comentário no próprio arquivo: "Investigação pontual" — não é uma funcionalidade, é uma sondagem de endpoint).

### 1.2 Fontes de dados

| Dado | Fonte real | Observação |
|---|---|---|
| Custo do produto (A e C) | Campo `precoCusto` do Bling (fallback `custo`, ou `fornecedor.precoCusto`) | [lib/bling-cost.ts:6](../lib/bling-cost.ts) — **um único número**, sem decomposição de impostos/frete de compra (ver seção 2) |
| Custo do produto (B) | Tabela Supabase `products.cost` (sincronizada do Bling) | [app/api/intelligence/pricing/route.ts:32-35](../app/api/intelligence/pricing/route.ts) |
| Embalagem/despesa extra (B) | Tabela Supabase `product_settings` | Se ausente, assume R$0 e sinaliza isso como "incompleto" no retorno — nunca finge que é R$0 com certeza |
| Comissão/frete/taxas (A) | Tabela configurada manualmente — D1 `pricing_settings` (ou `lib/pricing-defaults.json` se nunca configurada) | **Tabela fixa**, não reage a mudanças reais de taxa até alguém editar |
| Comissão/frete/outras taxas (B) | **Média real observada** em `cmv_sales` dos últimos 90 dias, por canal | [app/api/intelligence/pricing/route.ts:49-61](../app/api/intelligence/pricing/route.ts) — se não houver venda no período, assume 0% e avisa que está "provavelmente subestimado" |
| Imposto (A) | D1 `pricing_settings.imposto` — valor único para todos os canais | — |
| Imposto/margem mín./margem ideal (B) | Tabela Supabase `cmv_margin_config`, por canal | Ver valores reais na seção 4 |
| Preço real vigente no canal (B) | `/produtos/lojas` do Bling | [app/api/intelligence/pricing/route.ts:65-73](../app/api/intelligence/pricing/route.ts) |

### 1.3 Parâmetros configuráveis e valores atuais (consultados agora, não a tabela de fábrica)

**D1 `pricing_settings` (motor A) — única linha, `updated_by: "Glauber Alemida"`, `updated_at: 2026-09-16`:**
margem **15%** · imposto **6%** (o default de fábrica em `pricing-defaults.json` é 5% — **foi alterado manualmente** para 6%, então o arquivo JSON não reflete a configuração real) · tacos **0%** · divisor cúbico **6000** · comissão ML Clássico **12%** / Premium **17%** · faixas Shopee e tabela de frete ML idênticas às de fábrica (não foram alteradas).

**Supabase `cmv_margin_config` (motor B):**

| Canal | Imposto | Margem mínima | Margem ideal |
|---|---|---|---|
| `geral` (default p/ qualquer canal sem linha própria) | 6% | **10%** | **15%** |
| `Loja PDV` | 6% | **20%** | **30%** |
| `Mercado Livre` | 6% | 10% | 15% |

**Sim, a regra de margem mínima 10% / ideal 15% existe de verdade** — mas só para o canal
"geral" e para "Mercado Livre" explicitamente. **Loja PDV tem regra própria e mais exigente**
(20%/30%). **Não existe linha para Shopee nem para NuvemShop** — ambos caem no "geral" (10%/15%)
por ausência de configuração específica, não porque alguém decidiu que a regra geral se aplica
a eles.

### 1.4 Implementado vs. apenas planejado

| Item | Situação |
|---|---|
| Calculadora ML/Shopee (motor A) | **Implementado e em uso** (3 telas o consomem) |
| Preço mínimo/ideal por canal com dado real (motor B) | **Implementado**, mas só exposto na tela para 3 canais fixos (ver abaixo) |
| Precificação Loja física | **Implementado só como ação manual de admin** (NF-e × markup) — não existe calculadora contínua para esse canal |
| **Precificação Nuvemshop** | **Não implementado em nenhuma tela.** O motor A rejeita explicitamente qualquer `platform` que não seja `ml`/`shopee` ([lib/pricing-engine.ts:41](../lib/pricing-engine.ts): `throw new Error('Plataforma inválida.')`). O motor B é tecnicamente genérico por canal, mas o dropdown da única tela que o usa ([app/IntelligenceView.tsx:213](../app/IntelligenceView.tsx)) **não lista NuvemShop como opção** — só é alcançável chamando a API diretamente, o que nenhum usuário faz pela interface |
| Limite de desconto automático / regra de desconto máximo | **Não implementado.** Só existe um clamp de sanidade (0%–90%) sobre uma taxa de desconto médio histórico informada manualmente, usado para sugerir um preço de tabela que compense esse desconto — não é uma regra de margem mínima sob desconto ([app/api/marketplaces/bling/cmv/simulate-price/route.ts:64](../app/api/marketplaces/bling/cmv/simulate-price/route.ts)) |

---

## 2. Formação do custo

- **Custo final = campo `precoCusto` do Bling**, lido como está, sem nenhuma lógica no código que
  some ou decomponha impostos de compra, frete de compra, seguro ou outras despesas de aquisição
  sobre ele ([lib/bling-cost.ts](../lib/bling-cost.ts)). Se esse campo estiver zerado ou ausente, o
  código **recusa o cálculo** em vez de assumir zero (`throw new Error('Custo ausente ou inválido
  no Bling...')`).
- **O que é importado do Bling:** só o valor de `precoCusto` (mais peso/dimensões do produto, usados
  no cálculo de frete do Mercado Livre). **Comissão, frete de venda e outras taxas de marketplace
  nunca são importadas do Bling** — o comentário no próprio código confirma isso:
  > "'imposto' não existe em nenhum campo do Bling nem das APIs de marketplace (confirmado
  > testando pedidos reais)" — [app/api/marketplaces/bling/cmv-margin-config/route.ts:9-11](../app/api/marketplaces/bling/cmv-margin-config/route.ts)
- **Impostos e despesas de aquisição incluídos no custo:** **não verificável pelo código.** O
  `precoCusto` é um único número que Glauber decide como preencher dentro do próprio Bling — o
  código da intranet não tem visibilidade sobre se ICMS-ST, IPI, frete de compra ou seguro já
  estão somados ali dentro. A única rotina que lê os componentes de uma NF-e de entrada
  separadamente (`frete`, `seguro`, `outrasDespesas`, `desconto` —
  [app/api/admin/price-from-nfe/route.ts:80](../app/api/admin/price-from-nfe/route.ts)) faz isso só
  para **exibir ao usuário em modo preview**, nunca para somar automaticamente num custo —
  quem decide o que entra no custo final é o humano, lendo esses números manualmente antes de
  confirmar o `action=apply`.
- **Custo usado como base da precificação:** o mesmo `precoCusto` em todos os três mecanismos (A,
  B e C) — nenhum deles reconstrói o custo a partir de notas fiscais automaticamente; todos
  partem do número já salvo no Bling (A/C) ou já sincronizado em `products.cost` no Supabase (B,
  que é o mesmo `precoCusto`, só que espelhado).

---

## 3. Fórmulas por canal

### 3.1 Mercado Livre e Shopee — motor A ([lib/pricing-engine.ts:23-55](../lib/pricing-engine.ts))

```
base = custo + embalagem + despesa_extra
denominador = 1 − comissão − imposto − tacos − margem
preço_candidato = max(faixa.mín, (base + taxa_fixa_da_faixa) / denominador)
preço_de_venda = o menor preço_candidato válido entre todas as faixas de frete/comissão
```

- **Mercado Livre**: a faixa de frete depende do peso cobrado (`max(peso real, peso cúbico)`,
  peso cúbico = `altura×largura×comprimento / 6000`) e, dentro da faixa de peso, de uma tabela de
  taxa fixa progressiva por preço de venda (8 degraus). A comissão é fixa por modalidade:
  **Clássico 12%** ou **Premium 17%** (valores atualmente configurados).
- **Shopee**: não depende de peso — só de 5 faixas de preço, cada uma com sua própria comissão e
  taxa fixa (ex.: até R$79,99 → 20% + R$4; de R$100 a R$199,99 → 14% + R$20).
- **Componentes considerados**: custo, embalagem, despesa extra, comissão do canal, imposto
  (6%, configurado — único valor para todos os canais deste motor), taxa fixa de
  frete/transação da faixa escolhida. **"Tacos" (verba de anúncio patrocinado) existe como
  parâmetro, mas está configurado em 0% hoje.**
- Esse motor **nunca** cobre Loja física ou NuvemShop — tenta e lança erro.

### 3.2 "Rentabilidade e CMV" — preço mínimo/ideal (motor B, [app/api/intelligence/pricing/route.ts:75-83](../app/api/intelligence/pricing/route.ts))

```
custo_fixo = custo + embalagem + despesa_extra
denominador = 1 − comissão_observada − frete_observado − outras_taxas_observadas − imposto − margem
preço = custo_fixo / denominador
```

Calculado duas vezes por produto/canal: uma com a margem mínima do canal, outra com a margem
ideal — "preço mínimo" e "preço ideal". A diferença estrutural para o motor A: aqui
comissão/frete/outras taxas **não vêm de uma tabela configurada**, vêm da **média real
observada** nas vendas dos últimos 90 dias daquele canal (% sobre o faturamento) — se não houver
vendas suficientes no período, o cálculo é marcado como incompleto em vez de assumir taxa zero
silenciosamente.

### 3.3 Loja física / PDV

Não existe fórmula de margem para esse canal fora da ferramenta de admin por NF-e:

```
preço = custo × (1 + markup)
```

`markup` é digitado manualmente a cada uso (sem valor padrão salvo), validado só para estar
entre 0 e 1000% — [app/api/admin/price-from-nfe/route.ts:140-142](../app/api/admin/price-from-nfe/route.ts).
Isso é **markup sobre custo**, não margem sobre preço de venda — matematicamente diferente das
fórmulas 3.1/3.2. Separadamente, o motor B (seção 3.2) também é capaz de calcular preço mínimo/
ideal para o canal "Loja PDV" com as regras de 20%/30% — essa é a única via onde a Loja física
tem uma régua de margem de verdade, mas ela não se conecta com a ferramenta de NF-e: uma gera um
preço de referência (consulta), a outra grava um preço de fato no Bling (ação) — nada liga as duas.

### 3.4 Nuvemshop

**Não existe fórmula implementada para este canal em nenhuma tela.** O motor A rejeita o canal
explicitamente. O motor B poderia, em tese, calcular (é genérico por canal), mas:
- Não há linha própria em `cmv_margin_config` para `NuvemShop` — cairia na regra "geral" (10%/15%).
- A tela que usa o motor B ([app/IntelligenceView.tsx:213](../app/IntelligenceView.tsx)) não lista
  NuvemShop como opção de canal — só é alcançável chamando a API diretamente.
- Há apenas 8 vendas registradas em `cmv_sales` para NuvemShop nos últimos 90 dias
  (R$254,25 de faturamento, comissão/frete/outras taxas zeradas) — amostra pequena demais para
  qualquer taxa observada ser representativa, mesmo se a tela existisse.

---

## 4. Margens e política comercial

- **Como são calculados os percentuais de margem:** no motor A e no motor B, a margem é embutida
  no **denominador** da fórmula de preço (`1 − ... − margem`) — isto é, a margem é garantida como
  **% do preço de venda final**, não do custo. No mecanismo C (NF-e), não existe conceito de
  margem — só markup sobre custo.
- **O percentual é aplicado sobre o custo ou sobre o preço de venda?** Sobre o **preço de venda**
  nos motores A e B (confirmado pela fórmula e por teste: ver exemplos da seção 5, onde o lucro
  dividido pelo preço de venda bate exatamente com a margem configurada). Sobre o **custo** no
  mecanismo C (markup clássico).
- **"Margem de contribuição" corresponde ao conceito financeiro, ou é markup?** **Corresponde ao
  conceito financeiro real**, e o código a distingue explicitamente de margem bruta e de markup —
  não são a mesma coisa tratada com nomes diferentes:
  - `grossProfit`/`grossMarginPct` = receita − CMV, sem nenhuma taxa — **margem bruta**.
  - `contributionMargin`/`contributionMarginPct` = receita − comissão − frete − desconto − imposto
    − CMV — **margem de contribuição de verdade**, líquida de todos os custos variáveis da venda.
  - `markup` = receita / CMV — um **índice**, não uma margem, mantido como campo separado.

    Fonte: [lib/cmv-client.ts:80-108](../lib/cmv-client.ts) e o comentário que documenta exatamente
    essa separação; a tela [app/CmvReportView.tsx:519-524](../app/CmvReportView.tsx) rotula cada um
    corretamente ("Margem de contribuição (líquida de comissão/frete/desconto/imposto)" vs.
    "Margem bruta" na visão por produto sem canal).
- **Como são calculados os preços mínimos, ideais e promocionais?** Mínimo/ideal: seção 3.2 (duas
  execuções da mesma fórmula, uma por margem mínima, outra por margem ideal, por canal).
  **Preço promocional não tem fórmula própria em lugar nenhum do código** — é um campo que o
  usuário preenche direto no Bling/marketplace; a intranet só o lê (ex.: `precoPromocional` nas
  consultas a `/produtos/lojas`), nunca o calcula.
- **Existem regras de margem mínima de 10% e ideal de 15%?** **Sim, confirmado em dado real** —
  são os valores configurados hoje para "geral" e "Mercado Livre" em `cmv_margin_config`. Loja PDV
  tem 20%/30%, não 10%/15%. Shopee e NuvemShop não têm linha própria, herdam 10%/15% do "geral"
  por omissão.
- **Como são calculados os limites de desconto?** **Não existe limite de desconto como regra de
  negócio.** O único controle relacionado é um clamp de sanidade (0%–90%) sobre uma taxa de
  desconto médio histórico que o usuário informa manualmente na simulação de reajuste — usado só
  para sugerir um preço de tabela maior que compense esse desconto médio no checkout, nunca para
  impedir ou alertar sobre descontos que erodiriam a margem.

---

## 5. Exemplos práticos — produto com custo final de R$ 100,00

Premissas explicitadas (nenhuma inventada sem aviso): embalagem R$0, despesa extra R$0. Para o
motor A (Mercado Livre), que depende de peso/dimensões para achar a faixa de frete, assumi peso
0,5 kg e embalagem 15×15×10 cm (peso cúbico 0,375 kg < peso real → peso cobrado 0,5 kg) — **essa
escolha de peso é minha, não um padrão do sistema**; outro peso dá outro preço.

### 5.1 Motor A — calculadora ML/Shopee (taxas atualmente configuradas: margem 15%, imposto 6%, tacos 0%)

| Canal | Preço de venda | Imposto | Comissão | Taxa fixa | Lucro | Margem sobre preço | Markup efetivo (preço/custo) |
|---|---|---|---|---|---|---|---|
| Mercado Livre — Clássico (comissão 12%) | **R$ 178,89** | R$ 10,73 | R$ 21,47 | R$ 19,85 | R$ 26,84 | **15,00%** | 1,789× |
| Mercado Livre — Premium (comissão 17%) | **R$ 193,31** | R$ 11,60 | R$ 32,86 | R$ 19,85 | *(abaixo)* | 15,00%¹ | 1,933× |
| Shopee (faixa R$100–R$199,99: comissão 14% + taxa fixa R$20) | **R$ 184,62** | R$ 11,08 | R$ 25,85 | R$ 20,00 | R$ 27,70 | **15,00%** | 1,846× |

¹ Lucro Premium = 193,31×(1−0,17−0,06) − 100 − 19,85 = 193,31×0,77 − 119,85 = R$ 28,99; margem =
28,99/193,31 = 15,00% — confere.

Em todos os três casos a margem bate **exatamente** com a margem configurada (15%) porque a
fórmula resolve o preço para atingi-la — isso é esperado do motor, não uma coincidência da
amostra.

### 5.2 Motor B — "Rentabilidade e CMV" (preço mínimo/ideal, taxas REAIS observadas nos últimos 90 dias a partir de hoje, 2026-12-10)

| Canal | Comissão observada | Frete observado | Outras taxas observadas | Imposto configurado | Preço mínimo (margem mín.) | Preço ideal (margem ideal) |
|---|---|---|---|---|---|---|
| Mercado Livre | 15,97% | 14,37% | 0,00% | 6% | **R$ 186,35** (margem mín. 10%) | **R$ 205,49** (margem ideal 15%) |
| Shopee | 13,01% | 12,15% | 12,55% | 6% | **R$ 216,03** (margem mín. 10%) | **R$ 242,28** (margem ideal 15%) |
| Loja PDV | 0,00% | 0,00% | 3,79% | 6% | **R$ 142,43** (margem mín. 20%) | **R$ 166,09** (margem ideal 30%) |

Esses percentuais são a média real de 380 vendas Mercado Livre, 382 vendas Shopee e 1.732 vendas
Loja PDV registradas em `cmv_sales` na janela de 90 dias — **vão mudar conforme o histórico de
vendas evoluir**; não são uma taxa fixa de tabela como no motor A. Note que o resultado é bem
diferente do motor A (ex.: Mercado Livre R$178,89 no motor A vs. R$186,35–205,49 no motor B, para
o mesmo custo) — a causa raiz é que o motor A usa comissão de tabela (12%) e nenhum frete
embutido na margem (o frete do motor A é uma taxa fixa somada ao custo, não um % do preço),
enquanto o motor B trata **frete como % observado do faturamento** (14,37%) — são modelos
diferentes de como o frete entra na conta, não um erro de um dos dois.

### 5.3 Loja física — ferramenta de NF-e (markup manual, sem valor-padrão salvo)

Não há "o" preço para R$100,00 de custo nesse mecanismo — depende do markup que o usuário digitar
a cada uso. Ilustrativo com markup de 50% (valor arbitrário, só para mostrar a fórmula):
`preço = 100 × (1 + 0,50) = R$ 150,00`. Markup efetivo = 1,5×; não há conceito de "margem sobre
preço de venda" calculado por essa ferramenta — margem equivalente seria 33,3% (50/150), mas o
código nunca calcula ou exibe esse número.

### 5.4 NuvemShop — ilustrativo, fora da interface, amostra de só 8 vendas

Usando o motor B com a regra "geral" (10%/15%, única aplicável, já que não há linha própria) e as
taxas observadas de NuvemShop (comissão 0%, frete 0%, outras taxas 0% — os únicos 8 registros do
período não têm nenhuma taxa de marketplace lançada, o que é esperado nesse canal, mas também
pode significar que a integração não está decompondo taxa alguma para esse canal):
preço mínimo = 100/(1−0−0−0−0,06−0,10) = **R$ 119,05**; preço ideal =
100/(1−0−0−0−0,06−0,15) = **R$ 126,58**. **Essa conta só foi possível chamando a API
diretamente nesta investigação — nenhuma tela da intranet oferece essa opção hoje**, e a amostra
de 8 vendas é estatisticamente insuficiente para confiar nesses percentuais.

---

## 6. Evidências técnicas

### 6.1 Arquivos, funções e trechos responsáveis por cada fórmula

| Fórmula | Arquivo | Função/linhas |
|---|---|---|
| Motor A (ML/Shopee) | [lib/pricing-engine.ts](../lib/pricing-engine.ts) | `calculatePrice()` linhas 23–55 |
| Config do motor A (gravada) | [lib/pricing-server.ts](../lib/pricing-server.ts) | `serverPrice()` linhas 8–12 |
| Preço mínimo/ideal (motor B) | [app/api/intelligence/pricing/route.ts](../app/api/intelligence/pricing/route.ts) | `GET()` linhas 21–92, fórmula linhas 75–83 |
| Markup por NF-e (mecanismo C) | [app/api/admin/price-from-nfe/route.ts](../app/api/admin/price-from-nfe/route.ts) | `action==="apply"` linhas 139–161 |
| Margem de contribuição / margem bruta / markup | [lib/cmv-client.ts](../lib/cmv-client.ts) | `consolidateBySkuChannel()` linhas 93–110 |
| Resultado por item de venda (`result`, base da margem de contribuição) | [app/api/marketplaces/bling/cmv/route.ts](../app/api/marketplaces/bling/cmv/route.ts) | linhas 249–263 |
| Extração do custo-base | [lib/bling-cost.ts](../lib/bling-cost.ts) | `extractBlingCost()` |

### 6.2 Diferenças entre o cálculo na interface e no backend

- **Motor A: nenhuma diferença, por construção.** [app/ListingCatalogView.tsx:3](../app/ListingCatalogView.tsx)
  importa `calculatePrice` diretamente de `lib/pricing-engine.ts` e roda **no navegador**, com a
  config buscada do servidor; `lib/precificador.html` recebe as mesmas funções **serializadas e
  injetadas** pelo servidor ([app/api/preco-ecommerce/route.ts:9](../app/api/preco-ecommerce/route.ts));
  os endpoints server-side (`/api/pricing/*`, `/api/marketplaces/bling/cmv/simulate-price`) chamam
  a mesma função via `serverPrice`. É literalmente o mesmo código em todos os pontos — não há
  como divergir por reimplementação.
- **Risco real encontrado, mas de configuração, não de fórmula:** `lib/precificador.html` permite
  editar margem/comissões **localmente no navegador** daquela sessão
  ([lib/precificador.html:842–853](../lib/precificador.html)), sem persistir em `pricing_settings`.
  Se a pessoa usando essa página mudar os valores ali, os preços que ela vê deixam de corresponder
  aos que `/api/pricing-config` (e as outras telas) mostram — **sem nenhum aviso na tela de que a
  config local diverge da oficial**. Não é um bug de fórmula, é uma lacuna de sincronização de
  configuração entre a tela standalone e o resto do sistema.
- **Motores A e B calculam valores diferentes para o mesmo produto, por design, não por erro.**
  Ver seção 5.2 — A usa tabela fixa, B usa taxa observada. Como nenhuma tela mostra os dois lado a
  lado, um usuário consultando só uma delas não tem como saber que a outra daria um número
  diferente.
- **Canal Shopee identificado por uma string de nome de lote de importação.** O valor real salvo
  em `cmv_sales.channel` para Shopee é `"Shopee - Via APP Bling 14/04/2025 12:49:59"` (confirmado
  por consulta direta ao banco), e esse texto exato está **hardcoded** como opção do dropdown em
  [app/IntelligenceView.tsx:213](../app/IntelligenceView.tsx) para que o filtro funcione. Isso
  não é uma fórmula errada, mas é frágil: se uma futura sincronização do Bling gravar esse canal
  com outro nome, a opção do dropdown deixa de casar com os dados e o preço mínimo/ideal da Shopee
  passa a vir com "sem histórico" silenciosamente, sem motivo aparente para quem só olha a tela.

### 6.3 Limitações desta entrega

- Os valores de comissão/frete/outras taxas observadas (seção 5.2) são os de **hoje**
  (2026-12-10, janela de 90 dias) — mudam com o tempo por design do próprio mecanismo B; qualquer
  validação financeira posterior deve reconsultar, não reusar os números deste relatório.
- Não verifiquei, porque está fora do alcance do código, **o que exatamente Glauber inclui** no
  campo `precoCusto` de cada produto no Bling (se ICMS-ST/frete de compra/seguro já estão
  somados ou não) — só confirmei que o código não faz essa decomposição automaticamente.
  Se precisar validar isso financeiramente, é necessário conferir manualmente alguns produtos no
  Bling, comparando `precoCusto` com a NF-e de compra correspondente.

---

## Restrições preservadas

Nenhum código, fórmula, preço ou configuração foi alterado. Nenhuma migração, deploy ou escrita
em produção foi executada — só leituras (`SELECT`) no Supabase e no D1, para evidência, e leitura
de arquivos do repositório. Este documento não amplia o escopo para DRE, despesas fixas ou gestão
financeira geral — cobre exclusivamente o funcionamento atual da precificação, como pedido.
