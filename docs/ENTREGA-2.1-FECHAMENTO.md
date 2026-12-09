# FG-CL-005 — Entrega 2.1 — Segurança e Integridade Operacional — Fechamento

Revisão do fechamento da Entrega 2 (commit `84d198b`) pelo ChatGPT Work, e depois revisão de
validação final sobre o commit `6bbd33d` (ver seção "Validação final" abaixo). Escopo exclusivo FG
Auto Shop. Sem merge, deploy, alteração comercial, reprocessamento financeiro ou intervenção na VPS
em nenhuma das duas rodadas — tudo abaixo é local, commitado, não publicado.

## Validação final — "ENTREGA 2.1 — VALIDAÇÃO FINAL E PREPARAÇÃO DA HOMOLOGAÇÃO"

Revisão do ChatGPT Work sobre o commit `6bbd33d` pediu 3 correções substantivas antes de liberar a
homologação. As duas seções abaixo descrevem exatamente o que mudou; o resto deste documento (da
rodada anterior) segue válido exceto onde esta seção o atualiza explicitamente.

| # | Requisito da OS (validação final) | Status | Evidência |
|---|---|---|---|
| 1 | Bloquear gravações no fallback sem RPC, em vez de usar automaticamente o mecanismo antigo (inseguro sob concorrência) | ✅ Feito | `lib/cmv-occurrences-store.ts` — as 3 funções de escrita devolvem `unavailable:true` sem tocar o banco quando a RPC não existe; as 3 rotas traduzem isso pra `503`. Testes atualizados em `tests/cmv-occurrences-store.test.mjs` |
| 2 | Demonstrar que a identidade do agente OpenClaw está vinculada à autenticação, não só a uma allow-list enviada pelo cliente | ✅ Demonstrado (gap real reconhecido + correção preparada, não provisionada) | `lib/openclaw.ts`'s `identifyOpenClawAgent()` — ver seção "Identidade OpenClaw" abaixo. 9 testes novos em `tests/openclaw-auth.test.mjs` |
| 3.1 | Priorizar os 3 produtos reais do piloto PUB-02/PUB-03 (SKUs 0000000425, 264, 281) | ✅ Feito | Ver "Diagnóstico do mapeamento cadastral Bling" abaixo |
| 3.2 | Confirmar estrutura real dos campos de dimensão/peso, incluindo unidades de medida | ✅ Confirmado contra schema oficial (não só hipótese) | `dimensoes: {largura, altura, profundidade, unidadeMedida}` (0=metros, 1=cm, 2=mm); `pesoLiquido`/`pesoBruto` soltos — ver seção abaixo |
| 3.3 | Preservar zeros iniciais dos SKUs | ✅ Confirmado (já era o comportamento) | `sku:text(p.codigo)` nunca converte pra número; confirmado nos 3 SKUs reais via Supabase (`0000000425` mantém os zeros) |
| 3.4 | Preparar correção do mapeamento Bling→Supabase, com testes específicos | ✅ Feito (corrigido em código, não aplicado via sync) | `lib/bling-product-mapper.ts` (novo módulo, extraído de `lib/products.ts` pra ser testável sem rede/banco) + `tests/products-map.test.mjs` (9 testes) |
| 3.5 | Não preencher campos ausentes com valores fictícios | ✅ Cumprido | A correção só muda ONDE o código lê o dado (`dimensoes.largura` em vez de `largura`) — nunca inventa um valor quando o campo está mesmo vazio |
| 3.6 | Não executar sincronização em massa | ✅ Cumprido | `syncAllProducts()` não foi chamada nesta etapa; a correção foi testada só com dados sintéticos em unit test |
| 3.7 | Informar procedimento de recuperação se a autenticação do Bling estiver expirada | ✅ Feito | Ver "Status do conector Bling MCP" abaixo |
| 4 | Pacote ZIP com todas as evidências | ✅ Entregue | Ver mensagem de fechamento desta sessão |
| 5 | Nenhuma migração aplicada, nenhuma credencial provisionada, sem merge/deploy/reajuste/publicação/VPS | ✅ Cumprido | Igual à rodada anterior — nada disso foi feito |

### Segurança transacional — fallback agora bloqueia, não substitui

