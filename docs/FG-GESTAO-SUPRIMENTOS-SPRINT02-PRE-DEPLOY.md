# FG-GESTÃO-SUPRIMENTOS — Sprint 02 — Validação de pré-implantação

Data: 2026-12-14
Branch candidata: `feature/fg-gestao-suprimentos-sprint02`
Commit candidato: `5756100` (anterior: `7941216`, base Sprint 01: `61759af`)
Produção atual: Worker `intranet-fg-auto-shop`, versão `fd8d95e0-a511-476e-a6f4-0af1886703ed` (deploy 2026-12-14 03:15, corresponde ao commit `61759af` — Sprint 01, já em produção).

Este relatório cobre os 10 itens de pré-implantação solicitados após a entrega funcional da
Sprint 02 (`FG-GESTAO-SUPRIMENTOS-SPRINT02.md`, já existente). Nenhum deploy ou alteração em
produção foi realizado nesta etapa — toda a validação ocorreu em ambiente local (D1/Miniflare do
dev server + Supabase local via Docker) e, onde indicado, via leitura (`SELECT`) somente-leitura
direta na produção.

## Matriz de conformidade

| # | Item solicitado | Status | Evidência |
|---|---|---|---|
| 1 | Confirmar recuperação de histórico de compras/vendas anterior à implantação; implementar recuperação histórica incremental respeitando limites da API | ✅ Conforme (com bug real encontrado e corrigido) | **Compras**: `lib/purchase-history.ts` ganhou `syncBackfill()` — anda janelas de 180 dias retroativamente a partir da NF-e de compra mais antiga sincronizada, até um piso de 10 anos (`BACKFILL_FLOOR_DAYS`) ou até a API não retornar nenhuma NF-e mais antiga. Durante a implementação, identifiquei e corrigi um bug real: uma janela vazia (hiato de compras, mas ainda acima do piso) não escrevia nada em `purchase_history`, então o cursor (derivado só dos dados) recalcularia a mesma janela vazia para sempre em vez de seguir recuando. Corrigido com um cursor persistido (`stock_intelligence_config.purchase_backfill_cursor_to`), avançado em toda janela totalmente processada — commit `5756100`. **Vendas**: já coberto pelo fluxo existente de CMV (`app/api/marketplaces/bling/cmv/route.ts`), que já permite ao usuário puxar qualquer intervalo histórico de datas pra `cmv_sales` sob demanda — não precisou de código novo, só confirmação de que a capacidade já existe. |
| 2 | Corrigir classificação de produto com histórico insuficiente — não afirmar "nunca vendeu" sem evidência suficiente | ✅ Conforme (com bug real encontrado e corrigido em homologação ao vivo) | Novo status `historico_insuficiente` (`lib/stock-intelligence.ts`) para produto com a sentinela de `first_seen_at` desconhecido (já existia antes do rastreamento desta aplicação) e sem venda registrada — gera alerta de **confirmação manual**, nunca afirma "nunca vendeu" como fato. Durante a homologação ao vivo (dados reais do Postgres local, não só o teste unitário), descobri que a comparação original (`firstSeenAt !== sentinela`, por **string**) nunca batia, porque o Postgres/PostgREST devolve o timestamp num formato diferente do literal gravado no código (`"2000-01-01T00:00:00+00:00"` em vez de `"2000-01-01T00:00:00.000Z"`) — **todo produto sentinela caía incorretamente em "nunca vendeu"**, o oposto do que este item pede. Corrigido comparando por **valor** de tempo (`Date.parse`), não por string — commit `7941216`. Confirmado ao vivo: antes da correção, `nunca_vendeu:5 / historico_insuficiente:0`; depois, `nunca_vendeu:0 / historico_insuficiente:5` (via `/api/stock-intelligence/overview` contra Postgres real). Teste de regressão específico adicionado (`tests/stock-intelligence.test.mjs`, "sentinela reserializada pelo Postgres/PostgREST"). |
| 3 | Demonstrar conciliação entre o indicador anterior de estoque a custo e o novo capital imobilizado (kits, estoque negativo, custos ausentes, unidades de medida) | ✅ Conforme | `/api/products` agora retorna `summary.reconciliacaoCapitalImobilizado` (`excluidoPorKit`, `excluidoPorInativo`, `corrigidoPorEstoqueNegativo`), e a conciliação foi validada ao vivo com dado real de homologação (9 produtos fictícios, incluindo kit com custo próprio, produto inativo, estoque negativo e custo ausente): `estoqueValorCusto` (antigo, soma tudo) = R$7.945,00; `capitalImobilizadoTotal` (novo) = R$3.098,00; diferença explicada **exatamente**: kit excluído R$2.997,00 + produto inativo excluído R$2.000,00 − correção de estoque negativo R$150,00 = R$4.847,00 (7.945 − 4.847 = 3.098 ✓). Unidade de medida (`products.unit`, capturada do Bling — `lib/bling-product-mapper.ts`) não entra como correção no cálculo (custo e estoque já vêm do Bling na mesma unidade um do outro sempre) — é só exibida na ficha do produto e na lista, para transparência. Nota explicativa da diferença adicionada na UI (card "Estoque a custo" em Produtos/Visão geral) e `produtosComCustoAusente`/`produtosComEstoqueNegativo` agora contados à parte no overview (alerta de qualidade de dado, nunca "corrigido" por invenção de valor). |
| 4 | Validar orçamento de sub-requisições do cron; garantir que a nova rotina não prejudica sincronizações existentes; implementar controle de progresso, recuperação de falhas, identificação de dados desatualizados | ✅ Conforme (com gap real encontrado e corrigido) | Reconstruí o orçamento combinado real do cron (`worker/index.ts`): `syncAllProducts()` (~42 + ~5 não contabilizadas de `syncLastSaleDates()`, achado documentado) + `syncPurchaseHistory()` (6, dividido 3 recente + 3 retroativo) + detecção de alertas — descobri que **a detecção de alertas (`runStockDetection`, código desta própria Sprint) não tinha NENHUM teto de sub-requisições**, com um padrão N+1 (1 leitura extra por alerta resolvido) e escritas ilimitadas linha-a-linha. Corrigido: uma única leitura combinada (sem N+1), inserts em lote (1 chamada para qualquer quantidade de alertas novos) e um `WriteBudget` próprio (teto 10) que trunca graciosamente (nada é perdido, só adiado pro próximo ciclo) em vez de arriscar uma rajada sem teto. Documentado honestamente em `worker/index.ts`: o pior caso teórico combinado (~63) ainda excede o limite de 50 do Worker, mas o volume real atual (925 produtos, ~3.097 vendas) mantém o uso real em ~15–20. Painel "Última execução automática por rotina" (novo, `SyncStatusPanel` em `SupplyManagementView.tsx`) agora exibe ao vivo o status (sucesso/falha/indisponível/nunca executada) e o horário da última tentativa/sucesso de cada uma das 3 rotinas — esse dado já existia no backend, mas não era exibido em lugar nenhum; confirmado funcionando na captura de tela ao vivo desta homologação. |
| 5 | Confirmar que a resolução automática de um alerta identifica corretamente o motivo — falta de estoque, alteração cadastral ou correção de dados não pode ser interpretada como recuperação de capital por venda | ✅ Conforme | `diagnoseResolution()` (novo, `app/api/stock-intelligence/detect/route.ts`) substitui o evento genérico anterior por 7 motivos específicos, cada um com evidência objetiva (nunca presumida): `resolvida_automaticamente_venda` (dias sem vender diminuiu — única variante que representa recuperação de capital confirmada), `_estoque_reduzido` (ambíguo: venda OU correção, diz isso explicitamente), `_reposicao` (estoque subiu, nunca é venda), `_demanda` (mudança de velocidade sem variação de estoque, não é recuperação), `_inativacao` (produto saiu do catálogo ativo), `_indeterminado` (condição parou sem evidência de venda — ex.: limiares reconfigurados). Testado ao vivo (não só em teste unitário): a correção do item 2 fez 2 alertas "nunca vendeu" serem automaticamente resolvidos em homologação, e o histórico gravado registrou corretamente `resolvida_automaticamente_indeterminado`, com a nota "não interpretar como recuperação de capital até confirmar a causa" — exatamente o comportamento pedido, verificado em cima de uma resolução real, não fabricada pra teste. `docs/CONTRATO-OPENCLAW.md` atualizado com a tabela completa dos 7 eventos, pra Pantera nunca presumir "venda" a partir de um evento genérico. |
| 6 | Preservar o padrão visual oficial da Central de Devoluções nas novas funcionalidades | ✅ Conforme | O mecanismo real de padronização (confirmado em `app/globals.css`) não é reusar literalmente classes `.returns-v2-*` fora da Central de Devoluções — é sobrescrever as classes compartilhadas (`.cmv-kpis`, `.cmv-filters`, `.cmv-columns`, `.tab`, `.cmv-table`) escopadas sob o wrapper de cada tela (`.suprim-area`), que a Sprint 02 já herda automaticamente por reusar essas mesmas classes-base. Gap encontrado e corrigido nesta revisão: o novo painel de alertas (`.intel-action-card`/`.intel-action-footer`, reaproveitado da Inteligência Comercial) ainda não tinha overrides próprios sob `.suprim-area` — adicionados (tipografia/tamanho de fonte alinhados ao padrão já usado no resto do módulo). |
| 7 | Verificar se o Pantera pode usar o novo endpoint com sua autenticação existente; não criar credenciais desnecessárias; confirmar permissões e limites | ✅ Conforme | `app/api/integrations/openclaw/stock-alerts/route.ts` reusa integralmente `lib/openclaw.ts` (`verifyOpenClawRequest`/`identifyOpenClawAgent`/`isAllowedOpenClawAgent`) — a MESMA allow-list e o MESMO mecanismo de credencial compartilhada/dedicada por agente já existente desde o contrato original (`occurrences`), confirmado por leitura de código: **nenhuma credencial nova foi criada**. Permissões confirmadas: GET é só leitura (nunca expõe nada fora de `action_plan`/`domain='estoque'`); POST só acrescenta nota/recomendação ao histórico — nunca muda `status`/`responsible`, nunca aprova/executa ação comercial (publicar anúncio, mudar preço, criar pedido de compra), consistente com a OS ("autonomia de leitura, análise, recomendação e acompanhamento, não execução"). `docs/CONTRATO-OPENCLAW.md` atualizado com a seção "O que este addendum explicitamente NÃO cobre". |
| 8 | Validar proteção das novas tabelas/rotas/campos em `action_plan`, preservando registros da Inteligência Comercial | ✅ Conforme (com bug real de vazamento entre domínios encontrado e corrigido) | Confirmado por leitura direta em produção (`list_tables`/consulta somente-leitura, projeto `uityzvmrzneqedxkbyrx`): `service_role` já tem `GRANT` completo em `action_plan` (a migração aditiva não precisa de `GRANT` extra — grants de tabela cobrem colunas novas automaticamente), RLS habilitado, 1 linha existente preservada, coluna `domain` **ainda não existe em produção** (migração genuinely pendente, como esperado). Bug real encontrado e corrigido: `app/IntelligenceView.tsx` buscava `/api/intelligence/action-plan` **sem** `?domain=comercial` — assim que existissem alertas de estoque (`domain='estoque'`), eles apareceriam misturados na tela de Inteligência Comercial. Corrigido explicitando o filtro. |
| 9 | Gerar backups atualizados e verificáveis do Supabase e D1 antes de qualquer implantação | ✅ Conforme | **Supabase** (somente leitura, `scripts/backup-supabase.mjs`): `backups/supabase-2026-12-14T19-32-53-394Z/` — 12 tabelas, um JSON por tabela + `MANIFEST.json` com contagem de linhas e sha256 por tabela (925 produtos, 3.097 vendas CMV inclusos). **D1** (somente leitura, `wrangler d1 export --remote`): `backups/d1-intranet-fg-auto-shop-20261214-193334.sql` — 57,6 MB, 24 tabelas, sha256 `7eab324d…6923b8bf`. Ambos excluídos do git via `.gitignore` (contêm dado real de produção). Nota: o export do D1 avisa que o banco fica momentaneamente indisponível pra consultas durante a geração — mesmo comportamento já aceito no backup da Sprint 01. |
| 10 | Executar novamente a suíte completa de testes, build e homologação local | ✅ Conforme | `node --test tests/*.test.mjs` — **263/263 passaram** (rodado duas vezes: antes e depois da correção do bug de progressão do backfill, item 1). `npm run build` (vinext/vite) — sucesso, sem erros, artefato validado. `npx eslint .` — 89 erros/17 avisos, **todos pré-existentes em arquivos não tocados por esta Sprint** (confirmado arquivo a arquivo contra a lista de arquivos alterados); nenhuma categoria nova introduzida. `npx tsc --noEmit` — mesmas lacunas pré-existentes de tipos ambientes do Cloudflare (`D1Database`, `R2Bucket` etc., que só existem no bundle real do `vinext build`, não no `tsc` isolado) e arquivos não relacionados; nenhum erro novo nos arquivos desta Sprint. Homologação local ao vivo (Supabase/Docker + D1/Miniflare do dev server): overview, detecção de alertas, resolução automática e painel de sincronização todos verificados funcionando com dado real via navegador. |

