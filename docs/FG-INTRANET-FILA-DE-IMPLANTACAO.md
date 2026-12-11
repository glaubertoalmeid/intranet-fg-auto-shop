# FG Auto Shop — Levantamento de entregas pendentes de implantação

- **Data:** 2026-12-10
- **Natureza:** levantamento e planejamento apenas. **Nenhum deploy, merge, migração ou
  alteração de código/banco/credenciais foi executado para produzir este relatório.**
- **Como a versão em produção foi identificada:** sem token de API da Cloudflare nem login na
  intranet disponíveis nesta sessão, inspecionei o bundle JavaScript servido publicamente em
  `https://intranet-fg-auto-shop.glaubertoalmeid.workers.dev` (leitura, sem autenticação) e
  cruzei marcadores de texto únicos de cada entrega (nomes de módulo, rótulos de UI, campos
  usados) com o histórico do Git. **Peço que Glauber confirme isso diretamente** (por exemplo,
  `wrangler deployments list` com o token de produção) — é a evidência mais forte disponível
  sem esse acesso, mas essa confirmação direta não foi possível aqui.
- **Conclusão da identificação:** produção está no commit **`2ac78cd`** (branch
  `deploy-prod/devolucoes-v1`). Esse commit **não é um ancestral de `main`** — `main`
  (`1419be5`, 16/10/2026) está parado numa linha de desenvolvimento diferente e mais antiga, e
  não deve ser usado como referência do que está realmente no ar.

---

## 0. Mapa das branches (como tudo se relaciona)

```
                         d57b1fd (squash: Atendimentos/Leads, Watidy, Inteligência
                         Comercial, Compras — já em produção)
                                │
                         6206f59 (Black Friday, fg-search, DRE, correções CMV —
                         já em produção) ── integracao/pantera-pricing-listings-2026-10-26
                                │                      (branch parada aqui, sem avanço)
                 ┌──────────────┴──────────────┐
                 │                             │
     dev-01/devolucoes-conectores      dev-02/rentabilidade-dre (493115a)
                 │                             │
     deploy-prod/devolucoes-v1 (2ac78cd)       │
     ◄── É O QUE ESTÁ EM PRODUÇÃO HOJE         │
                 │                             │
     fix/devolucoes-pos-homologacao            dev-03/gestao-rentabilidade (atual, 0786bd6)
     (670a8a2 — Rev02, PENDENTE)                (FIN-01 Rev01, PENDENTE)

main (1419be5) ────────────────────── linha separada e mais antiga, NÃO é produção,
                                       contém versão abandonada/superada do piloto Watidy
                                       (a versão que está em produção vem de d57b1fd, não daqui)
```

`main` local tem 10 commits que nunca foram enviados a `origin/main` (GitHub) — na prática,
nem o GitHub nem o Cloudflare refletem `main`. O deploy em produção acontece direto de uma
branch local via `scripts/deploy-cloudflare.sh`, sem passar pelo GitHub.

---

## 1. Inventário

### 1.1 Central de Devoluções (base) — **já em produção**

| Campo | Valor |
|---|---|
| Branch | `deploy-prod/devolucoes-v1` (commit em produção: `2ac78cd`) |
| Último commit | `2ac78cd` — "fix: corrige os 8 erros e 1 aviso de lint da Central de Devoluções" (10/12/2026 11:02) |
| Funcionalidades implementadas | Leitura paginada de devoluções/claims do Mercado Livre e Shopee; central unificada com KPIs, filtros, detalhe por caso, prazos (SLA vendedor), reconciliação financeira preliminar; design FG-DESIGN-SYSTEM-V1 aplicado (classes `returns-v2-*`). Confirmado **ao vivo** no bundle de produção (menu "CENTRAL DE DEVOLUÇÕES", classes `returns-v2-kpi`/`status-badge` presentes). |
| % de conclusão | **100% desta versão** (é a versão que está no ar). Tem uma versão *melhor* já pronta e não publicada — ver 1.2. |
| Testes | 120 testes (`tests/returns-*.test.mjs` e correlatos) passam nesta branch (executado agora: `node --test tests/*.test.mjs` → 120/120). |
| Em produção? | **SIM.** |
| Dependências | Nenhuma pendente — é a base de tudo que vem depois na linha de Devoluções. |
| Migração de banco | Nenhuma migração de schema — usa só leitura de API dos marketplaces + estrutura já existente. |
| Impedimentos | Nenhum (já implantada). |

