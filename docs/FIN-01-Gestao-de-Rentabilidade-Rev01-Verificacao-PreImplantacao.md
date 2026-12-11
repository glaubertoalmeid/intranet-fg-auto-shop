# FIN-01 — Gestão de Rentabilidade (Rev01)

**Verificação pré-implantação**

- **Data:** 2026-12-10
- **Branch:** `dev-03/gestao-rentabilidade`
- **Commits novos nesta verificação:** `94e4ae5` (correção de rotulagem — ver item 1.7)
- **Commits da entrega original:** `a03ff3e` (implementação), `02f7fb6` (relatório Rev01)
- **Referência:** [FIN-01-Gestao-de-Rentabilidade-Rev01.md](FIN-01-Gestao-de-Rentabilidade-Rev01.md)
- **Status:** verificações concluídas. **Migração e deploy continuam NÃO executados**, aguardando autorização expressa de Glauber.

> Esta verificação usou um merge de teste local, nunca commitado nem enviado ao GitHub — criei
> uma branch descartável a partir do commit hoje identificado como o realmente implantado em
> produção, mesclei `dev-03` nela só para inspecionar o resultado, resolvi os conflitos
> encontrados, roda build/lint/testes sobre o resultado, e depois descartei a branch (`git merge
> --abort` + `git branch -D`). Nada disso alterou `dev-03`, exceto o commit `94e4ae5`, que é uma
> correção de rotulagem pedida explicitamente no item 1.7 abaixo.

---

## 1. Migração do banco de dados

### 1.1 Conteúdo integral

Arquivo: [supabase/migrations/20261210120000_cmv_margin_config_pricing_method.sql](../supabase/migrations/20261210120000_cmv_margin_config_pricing_method.sql)

```sql
-- FIN-01 Gestão de Rentabilidade (Rev01) — política comercial de precificação por canal.
--
-- Adiciona o MÉTODO de formação de preço por canal (margem de contribuição vs. markup
-- sobre custo) e o markup ideal correspondente, sem alterar nem apagar tax_rate/margin_min/
-- margin_ideal já configurados — esses campos continuam existindo exatamente como estão,
-- preservados como "parâmetro anterior" (a OS determina explicitamente: "não interpretar
-- markup de 50% como margem de contribuição de 50%" — por isso markup_ideal é uma coluna
-- nova e separada, nunca reaproveita margin_ideal).
--
-- NÃO APLICAR em produção sem autorização expressa de Glauber — este projeto tem um único
-- Supabase, sem ambiente de homologação separado (ver CLAUDE.md, "Produção é sempre
-- produção"). Arquivo versionado no repositório, aguardando essa autorização.

alter table public.cmv_margin_config
  add column if not exists pricing_method text not null default 'contribution_margin'
    check (pricing_method in ('contribution_margin','markup_cost')),
  add column if not exists markup_ideal numeric null;

comment on column public.cmv_margin_config.pricing_method is
  'Método de formação de preço do canal: contribution_margin (ML/Shopee, preço = (custo+despesas fixas) / (1 - despesas% - margem ideal%)) ou markup_cost (Loja física/Nuvemshop, preço = custo × (1 + markup_ideal%)).';
comment on column public.cmv_margin_config.markup_ideal is
  'Markup ideal (%) sobre o custo final — só é o condutor do preço quando pricing_method = markup_cost. Nunca confundir com margin_ideal (margem de contribuição sobre o preço de venda).';

-- Política comercial aprovada pelo proprietário (OS FIN-01 Gestão de Rentabilidade Rev01,
-- 2026-12-10): Mercado Livre e Shopee por margem de contribuição ideal 15%; Loja física
-- (Loja PDV) e NuvemShop por markup 50% sobre o custo. margin_min/margin_ideal de canais já
-- existentes (Mercado Livre, Loja PDV) NUNCA são sobrescritos por este upsert — só
-- pricing_method/markup_ideal/updated_by/updated_at mudam num conflito; o "limite mínimo"
-- (margin_min) segue sem aprovação definitiva, preservado tal como já estava configurado.
-- NuvemShop nunca teve margin_min/margin_ideal próprios — 0 aqui segue a mesma convenção já
-- usada em todo o app (num(valor)||0, nunca NULL, pois as colunas são NOT NULL) para "não
-- configurado", não "piso/ideal de 0%"; a tela de Regras e automações mostra esse canal como
-- recém-criado por este script, não como uma margem de contribuição aprovada.
insert into public.cmv_margin_config (channel,tax_rate,margin_min,margin_ideal,pricing_method,markup_ideal,active,updated_by,updated_at)
values
  ('Mercado Livre',6,10,15,'contribution_margin',null,true,'FIN-01 Gestão de Rentabilidade Rev01',now()),
  ('Shopee - Via APP Bling 14/04/2025 12:49:59',6,10,15,'contribution_margin',null,true,'FIN-01 Gestão de Rentabilidade Rev01',now()),
  ('Loja PDV',6,20,30,'markup_cost',50,true,'FIN-01 Gestão de Rentabilidade Rev01',now()),
  ('NuvemShop',6,0,0,'markup_cost',50,true,'FIN-01 Gestão de Rentabilidade Rev01',now())
on conflict (channel) do update set
  pricing_method=excluded.pricing_method,
  markup_ideal=excluded.markup_ideal,
  updated_by=excluded.updated_by,
  updated_at=excluded.updated_at;
```