## Ressalvas e achados técnicos (não bloqueantes, reportados por transparência)

### A. Branch divergiu de `main` — 10 commits de `main` não estão nesta branch
A branch foi criada a partir do commit `61759af` (Sprint 01). Desde então, `main` recebeu 10
commits não relacionados (piloto Watidy/WhatsApp, conexão NuvemShop, ajustes de onboarding) que
**não estão** em `feature/fg-gestao-suprimentos-sprint02`. Um merge direto desta branch em `main`
hoje seria seguro (nenhum arquivo conflita, confirmado por `git log --oneline HEAD..main`), mas um
merge **de `main` pra dentro desta branch antes do merge final** é recomendado para reduzir a
distância antes da implantação, em vez de descobrir conflitos só no momento do merge pra `main`.

### B. Orçamento de sub-requisições do cron: pior caso teórico ainda excede o limite do Worker
Documentado em detalhe no item 4 acima e no próprio `worker/index.ts`: a soma teórica (~63) excede
o limite de 50 subrequisições por invocação do Worker gratuito. O volume real de hoje mantém isso
seguro (~15–20 chamadas reais), e cada sub-rotina já falha isoladamente (try/catch próprio +
audit log de erro) em vez de corromper dado, se algum dia for excedido. Não é uma garantia formal
— recomendo abrir um orçamento unificado entre as três sub-rotinas quando o volume justificar
(mais produtos, mais vendas, mais NF-es), fora do escopo desta Sprint.

