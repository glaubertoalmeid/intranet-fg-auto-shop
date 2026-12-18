# Verificação pré-deploy — Evolução cronológica do faturamento

Status: **verificação apenas, nenhum deploy executado**. Nenhum banco alterado.

## 1. Verificação técnica

### Branch e versão em produção

- Branch atual: `feature/fg-gestao-suprimentos-sprint02`.
- Versão ativa em produção (`npx wrangler deployments status`): **`3070e73d-...`** (código
  equivalente ao commit `9f0ac2a`) — **sem mudança desde a última verificação**.

### Status da publicação anterior (simplificação de IC + remoção de "Atendimentos e Leads")

**Ainda não foi publicada.** Os commits `2276475` (código) e os 4 commits de documentação
seguintes já estão no GitHub (`git log`/`git push` confirmados anteriormente), mas a Cloudflare
continua servindo a versão de antes — o `wrangler deploy` daquela etapa nunca chegou a ser
executado (ficamos bloqueados no `CLOUDFLARE_API_TOKEN` e a conversa seguiu pra esta nova
demanda). Ou seja: **duas entregas já aprovadas estão represadas, aguardando o mesmo deploy**:

1. Simplificação de IC + remoção de "Atendimentos e Leads" (já commitado, código parado desde então).
2. Evolução cronológica do faturamento (ainda não commitado, só na árvore de trabalho).

### Arquivos e commits que entrariam no próximo deploy

```
Já commitados e no GitHub, aguardando deploy:
  2276475 refactor(ui): simplify commercial intelligence and sidebar navigation
    app/IntelligenceView.tsx | 16 +++++++++++-----
    app/Intranet.tsx         |  1 -
  341cb27 / 1730e28 / 0370aec / 7dba40b — só documentação, sem efeito em runtime

Ainda não commitados (árvore de trabalho):
 M app/ComercialView.tsx
 M app/globals.css
?? app/api/commercial/revenue-timeline/route.ts
```

Se o deploy rodar agora, **as duas entregas saem juntas** (mesmo build, mesma versão de Worker) —
não há como publicar só uma sem a outra nesta janela, a não ser commitando/implantando em dois
passos separados. Sinalizo isso explicitamente: nenhuma das duas é surpresa (ambas já foram
aprovadas em mensagens anteriores), mas a publicação conjunta é uma decisão que cabe a você
confirmar, não algo que decidi sozinho.

### Nenhuma demanda não autorizada

`git status --short` mostra exatamente os arquivos acima — nada de FIN-01, preços, banco, ou
qualquer outra frente. Confirmado também que a árvore não tem nenhum arquivo extra esquecido.

### Build de produção

`npm run build` executado novamente agora, com o ajuste desta verificação incluído (ver seção 2.8
abaixo) — **sucesso**, sem erros. Rota `/api/commercial/revenue-timeline` presente no artefato.
`tsc --noEmit`/`eslint`: nenhum erro novo nos arquivos desta entrega (só o mesmo erro pré-existente
já catalogado, não tocado).

## 2. Validação complementar

Todas as checagens abaixo foram feitas com consultas **somente leitura** direto no Supabase de
produção, independentes da lógica do endpoint (SQL cru), pra validar de fora pra dentro.

### 2.1 — Reconciliação diária

Período 01–17/12/2026: total do período R$49.402,65 / 281 pedidos. Soma das 17 somas diárias
calculadas separadamente: **R$49.402,65 / 281 pedidos — reconciliação exata**.

### 2.2 — Reconciliação semanal

Mesmo período, agrupado por semana (segunda-feira, `date_trunc('week',...)`, igual à função
`mondayOf()` do endpoint): 3 semanas somando R$16.824,72 + R$18.677,83 + R$13.900,10 =
**R$49.402,65 — bate exatamente** com o total diário acima. Pedidos: 99+117+65=281, também exato.

### 2.3 — Reconciliação mensal

Período 01/10–17/12/2026 (78 dias, atravessa 3 meses): out R$83.040,69, nov R$79.041,49, dez
R$49.402,65 — soma **R$211.484,83**, idêntica ao total direto do período inteiro (também
R$211.484,83, 1.216 pedidos em ambos os cálculos).

### 2.4 — Reconciliação por canal

Dia 16/12/2026 (o melhor dia do período, usado como caso de teste do detalhamento): Shopee
R$2.233,05 + Mercado Livre R$1.578,24 + Loja PDV R$720,15 = **R$4.531,44**, exatamente o total
daquele dia. Canais usados no teste são os 3 reais encontrados na base (`Shopee - Via APP Bling
14/04/2025 12:49:59`, `Mercado Livre`, `Loja PDV`) — nenhum nome fixo no código, carregados
dinamicamente do mesmo jeito que a tela já carrega hoje.

### 2.5 — Contagem de pedidos distintos

Confirmada em todas as checagens acima via `count(distinct sale_id)` — nenhuma duplicata
encontrada (um pedido com várias linhas de item conta uma vez só).

### 2.6 — Ausência de duplicidade/truncamento por paginação do Supabase

O teste do item 2.3 (período de 78 dias) retornou **2.163 linhas brutas** de `cmv_sales` — acima do
teto de 1.000 linhas por página do PostgREST. A reconciliação exata desse período (mensal vs. total
direto) só seria possível se a paginação (`fetchAllRows`, já usada por todo o resto do projeto)
tivesse lido as 2.163 linhas corretamente — confirma que **não há truncamento** nessa rota, pro
maior período testado.