### 1.2 Tabelas, colunas e registros afetados

| Afetado | Como |
|---|---|
| Tabela `public.cmv_margin_config` (Supabase/Postgres) | Única tabela tocada. Nenhuma tabela D1, nenhum arquivo de configuração do Motor A (`pricing_settings`, D1). |
| Colunas novas | `pricing_method` (texto, `NOT NULL DEFAULT 'contribution_margin'`, `CHECK` restrito a 2 valores) e `markup_ideal` (numérico, `NULL`). Nenhuma coluna existente é alterada, renomeada ou removida. |
| Registros afetados | 4 linhas, por `channel`: **`Mercado Livre`** e **`Loja PDV`** já existem hoje (confirmado via consulta real ao Supabase) — recebem só os 2 campos novos. **`Shopee - Via APP Bling 14/04/2025 12:49:59`** e **`NuvemShop`** não têm linha própria hoje (caem no fallback "geral") — são `INSERT`s novos, não sobrescrevem nenhum dado pré-existente porque não há dado pré-existente para esses canais. |
| Configurações não afetadas | `tax_rate`, `margin_min`, `margin_ideal` de **nenhum** canal — confirmado lendo a cláusula `ON CONFLICT ... DO UPDATE SET`, que lista só `pricing_method, markup_ideal, updated_by, updated_at`. |

### 1.3 Confirmação — não exclui nem sobrescreve dado comercial existente indevidamente

Verificado lendo a cláusula de conflito linha a linha: `DO UPDATE SET pricing_method=excluded.pricing_method, markup_ideal=excluded.markup_ideal, updated_by=excluded.updated_by, updated_at=excluded.updated_at` — **`tax_rate`, `margin_min`, `margin_ideal` não aparecem nessa lista**, logo o Postgres nunca os toca num conflito. Não há nenhum `DELETE`, `TRUNCATE` ou `UPDATE` fora dessa cláusula no arquivo. As duas linhas novas (Shopee, NuvemShop) não substituem nada — não existe linha anterior para esses canais hoje.

### 1.4 Confirmação — idempotência (pode ser executada novamente sem duplicar ou inconsistir)

- `ADD COLUMN IF NOT EXISTS` — reexecutar não gera erro nem duplica coluna.
- `INSERT ... ON CONFLICT (channel) DO UPDATE` depende de uma constraint `UNIQUE` em `channel` para funcionar sem duplicar linha. **Confirmado agora no banco real**: `cmv_margin_config_channel_key UNIQUE (channel)` (consulta a `pg_constraint`, 2026-12-10) — é uma unique constraint **completa**, não parcial (o tipo de índice parcial já causou o bug documentado em `feedback_supabase_partial_unique_index_on_conflict.md`; não é o caso aqui). Reexecutar a migração N vezes deixa exatamente 1 linha por canal, sempre — só `updated_at` muda de novo a cada execução (comportamento esperado de um upsert, inofensivo).

### 1.5 Backup e rollback do banco

