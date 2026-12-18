# Proposta de simplificação — Inteligência Comercial × Gestão de Suprimentos

Status: **só análise e planejamento, nenhum código/menu/banco/integração alterado, nenhum deploy**.
Complementa [`ANALISE-INTELIGENCIA-COMERCIAL-X-SUPRIMENTOS.md`](ANALISE-INTELIGENCIA-COMERCIAL-X-SUPRIMENTOS.md).

## Respostas aos questionamentos complementares

### 1. É possível retirar a aba "Estoque e compras" da Inteligência Comercial sem comprometer suas demais funcionalidades?

**Sim, sem risco.** `EstoqueCompras` (`app/IntelligenceView.tsx:242-257`) é um componente
autocontido: estado próprio (`useState` local), um único `fetch("/api/purchasing/suggestions")`,
nenhuma outra aba de IC lê ou escreve nada que passe por ele. O componente raiz (`IntelligenceView`)
só guarda qual aba está ativa (`tab`) — não há estado compartilhado entre abas. Remover essa aba e
sua entrada em `TABS` é uma mudança isolada, mesmo padrão já usado na remoção recente de
"Atendimentos e Leads" do menu lateral.

### 2. É possível incorporar a identificação de produtos zerados com vendas recentes à régua do Estoque Inteligente?

**Sim, tecnicamente simples.** `lib/stock-intelligence.ts` já tem o padrão certo pra isso:
`excessoEstoque`/`riscoRuptura` são flags booleanas independentes do `status` principal (podem
coexistir com qualquer classificação). "Zerado com venda recente" seguiria o mesmo molde — uma
nova flag (ex.: `zeradoComVendaRecente: boolean`), calculada com `stockPhysical<=0 && sold90>0`
(mesma regra já usada em `app/api/intelligence/opportunities/route.ts:47`), e um novo
`dedupKey:"estoque:zerado_venda_recente:<id>"` em `buildStockAlertCandidates`, no mesmo padrão dos
outros tipos. **Único cuidado**: seção 8.4 do diagnóstico do FIN-01 já pediu pra classificar
resíduos negativos sem mascarar — aqui o cuidado análogo é não deixar esse novo tipo colidir com
`risco_ruptura` (ambos tratam "estoque baixo com demanda"), então o ideal é documentar que
`zeradoComVendaRecente` é o caso limite de `riscoRuptura` quando `stockPhysical` chega a zero (hoje
`riscoRuptura` explicitamente exige `stockPhysical>0`, então os dois nunca se sobrepõem).

### 3. É possível fazer as oportunidades comerciais de "produtos parados" consumirem exclusivamente a classificação do Estoque Inteligente?

**Sim**, e é exatamente a correção que o relatório anterior já recomendava como prioridade 1.
`app/api/intelligence/opportunities/route.ts` trocaria seu cálculo próprio de "parado" (linhas
50-55) por uma leitura de `action_plan` com `domain='estoque'` (ou chamada direta às funções puras
de `lib/stock-intelligence.ts`, que não dependem de rede/banco — ver `tests/stock-intelligence.test.mjs`).
**Trade-off a decidir**: ler de `action_plan` acopla "Oportunidades" ao resultado do último ciclo de
`stock-intelligence.detect` (que roda no cron, a cada 30 min, alternando prioridade com o backfill —
ver `worker/index.ts`) em vez de calcular na hora; na prática isso já é o que a central de atenção de
Suprimentos faz, então o comportamento ficaria consistente entre os dois módulos — é o ganho
pedido, não um efeito colateral.

### 4. Existe justificativa para manter a precificação em massa dentro de Suprimentos, em vez de centralizá-la na Inteligência Comercial?