### 1.2 Central de Devoluções — Correções pós-homologação (Rev02) — **pendente**

| Campo | Valor |
|---|---|
| Branch | `fix/devolucoes-pos-homologacao` |
| Último commit | `670a8a2` — "FG-CL-004: relatório de entrega das correções pós-homologação (Rev02)" (10/12/2026 15:11), sobre `1737310` |
| Funcionalidades implementadas | 3 correções confirmadas contra o relatório de homologação FG-PT-004: (1) regra de "vencido"/"vencendo" unificada entre painel e lista (antes, casos cancelados com prazo histórico vencido apareciam "Vencido" incorretamente); (2) separação do valor financeiro em 3 números distintos (nominal total, nominal só de casos ativos, confirmado/conciliado) em vez de um "valor envolvido" único que misturava casos encerrados; (3) tradução para português dos status já confirmados contra documentação oficial (ML/Shopee), sempre preservando o código original entre parênteses. |
| % de conclusão | **100% do que foi pedido nesta correção** — 2 itens avaliados e conscientemente não alterados (ficaram como impedimento documentado: nome/SKU/itens devolvidos exigiria estender o contrato de dados, fora do escopo de uma correção pontual). |
| Testes | **120/120 passam** (executado agora, nesta branch) — 43 novos/alterados em `tests/returns-client.test.mjs` sobre a base de 1.1. Lint sem nenhum problema nos arquivos tocados (`app/ReturnsCenterView.tsx`, `lib/returns-client.ts` — 0 erros/avisos, checado agora). Build completo com sucesso (checado agora). |
| Em produção? | **NÃO.** Confirmado ao vivo: o badge de status em produção mostra o código bruto do marketplace (`provider_status`), não a tradução — a Rev02 não foi publicada. |
| Dependências | Depende só de 1.1 (já em produção) — não depende de nenhuma outra entrega desta lista. |
| Migração de banco | **Nenhuma.** Só código de UI/lógica de apresentação — confirmado (`git diff` entre as duas branches não toca `supabase/migrations/` nem `db/`). |
| Impedimentos | Nenhum técnico. Só falta autorização de deploy — está pronta para implantação imediata (Classificação B, ver Seção 2). |

### 1.3 Gestão de Rentabilidade (FG-CL-005 + FIN-01, Rev01) — **pendente**

| Campo | Valor |
|---|---|
| Branch | `dev-03/gestao-rentabilidade` (inclui `dev-02/rentabilidade-dre` como base) |
| Último commit | `0786bd6` — "FIN-01 Gestão de Rentabilidade Rev01: verificação pré-implantação" (10/12/2026 22:11) |
| Funcionalidades implementadas | Em 10 commits, do mais antigo ao mais novo: **Entrega 1** (moderniza "Rentabilidade e CMV" → "Central de Rentabilidade e Repasse"); **Entrega 1.1** (complementação visual/técnica); **Entrega 2** (fila operacional de ocorrências, contrato OpenClaw/Pantera, simulação de preço); **Entrega 2.1** (segurança/integridade da fila CMV — RPCs atômicas, bloqueio de condição de corrida); **Entrega 2.1-validação** (bloqueio de fallback inseguro, identidade OpenClaw por credencial, correção de mapeamento Bling); **FIN-01 diagnóstico** (documenta 3 mecanismos de preço distintos); **FIN-01 Rev01** (renomeia pra "Gestão de Rentabilidade"; implementa a política comercial aprovada — margem de contribuição 15% ML/Shopee, markup 50% Loja física/Nuvemshop; 6 métricas novas de preço/margem na tela; ocorrência "aumento de custo"); **verificação pré-implantação** (ver `docs/FIN-01-Gestao-de-Rentabilidade-Rev01-Verificacao-PreImplantacao.md`). |
| % de conclusão | **100% do que foi especificado em cada OS**, com 3 pendências explicitamente registradas (não omitidas): falta a migração de banco (abaixo), ausência de peso/dimensão em 100% do catálogo sincronizado bloqueia testar o Motor A (ML) com dado real, e o contrato OpenClaw não foi estendido pra expor a divergência preço-recomendado-vs-praticado em lote (decisão arquitetural pelo teto de 50 sub-requisições do Worker, documentada). |
| Testes | **161/161 passam** isoladamente nesta branch. Num merge de teste local contra produção (descartado, nunca commitado — ver Seção 3), o conjunto combinado chega a **230/230**. Lint: mesma contagem de problemas da baseline antes desta entrega (nenhum novo introduzido). Build: sucesso. |
| Em produção? | **NÃO.** Confirmado ao vivo: produção ainda mostra "Rentabilidade e CMV" (nome anterior até à Entrega 1), ou seja, **nenhuma** das 6 sub-entregas de FG-CL-005/FIN-01 chegou a produção ainda. |
| Dependências | Nenhuma de outra entrega desta lista — mas tecnicamente diverge da linha de produção desde um ancestral comum de 07/12/2026 (ver Seção 3), então seu merge final precisa reconciliar 4 pontos em `app/Intranet.tsx` com o que está em produção (já testado, solução pronta — ver Seção 3.1). |
| Migração de banco | **Duas migrações preparadas, nenhuma aplicada**: (1) `20261209160000_cmv_occurrences_concurrency_and_security.sql` (Entrega 2.1 — RPCs atômicas pra fila de ocorrências; o código já tem fallback seguro se a função não existir, então pode ser aplicada antes ou depois do deploy do código); (2) `20261210120000_cmv_margin_config_pricing_method.sql` (FIN-01 Rev01 — colunas `pricing_method`/`markup_ideal`; confirmado compatível com a versão hoje em produção, que simplesmente ignora as colunas novas). |
| Impedimentos | Autorização de migração + autorização de deploy. Tecnicamente pronta (ver Classificação C). |

