# FG-CL-004 — Correções pós-homologação da Central de Devoluções (Rev02)

Preparação local de correções, a partir da versão efetivamente implantada em produção. **Nenhum
deploy, merge, migração, alteração de permissão/credencial ou escrita em marketplace foi
executado nesta entrega.** Branch dedicada: `fix/devolucoes-pos-homologacao`, criada a partir de
`deploy-prod/devolucoes-v1@2ac78cd` (o commit confirmado em produção — Version
`8de76e8e-5049-418e-8794-332bef91fde4`, verificada ativa em 100% do tráfego ao final desta
preparação via `wrangler deployments list`, sem nenhum deploy mais novo no meio).

Commit candidato: `1737310` — "FG-CL-004 Correções pós-homologação (Rev02): precedência de
prazos, separação financeira e tradução de status".

## Decisão do proprietário — acesso do Pantera

Nenhuma alteração de permissão, credencial ou perfil foi feita nesta entrega. A conta
`pantera@openclaw` permanece com as permissões existentes, sem restrição exclusiva à Central —
conforme decisão registrada na OS. A verificação de controles de escrita/administração fica para
TEC-05, não presumida aqui.

## Matriz de conformidade

| Item | Prioridade | Situação | Evidência |
|---|---|---|---|
| Unificar regras de vencido/vencendo entre lista e KPIs | P1 | **Corrigido** | Ver "1. Regras operacionais" |
| Precedência de prazos por ator/obrigação vigente | P1 | **Corrigido** (parcial — ver limitação de `stage`) | Ver "1. Regras operacionais" |
| Separar recebimento desconhecido de não recebido | P1 | **Corrigido** (interpretação documentada) | Ver "1. Regras operacionais" |
| Separar conciliação desconhecida de pendente | P1 | **Corrigido** | Ver "1. Regras operacionais" |
| Separar soma nominal, ativos e comprovado | P1 | **Corrigido** | Ver "2. Financeiro" |
| Reproduzir a amostra (7/2.481,75 · 4/2.059,85 · 3/421,90) | P1 | **Corrigido** | Teste `financialBreakdown reproduz a amostra...` |
| Investigar os 3 Return IDs do pedido 261103A1VGNXJ4 | P1 | **Avaliado — sem bug de código encontrado** | Ver "2. Financeiro" |
| Avaliar type=return, mediações, paginação e período (ML) | P1 | **Avaliado — já documentado no código** | Ver "3. Cobertura" |
| Validar cobertura Shopee por janela de atualização | P1 | **Avaliado — frase já escopada corretamente** | Ver "3. Cobertura" |
| Nome/SKU/quantidade dos itens devolvidos | P2 | **Impedimento reportado — não implementado** | Ver "4. Impedimentos" |
| Traduzir status pra português preservando código original | P2 | **Corrigido** (parcial — enum Shopee incompleto) | Ver "5. Apresentação" |

## 1. Regras operacionais (P1)

**Bug confirmado e corrigido** — a lista (`app/ReturnsCenterView.tsx`) calculava "vencido"/"vence
em até 3 dias" localmente, a partir da data mais próxima entre **qualquer ator**, em casos
**abertos ou encerrados**. O painel/KPIs e as abas já usavam a regra correta
(`isOverdueForSeller`/`isDueSoonForSeller`: só conta caso **aberto** com prazo do **vendedor**
vencido). Resultado: um caso `CANCELLED` com um prazo histórico do comprador (ou do vendedor)
vencido aparecia "Vencido" na lista mesmo não contando no KPI — exatamente o sintoma relatado (4
`CANCELLED` vencidos na lista vs. 3 ativos vencidos no painel).

Corrigido trocando o cálculo local pela mesma regra do painel (`isOverdue`/`isDueSoon`, que
chamam `isOverdueForSeller`/`isDueSoonForSeller`). Além disso, qual prazo é exibido como "o
prazo" da linha agora usa `primaryDeadline()` (novo, `lib/returns-client.ts`), que prioriza a
obrigação do **vendedor** sobre a de terceiros — antes, a data cronologicamente mais próxima
entre qualquer ator podia ser do comprador/transportadora, sem relação com o que o vendedor
precisa fazer.