Existe, mas é uma justificativa **de fluxo de trabalho, não técnica** — ambas já reaproveitam a
mesma `lib/pricing-policy.ts`, então não há duplicação de regra a eliminar aqui (seção 2 do
diagnóstico anterior). A diferença real:
- **Preços em massa (Suprimentos)**: opera sobre **o catálogo inteiro** via planilha Excel
  (exportar/importar/comparar todos os SKUs de um canal de uma vez) — é uma ferramenta de
  manutenção de catálogo, por isso já vive dentro da aba "Produtos" de Suprimentos.
- **Preços e margens (Inteligência Comercial)**: é uma ferramenta de **análise ponto a ponto**, um
  produto e um canal por vez, com contexto de margem/concorrência/anúncio ao redor.
Dado que a diretriz do pedido já define Suprimentos como dono do "catálogo de produtos" e IC como
dona de "preços e margens" (análise), a divisão **atual já está alinhada** com as diretrizes
propostas: preços em massa é operação de catálogo (fica em Suprimentos), preços e margens é análise
comercial (fica em IC). Não recomendo mover nada aqui.

### 5. Podemos disponibilizar o Assistente de IA globalmente na intranet, em vez de restringi-lo à Inteligência Comercial?

Tecnicamente simples de mover a **tela**, mas com uma ressalva de permissão a decidir: o backend
(`/api/intelligence/ask`) já é independente de IC (só lê `cmv_sales`/`cmv_margin_config`, não lê
nada específico da tela) e já é gated por `requirePermission("relatorios_cmv")` no servidor — então
"global" teria duas leituras possíveis:
- **Global = acessível de qualquer tela da intranet** (ex.: um botão flutuante no shell,
  `app/Intranet.tsx`), mas **ainda restrito a quem tem a permissão `relatorios_cmv`** — simples,
  não precisa mudar a API, só a composição da UI.
- **Global = qualquer usuário autenticado pode perguntar**, inclusive sem `relatorios_cmv` — exigiria
  decidir se o contexto de dados (faturamento, CMV, margem por canal) é apropriado pra todo mundo
  ver, o que é uma decisão de acesso a dado sensível, não só de navegação. Recomendo manter a
  permissão atual e só mudar *onde* o botão aparece, se decidirem seguir com isso.

### 6. Confirme a situação operacional efetiva do endpoint `/api/intelligence/ask`. Havia indicação de erro 503 em levantamentos anteriores.

Conferido via leitura direta (read-only) em produção: **existe uma chave de IA configurada** na
tabela `ai_settings` (D1), gravada por Glauber em **2026-09-16**. O único caminho de código que
devolve exatamente HTTP 503 nesta rota é a ausência dessa chave (`app/api/intelligence/ask/route.ts:17`)
— e essa condição **não está presente hoje**, pela evidência que consegui checar sem decifrar o
valor da chave. Se o 503 relatado antes é de antes de 16/09/2026, já não se aplica mais. **Não
consigo confirmar 100% que uma chamada real à OpenAI funciona agora** sem efetivamente chamar a
rota autenticado (preciso de alguém logado pra isso, e uma chamada real tem custo na OpenAI) — se
quiser essa confirmação completa, posso te passar um teste pontual pra rodar você mesmo, como fiz
com o endpoint do Pantera.

### 7. Confirme se a tabela `competitor_listings` possui registros e se a funcionalidade de concorrentes já foi homologada operacionalmente.

Conferido via `SELECT` direto em produção (Supabase): **`competitor_listings` tem 0 (zero)
registros.** A funcionalidade está implementada (rota, tela, formulário de captura, comparação) mas
**nunca foi usada operacionalmente** — não há nenhuma evidência de homologação real, é uma
funcionalidade construída e nunca populada.

### 8. Avalie a possibilidade futura de substituir as três implementações de classificação de estoque por um único serviço parametrizável, preservando Pantera.

É viável, com um desenho concreto:
- `lib/stock-intelligence.ts` já é o candidato natural a "fonte única" — é o mais completo,
  configurável via `stock_intelligence_config`, e é o único que o Pantera já consome (via
  `action_plan domain='estoque'`, nunca diretamente as funções de cálculo).