### 1.4 Fila operacional de ocorrências / Pantera-OpenClaw — **pendente** (parte de 1.3, destacada por ter contrato próprio)

| Campo | Valor |
|---|---|
| Branch | mesma de 1.3 (`dev-03/gestao-rentabilidade`) |
| Funcionalidades implementadas | `lib/openclaw.ts` (identificação por credencial dedicada), `app/api/marketplaces/bling/cmv/occurrences/route.ts` + `app/api/integrations/openclaw/occurrences/route.ts` (fila com 9 classificações hoje, incluindo a nova "aumento_custo"), RPCs de concorrência segura, contrato documentado em `docs/CONTRATO-OPENCLAW.md`. Pantera só analisa/recomenda/alerta — nenhuma automação decide ou aplica reajuste de preço. |
| Em produção? | **NÃO** — nem o código (`lib/openclaw.ts` ausente em produção) nem as credenciais dedicadas (`OPENCLAW_API_KEY_PANTERA`/`OPENCLAW_API_KEY_SENHOR_BARRIGA`, ainda não provisionadas em nenhum ambiente). **Interessante**: a tabela `cmv_occurrences` **já existe** no Supabase de produção (migração `20261209155452_create_cmv_occurrences` já aplicada), mas está inerte — sem o código, nenhuma rota lê ou escreve nela hoje. |
| Migração de banco | A tabela base já existe; falta só a migração de concorrência (2.1) listada em 1.3. |
| Impedimentos | Mesmos de 1.3 — está dentro dela, não é uma entrega separável no deploy. |

### 1.5 DRE (Demonstrativo de Resultado) — base — **já em produção**

| Campo | Valor |
|---|---|
| Branch | parte da linha principal (ancestral comum `6206f59`, "Adiciona automação de categorias/conteúdo da Black Friday, busca interna (fg-search), DRE e correções de preço/CMV") |
| Funcionalidades implementadas | Aba "DRE" dentro do módulo de Rentabilidade — junta Receita/CMV/Comissão+Frete (de `cmv_sales`) com Despesas por categoria nativa do Bling (`bling_expenses`, sincronizado via `dre-sync`). Rotas `app/api/marketplaces/bling/dre/route.ts` e `dre-sync/route.ts` **confirmadas presentes em produção** (`2ac78cd`). |
| Em produção? | **SIM.** |
| Observação importante (não é bug, é dado histórico) | Já registrado em memória anterior: o período jan–nov/2026 tem erro de lançamento do usuário no Bling e não é confiável para reconstrução retroativa — a orientação já dada foi seguir o DRE só a partir de agora, não tentar corrigir o passado. |
| Migração de banco | Nenhuma pendente para a versão que está no ar. |