**Limitação não resolvida nesta entrega:** a OS pede validar precedência também por **estágio**
do claim (campo `stage` do Mercado Livre, hoje só capturado em `raw`, nunca usado na lógica). Não
foi possível confirmar na documentação oficial se `players[].available_actions[]` pode conter
entradas de um estágio anterior já superado — duas tentativas de consulta à documentação do
Mercado Livre (`developers.mercadolivre.com.br/pt_br/gerenciar-reclamacoes`) falharam nesta
sessão com HTTP 403. Até essa confirmação, **todo** `due_date` informado pelo provedor continua
tratado como vigente — nunca descartado por suposição, conforme a regra de não inventar
evidência. Se Glauber/ChatGPT Work tiverem acesso à página ou à descrição oficial do campo
`stage`, posso aplicar o refinamento numa entrega seguinte.

**"Separar recebimento desconhecido de não recebido" / "conciliação desconhecida de
pendente":** a conciliação financeira já distinguia `pendente` (reconciled=false) de
`desconhecido` (reconciled=null) no modelo de dados, mas o KPI "a conciliar" os somava num único
número — corrigido, exposto separadamente na legenda. Para o recebimento físico: `physical_receipt`
só assume o valor `"unknown"` na prática — a FG Auto Shop não tem hoje nenhum mecanismo interno
de confirmação de recebimento (ver comentário em `lib/returns-mapping.ts`), e **não existe** um
estado "não recebido" confirmado no contrato de dados. Interpretação aplicada: separar o KPI
"físico não confirmado" em "desconhecido" (sem nenhum sinal) vs. "pendente de
confirmação/disputa" (quando algum sinal existir), em vez de inventar um estado "não recebido"
que a API não entrega. **Se essa não for a leitura correta do que foi observado na homologação**,
preciso da descrição exata do caso observado para corrigir precisamente.

## 2. Financeiro (P1)