- **Preservar o Pantera é direto**: ele não chama `lib/stock-intelligence.ts` nem `lib/products.ts`
  diretamente — só lê `action_plan` pronto. Então qualquer unificação das *fontes* de cálculo não
  muda o contrato do Pantera, desde que o resultado final continue sendo gravado do mesmo jeito em
  `action_plan domain='estoque'`.
- `lib/products.ts`'s `computeAlerts` (régua simples) é a parte mais delicada de unificar: ela
  alimenta a Visão geral/Estoque de Suprimentos como contagem simples (zerado/abaixo
  mínimo/excesso/parado 30-60-90), que é uma leitura mais "crua" e imediata (sem esperar o ciclo de
  detecção do cron) — unificar aqui significa decidir se a UI simples passa a ler de
  `stock_intelligence_config`/`action_plan` também (perde a leitura "ao vivo" sem depender do cron)
  ou se os dois continuam coexistindo por design (como já é hoje, documentado no próprio código).
- **Recomendação**: não é urgente, é um projeto à parte (meia-sprint, estimativa grosseira) — eu
  trataria só a opportunities route (pergunta 3) agora, e deixaria essa unificação maior pra uma
  entrega futura dedicada, com seus próprios testes de regressão.

### 9. Verifique se a Inteligência Comercial possui indicadores de rentabilidade dependentes dos cálculos afetados pela FIN-01.

**Sim, confirmado em dois lugares — isto é um achado novo, relevante pro FIN-01:**
- **Aba "Preços e margens"** (`app/api/intelligence/pricing/route.ts:68-76`): `commissionRate`,
  `freightRate` e `otherFeesRate` "observados" são calculados direto de
  `cmv_sales.commission/freight_cost/other_fees` — pra pedidos Shopee, são exatamente os campos com
  o bug do frete pago pelo comprador (seção 2 do diagnóstico FIN-01). Isso distorce "Preço estimado
  (taxas históricas)", "Margem de contribuição realizada" e a "Divergência" mostradas nessa aba
  sempre que o canal selecionado for Shopee (ou incluir vendas Shopee na amostra).
- **Aba "Anúncios" → diagnóstico** (`app/api/intelligence/diagnostics/route.ts:63-66`): soma
  `commission`/`freight_cost`/`other_fees` por produto pra calcular `result`/`margin` nos "fatos"
  apresentados — mesma exposição ao bug, por produto, quando ele vende na Shopee.
- **Não afetados**: "Oportunidades" (não lê esses campos), "Assistente IA" (só lê
  `revenue/cost/quantity`, não lê comissão/frete/outras taxas), "Visão geral" (só contagens e
  status de sincronização).
Recomendo que, quando a correção do FIN-01 for aprovada e aplicada, a validação pós-fix inclua
conferir essas duas telas de Inteligência Comercial também — não só o relatório de CMV.

## Estrutura final de abas proposta

### Gestão de Suprimentos (6 abas → mantém 6, conteúdo reforçado)

| Aba | Hoje | Proposta |
|---|---|---|
| Visão geral | mantém | mantém |
| Produtos (Catálogo + Preços em massa) | mantém | mantém — ver resposta 4 |
| Estoque | régua simples + régua inteligente + central de atenção | **+ nova flag "zerado com venda recente"** (resposta 2) |
| Gestão de custos | mantém | mantém |
| Compras | mantém | mantém |
| Fornecedores | mantém | mantém |

### Inteligência Comercial (8 abas → 7, uma removida)