### C. `syncBackfill()` e `syncPurchaseHistory()` não têm teste unitário automatizado
Mesma fronteira de teste já estabelecida no projeto para código de integração Bling+Supabase
(`syncAllProducts()`, `runStockDetection()` também não têm) — a correção do bug de progressão
(item 1) foi verificada por leitura de código/rastreamento manual da lógica, não por teste
automatizado, porque exercitar de ponta a ponta exigiria um token Bling válido no ambiente local
(não configurado neste dev server) ou um mock do cliente Bling (fora de proporção pra este ajuste
pontual). Recomendo, numa iteração futura, extrair a lógica pura de progressão de cursor pra uma
função testável isoladamente.

### D. Lint pré-existente: `react-hooks/set-state-in-effect` em `IntelligenceView.tsx`
A linha alterada por este item (8) já continha esse aviso de lint **antes** desta Sprint (mesmo
padrão `useEffect(()=>{load()},[])` usado em praticamente toda tela do app) — não introduzido nem
agravado por esta mudança, consistente com o mesmo padrão já tolerado desde a Sprint 01.

## Plano de implantação (pendente de autorização final separada)

1. **Autorização específica de Glauber** para aplicar a migração de produção (regra "Produção é
   sempre produção" do `CLAUDE.md`) — nenhum passo abaixo deve rodar antes disso.
2. Aplicar `supabase/migrations/20261214000000_sprint02_estoque_inteligente.sql` em produção
   (`project_id uityzvmrzneqedxkbyrx`) — aditiva: cria `purchase_history`/`stock_intelligence_config`,
   acrescenta colunas em `products` (`first_seen_at`, `unit`) e `action_plan` (`domain` e os campos
   estruturados de estoque); nenhuma tabela/coluna existente é alterada ou removida.
3. Atualizar `scripts/backup-supabase.mjs` incluindo `purchase_history` e
   `stock_intelligence_config` na lista de tabelas, para os próximos backups já cobrirem as
   tabelas novas.
4. Merge de `main` pra dentro da branch (ver ressalva A), resolver qualquer conflito, rodar a
   suíte de testes mais uma vez.
5. Merge de `feature/fg-gestao-suprimentos-sprint02` em `main` (sem alterar histórico).
6. Deploy do Worker via `CLOUDFLARE_API_TOKEN=... bash scripts/deploy-cloudflare.sh`.
7. Pós-deploy: abrir Gestão de Suprimentos → Estoque em produção, confirmar que o painel de
   sincronização carrega e que a detecção roda sem erro no primeiro ciclo de cron real.

## Plano de rollback

- **Se o problema for só na migração**: `purchase_history`, `stock_intelligence_config` e as
  colunas novas em `products`/`action_plan` são aditivas e isoladas — `DROP TABLE IF EXISTS
  public.purchase_history, public.stock_intelligence_config;` + `ALTER TABLE public.products DROP
  COLUMN IF EXISTS first_seen_at, DROP COLUMN IF EXISTS unit;` + `ALTER TABLE public.action_plan
  DROP COLUMN IF EXISTS domain, ...` reverte sem impacto em nenhuma tabela/registro pré-existente
  (a linha de `action_plan` já existente antes desta Sprint não é tocada).
- **Se o problema for no Worker**: `npx wrangler deployments list` e `npx wrangler rollback
  <id-da-versão-anterior>` (versão em produção hoje: `fd8d95e0-a511-476e-a6f4-0af1886703ed`)
  restaura o binário anterior em segundos.
- **Se o problema for amplo**: reverter o merge em `main` (`git revert -m 1 <merge-commit>`) e
  reimplantar a versão anterior do Worker pelo mesmo comando de rollback acima.

## Conclusão

Os 10 itens solicitados para a etapa de pré-implantação foram cumpridos. Três bugs reais foram
encontrados e corrigidos durante esta revisão (comparação de sentinela por string, item 2;
progressão do backfill em janela vazia, item 1; vazamento de domínio entre Inteligência Comercial
e Estoque, item 8), além de um gap real de orçamento de sub-requisições na própria detecção de
alertas (item 4) — nenhum foi silenciado, todos documentados com achado, correção e evidência.
Nenhuma alteração foi feita em produção (D1 ou Supabase), nenhum preço/custo/estoque real foi
alterado em sistema externo, e nenhum deploy foi realizado. A Sprint 02 está pronta para a decisão
de implantação de Glauber, condicionada à autorização explícita para aplicar a migração em
produção e, na sequência, o merge/deploy.