**Backup**: não tenho acesso de leitura ao plano/política de PITR (point-in-time recovery) ou de snapshot automático do projeto Supabase `fg-auto-shop` a partir das ferramentas desta sessão — isso só é visível no painel do Supabase (**Database → Backups**). **Peço que Glauber confirme ali, antes da autorização**, que existe um backup/PITR recente e que o plano do projeto o inclui. Esta migração **não precisa de restauração de backup caso dê errado** (ver rollback abaixo, é uma reversão direta), mas o backup é a rede de segurança padrão para qualquer mudança em produção, independente desta migração específica.

**Rollback desta migração especificamente** (testado apenas por leitura/raciocínio sobre o SQL, não executado):

```sql
-- Reverte 20261210120000_cmv_margin_config_pricing_method.sql por completo —
-- volta ao estado anterior exato, incluindo remover as 2 linhas que não existiam antes.
delete from public.cmv_margin_config
 where channel in ('Shopee - Via APP Bling 14/04/2025 12:49:59','NuvemShop')
   and updated_by='FIN-01 Gestão de Rentabilidade Rev01';

alter table public.cmv_margin_config
  drop column if exists pricing_method,
  drop column if exists markup_ideal;
```

Se Glauber preferir manter as linhas de Shopee/NuvemShop cadastradas (só sem os campos novos),
basta omitir o `DELETE` e rodar só o `ALTER TABLE ... DROP COLUMN`.

### 1.6 Compatibilidade da versão em produção com o banco pós-migração

Lida a rota realmente em produção hoje (`app/api/marketplaces/bling/cmv-margin-config/route.ts`
no commit produtivo — ver Seção 2):

- `GET` faz `select("*")` — depois da migração, simplesmente devolve os 2 campos novos junto
  no JSON; a tela antiga (que não conhece esses campos) os ignora, sem erro.
- `PUT` monta o objeto do upsert explicitamente com `{channel, tax_rate, margin_min,
  margin_ideal, active, updated_by, updated_at}` — **não inclui `pricing_method` nem
  `markup_ideal`**. Como o Postgres/PostgREST só altera, num upsert, as colunas presentes no
  payload, salvar pela tela antiga **nunca zera ou apaga** os valores desses 2 campos novos —
  eles continuam intactos, só não são atualizados por essa tela.
- `DELETE` filtra só por `channel`, não afetado.

**Confirmado: a versão hoje em produção continua funcionando normalmente depois da migração,
sem exigir deploy simultâneo de código.** A migração pode, inclusive, ser aplicada
independentemente do deploy do código novo (embora a ordem recomendada na Seção 5 ainda seja
migração → deploy, pela sequência mais simples de acompanhar).

### 1.7 Confirmação — zero de NuvemShop não é lido como margem aprovada

Dois reforços, um no banco e um na tela:

1. **Comentário no próprio SQL** (linhas 30-33 do arquivo, Seção 1.1 acima) documentando que o
   0 é convenção de "não configurado", nunca uma meta de 0% aprovada.
2. **Correção de UI aplicada nesta verificação** ([app/CmvReportView.tsx:617](../app/CmvReportView.tsx),
   commit `94e4ae5`): antes, a lista de "Regras e automações" mostrava `Mínima 0%` pra qualquer
   canal com `margin_min=0`, sem distinguir "zero real" de "zero-porque-nunca-configurado". Agora,
   quando um canal usa `markup_cost` **e** `margin_min===0` **e** `margin_ideal===0` (a
   assinatura exata do placeholder da NuvemShop), o rótulo passa a dizer **"Mínima/ideal
   (contribuição): não configurado anteriormente"** em vez de um número. Loja PDV (mínima 20%,
   ideal 30%, valores reais herdados) não entra nessa condição e continua mostrando os números
   normalmente.

### 1.8 Preservação dos parâmetros mínimos anteriores como não aprovados

Já descrito no relatório Rev01 (Seção 2.2) e reforçado aqui: `margin_min`/`margin_ideal` de
Mercado Livre e Loja PDV nunca são sobrescritos pelo upsert (Seção 1.3) e a tela os rotula
explicitamente como **"(parâmetro anterior)"** no formulário de edição
([app/CmvReportView.tsx:611-612](../app/CmvReportView.tsx)) — nunca apresentados como a nova
política aprovada (que é `pricing_method`/`margin_ideal`-para-contribuição-15%/`markup_ideal`-
para-markup-50%, explicitamente rotulados como tais na mesma tela).