| Aba | Hoje | Proposta |
|---|---|---|
| Visão geral | status de sync + top oportunidades | mantém |
| Anúncios (diagnóstico) | mantém | mantém — **mas ver achado 9**, resultado/margem usa dado que o FIN-01 vai corrigir |
| Concorrentes | mantém, 0 registros | mantém a funcionalidade; **reavaliar prioridade de homologação** (resposta 7) antes de investir mais nela |
| Oportunidades | cálculo próprio de "parado" | **passa a consumir a classificação do Estoque Inteligente** pra "oferta_parado" (resposta 3); "cotação_fornecedor"/"lacuna_canal"/"kit_pronto"/"kit_bloqueado" mantidos como estão |
| Preços e margens | mantém | mantém — mesma ressalva do achado 9 |
| **Estoque e compras** | resumo redundante | **removida** (resposta 1) — resumo já dizia "veja a lista completa em Suprimentos" |
| Plano de ação | mantém | mantém (domain=comercial) |
| Assistente IA | restrito à aba | **avaliar** virar acesso global (resposta 5) — decisão de produto, não técnica |

## Funcionalidades mantidas, transferidas ou retiradas

- **Mantidas sem mudança**: catálogo, custos, compras, fornecedores, visão geral de ambos, plano de
  ação/central de atenção (UI), concorrentes, diagnóstico de anúncio, preços e margens, preços em
  massa.
- **Transferida (de cálculo, não de tela)**: a lógica de "produto parado" usada pela fila de
  Oportunidades passa a vir do Estoque Inteligente em vez de ter conta própria.
- **Retirada da navegação**: aba "Estoque e compras" de Inteligência Comercial.
- **Estendida**: régua do Estoque Inteligente ganha a flag "zerado com venda recente".
- **Em aberto (decisão de produto, não técnica)**: Assistente IA global.

## Dependências técnicas

- Remover "Estoque e compras" de IC: nenhuma dependência externa, mudança isolada em
  `app/IntelligenceView.tsx`.
- Nova flag no Estoque Inteligente: `lib/stock-intelligence.ts` (tipo `StockClassification` e
  `buildStockAlertCandidates`), sem mudança de schema (campo já seria calculado, não precisa de
  coluna nova — vira só mais um `dedupKey`/alerta dentro de `action_plan`, mesma tabela já existente).
- Oportunidades consumindo Estoque Inteligente: depende do ciclo de cron já rodando (não é uma nova
  dependência — o cron já roda hoje) — só muda a fonte de leitura da rota.
- Nenhuma dessas mudanças toca `worker/index.ts`, o contrato do Pantera, ou qualquer schema de
  banco.

## Riscos de regressão

| Mudança | Risco | Mitigação |
|---|---|---|
| Remover aba de IC | Muito baixo — componente isolado | Teste manual: abrir IC, confirmar as outras 7 abas intactas |
| Nova flag de estoque zerado+venda | Baixo — aditivo, não altera classificações existentes | Teste de regressão cobrindo os casos já listados no FIN-01 (seção 5) + o novo caso |
| Oportunidades lendo do Estoque Inteligente | Médio — muda o comportamento visível da fila de Oportunidades (alguns itens que apareciam somem/mudam) | Rodar os dois cálculos em paralelo (dry-run, sem substituir) por um período antes de trocar de vez, documentando a diferença pra equipe não estranhar |
| Assistente IA global | Depende da decisão de permissão (resposta 5) | Se mantiver a mesma permissão, risco é só de UI; se abrir pra mais gente, requer decisão de acesso a dado antes |

## Ordem recomendada de implementação

1. Remover aba "Estoque e compras" de IC (resposta 1) — isolado, zero dependência.
2. Corrigir e validar o FIN-01 primeiro (já em andamento, prioridade existente) — **antes** de
   mexer em Oportunidades/diagnóstico, já que ambos dependem dos mesmos campos (achado 9).
3. Adicionar a flag "zerado com venda recente" ao Estoque Inteligente (resposta 2).
4. Migrar a fila de Oportunidades pra consumir a classificação do Estoque Inteligente (resposta 3)
   — depende do passo 3 estar pronto (senão perde a cobertura do caso zerado+venda).
5. Decidir (produto, não eu) sobre Assistente IA global (resposta 5) e sobre investir ou não mais em
   Concorrentes dado o achado da resposta 7.
6. Unificação maior das 3 implementações de estoque (resposta 8) — projeto futuro separado, não
   nesta rodada.