**Bug confirmado e corrigido** — o KPI "valor envolvido" somava o `refund_amount` de **todos** os
casos com valor, inclusive os encerrados/cancelados, misturado com os ativos, num único número.
Corrigido com `financialBreakdown()` (`lib/returns-client.ts`), que separa 3 somas: nominal total
(todos os casos com valor), nominal de casos **ativos** (a leitura mais próxima de "exposição
atual") e **confirmado** (só `financialState()==="conciliado"`). Nenhum dos três é rotulado como
prejuízo, débito ou crédito confirmado. Teste `financialBreakdown reproduz a amostra do relatório
FG-PT-004` (`tests/returns-client.test.mjs`) reproduz exatamente a composição citada na OS: 7
casos somando R$2.481,75, dos quais 4 cancelados somam R$2.059,85 e 3 ativos somam R$421,90.

**Os 3 Return IDs do pedido `261103A1VGNXJ4` (R$667,65 cada):** investigado no pipeline de
conectores (`lib/returns-client.ts` `mergeShopeePages`, `app/api/marketplaces/shopee/returns/route.ts`
`byReturnSn`) — a deduplicação acontece sempre por `return_sn`/`case_key`, **nunca** por
`order_id`. Três Return IDs distintos do mesmo pedido já aparecem como 3 casos distintos, não
colapsados em um. Não encontrei nenhum ponto no código atual que agregue ou deduplique por
pedido. Não tenho, nesta sessão, acesso aos dados reais da conta Shopee nem a um extrato
oficial de pagamentos para confirmar se os 3 valores iguais são 3 devoluções parciais legítimas
do mesmo pedido ou uma duplicação do lado da Shopee — **preciso que Glauber (ou Pantera)
disponibilize o extrato/export oficial da Shopee para esse pedido** para fechar esse ponto; não
vou inventar uma conclusão sem essa fonte.

## 3. Cobertura (P1)

Avaliação pontual, sem alteração de código — já adequadamente implementado/documentado:

- **Mercado Livre `type=return`:** a rota já filtra por esse valor documentado e já registra,
  em `coverage.limitations`, a limitação conhecida de que `mediations` com devolução associada
  via `related_entities` não é capturado por esse filtro (`app/api/marketplaces/mercado-livre/returns/route.ts`,
  linha ~175). O webhook de notificações (`claims`) continua como stub documentado, sem nova
  automação implementada nesta entrega (conforme restrição da OS).
- **Paginação e período:** limitado a `MAX_PAGES_PER_PLATFORM=5` páginas de até 100 itens por
  busca no cliente, e a `offset+limit<10000` no servidor (regra documentada do Mercado Livre) —
  comportamento já existente, sem gap encontrado.
- **Cobertura Shopee por janela de atualização:** a frase exibida ("Cobertura completa **no
  recorte selecionado**") já é escopada ao período/filtro pedido, não afirma cobertura integral
  da operação nem comparação com fonte externa — não identifiquei uma alteração de texto
  necessária aqui.

## 4. Impedimento reportado (P2) — sem ampliar escopo

**"Disponibilizar nome, SKU e quantidade dos itens efetivamente devolvidos"** não foi
implementado. O contrato `ReturnCase` (`lib/returns-mapping.ts`) não tem hoje nenhum campo de
item (só `order_ids`/`parcel_ids`/`claim_ids`) — isso exigiria estender o contrato e confirmar o
formato exato do array de itens retornado por cada marketplace. Não consegui confirmar isso
contra a documentação oficial da Shopee nesta sessão (fetch bloqueado, HTTP erro de acesso). Por
não ser uma correção pontual e por exigir fonte confirmada, trato como impedimento de P2 a
reportar, não a implementar sem autorização — conforme a própria OS instrui.

## 5. Apresentação (P2)

**Corrigido, com cobertura parcial documentada.** `statusDisplay()` (`lib/returns-client.ts`)
traduz pra português preservando o código original entre parênteses (ex.: `Aberta (opened)`,
`Cancelada (CANCELLED)`), mas só para os status **já confirmados** contra a documentação oficial
citada neste próprio código (Mercado Livre `opened`/`closed`; Shopee `CANCELLED`/`CLOSED`/
`REJECTED`, os 3 terminais documentados). Os demais status brutos da Shopee (`PROCESSING`,
`ACCEPTED`, etc.) aparecem sem tradução — nunca inventada — porque a página de documentação
oficial da Shopee (`open.shopee.com/documents/v2/v2.returns.get_return_list`) não pôde ser
consultada nesta sessão (fetch bloqueado pelo host). Sem redesign: mesmo badge, mesma posição,
só o texto mudou.

## Testes, lint e build

- `node --test tests/returns-client.test.mjs`: 43/43 (14 novos, cobrindo `primaryDeadline`,
  `financialBreakdown` — incluindo a reprodução exata da amostra da OS — e `statusDisplay`).
- `node --test "tests/**/*.test.mjs"`: 120/120 (suíte completa, sem regressão).
- `npx eslint app/ReturnsCenterView.tsx lib/returns-client.ts tests/returns-client.test.mjs`: 0
  problemas.
- `npm run build`: concluído sem erros; artefato validado (`ESM Worker default.fetch and hosting
  manifest are present`).

## Configuração de deploy e rollback (preparação apenas — nada executado)

Mesma configuração já em produção, sem nenhuma alteração: Worker `intranet-fg-auto-shop`, D1
`intranet-fg-auto-shop-db`, R2 `intranet-fg-auto-shop-images`, 5 crons existentes, `vars` vazio
(sem `WORKER_ROLE`/`HOMOLOG_SCOPE` — config de produção pura). Nenhum secret, binding, rota ou
automação tocados.

- **Versão ativa confirmada ao final desta preparação:** `8de76e8e-5049-418e-8794-332bef91fde4`
  (100% do tráfego, verificada via `wrangler deployments list --name intranet-fg-auto-shop` —
  sem deploy mais novo desde a entrega anterior).
- **Procedimento de deploy, se e quando autorizado:** o mesmo já usado — build + patch de
  `dist/server/wrangler.json` (placeholders D1/R2 + de-duplicação de `compatibility_flags`) +
  `wrangler deploy`, a partir do commit `1737310` desta branch.
- **Rollback, se necessário após eventual implantação:**
  ```
  npx wrangler rollback 8de76e8e-5049-418e-8794-332bef91fde4 --name intranet-fg-auto-shop -m "Rollback correcoes pos-homologacao"
  ```

## Restrições preservadas

Nenhum deploy, merge na branch oficial, migração de banco, reembolso, escrita em marketplace,
alteração comercial ou de credencial foi executado. Atendimento IA, Watidy e integrações
existentes não foram tocados (só os 3 arquivos listados no diff abaixo foram alterados).
Aguardando autorização expressa de Glauber para qualquer implantação. Após eventual implantação
autorizada, Pantera deverá repetir a homologação com dados reais e fontes independentes quando
disponíveis, conforme já previsto na OS.

## Diff desta entrega

```
 app/ReturnsCenterView.tsx     | 62 +++++++++++++++++++++++---------
 lib/returns-client.ts         | 61 +++++++++++++++++++++++++++++++
 tests/returns-client.test.mjs | 84 +++++++++++++++++++++++++++++++++++++++++++
 3 files changed, 191 insertions(+), 16 deletions(-)
```

Commit: `1737310` em `fix/devolucoes-pos-homologacao` (a partir de
`deploy-prod/devolucoes-v1@2ac78cd`).