### 2.7 — Permissões de acesso

`app/api/commercial/revenue-timeline/route.ts` chama `requirePermission("comercial")` — mesma
permissão e mesmo padrão já usado por `/api/commercial`. Nenhum acesso adicional, nenhuma rota nova
sem gate.

### 2.8 — Comparação com período anterior

Validado com números reais e **um ajuste aplicado nesta verificação** (ver 2.9): período
01–16/12/2026 (16 dias completos) = R$47.618,32 vs. período anterior equivalente 15–30/11/2026 (16
dias) = R$38.212,65 → **+24,6%**. Divisão por zero tratada (`previousRevenue>0?...:null`, mostra
"sem base de comparação" em vez de erro/infinito).

### 2.9 — Período incluindo o dia atual, sem distorcer a comparação

Encontrei e corrigi um problema real antes de reportar: a primeira versão comparava o período
inteiro (incluindo o faturamento parcial de hoje, ainda em andamento) contra um período anterior
inteiramente fechado — o que penaliza artificialmente o período atual (hoje nunca "ganha" de um dia
inteiro passado, só por ainda não ter acabado). **Corrigido**: quando o período selecionado inclui
hoje, a comparação passa a excluir o dia em andamento dos dois lados (compara só dias completos,
mesmo tamanho nos dois períodos). Se sobrar zero dia completo pra comparar (ex.: usuário seleciona
só "hoje"), a comparação não aparece (mostra "dia ainda em andamento, sem dia completo pra
comparar") em vez de um percentual enganoso.

Exemplo real: pedir 01–17/12/2026 (hoje incluído) — **antes** do ajuste, comparava
R$49.402,65 (seg completos+hoje parcial) contra um período anterior de 17 dias cheios (R$41.457,00
→ +19,2%); **depois** do ajuste, compara R$47.618,32 (16 dias completos) contra 15–30/11/2026 (16
dias, R$38.212,65) → **+24,6%**, sem o viés do dia incompleto.

### 2.10 — Dias sem vendas e datas futuras

Confirmado com caso real: filtrando só o canal "Mercado Livre" no período 01–17/12/2026, o dia
03/12/2026 não teve nenhuma venda nesse canal — o endpoint mostra esse dia com faturamento zero
real (`available:true`, `revenue:0`), distinto de um dia futuro (`available:false`, sem barra
preenchida, tratado como "dado indisponível"). Não há nenhum dia futuro na base (todo o período já
sincronizado tem venda todo santo dia em pelo menos um canal), mas a lógica de data (`d>hoje`) é só
comparação de string de data, independente de dado existir ou não — testada por inspeção de código,
não só por amostra.

## 3. Pedidos cancelados — registrado no backlog

Adicionado a `docs/PROPOSTA-SIMPLIFICACAO-IC-SUPRIMENTOS.md` (seção "Backlog futuro — Faturamento
(pedidos cancelados)"): o faturamento do Comercial (e por extensão esta nova rota, que reaproveita a
mesma regra de propósito) inclui pedidos cancelados hoje. Registrado pra avaliação futura —
quantificação do impacto, tratamento de cancelamento parcial/devolução/estorno — **nada
implementado nesta entrega**.

## Escopo exato da publicação (se autorizado)

| Arquivo | Natureza |
|---|---|
| `app/Intranet.tsx` | já commitado (2276475) — remoção de "Atendimentos e Leads" |
| `app/IntelligenceView.tsx` | já commitado (2276475) — oculta Concorrentes/Estoque e compras |
| `app/ComercialView.tsx` | não commitado — nova seção de evolução do faturamento |
| `app/globals.css` | não commitado — estilos da nova seção |
| `app/api/commercial/revenue-timeline/route.ts` | não commitado — novo endpoint |
| `docs/*.md` (6 arquivos) | documentação, sem efeito em runtime |

Nenhuma migração de banco em nenhuma das duas frentes.

## Procedimento de rollback

Idêntico ao já descrito na verificação anterior — sem migração de banco, rollback é
`npx wrangler rollback` (ou `wrangler deployments list` + `rollback <version-id>`) de volta pra
`3070e73d`/`9f0ac2a`, instantâneo, sem risco de dado. Como as duas entregas sairiam juntas, um
rollback desfaz as duas ao mesmo tempo — se quiser poder reverter uma sem a outra, o caminho seria
fazer dois commits/deploys separados em vez de um só.

## Resultado objetivo

| Item | Resultado |
|---|---|
| Branch | `feature/fg-gestao-suprimentos-sprint02` |
| Produção | ainda na versão anterior à simplificação de IC (deploy anterior nunca rodou) |
| Reconciliação diária/semanal/mensal/por canal | exata em todos os testes |
| Paginação Supabase (>1000 linhas) | sem truncamento, confirmado com 2.163 linhas reais |
| Permissão do novo endpoint | igual à rota principal do Comercial (`comercial`) |
| Comparação com período anterior | corrigida nesta verificação (excluía dia em andamento) |
| Dias sem venda vs. data futura | distinção confirmada com caso real |
| Pedidos cancelados | registrados no backlog, não corrigidos |
| `tsc` / `eslint` / build | sem erro novo, build com sucesso |
| FIN-01 / preços / banco / Pantera / IA / integrações | nenhum tocado |

**Publicação tecnicamente pronta**, incluindo as duas entregas represadas. Não executei nenhum
commit nem deploy — aguardando sua autorização final.