## Estimativa de complexidade por etapa

| Etapa | Complexidade | Motivo |
|---|---|---|
| 1. Remover aba de IC | Trivial | Uma linha, mesmo padrão já aplicado na remoção de "Atendimentos e Leads" |
| 2. FIN-01 (já em andamento) | Já estimado no relatório do FIN-01 | — |
| 3. Nova flag de estoque | Baixa | Segue padrão existente de `excessoEstoque`/`riscoRuptura` |
| 4. Oportunidades → Estoque Inteligente | Média | Precisa decidir fonte de leitura (`action_plan` vs. função pura) e rodar em paralelo antes de trocar |
| 5. Decisões de produto (IA global, Concorrentes) | N/A — não é código | Depende de decisão de Glauber, não de esforço técnico |
| 6. Unificação das 3 implementações | Alta | Projeto à parte, fora desta rodada |

## Implementado × efetivamente homologado

| Funcionalidade | Implementada | Homologada operacionalmente |
|---|---|---|
| Catálogo, Estoque (régua simples e inteligente), Custos, Compras, Fornecedores | Sim | Sim — em uso real, com dado de produção (confirmado nos relatórios do FIN-01/Sprint 02) |
| Central de atenção + Pantera | Sim | Sim — credencial provisionada e autenticação validada (HTTP 200) nesta mesma sessão |
| Plano de ação (domain=comercial) | Sim | Não confirmado — não verifiquei volume de uso real nesta análise (fora do escopo das 9 perguntas) |
| Preços e margens, Diagnóstico de anúncios | Sim | Parcial — funcionam e leem dado real, mas carregam o viés do FIN-01 (achado 9) até a correção ser aplicada |
| Oportunidades | Sim | Parcial — funciona, mas com lógica própria divergente (achado já levantado no relatório anterior) |
| **Concorrentes** | Sim | **Não** — 0 registros em produção, nunca usada de fato |
| Assistente IA | Sim | Não confirmado com certeza total (resposta 6) — pré-condição (chave) satisfeita, chamada real não testada nesta análise |

Nenhuma implementação foi feita nesta entrega — aguardando aprovação de Glauber antes de qualquer
código, exatamente como solicitado.

---

## Etapa imediata — executada em 2026-12-17 (desenvolvimento, sem deploy)

Autorização de Glauber: "FG Auto Shop — Simplificação da Inteligência Comercial". Implementado
**só em desenvolvimento**, aguardando aprovação para publicação (deploy).

| # | Ação | Status | Arquivo |
|---|---|---|---|
| 1 | Retirar a aba "Estoque e compras" da navegação de IC | Feito | [`app/IntelligenceView.tsx`](../app/IntelligenceView.tsx) |
| 2 | Ocultar temporariamente a aba "Concorrentes" | Feito | [`app/IntelligenceView.tsx`](../app/IntelligenceView.tsx) |
| 3 | Preservar componentes/rotas/tabelas/regras de negócio dessas 2 funcionalidades | Feito — nada removido, só a entrada de navegação | — |
| 4 | Manter precificação em massa em Suprimentos | Sem mudança (já estava assim) | — |
| 5 | Manter Assistente IA na localização atual | Sem mudança (já estava assim) | — |

**O que mudou de fato**: só o array `TABS` de `app/IntelligenceView.tsx` perdeu as duas entradas
("concorrentes", "estoque_compras"); o tipo `TabId` foi desacoplado desse array (antes era inferido
dele via `typeof TABS[number]["id"]`) pra continuar aceitando os dois valores sem erro de tipo. O
bloco de render (`{tab==="concorrentes"&&<Concorrentes/>}` e
`{tab==="estoque_compras"&&<EstoqueCompras/>}`) **não foi tocado** — os componentes `Concorrentes`
e `EstoqueCompras`, as rotas de API (`/api/intelligence/competitors*`,
`/api/purchasing/suggestions`) e as tabelas (`competitor_listings`) continuam intactos no código,
só sem botão de acesso na interface. Reverter é devolver as duas linhas ao array `TABS`.