### 1.6 DRE — ajuste "other_fees" (FIN-01A) — **WIP abandonado, não é uma entrega**

| Campo | Valor |
|---|---|
| Onde está | **Não está em nenhuma branch.** É um `git stash` (`stash@{0}`, "On integracao/pantera-pricing-listings-2026-10-26: FIN-01A WIP (other_fees na DRE, sem deploy)", 08/12/2026), feito sobre o commit `6206f59`. |
| O que contém | Mudança incompleta em `app/api/marketplaces/bling/dre/route.ts` e `app/api/marketplaces/shopee/cmv-fees/route.ts`, introduzindo um conceito `other_fees_status` ("confirmado"/"provisório") e um módulo novo `lib/dre-other-fees.ts` que **não existe no repositório** (só existiria se o stash fosse recuperado). O próprio stash é uma captura de um **merge de 3 pais com conflito não resolvido** (`diff --cc`, marcadores de 3 vias) — ou seja, estava em estado inconsistente até no momento em que foi guardado. |
| % de conclusão | Não avaliável com segurança — incompleto, nunca testado, nunca compilado como está. |
| Migração de banco | O próprio código menciona que precisaria de `alter table cmv_sales add column other_fees_status text` antes de funcionar em produção — essa migração **não existe** como arquivo no repositório, só é citada em comentário dentro do stash. |
| Risco | **Alto risco de ser perdido** — um stash não aparece em `git branch`/`git log` normal, só em `git stash list`, e pode ser removido (`git stash drop`) ou perdido em qualquer limpeza de repositório sem aviso. |
| Recomendação | **Decisão de Glauber, fora do escopo deste levantamento**: recuperar (`git stash show -p` para revisar, resolver o conflito de 3 vias, terminar e commitar numa branch própria) ou descartar deliberadamente. Não contabilizado como entrega "pronta" ou "em andamento" nas classificações da Seção 2 — está fora da escala A-E porque não é um trabalho committed. |

### 1.7 Piloto Watidy (WhatsApp) — **já em produção**

| Campo | Valor |
|---|---|
| Branch | ancestral comum, via `clean/leads-watidy-campanha-2026-10-25` (`d57b1fd`, "squash limpo") |
| Funcionalidades implementadas | Follow-up automático por WhatsApp (fila persistente, cadência de 5 tentativas, horário comercial de Fortaleza incluindo almoço/fim de semana, normalização de telefone brasileiro). Já identificado e resolvido em sessão anterior um bug de conexão (GET vs POST na API do wascript). |
| Em produção? | **SIM** — `app/api/watidy/`, `lib/watidy/` confirmados idênticos entre `d57b1fd`, `dev-02`/`dev-03` e produção (`2ac78cd`). |
| Observação | `main` (a branch, não produção) tem uma **versão anterior e abandonada** do mesmo recurso, em 6 commits próprios que nunca chegaram a lugar nenhum — foi refeita do zero na branch `clean/leads-watidy-campanha-2026-10-25` e é essa versão refeita que está em produção. A branch `integration/leads-watidy-campanha-2026-10-25` (`3b84ef3`) é o precursor não-limpo do mesmo squash — também superado, sem conteúdo exclusivo relevante. |

### 1.8 NuvemShop (OAuth + sincronização de catálogo), Black Friday automation, fg-search (Ctrl+K), Inteligência Comercial (base), painel Comercial, Compras/Radar de reposição — **já em produção**

| Campo | Valor |
|---|---|
| Onde | Toda essa funcionalidade está no trecho de histórico entre `d57b1fd` e `6206f59`, ambos confirmados ancestrais de produção (`2ac78cd`). |
| Confirmado presente em produção | `app/api/marketplaces/nuvemshop/settings/route.ts`, `app/IntelligenceView.tsx` (versão base, sem as 6 métricas novas de 1.3), `lib/fg-search-index.ts` — todos checados diretamente no commit de produção. Migrações correspondentes (`catalogo_nuvemshop_sync`, `agendar_sync_nuvemshop_30min`, `catalogo_view_busca`, `create_bling_expenses`) já aplicadas no Supabase (confirmado na lista real de migrações aplicadas do projeto). |
| Observação | A automação de Black Friday é sazonal — está no código e já rodou (campanha de novembro/2026), não exige nenhuma ação agora. |

### 1.9 `dev-01/devolucoes-conectores` — **não é uma entrega separada**