O desenho anterior (`lib/cmv-occurrences-store.ts`) tentava a RPC transacional e, se a migração
ainda não tivesse sido aplicada, caía automaticamente no mecanismo antigo de
leitura→modificação→gravação em JavaScript — o mesmo código que já rodava antes da Entrega 2.1,
sem lock de linha. Sob concorrência real isso tem uma janela de corrida real: duas chamadas
simultâneas podem ler o mesmo array `history` antes de qualquer uma escrever, e uma sobrescreve a
gravação da outra silenciosamente.

A revisão do ChatGPT Work apontou, corretamente, que isso era "utilizar automaticamente um
mecanismo reconhecidamente inseguro para operações concorrentes" — e pediu pra isso não acontecer
mais. A correção: as 3 funções de escrita (`syncCmvOccurrences`, `appendOpenClawNote`,
`updateCmvOccurrence`) agora devolvem `{unavailable:true, ...}` e **não tocam o banco** quando a
RPC não existe, em vez de cair no caminho antigo. As 3 rotas (`POST`/`PATCH` de
`/api/marketplaces/bling/cmv/occurrences` e `POST` de `/api/integrations/openclaw/occurrences`)
traduzem isso para `503` com uma mensagem explicando que a gravação concorrente-segura depende da
migração ainda não aplicada.

**Consequência operacional, para que não seja surpresa**: até a migração ser aplicada em produção,
sincronizar a fila (botão "Detectar/atualizar fila"), editar status/responsável de uma ocorrência
(PATCH humano) e registrar notas do OpenClaw **vão todos retornar erro 503** — não é um bug, é a
troca deliberada de disponibilidade por segurança pedida nesta validação. Consultas (listar/filtrar
a fila, `GET`) continuam funcionando normalmente, porque nunca passavam por este mecanismo.

### Identidade OpenClaw — o que realmente prova "é o agente X"

A rodada anterior implementou uma allow-list (`isAllowedOpenClawAgent`) e descreveu isso como
"identidade vinculada à autenticação". A revisão do ChatGPT Work pediu pra isso ser **demonstrado**,
não só afirmado — e a demonstração honesta é: **uma allow-list de nomes aceitos não prova por si só
qual agente está chamando**. Ela só restringe quais nomes um chamador autenticado (por um segredo
*compartilhado* entre os dois agentes) pode escolher — continua sendo o próprio corpo da requisição
quem escolhe. O Bearer compartilhado prova "é um chamador autorizado deste contrato", nunca "é
especificamente o Pantera".

Correção preparada (código pronto, **nenhuma credencial nova provisionada em produção** — proibido
pela OS): `lib/openclaw.ts`'s `identifyOpenClawAgent()` passa a aceitar, opcionalmente, um segredo
Bearer **dedicado por agente** (`OPENCLAW_API_KEY_PANTERA`, `OPENCLAW_API_KEY_SENHOR_BARRIGA`).
Quando um desses existir (decisão futura de Glauber, via `wrangler secret put`, mesmo processo
manual de hoje), a identidade do agente passa a vir **só da credencial usada**, nunca do campo
`agent` do corpo — essa sim é identidade vinculada à autenticação de verdade. Enquanto nenhum
segredo dedicado existir (estado de produção hoje), o sistema continua no modo allow-list, e cada
nota gravada por esse caminho é marcada no `audit_log` com o sufixo "identidade via allow-list (sem
credencial dedicada)" — pra nenhum consumidor deste contrato ler essas notas como tendo identidade
garantida quando não têm. Ver `docs/CONTRATO-OPENCLAW.md`, seção "Autenticação", para o contrato
completo (formato do segredo, comportamento com/sem ele, códigos de erro).

9 testes em `tests/openclaw-auth.test.mjs` demonstram as duas situações: sem credencial dedicada
(Bearer compartilhado autentica mas `agent:null`/`viaDedicatedCredential:false`) e com ela
(identidade vem só do Bearer, um agente nunca autentica como outro, e o modo de transição com
Bearer compartilhado continua funcionando mesmo com credenciais dedicadas parcialmente configuradas).

### Diagnóstico do mapeamento cadastral Bling (produtos do piloto PUB-02/PUB-03)

Os 3 produtos reais informados por Glauber:

| Produto (OS) | SKU | Nome real no Supabase | peso/dimensões antes da correção |
|---|---|---|---|
| Escova para pneus Nitro | `0000000425` | ESCOVA PARA LIMPEZA DE PNEUS NITRO | 0/0/0/0 |
| Speel Car 500 ml | `264` | LAVA AUTOS - SPEEL CAR 500ML NITRO | 0/0/0/0 |
| Hydro Blend 500 ml | `281` | CERA LIQUIDA SPRAY - HYDRO BLEND 500 ML NITRO | 0/0/0/0 |