---

## 2. Compatibilidade com produção

### 2.1 Identificação da versão efetivamente implantada

**Não encontrei um token de API do Cloudflare nem credenciais de login desta sessão** para
consultar o histórico de deploys do Worker ou entrar na intranet logada — por isso não posso
afirmar a versão implantada só "porque o nome da branch diz isso". Em vez de assumir, **inspecionei
o bundle JavaScript realmente servido hoje** em `https://intranet-fg-auto-shop.glaubertoalmeid.workers.dev`
(leitura pública, sem login, sem alterar nada):

- O menu lateral mostra **"CENTRAL DE DEVOLUÇÕES"** e o módulo de rentabilidade ainda está
  rotulado **"Rentabilidade e CMV"** (não "Central de Rentabilidade e Repasse", não "Gestão de
  Rentabilidade") — ou seja, produção tem Devoluções mas **nenhuma** das modernizações FG-CL-005/FIN-01.
- O badge de status das devoluções usa `e.provider_status||"—"` (o código bruto do marketplace),
  não a tradução para português que a correção Rev02 introduziu (`statusDisplay()`) — confirma
  que **a Rev02 (`fix/devolucoes-pos-homologacao`, commits `1737310`/`670a8a2`) NÃO está em
  produção**, só a versão anterior (V2 do design aprovado).

Essa combinação de evidências aponta exatamente para o commit **`2ac78cd`** — HEAD da branch
`deploy-prod/devolucoes-v1` ("fix: corrige os 8 erros e 1 aviso de lint da Central de
Devoluções") — que é literalmente a base que a Entrega FG-CL-004 Rev02 já documentava como
ponto de partida. **Peço que Glauber confirme isso diretamente** (por exemplo, rodando
`wrangler deployments list` com o token de produção, algo que esta sessão não tem) — é a
evidência mais forte disponível sem esse acesso, mas não é 100% equivalente a uma confirmação
no painel da Cloudflare.

### 2.2 Comparação com a base `493115a`

`493115a` (HEAD de `dev-02/rentabilidade-dre`, base da branch `dev-03`) e `2ac78cd` (produção)
**divergem de um ancestral comum bem mais antigo** (`6206f59`, 07/12/2026) — são duas linhas de
desenvolvimento que nunca foram mescladas uma na outra:

| | Só em produção (`2ac78cd`), ausente de `dev-02`/`dev-03` | Só em `dev-02`/`dev-03`, ausente de produção |
|---|---|---|
| O que é | **Toda a Central de Devoluções** (`app/ReturnsCenterView.tsx` não existe em `dev-02`/`dev-03` — 8 commits, ~19 arquivos) | **Toda a modernização FG-CL-005/FIN-01 da Rentabilidade** (29 arquivos, incluindo este próprio trabalho) |

**Nenhuma das duas listas "perde" a outra silenciosamente** — são adições paralelas que nunca se
tocaram, não uma substituindo a outra. O risco real não é perda de dados, é **esquecer de
reconciliar as duas na hora do merge/deploy** (ver Seção 2.3).

### 2.3 Confirmação — nenhuma entrega anterior, especialmente Central de Devoluções, será perdida

Fiz um **merge de teste real** (branch local descartável a partir de `2ac78cd`, nunca enviada
ao GitHub, descartada ao final) de `dev-03/gestao-rentabilidade` contra o commit de produção
identificado acima, para verificar isso de fato em vez de só inferir pelo histórico do Git:

- **39 arquivos** mudam no total (os 29 de `dev-02`/`dev-03` + reconciliação).
- **Apenas 2 arquivos** foram tocados pelos dois lados desde o ancestral comum:
  `app/Intranet.tsx` e `app/globals.css`.
- `app/globals.css`: **mesclou automaticamente, sem conflito** — os dois lados só adicionam
  classes novas no fim do arquivo.
- `app/Intranet.tsx`: **4 conflitos reais**, todos no mesmo padrão — produção trocou o sistema
  de ícones do menu (de emoji para `IconName` nomeado) e adicionou a entrada "Central de
  Devoluções"; `dev-03` mudou o texto do rótulo "Rentabilidade e CMV"→"Gestão de Rentabilidade"
  nas mesmas linhas. **Nenhum é uma contradição de lógica** — resolvi os 4 (mantendo o sistema de
  ícones e a entrada de Devoluções de produção + o novo rótulo de Rentabilidade de `dev-03`) e o
  resultado:
  - **compila** (`npm run build` → sucesso);
  - **lint sem regressão** (13 problemas em `Intranet.tsx`, exatamente a mesma contagem da
    baseline antes desta verificação);
  - **230 testes automatizados passam, 0 falham** (161 da suíte de `dev-03` + 69 da suíte de
    produção, incluindo os testes específicos de Devoluções — nenhum quebrou).

**Confirmado: a Central de Devoluções (e tudo mais hoje em produção) não é perdida numa
reconciliação correta** — desde que o merge passe por essa resolução dos 4 conflitos em
`Intranet.tsx` (documentada acima, pronta para ser reaplicada), e **não** seja um `git push
--force` ou um deploy direto de `dev-03` substituindo o Worker sem passar por esse merge.

**Recomendação de sequência**: mesclar `dev-03` em cima de `deploy-prod/devolucoes-v1`
(`2ac78cd`) — não em `main` (que está parado em 16/10, antes até da Central de Devoluções
existir, e não reflete produção) e não em `fix/devolucoes-pos-homologacao` (Rev02 da Central de
Devoluções é uma autorização separada, ainda pendente, da FG-CL-004 — misturar as duas OS numa
mesma branch de deploy violaria "não incorporar outras demandas de reestruturação" de ambas).

### 2.4 Preservação de integrações, credenciais, permissões e funcionalidades

Lido o diff real de `worker/index.ts` entre produção e o merge de teste: toda mudança é
**aditiva** — novas variáveis de ambiente **opcionais** (`OPENCLAW_API_KEY_PANTERA`,
`OPENCLAW_API_KEY_SENHOR_BARRIGA`, nenhuma provisionada ainda, comportamento esperado é
`undefined`), `try/catch` adicionado em volta das 3 sincronizações por cron (torna-as mais
resilientes, não remove nenhuma), e uma tag de cobertura nos logs de auditoria. **Nenhuma
credencial, binding, permissão ou rota existente é removida, renomeada ou tem seu
comportamento alterado.**

### 2.5 Confirmação — DRE não foi afetada

```
git diff --cached --name-only | grep -i dre   →   (vazio)
```
Nenhum arquivo de DRE (`app/api/admin/dre-audit`, `app/api/marketplaces/bling/dre`,
`app/api/marketplaces/bling/dre-sync`, ou qualquer tela de DRE) aparece no diff desta entrega
contra produção. Confirmado: **zero mudança na DRE.**

---

## 3. Pendências financeiras (registradas, não corrigidas nesta etapa)

| Pendência | Detalhe | Ação tomada |
|---|---|---|
| **SKU `2050129` (APLICADOR ESPUMA ZACS)** | Custo médio histórico das vendas (~R$31,52) é mais que o dobro do custo hoje cadastrado (R$13,83); preço praticado (R$3,90) já está abaixo do custo atual. Hipótese não confirmada: erro de unidade de custo (ex.: lançado por caixa, vendido por unidade) ou item usado como brinde/bônus em kit. | Registrado no relatório Rev01 (Seção 5/8, cenário S7) e aqui. **Nenhum cadastro foi corrigido, nenhum preço foi alterado.** Requer checagem manual no Bling por alguém da equipe — fora do escopo desta entrega. |
| **Ausência de campo para taxa de cartão/maquininha (Loja física)** | `grep` por `taxa_pagamento`/`payment_fee`/`maquininha`/`cartao` no código não encontrou nada — nenhuma rota, coluna ou cálculo captura esse custo hoje. Se a FG Auto paga taxa de cartão na Loja PDV, ela fica fora de qualquer `other_fees`/margem calculada. | Registrado como achado novo (não constava no diagnóstico original). **Nenhum campo foi criado** — exigiria decisão de produto sobre onde/como capturar, fora do escopo desta OS. |
| **Taxas residuais da Shopee (12,55%/12,52%) — validação contra extratos** | A investigação desta sessão (leitura de código) confirmou que o desenho é um resíduo ancorado em `escrow_amount` (sem sobreposição com comissão/frete) — mas isso é verificação de **lógica de cálculo**, não de **valor financeiro real**. Esta sessão não tem acesso a extratos bancários/de repasse da Shopee para confirmar que o `escrow_amount` sincronizado bate com o valor realmente depositado. | **Pendência explicitamente registrada, não executável por esta sessão** — precisa que alguém da equipe financeira confronte uma amostra de pedidos com o extrato de repasse real da Shopee (fora do alcance de qualquer ferramenta disponível aqui). |
| **Identificação de margens estimadas/incompletas quando faltam despesas variáveis** | Já implementado — `app/api/intelligence/pricing/route.ts` (`incomplete[]`, linhas 42-135) sinaliza explicitamente cada caso: custo ausente, embalagem/extra não configurada (subestima o custo), canal sem taxa/margem própria configurada (herda de "geral"), sem histórico de 90 dias (assume 0%, provavelmente subestimado), sem venda real do produto no canal (margem realizada não calculável). `product_settings` tem 0 linhas — ou seja, **toda** margem prevista hoje assume embalagem/extra R$0, nunca escondido, sempre com a ressalva explícita no retorno da API. | **Nenhuma correção de cadastro feita** — já é um mecanismo de transparência existente, não uma lacuna a preencher nesta etapa. |

**Nenhum preço real foi alterado e nenhum cadastro foi corrigido nesta verificação** — as únicas
mudanças de código desta etapa foram a correção de rotulagem do item 1.7 (puramente textual na
tela de configuração).

---

## 4. Entrega final desta verificação

### 4.1 SQL da migração
Ver Seção 1.1 (conteúdo integral) — arquivo não alterado desde a entrega Rev01, apenas revalidado.

### 4.2 Resultado das verificações
Ver Seções 1 e 2 — todas as checagens pedidas foram executadas e documentadas com evidência
(leitura de código real, consulta real ao Supabase de produção, merge de teste real e
descartado, build/lint/testes reais).

### 4.3 Versão candidata à implantação

- **Branch:** `dev-03/gestao-rentabilidade`
- **Commits:** `a03ff3e` (implementação) → `02f7fb6` (relatório Rev01) → `94e4ae5` (correção de
  rotulagem desta verificação)
- **Destino recomendado do merge:** `deploy-prod/devolucoes-v1` (`2ac78cd`), não `main` — ver
  Seção 2.3.

### 4.4 Procedimento de backup
Ver Seção 1.5. **Ação pendente de Glauber**: confirmar no painel do Supabase (Database →
Backups) que há PITR/snapshot recente antes de autorizar a migração — esta sessão não tem
acesso de leitura a essa configuração.

### 4.5 Sequência de implantação (inalterada da Rev01, repetida aqui por completude)

1. Aplicar a migração (Seção 1.1) em produção.
2. Mesclar `dev-03/gestao-rentabilidade` em `deploy-prod/devolucoes-v1` (ou no branch que vier a
   ser a candidata oficial de deploy), resolvendo os 4 conflitos de `app/Intranet.tsx` exatamente
   como descrito na Seção 2.3 (reaproveitável diretamente, já testado).
3. Publicar via `scripts/deploy-cloudflare.sh`.
4. Validar manualmente em produção: Devoluções continua funcionando, "Regras e automações" mostra
   os 4 canais corretamente, repetir ao menos os cenários S1/S4/S7 do relatório Rev01.

### 4.6 Procedimento de rollback
Ver Seção 1.5 (banco) e relatório Rev01 Seção 10 (código — reverter o merge/commit, nenhuma
outra tela depende dos campos novos).

### 4.7 Roteiro de homologação pelo Pantera
Inalterado da Rev01 (Seção 11 daquele relatório) — nenhuma mudança de permissão ou contrato
OpenClaw nesta verificação.

---

**Migração e deploy continuam NÃO executados. Aguardando autorização expressa de Glauber.**