Essa branch (`c1da426`) é um trilho de documentação (pareceres, relatórios de entrega) da própria
Central de Devoluções — todos os seus commits exclusivos (não presentes em `deploy-prod/devolucoes-v1`)
têm prefixo `docs:` e nenhuma mudança de código além do que já está em 1.1. Não entra na
Seção 2 como item próprio.

---

## 2. Classificação

| Entrega | Classificação | Por quê |
|---|---|---|
| 1.1 Central de Devoluções (base) | **A** — já implantada | Confirmado ao vivo em produção. |
| 1.5 DRE (base) | **A** — já implantada | Confirmado ao vivo em produção. |
| 1.7 Piloto Watidy | **A** — já implantada | Arquivos idênticos entre a branch de origem e produção. |
| 1.8 NuvemShop/Black Friday/fg-search/Inteligência Comercial base/Comercial/Compras | **A** — já implantada | Ancestral comum confirmado de produção. |
| 1.2 Central de Devoluções Rev02 | **B** — pronta para implantação imediata | 120/120 testes, lint limpo, build ok, **sem migração**, sem conflito de arquivo com qualquer outra entrega pendente. Só falta autorização. |
| 1.3 Gestão de Rentabilidade (FG-CL-005+FIN-01 Rev01) | **C** — pronta, mas dependente de migração/configuração | 161/161 (230/230 reconciliada) testes, build ok, mas depende de 2 migrações não aplicadas e de uma reconciliação de merge (já testada e documentada, não é um impedimento real, só um passo a executar). |
| 1.4 Fila Pantera/OpenClaw | **C** — mesma situação de 1.3 (está dentro dela) | Idem — depende da migração de concorrência (2.1) antes de usar as RPCs; funciona com fallback mesmo sem a migração, mas o ideal é aplicar junto. |
| 1.6 DRE "other_fees" (FIN-01A) | **E** — desenvolvimento incompleto (nem commitado) | Stash com conflito de merge não resolvido, módulo referenciado que não existe, migração nunca escrita como arquivo. |

Nenhuma entrega desta lista caiu em **D** (necessita correções pontuais) — tanto 1.2 quanto 1.3
passam build/lint/testes sem nenhuma pendência técnica de correção; o que falta é só
autorização, migração e a reconciliação de merge (naturezas diferentes de "D").

---

## 3. Compatibilidade

### 3.1 Divergências entre as branches e conflitos de código

`main` e a linha real de produção **divergem desde antes até de `main` existir com o conteúdo
atual** — `main` não deve ser usada como alvo de merge para nada desta lista.

A linha de produção (`deploy-prod/devolucoes-v1` → `fix/devolucoes-pos-homologacao`) e a linha
de Rentabilidade (`dev-02` → `dev-03`) **divergem de um ancestral comum único**, `6206f59`
(07/12/2026) — nunca foram mescladas uma na outra.

**Testei isso de fato**, não só por inferência do histórico: fiz um merge de teste local de
`dev-03/gestao-rentabilidade` contra o commit de produção (`2ac78cd`), numa branch descartável
nunca enviada ao GitHub e apagada ao final (sem deixar rastro em `dev-03` nem em nenhuma branch
real). Resultado:

- **39 arquivos mudam no total.**
- **Só 2 arquivos** são tocados pelas duas linhas desde o ancestral comum: `app/Intranet.tsx` e
  `app/globals.css`.
- `app/globals.css` mescla **sem conflito** (as duas linhas só acrescentam classes no final).
- `app/Intranet.tsx` tem **4 conflitos**, todos do mesmo tipo (produção trocou o sistema de
  ícones do menu e adicionou a entrada "Central de Devoluções"; Rentabilidade mudou o texto do
  rótulo do módulo nas mesmas linhas) — **nenhum é uma contradição de lógica**. Resolvidos na
  mesma sessão desta verificação: o resultado **compila, lint sem regressão (mesma contagem da
  baseline) e 230/230 testes passam** (161 de Rentabilidade + 69 de produção, incluindo os
  testes de Devoluções).