Todos os 3 confirmados ao vivo no Supabase de produção (só `SELECT`) e todos os 3 com
peso/largura/altura/comprimento zerados — mesmo padrão do achado geral (0/922).

**Estrutura real confirmada** (não mais hipótese — contra o schema oficial da API v3 do Bling, via
a biblioteca TypeScript não-oficial `AlexandreBellas/bling-erp-api-js`,
`interfaces/find.interface.ts`, que reflete a resposta real de `GET /produtos/{id}`):

```ts
{
  pesoLiquido?: number        // solto, no nível raiz do produto
  pesoBruto?: number          // solto, no nível raiz do produto
  dimensoes?: {
    largura?: number
    altura?: number
    profundidade?: number
    unidadeMedida?: 0 | 1 | 2  // 0=metros, 1=centímetros, 2=milímetros
  }
}
```

**Diferença peso líquido vs. peso bruto vs. dimensões**: `pesoLiquido` é o peso só do produto;
`pesoBruto` é produto + embalagem — o que de fato importa pra cálculo de frete. O código já
priorizava `pesoBruto||pesoLiquido`, ordem correta, sem alteração necessária. Não existe um
conjunto SEPARADO de "dimensões da embalagem" no schema confirmado — `dimensoes` é único por
produto (serve tanto pra exibição quanto, na prática, pra cálculo de frete).

**Bug real confirmado e corrigido**: `largura`/`altura`/`profundidade` vêm aninhadas sob
`dimensoes`, nunca soltas — a versão anterior de `mapProduct()` lia `p.largura` etc. (campos que
não existem nesse nível), por isso width/height/length saíam 0 para TODO produto sincronizado,
independente do Bling ter o dado cadastrado. Corrigido em `lib/bling-product-mapper.ts` (módulo
novo, extraído de `lib/products.ts` para ser testável sem depender de `blingApi`/`getSupabase`):
agora lê `dimensoes.largura`/`.altura`/`.profundidade` e **converte pela `unidadeMedida` para
centímetros**, porque `lib/pricing-engine.ts` assume dimensões em cm (peso cúbico =
altura×largura×comprimento/6000 — divisor padrão de transportadora brasileira para cm). Sem essa
conversão, um produto cadastrado em metros no Bling gravaria um comprimento 100x menor que o real.
9 testes específicos em `tests/products-map.test.mjs`, incluindo um caso com os 3 SKUs reais do
piloto e um caso de produto cadastrado em metros.

**Peso continua sem causa raiz confirmada**: `pesoBruto`/`pesoLiquido` são campos soltos (mapeamento
já estava correto), mas mesmo assim ficam 0 nos 3 produtos e nos 922 do catálogo. Duas hipóteses
seguem abertas, sem desambiguação nesta etapa: (1) o endpoint de listagem em lote usado pelo sync
(`GET /produtos?pagina=N`) pode devolver um schema reduzido que omite esses campos — mesmo padrão
já confirmado para marca/categoria; (2) lacuna real de cadastro no Bling. Só uma chamada real a
`GET /produtos/{id}` decide — bloqueada pelo conector Bling MCP expirado (ver próxima seção).

**Nenhuma sincronização em massa, preenchimento automático ou alteração cadastral foi executada** —
a correção foi escrita e testada só com dados sintéticos; `syncAllProducts()` não foi chamada contra
o Bling ou o Supabase reais nesta etapa.

### Status do conector Bling MCP — procedimento de recuperação

O conector "MCP Bling" (ferramentas `buscar_produto`, `listar_produtos` etc., usado por mim pra
checar dados do Bling direto nesta sessão) está com o token OAuth expirado: toda chamada retorna
`invalid_grant: Invalid refresh token`, mesmo o status da sessão MCP aparecendo como "connected"
(esse status só confirma que a conexão MCP está viva, não que o token OAuth do Bling por trás dela
ainda é válido). Confirmado de novo nesta etapa (já tinha ocorrido antes, é recorrente).

**Procedimento objetivo pra recuperar**: este é um conector custom/externo, separado da integração
Bling do próprio app Next.js (`lib/bling.ts` — essa está OK, não é afetada). Eu não tenho como
renovar esse token por conta própria (não é um conector que aceite `reconnect_session_connector` —
esse comando só serve pra conectores com status "failed", não pra um token OAuth expirado dentro de
um servidor que a sessão ainda vê como "connected"). Glauber precisa:

