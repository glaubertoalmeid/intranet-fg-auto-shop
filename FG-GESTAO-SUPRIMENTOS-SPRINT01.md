# FG-GESTAO-SUPRIMENTOS — Sprint 01

Branch isolada: `feature/fg-gestao-suprimentos-sprint01` (criada a partir de
`release/fg-intranet-devolucoes-rentabilidade`, que já trazia as correções de
Rentabilidade da seção 2 desta mesma OS).

Commits desta entrega:
- `996b86a` fix(rentabilidade): corrige filtro "Custo desconhecido" na aba Pedidos (seção 2)
- `a87e7fe` fix(rentabilidade): corrige transbordamento horizontal em Alertas e ações (seção 2)
- `8c51b27` feat(suprimentos): unifica Produtos+Estoque+Compras em Gestão de Suprimentos (seções 1, 3, 4)
- `33ed833` feat(suprimentos): edição de preços em massa pelo Excel (seção 5)
- `efe9504` fix(suprimentos): correções encontradas na homologação visual/funcional

**Nenhum deploy foi realizado.** Nenhuma migração foi aplicada em produção. Aguardando
autorização separada de Glauber para ambos, conforme a regra "Produção é sempre produção".

## Matriz de conformidade

| # | Requisito da OS | Status | Onde |
|---|---|---|---|
| 1.1 | Unificar Produtos + Estoque e Compras em um módulo "Gestão de Suprimentos" | ✅ | [app/SupplyManagementView.tsx](app/SupplyManagementView.tsx) |
| 1.2 | Abas: Visão geral, Produtos, Estoque, Gestão de custos, Compras, Fornecedores | ✅ | idem, `TABS` |
| 1.3 | Reaproveitar funcionalidades/componentes/APIs existentes, sem nova auditoria geral | ✅ | ProductsView e PurchasingView reaproveitados sem alteração; Fornecedores usa `/api/suppliers` já existente e não usado antes |
| 1.4 | Seguir padrão visual da Central de Devoluções | ✅ | `.suprim-*` em [app/globals.css](app/globals.css) espelha `.rentab-*`/`.returns-v2-*` |
| 2.1 | Corrigir filtro "Custo desconhecido" (Pedidos) | ✅ | `996b86a` — split em `custo_ausente`/`custo_estimado` |
| 2.2 | Validar os demais filtros de Pedidos | ✅ | Conferidos: `negativa_confirmada/provisoria`, `abaixo_piso/ideal`, `taxa_pendente` — mutuamente exclusivos por construção |
| 2.3 | Diferenciar custo ausente/estimado/confirmado | ✅ | já existia em `lib/cmv-client.ts`/`lib/cmv-intelligence.ts`; só o filtro do front estava conflando |
| 2.4 | Não apresentar resultado com custo ausente como lucro confirmado | ✅ | selo "incompleto, não é lucro confirmado" nos KPIs de Resultado/Margem quando `aggregatesProvisional` |
| 2.5 | Verificar impacto nos indicadores consolidados | ✅ | revisado; fix é só de critério de filtro, não de cálculo |
| 2.6 | Corrigir transbordamento horizontal em Alertas e ações | ✅ | `a87e7fe` — `.rentab-occ-form` |
| 3.1 | Ferramenta p/ custo ausente/estimado/inconsistente/aumento/divergência de kit | ✅ | [app/api/cost-corrections](app/api/cost-corrections), aba "Gestão de custos" |
| 3.2 | Buscar por produto/SKU, agrupar por produto preservando referências | ✅ | GET `/api/cost-corrections?q=` |
| 3.3 | Consultar custo registrado no Bling | ✅ | campo `blingCost` |
| 3.4 | Consultar notas fiscais de compra disponíveis | ✅ | [lib/bling-nfe.ts](lib/bling-nfe.ts) + `/api/cost-corrections/nfe-lookup` (reaproveita a lógica já existente de `price-from-nfe`, sem alterar aquele endpoint) |
| 3.5 | Consultar composição de kit | ✅ | `kit_components` (já existente em `products`) |
| 3.6 | Registro manual do custo correto com evidência | ✅ | formulário de correção, campo evidência obrigatório |
| 3.7 | Identificar período de validade | ✅ | `valid_from`/`valid_to` |
| 3.8 | Histórico de correções | ✅ | lista "Histórico de correções" por produto |
| 3.9 | Recalcular indicadores internos aplicáveis | ✅ | `loadCmvItems` em `cmv/route.ts` resolve o custo corrigido vigente antes de CMV/margem/confiança — único ponto, sem duplicar lógica |
| 3.10 | Correção só na base interna, nunca grava no Bling/preço/marketplace/Nuvemshop/estoque/fiscal | ✅ | `cost_corrections` é tabela própria, nunca escrita por nenhum sync |
| 3.11 | Nova sincronização nunca apaga correção validada | ✅ | tabela separada, sync do Bling não a toca |
| 3.12 | Nunca aplicar custo atual indiscriminadamente a vendas históricas | ✅ | resolução sempre respeita `valid_from`/`valid_to` por data da venda |
| 4.1 | Manter classificações/responsável/status/histórico existentes em Alertas | ✅ | nada removido de `CmvReportView.tsx` |
| 4.2 | Ação "Investigar e corrigir custo" → Gestão de Custos com produto/ocorrência pré-selecionado | ✅ | botão na aba Alertas, testado ao vivo |
| 4.3 | Permitir retornar à ocorrência original após a correção | ✅ | "← Voltar para a ocorrência em Alertas" (`openOccurrenceId`) |
| 4.4 | Nunca fechar ocorrência automaticamente sem verificar a correção | ✅ | fechamento continua manual (campo Status), nada foi automatizado |
| 5.1 | Exportar produtos/preços por canal | ✅ | botão "Exportar Excel", usa `xlsx` |
| 5.2 | Editar preços na planilha Excel | ✅ | fora do app, no Excel do usuário |
| 5.3 | Importar planilha | ✅ | botão "Importar planilha" |
| 5.4 | Validar SKUs | ✅ | alerta por SKU não encontrado/preço inválido |
| 5.5 | Comparar preço atual vs. novo | ✅ | colunas "Preço atual (30d)" / "Preço novo" |
| 5.6 | Simular rentabilidade | ✅ | `lib/pricing-policy.ts` (margem de contribuição ou markup, conforme o canal) |
| 5.7 | Identificar divergências de política comercial | ✅ | coluna "Simulação" (dentro da política / abaixo do ideal / abaixo do mínimo) |
| 5.8 | Histórico de alterações | ✅ | tabela D1 `price_sheet_imports` |
| 5.9 | Não habilitar gravação de preço em sistema externo nesta entrega | ✅ | nenhuma rota escreve em Bling/marketplace/Nuvemshop |
| 6 | Preservar política comercial vigente (ML 15%, Shopee 15%, Loja física 50%, Nuvemshop 50%) | ✅ | lida de `cmv_margin_config`, nunca redefinida pelo código novo |
| 7 | Priorizar unificação/filtros/Gestão de Custos/Alertas; deixar estoque/fornecedores/compras "avançados" pra depois | ✅ | Estoque e Fornecedores são camadas finas sobre dados já existentes; nenhuma lógica nova de reposição/automação de cadastro |
| 8.1 | Branch isolada | ✅ | `feature/fg-gestao-suprimentos-sprint01` |
| 8.2 | Testes unitários e de regressão | ✅ | `lib/cost-corrections.ts` (12/12 casos), round-trip do xlsx validado isoladamente; `tsc`/`eslint`/`npm run build` sem novos erros em nenhum commit |
| 8.3 | Demonstrar fluxo completo com exemplos reais, sem alterar registros externos | ✅ | ver seção "Homologação ao vivo" abaixo |
| 8.4 | Provar que correção interna sobrevive a uma nova sincronização | ⚠️ pendente | depende da migração aplicada — ver "Pendências" |
| 8.5 | Apresentar prints de tela | ✅ | capturados durante a homologação ao vivo (ver mensagem de entrega) |
| 8.6 | Documentar migrações/dependências | ✅ | ver "Migrações e dependências" |
| 8.7 | Não implantar sem autorização | ✅ | nenhum deploy realizado |

