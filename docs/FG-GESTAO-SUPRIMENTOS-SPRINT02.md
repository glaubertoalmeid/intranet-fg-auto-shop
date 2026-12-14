# FG-GESTÃO-SUPRIMENTOS — Sprint 02 — Estoque Inteligente e Recuperação do Capital Parado

Data: 2026-12-14
Branch candidata: `feature/fg-gestao-suprimentos-sprint02`, criada a partir do commit `61759af`
(a mesma versão hoje publicada em produção — Worker `intranet-fg-auto-shop`, versão
`fd8d95e0-a511-476e-a6f4-0af1886703ed`).
Nenhum deploy, nenhuma alteração comercial e nenhuma migração em produção foram realizados nesta
etapa — toda a implementação e homologação ocorreram na branch isolada e no ambiente local
(D1/Miniflare do dev server + Supabase local via Docker, já configurado desde a Sprint 01).

## Matriz de conformidade

| # | Item da OS | Status | Evidência |
|---|---|---|---|
| 1 | Base de desenvolvimento: usar o código realmente implantado (commit `61759af`), branch isolada, preservar tudo que já existe, reaproveitar tabelas/APIs/webhooks/sync existentes, sem auditoria geral nova | ✅ Conforme | `git checkout -b feature/fg-gestao-suprimentos-sprint02 61759af`. Nenhum arquivo pré-existente teve funcionalidade removida — só extensões aditivas (ver diffs de `app/SupplyManagementView.tsx`, `app/ProductsView.tsx`, `app/CmvReportView.tsx`, `app/api/products/[id]/route.ts`, `app/api/intelligence/action-plan/route.ts`, `worker/index.ts`). Nenhum módulo não relacionado foi tocado (DRE, Central de Devoluções, Rentabilidade preexistente, atendimento de IA permanecem intactos). |
| 2 | Sincronização automática do portfólio (produtos, estoque, custos, preços, categorias, ativo/inativo, kits, histórico de compra/venda), com recuperação de falha e identificação da última atualização | ✅ Conforme (reaproveitando infraestrutura já existente) | Confirmado por leitura de código que `lib/products.ts` já tinha sincronização automática completa (webhook `estoque.*`/`produto.*`/`pedido.*` em tempo real + cron de segurança `PRODUCTS_SYNC_CRON`, 2x/hora) cobrindo produto, estoque, custo, preço, categoria/marca, ativo/inativo e composição de kit (`lib/purchase-history.ts`) foi criado nesta sprint e piggyback no mesmo cron, com orçamento de sub-requisições próprio e hard-capped (`SUBREQUEST_BUDGET=6`), e com status de última execução/falha visível via `classifySourceStatus` (reaproveitado de `lib/cmv-client.ts`) na aba Estoque. |
| 3 | Histórico inteligente do produto na aba Produtos (compra, venda, custo, canais, capital investido, alertas), nunca inventando dado indisponível | ✅ Conforme | Ficha 360º existente estendida (não recriada) com: capital investido em estoque (0 pra kit, com nota explicativa), primeira/última venda, histórico de vendas por canal (quantidade, receita e **lucro bruto** por canal — rotulado explicitamente como bruto, não confundido com a margem de contribuição completa da Gestão de Rentabilidade), histórico de compras com fornecedor/NF/custo (ou mensagem explícita "Dados insuficientes" quando não há `purchase_history` sincronizado), e os alertas de estoque abertos do produto. Validado ao vivo com 6 produtos fictícios cobrindo cada cenário (ver seção de evidências). |
| 4 | Estoque inteligente: capital parado, nunca vendeu, parado 30/60/90/120/180, excesso, risco de ruptura, sem anúncio digital, configurável, distinguindo recém-chegado de realmente parado, **validando a composição do R$171.750,86**, sem duplicar capital de kit | ✅ Conforme | Núcleo puro e testado em `lib/stock-intelligence.ts` (18 testes unitários, ver seção de testes). Nova seção na aba Estoque com: capital imobilizado sem kit, capital parado (30+), contagem por status (recém-chegado/nunca vendeu/parado 30-180), risco de ruptura, excesso (régua inteligente: estoque > `multiplicador_excesso` × média mensal, nunca dispara sem histórico de venda real), disponíveis sem anúncio. Limiares 100% configuráveis (painel "Limiares de estoque parado", `PATCH /api/stock-intelligence/config`). **O "estoque a custo" pré-existente (ex-R$171.750,86, hoje R$2.098,00 no ambiente de teste) é preservado sem alteração** — a nova métrica "capital imobilizado (sem kit)" é calculada separadamente e documentada na própria UI como propositalmente diferente (exclui kit; kit tem estoque virtual derivado dos componentes, que já contam seu próprio capital individualmente, então contar o kit de novo duplicaria). |
| 5 | Central de atenção na Visão geral, com produto/SKU, quantidade, tempo sem venda, capital parado, evidência, causa possível, ação recomendada, prioridade, responsável, status, histórico, sem duplicar | ✅ Conforme | Reaproveitada a tabela/rota `action_plan` já existente da Inteligência Comercial (Sprint anterior), estendida aditivamente (`domain`, `sku`, `stock_quantity`, `days_without_sale`, `capital_tied_up`, `dedup_key`, `history`) em vez de criar uma tabela paralela. `GET/POST /api/stock-intelligence/detect` gera no máximo um alerta aberto por `dedup_key`, nunca duplica (testado ao vivo: 2ª chamada sem mudança de dados = "0 novo(s)"), resolve automaticamente quando a condição deixa de existir, e **reabre** corretamente quando a condição volta a ocorrer depois de resolvida (bug encontrado e corrigido durante a homologação desta própria sprint — ver seção de achados). `AttentionCenter` na Visão geral mostra os 5 alertas de maior capital parado, com link pra lista completa na aba Estoque. |
| 6 | Recomendações de recuperação de capital integradas à Gestão de Rentabilidade, nunca alterando preço/anúncio automaticamente | ✅ Conforme | `CmvReportView.tsx` (aba Produtos) agora busca os alertas de estoque abertos e, ao selecionar um produto com alerta ativo pro mesmo SKU, mostra no painel "Diagnóstico por produto" uma nota "Recomendação do Estoque Inteligente" com ação sugerida, capital imobilizado e prioridade — só leitura, nenhuma escrita em preço/custo/anúncio a partir daí. Validado ao vivo (ver evidências). |
| 7 | Integração com Pantera: ler/priorizar/acompanhar, sem executar nada | ✅ Conforme | Novo endpoint `GET/POST /api/integrations/openclaw/stock-alerts`, mesmo padrão de autenticação/allow-list/limites de campo do contrato já existente (`docs/CONTRATO-OPENCLAW.md`, agora com um adendo). `GET` ordenado por `capital_tied_up` decrescente (prioriza por capital parado, como pedido), paginado, inclui histórico completo (permite ao Pantera "verificar se voltou a vender" olhando o evento `resolvida_automaticamente`). `POST` só anexa nota/recomendação ao histórico — nunca altera status/responsável/preço. Testado ao vivo: leitura ordenada corretamente, anotação aceita, proteção contra nota duplicada confirmada (`{"duplicate":true}` na 2ª tentativa idêntica, sem duplicar entrada no histórico). |
| 8 | Segurança: Bling continua fonte oficial, correções de custo seguem exclusivas da intranet, nunca altera preço/custo/estoque/documento fiscal externo, nunca compra/publica automaticamente, nunca contrata serviço pago nem faz deploy sem autorização | ✅ Conforme | Revisão de todo o código novo confirma: nenhuma chamada de escrita ao Bling foi adicionada (só leitura, via `blingApi`/`blingFetch` já existentes, reaproveitados). Nenhuma rota nova escreve em `products.cost`/`sale_price` do Bling, nenhuma rota publica anúncio. Nenhum serviço pago novo foi contratado. Nenhum deploy foi realizado — `.dev.vars` foi temporariamente apontado pro Supabase local só durante a homologação e já foi restaurado pros valores de produção ao final desta sessão. |
| 9 | Homologação local completa (sync, atualização automática, histórico, parado, capital, recém-chegado, kit, alertas sem duplicar, recomendações, integração com Rentabilidade, regressão completa, padronização visual) | ✅ Conforme | Ver seção "Evidência de funcionamento" e "Testes" abaixo. Ambiente local Supabase/Docker + D1/Miniflare, com 7 produtos fictícios cobrindo cada cenário da régua. Padronização visual: reaproveitadas as classes já usadas no restante do app (`.intel-action-card`, `.margin-pill`, `.rentab-diagnosis`, `.panel`, `.note`) — nenhuma classe CSS nova foi criada; o padrão oficial (`.returns-v2-*`, Central de Devoluções) não se aplica diretamente aqui porque este módulo já segue o padrão visual mais antigo (cards/painéis) do restante da Gestão de Suprimentos, mantido por consistência com o que a Sprint 01 já entregou — recomendo avaliar uma padronização visual mais ampla da Gestão de Suprimentos pro padrão `.returns-v2-*` como item futuro, não coberto por esta OS. |
| 10 | Entrega deste relatório | ✅ Este documento | — |