1. Abrir a tela de gerenciamento de Connectors/MCP onde esse "MCP Bling" foi originalmente
   configurado (fora da Intranet — é um servidor MCP próprio, não a OAuth da Intranet com o Bling).
2. Reautorizar/reconectar esse conector especificamente — isso deve reabrir o fluxo OAuth do Bling e
   gerar um novo refresh token.
3. Confirmar comigo que reconectou, antes de eu tentar usar o conector de novo (reforço já
   registrado em memória: tentar de novo sem essa confirmação já causou retrabalho antes).

**Alternativa enquanto isso**: os dados do Bling que eu preciso pra investigação continuam
acessíveis pela própria Intranet no navegador (ela tem sua própria conexão OAuth com o Bling,
independente deste conector MCP) — mas a Intranet não expõe uma tela de "ver JSON bruto de
`GET /produtos/{id}`", que é especificamente o que falta pra confirmar a causa raiz do peso. Por
isso esse ponto específico segue como impedimento técnico real, não omissão.

## Matriz de conformidade (rodada original — ver "Validação final" acima para o que foi corrigido depois)

| # | Requisito da OS | Status | Evidência |
|---|---|---|---|
| 1.1 | Registrar permanentemente no CLAUDE.md a regra de autorização para alteração em produção | ✅ Feito | [CLAUDE.md](../CLAUDE.md) — seção "Produção é sempre produção" |
| 1.2 | Preservar `cmv_occurrences` e os 9 registros existentes até decisão de Glauber | ✅ Preservado | Nenhum `DELETE`/`TRUNCATE` executado. Único acesso ao Supabase nesta etapa foi leitura (`SELECT count(*)`, `SELECT ... from products`) — ver seção "Evidência de não-intervenção" |
| 1.3 | Não executar novas alterações em produção | ✅ Cumprido | Nenhum DDL/DML executado contra produção nesta entrega — só `SELECT` |
| 1.4 | Migrações corretivas como SQL versionado, não aplicado | ✅ Feito | [supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql](../supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql) — **não aplicada** |
| 2 | Solução transacional PostgreSQL/RPC em lote, com as 9 garantias listadas | ✅ Implementado (código) / ⏳ Pendente de aplicação | 3 funções `SECURITY DEFINER` com `FOR UPDATE` na migração acima; wrapper `lib/cmv-occurrences-store.ts` com fallback seguro; ver seção "Garantias de concorrência" abaixo |
| 2.9 | Preservar processamento em lote e teto de sub-requisições do Worker | ✅ Preservado | `syncCmvOccurrences` continua uma chamada por lote de candidatos (RPC) ou um upsert em lote (fallback) — não foi introduzida nenhuma chamada por item |
| 3.1–3.3 | Revisar grants, revogar privilégios desnecessários, restringir RPC a papéis autorizados | ✅ Preparado (não aplicado) | Migração: `revoke truncate, references, trigger ... from anon, authenticated` + `grant execute ... to service_role` apenas |
| 3.4 | Vincular identidade auditável do agente à autenticação | ⚠️ Parcial nesta rodada (completado na validação final) | `isAllowedOpenClawAgent` restringe nomes, mas não prova por si só qual agente chama — ver seção "Identidade OpenClaw" na "Validação final" acima |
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

Implementadas em `fn_sync_cmv_occurrences` (migração SQL, não aplicada). **Atualização da
validação final**: na ausência da RPC, a gravação é bloqueada (`503`), não substituída por um
mecanismo antigo em JS — ver seção "Segurança transacional" em "Validação final" acima. As 9
garantias abaixo descrevem o comportamento da RPC quando a migração for aplicada:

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

## Item 5 — achados originais (Bling → Supabase, peso/dimensões) — ver "Diagnóstico do mapeamento cadastral Bling" acima para a versão confirmada/corrigida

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

Testes unitários específicos desta entrega (mock completo/dados sintéticos, sem tocar produção):

- `node --test tests/cmv-occurrences-store.test.mjs` → **19/19 passando** — concorrência,
  idempotência de `sync_run_id`, preservação de status/responsável/evidência na redetecção, e (na
  validação final) bloqueio de gravação quando a RPC está ausente — confirmado que NADA é escrito
  no banco simulado nesse caso, nos 3 pontos de escrita.