A Central de Devoluções Rev02 (1.2) **não introduz nenhum arquivo em comum** com a linha de
Rentabilidade (seus únicos arquivos — `app/ReturnsCenterView.tsx`, `lib/returns-client.ts`,
`tests/returns-client.test.mjs`, `docs/FG-CL-004-CORRECOES-POS-HOMOLOGACAO.md` — não aparecem
na lista de arquivos tocados por Rentabilidade). Logo, mesclar Rentabilidade em cima de
`fix/devolucoes-pos-homologacao` (que já inclui a Rev02) produziria **exatamente os mesmos 4
conflitos** de `Intranet.tsx`, já resolvidos e documentados — nada novo.

### 3.2 Commits que precisam ser incorporados

Pra levar produção ao estado mais atual de cada entrega pendente:
- De `fix/devolucoes-pos-homologacao`: os 2 commits (`1737310`, `670a8a2`) que produção ainda
  não tem.
- De `dev-03/gestao-rentabilidade`: os 10 commits listados na Seção 1.3, incluindo os 6 de
  `dev-02` (FG-CL-005) que também nunca chegaram a produção.

### 3.3 Risco de perder funcionalidades já implantadas

**Risco real, mas administrável, não automático.** Se alguém fizer deploy direto de `dev-03`
substituindo o Worker atual (sem passar por um merge), a Central de Devoluções **desapareceria**
por completo — a árvore de arquivos de `dev-03` nunca teve `app/ReturnsCenterView.tsx`. A
correção não é "não fazer nada", é **sempre mesclar** (nunca substituir) e seguir a ordem da
Seção 4 — o que já foi verificado como seguro e sem conflitos de lógica.

### 3.4 Compatibilidade das migrações

3 migrações preparadas, nenhuma aplicada, **sem sobreposição entre si** (tabelas diferentes):

| Migração | Tabela | Sobrescreve dado existente? | Pode ser aplicada independente das outras? |
|---|---|---|---|
| `20261209160000_cmv_occurrences_concurrency_and_security.sql` | `cmv_occurrences` | Não — só adiciona coluna + funções RPC novas; código tem fallback se a função não existir. | Sim. |
| `20261210120000_cmv_margin_config_pricing_method.sql` | `cmv_margin_config` | Não — upsert nunca sobrescreve `tax_rate`/`margin_min`/`margin_ideal` existentes; confirmado compatível com a versão em produção hoje (que ignora as colunas novas). | Sim. |
| (FIN-01A, DRE other_fees) | `cmv_sales` (coluna ainda nem escrita como SQL) | Não aplicável — nem existe como migração de fato, só como comentário dentro de um stash abandonado. | Não se aplica — não está pronta pra ser considerada. |

### 3.5 Preservação das integrações e credenciais

Lido o diff completo de `worker/index.ts` entre produção e o merge de teste: toda mudança é
**aditiva** (2 novas variáveis de ambiente opcionais para credenciais dedicadas do Pantera/
Senhor Barriga, ainda não provisionadas; `try/catch` mais defensivo em volta dos crons
existentes). Nenhuma credencial, binding D1/R2/Supabase ou rota de OAuth (Bling, Mercado Livre,
Shopee, NuvemShop) existente é removida, renomeada ou tem comportamento alterado.

### 3.6 Preservação da plataforma de atendimento por IA (Watidy)

`app/api/watidy/`, `lib/watidy/` não aparecem em nenhum diff de nenhuma das entregas pendentes
(Devoluções Rev02, Gestão de Rentabilidade) contra produção — **zero risco**, nenhuma dessas
entregas toca qualquer arquivo do Watidy.

---

## 4. Plano de implantação

### 4.1 Fila recomendada

| Ordem | Entrega | Por quê nessa posição |
|---|---|---|
| 1 | **Central de Devoluções Rev02** (1.2) | Sem migração, sem conflito com nada, testes/lint/build limpos — é a entrega "mais barata" e mais isolada. Pode ir sozinha numa release. |
| 2 | **Migração `cmv_occurrences` concorrência** (parte de 1.3/1.4) | Independente de código — pode ser aplicada a qualquer momento antes do passo 4, inclusive em paralelo ao passo 1 (tabelas completamente diferentes). |
| 3 | **Migração `cmv_margin_config` pricing_method** (parte de 1.3) | Mesma lógica do passo 2 — independente, pode ir em paralelo. |
| 4 | **Merge de `dev-03/gestao-rentabilidade` em cima da base de produção já com a Rev02** | Usa a resolução de conflito já testada (Seção 3.1) — só esses 4 pontos em `Intranet.tsx`. |
| 5 | **Deploy único** cobrindo Devoluções Rev02 + Gestão de Rentabilidade completa | Como não há conflito de arquivo entre as duas (3.1), **consolidar numa única release é seguro e recomendado** — evita duas janelas de deploy separadas pra duas entregas sem risco de interferência mútua. |

