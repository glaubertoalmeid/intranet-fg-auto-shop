# Análise técnica — Inteligência Comercial × Gestão de Suprimentos

Status: **análise técnica apenas, nenhum código alterado, nenhum deploy**. Leitura de código e,
quando indicado, leitura do banco (read-only) — nada escrito em produção.

## 1. Comparação funcional

### Objetivo principal de cada módulo

- **Inteligência Comercial** (`app/IntelligenceView.tsx`, 311 linhas, 8 abas): foco **comercial/preço/
  concorrência** — "o que está travando as vendas, onde estão as oportunidades". Pensado pra decisão
  de precificação, posicionamento e expansão de canal.
- **Gestão de Suprimentos** (`app/SupplyManagementView.tsx`, 672 linhas, 6 abas): foco
  **operacional/estoque/compras/fornecedores** — catálogo, estoque físico, correção de custo,
  reposição e fornecedores "num só lugar" (citação do próprio cabeçalho do módulo).

### Funcionalidades exclusivas de cada um

**Só em Inteligência Comercial:**
- Diagnóstico por anúncio (aba Anúncios — fatos/hipóteses/o que falta saber por produto).
- Captura manual de preço de concorrente + comparação com preço próprio (aba Concorrentes,
  tabela `competitor_listings`, exclusiva deste módulo).
- Cálculo de preço recomendado pela política comercial × preço estimado por taxas históricas ×
  preço praticado, com margem de contribuição projetada/realizada (aba Preços e margens,
  `/api/intelligence/pricing`).
- Fila de oportunidades com 5 tipos (`cotacao_fornecedor`, `oferta_parado`, `lacuna_canal`,
  `kit_pronto`, `kit_bloqueado`) — ver seção 2 sobre duplicidade parcial com Suprimentos.
- Assistente de IA por chat, perguntas livres sobre a operação (`/api/intelligence/ask`, usa
  `lib/ai-secret.ts`/chave de IA) — único uso de IA generativa dos dois módulos.
- KPI "Produtos sem custo" / "Custo estimado (não real)" na Visão geral.

**Só em Gestão de Suprimentos:**
- Catálogo de produtos completo (`ProductsView`, reaproveitado, não duplicado).
- Edição de preços em massa via Excel (exportar/importar planilha, simular política comercial
  sem aplicar em lugar nenhum).
- Gestão de custos: correção manual de custo ausente/estimado/inconsistente, com busca de NF-e
  do fornecedor, histórico de correções, vínculo com kit (`cost_corrections`).
- Compras (`PurchasingView`, tela completa de sugestão de reposição — IC só mostra um resumo
  dela, ver seção 2).
- Fornecedores: CRUD completo (`/api/suppliers`).
- Estoque Inteligente (Sprint 02): régua estendida configurável (30/60/90/120/180 dias,
  recém-chegado, nunca vendeu, histórico insuficiente, excesso, risco de ruptura), capital
  imobilizado sem dupla contagem de kit, central de atenção com histórico de acompanhamento,
  painel de limiares configuráveis, status de sincronização por rotina, **integração com o
  agente Pantera/OpenClaw** (exclusiva deste módulo).

### Funcionalidades duplicadas (achado principal desta análise)