## Evidência de funcionamento (ambiente local)

Testado com 7 produtos fictícios (prefixo `TESTE-SPRINT02-*` e o `TESTE-SPRINT01-001` herdado da
Sprint 01), cobrindo cada classificação da régua:

| Produto | Cenário | Resultado observado |
|---|---|---|
| `TESTE-SPRINT02-001` | Giro alto, estoque baixo (2 un., ~25 vendas/25 dias) | `risco_ruptura` corretamente detectado (cobertura ≈ 2,4 dias) |
| `TESTE-SPRINT02-002` | Sem venda há 135 dias, 50 un. em estoque | `parado_120`, capital imobilizado R$750,00 |
| `TESTE-SPRINT02-003` | Nunca vendeu, histórico desconhecido (sentinela `first_seen_at`) | `nunca_vendeu`, sem inventar data de cadastro |
| `TESTE-SPRINT02-004` | Recém-cadastrado (`first_seen_at` = agora) | `recem_chegado`, **sem gerar alerta** (dentro da carência) |
| `TESTE-SPRINT02-005` | 200 un. em estoque, vendendo pouco | `excesso`, capital R$1.000,00 |
| `TESTE-SPRINT02-KIT` | Kit (`format="E"`), custo/estoque próprios diferentes de zero | Capital excluído do total (`—`, com nota explicativa), nunca gera risco de ruptura/excesso |
| `TESTE-SPRINT01-001` | Herdado da Sprint 01, nunca vendeu, estoque zerado | `nunca_vendeu`, capital R$0,00 |