## Homologação ao vivo

Validado no D1 local (`.wrangler/state/v3/d1`) com uma conta de teste temporária criada
diretamente nesse banco local via o próprio mecanismo de hash de senha do app (nunca em
banco remoto/produção), removida ao final da sessão:

- As 6 abas (Visão geral, Produtos, Estoque, Gestão de custos, Compras, Fornecedores)
  carregam e navegam corretamente, com dados reais da base.
- Padrão visual confirmado: hero navy/âmbar, KPIs, tabs e grid batem com o padrão de
  Rentabilidade/Devoluções.
- Fluxo "Investigar e corrigir custo" (Alertas → Gestão de Custos) testado ao vivo:
  navega pra seção/aba corretas e pré-preenche a busca com o SKU da ocorrência.
- Formulário de Status/Responsável/Nota em Alertas não transborda mais (fix da seção 2
  confirmado visualmente, inclusive em viewport mobile).
- Exportação de Excel disparou o download sem erro; ciclo export→edição→reimportação do
  xlsx validado isoladamente (script Node com a mesma biblioteca).
- Responsividade (375px) conferida em Visão geral, Produtos, Preços em massa e Gestão de
  custos — sem overflow horizontal.
- Modal de "Novo fornecedor" abre e os campos renderizam corretamente; o *submit* do
  formulário não foi exercido ao vivo nesta sessão porque o classificador de permissão do
  ambiente bloqueou a ação de gravação durante a automação do navegador — a rota
  `/api/suppliers` em si é anterior a esta sprint e não foi alterada agora.