**Evidência de teste**: `npx tsc --noEmit` e `npx eslint app/IntelligenceView.tsx` rodados após a
mudança — zero erro novo (o único erro reportado pelo eslint, `react-hooks/set-state-in-effect` na
função `PlanoAcao`, é pré-existente e não relacionado a esta mudança, já catalogado em verificações
anteriores desta sessão). Não foi possível fazer verificação visual ao vivo pelas mesmas razões já
registradas nas entregas anteriores (ambiente de dev local pede login e não há credencial de teste
disponível) — mesma limitação já comunicada na remoção de "Atendimentos e Leads".

**FIN-01**: a complementação dos critérios de aceitação (relatório de CMV, aba Preços e margens,
Diagnóstico de anúncios) foi incorporada ao relatório existente — ver seção 7.1 de
`docs/FIN-01-DIAGNOSTICO-SHOPEE-CMV.md`. Nenhuma correção de código do FIN-01 foi feita aqui; isso
continua aguardando a confirmação do payload bruto da Shopee, já solicitada anteriormente.

## Backlog futuro — registrado, não iniciado

Por instrução explícita de Glauber, os itens abaixo ficam só registrados nesta entrega — nenhum
código foi escrito para eles.

**Estoque Inteligente:**
- Identificar produtos zerados com vendas recentes (ver resposta 2 acima).
- Centralizar a classificação de produtos parados.
- Fazer a fila de Oportunidades reaproveitar as regras do Estoque Inteligente (resposta 3), com a
  ressalva já registrada: avaliar compartilhar as **funções de classificação** (chamada direta,
  sem rede) em vez de fazer Oportunidades depender só da leitura de um alerta já gravado em
  `action_plan` — assim a existência de uma oportunidade comercial não fica amarrada ao ciclo do
  cron de detecção de estoque, e sim ao mesmo cálculo, chamado nos dois lugares.
- Avaliar uma fonte única de classificação de estoque (resposta 8), preservando o contrato do
  Pantera (que já não muda, pois ele só lê `action_plan domain='estoque'` pronto).

**Assistente de IA:**
- Homologar o funcionamento efetivo de `/api/intelligence/ask` com uma chamada real autenticada
  (resposta 6).
- Avaliar disponibilização global na intranet (resposta 5).
- Preservar a permissão `relatorios_cmv` em qualquer cenário.
- Não ampliar o acesso a dado financeiro sem autorização separada.

Nenhuma dessas atividades foi iniciada.

## Backlog futuro — Faturamento (pedidos cancelados), registrado em 2026-12-17

Achado da entrega "Evolução cronológica do faturamento" (Comercial): o faturamento hoje exibido no
módulo Comercial (`app/api/commercial/route.ts` e o novo `app/api/commercial/revenue-timeline/route.ts`,
que reaproveita a mesma regra de propósito, pra reconciliar com o total já existente) **não filtra
pedidos cancelados** (`cmv_sales.cancelled=true`) — são incluídos no total. Confirmado em produção,
só leitura: 3 de 811 linhas (R$656,77) num recorte de 31 dias estavam marcadas como canceladas e,
mesmo assim, entraram no faturamento somado.

Registrado para avaliação futura, **sem implementar correção nesta entrega**:
- Revisar se "faturamento" deveria excluir pedidos cancelados (e, se sim, em quais telas — Comercial,
  CMV, ambos).
- Quantificar o impacto financeiro real desse comportamento ao longo do tempo (não só na amostra de
  31 dias já checada).
- Verificar como o projeto trata cancelamento parcial de um pedido (só alguns itens), devolução e
  estorno — se `cancelled` é por pedido inteiro ou por item, e se há um caminho de dado separado pra
  devolução (ex.: Central de Devoluções) que hoje não conversa com essa contabilização de faturamento.

Nenhuma dessas atividades foi iniciada.