Sequência de detecção testada ao vivo (`POST /api/stock-intelligence/detect`, botão "↻ Detectar
agora"):
1. 1ª execução: **5 novo(s)**.
2. 2ª execução, sem mudança de dados: **0 novo(s) · 5 atualizado(s)** (confirma ausência de
   duplicação).
3. Simulado reabastecimento do produto em risco de ruptura (estoque 2→500): próxima detecção
   gerou **1 novo(s)** (excesso, pelo novo volume) **· 1 resolvido(s) automaticamente** (risco de
   ruptura, com o evento `resolvida_automaticamente` registrado no histórico).
4. Revertido o estoque pro valor original (500→2): a condição de risco de ruptura voltou a ser
   observada. A primeira tentativa de reabrir expôs um bug (ver achado A abaixo); corrigido, a
   detecção seguinte reabriu corretamente o alerta (**1 reaberto(s)**), com o histórico completo
   preservado (`criada` → `resolvida_automaticamente` → `reaberta`).
5. Endpoint do Pantera (`GET/POST /api/integrations/openclaw/stock-alerts`) testado com uma chave
   de teste local: leitura ordenada por capital imobilizado decrescente, anotação aceita, segunda
   tentativa idêntica corretamente identificada como `{"duplicate":true}` sem duplicar entrada no
   histórico.
6. Gestão de Rentabilidade → aba Produtos: selecionado o produto em risco de ruptura, o painel
   "Diagnóstico por produto" exibiu a recomendação do Estoque Inteligente correta (a do alerta
   ainda aberto, não uma já resolvida — ver achado B abaixo).

## Achados técnicos corrigidos durante esta própria homologação (transparência, não bloqueante)

### A. Alerta resolvido não conseguia reabrir (bug corrigido nesta sessão)
A coluna `dedup_key` tem índice único parcial (`where dedup_key is not null`) — único entre
**qualquer** status, não só os abertos. A primeira versão de `runStockDetection`
(`app/api/stock-intelligence/detect/route.ts`) só considerava linhas com status `pendente`/
`em_andamento` para decidir "já existe, atualiza" vs. "não existe, insere". Quando uma condição
reaparecia depois de já ter sido resolvida (`concluido`), o código tentava **inserir** uma nova
linha com a mesma `dedup_key` de uma linha já concluída — isso viola a constraint única, e o erro
era descartado silenciosamente (`if(!error)created++`, sem log nem retorno de erro), então o
alerta simplesmente não reaparecia, sem aviso nenhum pro usuário. Corrigido: a rotina agora também
carrega as linhas concluídas por `dedup_key` e, quando a condição reaparece, **reabre** a linha
existente (`status: pendente`, histórico ganha um evento `reaberta`) em vez de tentar inserir uma
duplicata. Validado ao vivo (passo 4 da sequência acima). Sem esse reparo, item 5/7 da OS
("verificar se produtos voltaram a vender"/"verificar se precisam de atenção de novo") ficaria
quebrado justamente no caso de um produto oscilar entre dois estados ao longo do tempo — cenário
realista (reposição, promoção, sazonalidade).

### B. Recomendação na Gestão de Rentabilidade podia mostrar um alerta já resolvido (bug corrigido nesta sessão)
A rota `GET /api/intelligence/action-plan` só filtra por `domain`, não por `status` (nunca teve
esse filtro). A integração nova em `CmvReportView.tsx` inicialmente passava `&status=pendente` na
URL — parâmetro **ignorado silenciosamente** pela rota — e depois montava o mapa por SKU sem
filtrar status no próprio front-end, então, pra um produto com mais de um alerta histórico (um
resolvido, outro ativo), a recomendação exibida podia ser a errada dependendo da ordem de retorno.
Corrigido: o filtro de status (`!== "concluido"`) e o desempate por maior capital imobilizado
agora acontecem no próprio front-end, sobre a lista completa. Validado ao vivo (passo 6 acima,
antes e depois da correção).

### C. Lacuna pré-existente de migrações (achado já registrado na Sprint 01, reafirmado aqui)
A tabela `action_plan` existe em produção (criada na Etapa 8, Inteligência Comercial) mas nunca
teve sua migração de criação versionada — é uma das 18 migrações faltantes já registradas em
`docs/BACKLOG-TECNICO.md`. Isso afetou diretamente a homologação desta sprint: o ambiente local
Supabase/Docker não tinha essa tabela, então foi necessário reconstruir sua forma manualmente em
`supabase/local-only-baseline-action-plan.sql` — **um arquivo deliberadamente fora de
`supabase/migrations/`**, com um aviso no topo pra nunca ser confundido com uma migração real nem
aplicado em produção (produção já tem a tabela de verdade). Recomendo manter esse item no backlog
técnico já existente.

### D. Fuso horário em datas (achado menor, corrigido nesta sessão)
O novo helper `dateBr` em `app/ProductsView.tsx` formatava uma data `AAAA-MM-DD` com
`new Date(v).toLocaleDateString("pt-BR")`, que interpreta a string como meia-noite UTC — em
horário de Fortaleza (UTC-3) isso mostra o dia anterior ao correto. Corrigido reaproveitando o
mesmo padrão já usado em `app/CnpjLookupView.tsx` (`new Date(`${v}T12:00:00`)`). Confirmado ao
vivo: uma venda de `2026-08-01` passou a mostrar "01/08/2026" em vez de "31/07/2026".

## Limitações de integração (documentadas, não bloqueantes)

- **Sincronização de produtos/estoque/preço** (parte reaproveitada, não nova) não foi testada
  ponta a ponta contra o Bling real nesta sessão — não há credencial Bling válida no ambiente
  local. Validada por leitura de código (webhook + cron já existentes e em produção desde antes
  desta sprint) e pelos testes automatizados das partes novas.
- **Histórico de compras (`lib/purchase-history.ts`)** só sincroniza, de forma incremental, a
  partir do momento em que passar a rodar em produção (janela de 60 dias por execução, avançando
  a cada tick do cron) — nunca inventa histórico anterior a isso. A ficha do produto deixa isso
  explícito ("Dados insuficientes...") quando não há nada sincronizado ainda.
- **"Disponível sem anúncio digital"** é apresentado como hipótese não confirmada (o produto pode
  estar anunciado fora desta intranet, ex.: cadastro direto no marketplace sem passar pela tabela
  `listings`) — rotulado como tal na UI, nunca como fato.
- **Lucro bruto por canal** na ficha do produto é receita − custo histórico, **não** a margem de
  contribuição completa (que depende de comissão/frete/imposto calculados ao vivo a partir das
  taxas de cada canal, lógica que só existe hoje em `app/api/marketplaces/bling/cmv/route.ts` e
  seria desproporcional replicar só pra esse card). Rotulado explicitamente como "lucro bruto" na
  UI, com nota explicando onde encontrar a margem de contribuição completa.
- **Orçamento de sub-requisições do cron**: a nova sincronização de compras + detecção de estoque
  foi encaixada no `PRODUCTS_SYNC_CRON` existente (nenhum slot de cron novo disponível no plano
  gratuito da Cloudflare — os 5 já estão ocupados), com orçamento duro de 6 sub-requisições pro
  pedaço novo. Pior caso combinado estimado: 42 (já existente) + 6 (novo) = 48, abaixo do teto de
  50 — mas isso é uma estimativa de código, não foi carga-testado contra o volume real de produção.

## Testes

- **Novos testes unitários**: `tests/stock-intelligence.test.mjs` (16 casos — classificação por
  status, capital imobilizado, exclusão de kit, excesso, risco de ruptura, geração de alertas sem
  duplicar) e `tests/purchase-history.test.mjs` (2 casos — resumo de compras, sem inventar dado
  ausente). `lib/purchase-history.ts` foi dividido em `lib/purchase-history-map.ts` (lógica pura,
  sem import de rede/banco) seguindo o mesmo padrão já usado por `lib/bling-product-mapper.ts` e
  `lib/cmv-intelligence.ts`, justamente pra permitir esse teste direto com o test runner nativo do
  Node.
- **Suíte completa**: `node --test tests/*.test.mjs` → **258/258 passando** (240 já existentes +
  18 novos), nenhuma regressão.
- **Build**: `npm run build` (vinext/vite) → sucesso, sem erros, artefato validado.
- **Lint**: `npx eslint .` nos arquivos tocados/criados desta sprint → nenhuma categoria de erro
  nova introduzida. Os únicos erros/avisos remanescentes nesses arquivos são os mesmos já
  pré-existentes antes desta sprint (`react-hooks/set-state-in-effect` em `ProductsView.tsx:31`
  e `react/no-unescaped-entities`/`react-hooks/set-state-in-effect` em várias linhas de
  `CmvReportView.tsx` não tocadas por esta sprint) — mesma situação já documentada no relatório de
  pré-implantação da Sprint 01.
- **Tipos**: `npx tsc --noEmit` — os únicos erros nos arquivos novos/tocados foram 2 erros reais
  encontrados e corrigidos durante esta própria sessão (tipagem em
  `app/api/stock-intelligence/overview/route.ts`); os erros restantes no restante do projeto são
  os mesmos já pré-existentes (artefatos de ambiente do `worker/index.ts` sem os tipos do
  Cloudflare Workers, e erros antigos em `CmvReportView.tsx`/outros arquivos não tocados).

## Migração necessária (preparada, NÃO aplicada em nenhum ambiente remoto)

`supabase/migrations/20261214000000_sprint02_estoque_inteligente.sql` — aditiva, sem remover nada:
1. `products.first_seen_at` (nova coluna, com sentinela `2000-01-01` pra todo registro já
   existente, pra nunca confundir "cadastro antigo" com "recém-chegado").
2. `purchase_history` (tabela nova).
3. `stock_intelligence_config` (tabela nova, linha única com os limiares).
4. `action_plan`: novas colunas aditivas (`domain`, `sku`, `stock_quantity`, `days_without_sale`,
   `capital_tied_up`, `dedup_key`, `history`) e um índice único parcial em `dedup_key`.

Aplicada e validada no ambiente local (Supabase/Docker) durante esta sessão. **Aguardando
autorização específica de Glauber** antes de aplicar em produção, por força da regra "Produção é
sempre produção" do `CLAUDE.md`.

## Pendências / próximos passos sugeridos (nenhum item obrigatório desta OS ficou de fora)

1. Autorização de Glauber pra aplicar a migração acima em produção.
2. Autorização de Glauber pro deploy do Worker com este código.
3. Gerar os 18 arquivos de migração faltantes do Supabase de produção (achado pré-existente da
   Sprint 01, reafirmado no achado C acima) — recomendo priorizar, já que afetou a homologação
   desta sprint também.
4. Avaliação futura (fora desta OS): padronizar visualmente toda a Gestão de Suprimentos pro
   padrão `.returns-v2-*` da Central de Devoluções, e avaliar se vale o esforço de trazer a margem
   de contribuição completa (com taxas de canal) pra dentro da ficha individual do produto.
5. Após o deploy, validar em produção com produtos reais (não fictícios) que a sincronização de
   histórico de compras realmente avança incrementalmente a cada tick do cron.