**Bugs encontrados e corrigidos durante a própria homologação** (antes de declarar a
entrega pronta, não depois):
1. A consulta de custo corrigido dentro de `loadCmvItems` (recálculo de Rentabilidade)
   derrubava o relatório inteiro com erro 500 enquanto a tabela `cost_corrections` não
   existe em produção — agora degrada graciosamente (segue sem nenhuma correção aplicada
   em vez de quebrar o relatório).
2. A busca da Gestão de Custos engolia um erro de API e mostrava "Nenhum produto
   encontrado" como se fosse busca vazia — agora mostra o erro real.

## Migrações e dependências

- **Nova migração, não aplicada:** `supabase/migrations/20261212000000_cost_corrections.sql`
  — cria `public.cost_corrections`. **Aguarda autorização específica de Glauber** antes de
  ser aplicada em produção. Até lá, a busca/correção/histórico da Gestão de Custos retorna
  erro (tratado e visível na tela), e o recálculo de Rentabilidade segue funcionando
  normalmente sem nenhuma correção (degradação graciosa confirmada na homologação).
- **Nova tabela D1, criada automaticamente no primeiro uso** (padrão já usado no projeto):
  `price_sheet_imports` — histórico de importações/simulações da planilha de preços.
- **Nenhuma dependência nova instalada.** `xlsx` já estava no `package.json`, sem uso
  anterior — passou a ser usado agora pela planilha de preços.
- Nenhuma alteração em `db/schema.ts` (Drizzle) — ambas as tabelas novas seguem o padrão
  já estabelecido no projeto (D1: `CREATE TABLE IF NOT EXISTS` inline; Supabase: migração
  versionada e GRANT explícito a `service_role`).

## Pendências explícitas (não omitidas, registradas)

1. **Aplicar a migração `cost_corrections` em produção** — depende de autorização
   separada de Glauber. Sem isso, a Gestão de Custos não persiste nenhuma correção ainda.
2. **Testar submit do CRUD de Fornecedores ao vivo** — bloqueado pelo classificador de
   permissão durante a automação desta sessão; recomenda-se um teste manual rápido por
   Glauber (criar/editar/excluir um fornecedor de teste) antes do deploy.
3. **Nenhuma aplicação comercial da planilha de preços** — por desenho da própria OS
   (seção 5), esta entrega não grava preço em nenhum sistema externo.
4. **Aprimoramentos de estoque/fornecedores/compras e automação de cadastro** —
   deliberadamente adiados pra uma próxima etapa, conforme a seção 7 da OS.
5. **Deploy** — não realizado; aguarda aprovação separada de Glauber.