Encontrei **três implementações independentes** da mesma pergunta de negócio ("este produto está
parado/zerado/merece atenção?"), com critérios e janelas de tempo diferentes entre si:

| # | Onde | Critério | Configurável? | Usado por |
|---|---|---|---|---|
| 1 | [`lib/products.ts:101-112`](../lib/products.ts#L101) (`computeAlerts`) | zerado = estoque≤0; parado_30/60/90 = dias desde `last_sale_at` fixo (30/60/90) | Não | `/api/products` → Visão geral e aba Estoque (tabela simples) de **Suprimentos** |
| 2 | [`app/api/intelligence/opportunities/route.ts:41-55`](../app/api/intelligence/opportunities/route.ts#L41) | "zerado que vende" = estoque≤0 **e** vendeu nos últimos 90 dias; "parado" = sem venda há ≥90 dias (janela de 365 dias) | Não | aba **Oportunidades** de **Inteligência Comercial** |
| 3 | [`lib/stock-intelligence.ts`](../lib/stock-intelligence.ts) (Sprint 02) | régua 30/60/90/120/180 dias **configurável**, + recém-chegado, nunca vendeu, histórico insuficiente, excesso (× média mensal), risco de ruptura (cobertura em dias) | Sim (`stock_intelligence_config`) | aba **Estoque** (central de atenção) de **Suprimentos** + Pantera/OpenClaw |

As implementações #1 e #3 são duplicação **deliberada e documentada** — o próprio código do Sprint 02
diz isso explicitamente: *"Separado de lib/products.ts (que só cobre os alertas simples já
existentes)... de propósito"* ([`lib/stock-intelligence.ts:1-6`](../lib/stock-intelligence.ts#L1)).
Decisão consciente de manter a régua simples ao lado da nova, mais rica — **não é bug**.

A implementação **#2 parece ser a duplicação menos justificada**: foi escrita pra "Etapa 6" da
Inteligência Comercial, antes do Sprint 02 existir, e hoje resolve (de forma mais simples e sem
nenhuma configuração) um subconjunto do que a régua inteligente (#3) já cobre melhor — exceto
"zerado que vende" (zero estoque **com** venda recente), que é um caso que a régua inteligente
**não cobre** (o `riscoRuptura` dela exige `stockPhysical>0`, então um produto já zerado nunca entra
nessa classificação — ver [`lib/stock-intelligence.ts:97`](../lib/stock-intelligence.ts#L97)).

### Indicadores apresentados em ambos

- "Valor sugerido a repor" / "itens abaixo da régua" / "zerados que vendem": Suprimentos mostra a
  lista completa (`PurchasingView`), Inteligência Comercial mostra só os 3 números-resumo na aba
  "Estoque e compras", com texto explícito dizendo pra ir em Suprimentos pra ver a lista
  (`app/IntelligenceView.tsx:254`). Mesmo endpoint (`/api/purchasing/suggestions`), não há cálculo
  duplicado aqui — é reaproveitamento legítimo de dado, só a apresentação é redundante.
- "Produtos ativos" / contagem de produtos: ambos leem `/api/products`.

### Qual módulo está mais completo e funcional hoje

**Gestão de Suprimentos** é o mais completo e maduro: 672 linhas vs. 311, cobre o ciclo operacional
inteiro (produto → estoque → custo → compra → fornecedor), tem a única integração com agente de IA
operacional (Pantera), painel de configuração e histórico de acompanhamento. Inteligência Comercial
tem funcionalidades genuinamente únicas e valiosas (concorrência, precificação por política, chat
assistente), mas sua camada de "estoque e compras" é claramente um resumo/atalho, não uma segunda
implementação madura.

## 2. Comparação técnica

### Páginas, componentes, APIs e tabelas usados por cada um

| | Inteligência Comercial | Gestão de Suprimentos |
|---|---|---|
| Componente raiz | `app/IntelligenceView.tsx` | `app/SupplyManagementView.tsx` |
| Sub-componentes próprios | `ProductPicker`, `VisaoGeral`, `Anuncios`, `Concorrentes`, `Oportunidades`, `PrecosMargens`, `EstoqueCompras`, `PlanoAcao`, `Assistente` | `ProductsView` (importado), `PurchasingView` (importado), `OverviewTab`, `StockTab`, `CostManagementTab`, `SuppliersTab`, `BulkPriceExcelTab`, `AttentionCenter`, `StockAttentionList`, `StockConfigPanel`, `SyncStatusPanel` |
| Rotas de API próprias | `/api/intelligence/{status,opportunities,competitors,competitors/compare,diagnostics,pricing,ask,kit-components-backfill}` | `/api/stock-intelligence/{config,detect,overview}`, `/api/cost-corrections{,/nfe-lookup}`, `/api/suppliers{,/[id]}`, `/api/products/price-sheet` |
| Rota **compartilhada** | `/api/intelligence/action-plan` (domain=comercial) | `/api/intelligence/action-plan` (domain=estoque) |
| Rotas lidas em comum | `/api/products`, `/api/purchasing/suggestions` | `/api/products`, `/api/purchasing/suggestions` |
| Tabelas Supabase próprias | `competitor_listings` (concorrentes) | `cost_corrections`, `suppliers`, `stock_intelligence_config`, `price_sheet_history` (nomes aproximados, ver rotas) |
| Tabela compartilhada | `action_plan` (coluna `domain` discrimina) | `action_plan` |
| Tabelas lidas em comum | `products`, `cmv_sales` | `products`, `cmv_sales`, `purchase_history` |

### Ambos consultam as mesmas fontes de dados?

Sim, parcialmente: `products` e `cmv_sales` (Supabase) são lidos por ambos, cada um com sua própria
consulta/agregação — não há um serviço único de "estoque"/"vendas" compartilhado entre os dois,
cada módulo faz sua própria query.

### Regras de negócio ou cálculos duplicados

- **Sim, estoque parado/zerado** — ver tabela da seção 1 (3 implementações).
- **Não, precificação** — `/api/intelligence/pricing` e a aba "Preços em massa (Excel)" de
  Suprimentos **reaproveitam o mesmo** `lib/pricing-policy.ts` (`recommendedPrice`,
  `projectedContributionMarginPct`, `effectiveMarkup`) — é a mesma regra de negócio, chamada dos
  dois lugares, não duas implementações.
- **Não, plano de ação** — mesma tabela/rota (`action_plan`), discriminada por `domain`, igual
  já documentado no próprio código (`app/api/intelligence/action-plan/route.ts:8-10`). O que existe
  é uma duplicação de **componente de interface** (dois React components parecidos, `PlanoAcao` em
  IC e `StockAttentionList` em Suprimentos, renderizando o mesmo tipo de registro de formas
  ligeiramente diferentes) — duplicação de UI, não de regra de negócio.

### Divergências nos resultados dos mesmos indicadores

Sim, consequência direta da seção 1: o mesmo produto pode aparecer como "parado" em
`/api/intelligence/opportunities` (regra fixa de 90 dias) e **não** aparecer como `parado_90` em
`/api/stock-intelligence/detect` (ou vice-versa) se as datas de referência (`last_sale_at` vs.
janela de 365 dias de `cmv_sales`) ou os limiares configurados divergirem — não testei caso a caso
(isso exigiria rodar os dois cálculos lado a lado, fora do escopo "análise só de código" pedido),
mas a divergência estrutural existe e é verificável por inspeção das fórmulas.

### Serviços compartilhados vs. implementações independentes

Compartilham: autenticação (`lib/auth.ts`), `lib/supabase.ts`, `action_plan` (dado), `lib/pricing-policy.ts` (regra).
Independentes: cálculo de "produto parado" (3 versões), UI de listagem de ações pendentes (2 versões).

### Funcionalidades só visuais, sem integração operacional

Nenhuma encontrada em nenhum dos dois módulos — todas as abas de ambos chamam uma API real e
persistem em tabela real. A aba "Preços em massa (Excel)" de Suprimentos é **simulação
deliberada** (o próprio texto da tela diz "nenhum preço foi alterado em nenhum sistema"), mas não é
"só visual sem função" — ela de fato salva histórico de simulação em `price_sheet_history` e lê
dado real; só não escreve preço em lugar nenhum por decisão de produto, não por estar incompleta.

## 3. Dependências

### Agentes de IA ou automações que dependem desses módulos

- **Pantera/OpenClaw depende exclusivamente de Gestão de Suprimentos**: as rotas
  `app/api/integrations/openclaw/stock-alerts/route.ts` e `.../occurrences/route.ts` leem só
  `action_plan` com `domain='estoque'` (gerado por `/api/stock-intelligence/detect`, exclusivo de
  Suprimentos) e `cmv_occurrences` (módulo de Devoluções, nada a ver com nenhum dos dois aqui).
  **Zero dependência de qualquer endpoint da Inteligência Comercial.**
- O "Assistente IA" dentro da própria Inteligência Comercial (`/api/intelligence/ask`) é uma
  funcionalidade de IA, mas é **consumidor**, não uma automação que dependa do módulo — é só mais
  uma aba dentro dele.
- Nenhuma automação/cron externo depende de `action_plan domain='comercial'` especificamente —
  `worker/index.ts` só agenda rotinas de Suprimentos (`PRODUCTS_SYNC_CRON`: sync produtos, histórico
  de compras, backfill de vendas, detecção de estoque). A Inteligência Comercial não tem nenhuma
  rotina agendada própria.

### A remoção de um deles do menu comprometeria alguma funcionalidade?

- **Remover Inteligência Comercial do menu**: não quebra nenhuma automação (confirmado acima). As
  funcionalidades exclusivas dela (concorrência, precificação por política, chat IA, oportunidades)
  deixariam de ser acessíveis — ficariam órfãs, não quebradas (mesmo padrão já usado na mudança
  recente de remover "Atendimentos e Leads" do menu: o código continua existindo, só sem botão).
- **Remover Gestão de Suprimentos do menu**: quebraria o acesso à "central de atenção" de estoque
  que o Pantera consulta pelo contrato dedicado — mas o Pantera acessa via API direta (Bearer
  token), **não** pela tela, então tecnicamente a automação continuaria funcionando mesmo sem botão
  de menu (só ninguém humano veria a tela). Ainda assim, essa é a tela que a operação usa no
  dia a dia pra agir sobre os alertas — removê-la do menu inviabilizaria o uso humano do módulo
  inteiro (catálogo, custos, compras, fornecedores), não só o estoque.

### Dependências com estoque, compras, vendas, precificação, Bling, CMV ou DRE

| | Inteligência Comercial | Gestão de Suprimentos |
|---|---|---|
| Estoque (`products.stock_physical`) | Lê (oportunidades, picker) | Lê e é o módulo "dono" operacional |
| Compras | Lê resumo de `/api/purchasing/suggestions` | Tela completa (`PurchasingView`) |
| Vendas (`cmv_sales`) | Lê (oportunidades, pricing, diagnósticos) | Lê (estoque inteligente, status de sync) |
| Precificação | Calcula preço recomendado (`lib/pricing-policy.ts`) | Simula preço em massa (mesma lib) |
| Bling | Lê preço praticado por loja (`blingApi`, via rota de pricing) | Lê custo/estoque/produto (sync principal) |
| CMV | Reaproveita `loadCmvItems`/`Budget`/`channelsLookup` do CMV pra pricing | Não usa CMV diretamente |
| DRE | Nenhuma dependência | Nenhuma dependência |

Nenhum dos dois módulos toca o DRE (`bling_expenses`) — são sistemas desconectados do DRE.

## 4. Possibilidade de consolidação

### Cenário A — Manter os dois módulos separados

- **Vantagens**: zero risco técnico, zero esforço, preserva a divisão mental "comercial" vs.
  "operacional" que já existe na navegação da intranet.
- **Desvantagens**: a triplicação de lógica de "produto parado" (seção 1) continua existindo e
  pode gerar números diferentes pro mesmo produto em telas diferentes, confundindo quem usa os
  dois módulos. A aba "Estoque e compras" de IC continua sendo um resumo redundante.
- **Riscos**: baixo. **Complexidade técnica**: nenhuma (é o estado atual).

### Cenário B — Unificar os dois em um único módulo

- **Vantagens**: eliminaria de vez a triplicação de lógica de estoque parado e a duplicação de UI
  do plano de ação/central de atenção, forçando uma única fonte de verdade.
- **Desvantagens**: é o cenário de maior esforço — IC tem 8 abas, Suprimentos tem 6 (uma delas com
  2 sub-abas) = um único módulo com potencialmente 12+ abas, prejudicando a experiência do usuário
  (hoje a separação comercial/operacional é uma affordance de navegação válida, não só histórico).
- **Riscos**: alto (maior superfície de regressão: 983 linhas de UI pra reorganizar, várias rotas de
  API pra eventualmente realinhar). **Complexidade técnica**: alta.

### Cenário C — Manter Gestão de Suprimentos e incorporar as funcionalidades exclusivas de Inteligência Comercial

- **Vantagens**: Suprimentos já é o módulo mais maduro e é onde o Pantera já opera — incorporar
  concorrência/precificação/chat IA ali centraliza tudo que é "produto" (comercial + operacional)
  num único lugar. A régua de estoque parado mais rica (#3) já está aqui, então a duplicação #2
  desapareceria naturalmente ao herdar a lógica certa.
- **Desvantagens**: Suprimentos cresceria de 6 para ~10+ abas, ficando denso. Perde a separação
  "visão comercial" vs. "visão operacional" que pode fazer sentido pra diferentes perfis de usuário
  (vendedor/comercial vs. operação/compras) acessarem só o que lhes interessa.
- **Riscos**: médio (menor que o Cenário B, mas ainda exige mover várias telas e decidir onde cada
  uma entra). **Complexidade técnica**: média-alta.

### Cenário D — Manter Inteligência Comercial e incorporar as funcionalidades exclusivas de Gestão de Suprimentos

- **Vantagens**: nenhuma clara — IC é o módulo menos maduro dos dois, e teria que absorver
  catálogo/custos/compras/fornecedores/Pantera, que são significativamente mais complexos e mais
  usados operacionalmente do que o conteúdo atual de IC.
- **Desvantagens**: inverteria a relação natural de maturidade (o módulo menor engolindo o maior),
  e a integração do Pantera (contrato dedicado, cron, central de atenção) teria que ser
  inteiramente realinhada para "dentro" de IC.
- **Riscos**: alto, sem benefício proporcional. **Complexidade técnica**: alta.
- **Recomendação dentro desta análise**: este é o cenário menos indicado dos quatro.

## 5. Tabela comparativa (entrega esperada)

| Funcionalidade | Disponível em | Fonte de dados | Situação operacional | Duplicidade | Recomendação |
|---|---|---|---|---|---|
| Catálogo de produtos | Suprimentos (completo) · IC (só busca/picker) | `products` (Supabase) | Operacional | Não (reuso legítimo) | Manter como está |
| Estoque — régua simples (zerado/abaixo mínimo/excesso/parado 30-60-90) | Suprimentos (`/api/products`) | `products`, `lib/products.ts` | Operacional | Duplicada **de propósito** com #3 (documentado no código) | Manter — decisão consciente já registrada |
| Estoque — régua inteligente (30-60-90-120-180, config., risco ruptura, capital imobilizado) | Suprimentos (Sprint 02) | `products`, `cmv_sales`, `purchase_history`, `stock_intelligence_config` | Operacional, com integração Pantera | É a versão "fonte da verdade" mais completa | Manter — é a base pra consolidar as outras |
| Oportunidades (zerado que vende, parado, lacuna de canal, kit) | Inteligência Comercial | `products`, `cmv_sales` (cálculo próprio) | Operacional, mas cálculo mais simples e desalinhado da régua Sprint 02 | **Sim, parcialmente** (ver seção 1) | **Consolidar**: reaproveitar a régua Sprint 02 pra "oferta_parado"; manter "cotação_fornecedor" (zerado que vende) como está, pois é caso não coberto pela régua inteligente |
| Plano de ação / Central de atenção (UI) | IC (`PlanoAcao`) e Suprimentos (`StockAttentionList`) | `action_plan` (mesma tabela, `domain` diferente) | Operacional nos dois | UI duplicada, dado não | Baixa prioridade — poderia virar um componente só, parametrizado por domínio |
| Compras / sugestão de reposição | Suprimentos (completo) · IC (resumo de 3 KPIs) | `/api/purchasing/suggestions` (mesma rota) | Operacional | Não (reuso), mas apresentação redundante | Manter — o resumo em IC já se declara como atalho pra Suprimentos |
| Gestão de custos (correção manual) | Suprimentos | `cost_corrections` | Operacional | Não | Manter |
| Fornecedores (CRUD) | Suprimentos | `suppliers` | Operacional | Não | Manter |
| Preços em massa (Excel) | Suprimentos | `/api/products/price-sheet`, `lib/pricing-policy.ts` | Operacional (simulação) | Não | Manter |
| Preços e margens (política × taxas × praticado) | Inteligência Comercial | `/api/intelligence/pricing`, mesma `lib/pricing-policy.ts` | Operacional | Não (reuso de regra) | Manter |
| Concorrentes | Inteligência Comercial | `competitor_listings` | Operacional (captura manual) | Não | Manter — exclusivo e sem equivalente |
| Diagnóstico por anúncio | Inteligência Comercial | `products`, `cmv_sales` | Operacional | Não | Manter — exclusivo |
| Assistente IA (chat) | Inteligência Comercial | IA generativa + `cmv_sales`/`products` | Operacional | Não | Manter — exclusivo |
| Integração Pantera/OpenClaw | Suprimentos (exclusivo) | `action_plan domain=estoque` | Operacional, em produção | Não | Manter — não tem equivalente em IC |

## 6. Recomendação técnica

**Não recomendo nenhuma fusão completa dos dois módulos (Cenário B) nem inverter a hierarquia
(Cenário D).** A separação comercial/operacional tem valor real de navegação e a maioria do que
parece "duplicado" à primeira vista é, na inspeção do código, **reuso legítimo de dado/regra**
(action_plan, pricing-policy, purchasing/suggestions) ou **duplicação já deliberada e documentada**
pelos próprios autores (régua simples vs. régua inteligente).

A **única duplicação genuinamente não-intencional e corrigível** que encontrei é a fila de
"Oportunidades" da Inteligência Comercial reimplementar, de forma mais simples e com janelas de
tempo diferentes, um subconjunto do que a régua de Estoque Inteligente do Sprint 02 já faz melhor —
isso é o que eu endereçaria primeiro, e é um ajuste pontual (trocar a fonte de "produto parado" da
rota de oportunidades para reaproveitar `lib/stock-intelligence.ts`), não uma reestruturação de
módulo.

Recomendação de simplificação de baixo risco, nessa ordem de prioridade, **nenhuma implementada
nesta entrega — aguardando aprovação de Glauber**:
1. Fazer `/api/intelligence/opportunities`'s "oferta_parado" reaproveitar `lib/stock-intelligence.ts`
   em vez de ter sua própria conta de dias-sem-venda (elimina a divergência de resultados).
2. Deixar como está a duplicação `lib/products.ts` × `lib/stock-intelligence.ts` — é intencional e
   documentada, mexer nisso teria custo/risco maior que o benefício.
3. Opcionalmente, mais adiante, unificar a UI de "plano de ação"/"central de atenção" num único
   componente parametrizado por `domain` — ganho cosmético de manutenção, sem urgência.
4. Manter os dois módulos como estão na navegação (Cenário A) — a experiência do usuário hoje já
   reflete bem a divisão comercial/operacional, e qualquer consolidação maior (Cenários B/C) tem
   custo de reorganização de UI desproporcional ao ganho de simplificação.

Nenhuma dessas ações foi implementada — esta é só a análise solicitada.