- `node --test tests/openclaw-auth.test.mjs` → **9/9 passando** (novo, validação final) —
  identidade por credencial dedicada vs. modo allow-list, um agente nunca autentica como outro,
  token inválido/curto nunca autentica.
- `node --test tests/products-map.test.mjs` → **9/9 passando** (novo, validação final) —
  mapeamento de dimensões aninhadas (`dimensoes.largura` etc.), conversão de unidade (metros/cm/mm
  → cm), peso sem alteração de comportamento, preservação de zeros à esquerda do SKU, amostra real
  dos 3 produtos do piloto PUB-02/PUB-03.

Suíte geral do projeto: `node --test tests/*.mjs` → **145/145 passando** (as 37 acima + 68 de
`tests/cmv-client.test.mjs`, incluindo os 5 testes de `suggestedListPrice` e os 3 de recorrência
por pedido distinto da rodada anterior, + as suítes pré-existentes de Watidy/OpenClaw-dedup/
cost-endpoint/rendered-html).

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
   tenta a RPC primeiro; se a função ainda não existir, bloqueia a gravação (`503`) em vez de usar
   qualquer caminho alternativo — não há necessidade de coordenar deploy de código com aplicação de
   migração. O código pode ir para produção antes, durante ou depois da migração, sem janela de
   quebra — a única diferença é que, antes da migração, sincronizar a fila/editar ocorrências/
   notas do OpenClaw ficam indisponíveis (`503`) em vez de escreverem de forma insegura.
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
5. **Rollback** — ver seção dedicada abaixo.

Este projeto não tem ambiente de homologação separado (regra agora registrada no CLAUDE.md) — por
isso o smoke test do passo 4 precisa ser feito com dado de teste dedicado dentro do próprio banco
de produção, nunca contra os 9 registros reais.

## Plano de rollback (não executado — só se o smoke test pós-aplicação falhar)

Documentado dentro do próprio arquivo de migração
(`supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql`, seção final
comentada) e resumido aqui:

1. `DROP FUNCTION IF EXISTS fn_sync_cmv_occurrences, fn_append_cmv_occurrence_note, fn_update_cmv_occurrence;`
   — remove as 3 funções RPC. `lib/cmv-occurrences-store.ts` detecta a ausência (mesmo
   `isRpcMissingError` usado hoje) e volta a bloquear gravações com `503` — **não** volta a usar
   um mecanismo inseguro, porque esse caminho foi removido do código nesta validação final, não só
   da migração.
2. Reverter os `REVOKE`/`GRANT` de volta ao estado anterior, se necessário (`GRANT TRUNCATE,
   REFERENCES, TRIGGER ON cmv_occurrences TO anon, authenticated` — só se algo depender disso, o
   que não é esperado).
3. A coluna `evidence_history` (jsonb) pode ficar — é só um histórico append-only, não quebra nada
   se a função que a escreve for removida; remover com `ALTER TABLE cmv_occurrences DROP COLUMN
   evidence_history` é opcional e não necessário pro rollback funcional.
4. **Os 9 registros existentes nunca são afetados por este rollback** — nenhum passo acima é um
   DML contra linhas da tabela.

Critério pra acionar o rollback: o smoke test do passo 4 do plano de aplicação falha (ex.: a RPC
devolve erro inesperado, ou o comportamento observado não bate com as 9 garantias documentadas).

## Evidência de não-intervenção em produção

Único acesso ao Supabase de produção em toda a Entrega 2.1 (as duas rodadas) foi leitura:
- `select count(*), count(*) filter (where weight>0 and height>0 and width>0 and length>0) from products;`
- `select ... from products where name ilike '%nitro%' ... limit 10;`
- `select ... from products where sku in ('0000000425','264','281') ...;` (validação final —
  confirmação dos 3 SKUs reais do piloto)

Nenhum `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE`/DDL foi executado contra o Supabase ou o D1 de
produção em nenhuma das duas rodadas. A migração SQL foi escrita como arquivo no repositório e não
aplicada. `syncAllProducts()` (que escreveria em `products`) não foi chamada nesta investigação.

## Commit local

Rodada original: commit `6bbd33d`. Validação final (este documento, item 1/2/3 corrigidos): novo
commit local após este arquivo (ver `git log`) — diff completo disponível via `git show`/`git
diff` contra `84d198b` (ou contra `6bbd33d` para só o diff desta validação final).