### 4.2 Dependências

- Rev02 (1.2) não depende de nada além da base já em produção.
- Gestão de Rentabilidade (1.3/1.4) não depende de Rev02 nem o contrário — são paralelas,
  consolidáveis no mesmo deploy só por conveniência, não por necessidade técnica.
- `cmv_occurrences` (fila Pantera) depende apenas da sua própria migração (passo 2) — o código
  já funciona sem ela via fallback, então mesmo que a migração atrase, o deploy do código não
  quebra nada.

### 4.3 Complexidade e risco operacional

| Entrega | Complexidade | Risco operacional |
|---|---|---|
| Devoluções Rev02 | Baixa — 4 arquivos, sem migração. | Baixo — já testado isoladamente (120/120). |
| Migrações (2 arquivos) | Baixa — DDL aditivo, sem `UPDATE`/`DELETE` destrutivo. | Baixo — reversível (Seção 4.5), idempotente (`IF NOT EXISTS`/`ON CONFLICT`). |
| Merge Rentabilidade → produção | Média — exige resolver 4 conflitos manualmente (não automatizável pelo Git, mas já documentados passo a passo). | Baixo-médio — já simulado e verificado (build+lint+230 testes), mas é um passo humano que precisa ser feito com atenção na hora real do merge. |
| Consolidação no mesmo deploy | Baixa adicional sobre os itens acima — não soma complexidade nova, só agrupa o que já foi verificado independente. | Baixo. |

### 4.4 Tempo estimado

Estimativa de esforço técnico (não inclui tempo de revisão/aprovação de Glauber):
- Aplicar as 2 migrações: poucos minutos cada, podem ser feitas em paralelo.
- Resolver o merge de `Intranet.tsx` com a solução já documentada: menos de 30 minutos (é
  reaplicar uma resolução já pronta, não investigar do zero).
- Deploy via `scripts/deploy-cloudflare.sh`: já é um script existente, execução de poucos
  minutos.
- Validação manual pós-deploy (Devoluções + os 4 canais de margem + um teste rápido da fila de
  ocorrências): 30-60 minutos.

### 4.5 Procedimento de rollback

- **Código**: reverter o merge/commit de deploy — nenhuma tela de produção hoje depende de
  nenhum arquivo novo introduzido por Rev02 ou por Rentabilidade, então reverter é seguro e
  limpo.
- **Migração `cmv_margin_config`**: `ALTER TABLE ... DROP COLUMN pricing_method, DROP COLUMN
  markup_ideal` (+ `DELETE` das 2 linhas novas de Shopee/NuvemShop, se quiser voltar ao estado
  exato anterior) — já detalhado em
  `docs/FIN-01-Gestao-de-Rentabilidade-Rev01-Verificacao-PreImplantacao.md`, Seção 1.5.
- **Migração `cmv_occurrences` concorrência**: `ALTER TABLE ... DROP COLUMN evidence_history` +
  `DROP FUNCTION` das RPCs criadas — reversível porque o código tem fallback pro caminho antigo
  (confirma no próprio comentário da migração, Seção 1.3 deste relatório).
- **Backup geral**: confirmar no painel do Supabase (Database → Backups) que há PITR/snapshot
  recente antes de qualquer migração — esta sessão não tem acesso de leitura a essa
  configuração para confirmar por conta própria.

---

## 5. Nota final sobre o que NÃO foi feito nesta sessão

Conforme pedido: nenhuma ação de deploy, merge, migração, alteração de código ou de banco foi
executada para produzir este relatório. As únicas operações realizadas foram leitura (consultas
Git read-only, leitura do bundle público da intranet, consulta de leitura ao Supabase) e **um
merge de teste local, nunca commitado, nunca enviado ao GitHub, apagado ao final da verificação**
— citado aqui porque já havia sido executado e documentado na verificação pré-implantação
anterior (`docs/FIN-01-Gestao-de-Rentabilidade-Rev01-Verificacao-PreImplantacao.md`) e seus
resultados foram reaproveitados neste levantamento em vez de repetir a operação.
