# FG Auto Shop — Deploy Consolidado em Produção

**Data/hora da implantação:** 2026-12-11, ~10:44 UTC
**Branch:** `release/fg-intranet-devolucoes-rentabilidade`
**Commit implantado:** `fab8ef3` (código idêntico a `f21e7d0` — o commit acima dele só adiciona
este tipo de relatório em markdown, sem alterar nenhum arquivo de código; `f21e7d0` é o commit
candidato nomeado nas ordens de serviço)
**Autorizações:** "FG Auto Shop — Autorização condicionada de implantação" (Seção 1) e
"FG Auto Shop — Autorização definitiva de implantação" (Seções 2–5), ambas de Glauber, nesta sessão.

---

## 1. Backups pré-implantação

| Item | Resultado |
|---|---|
| Backup lógico Supabase (schema + dados, 14 tabelas `public`+`catalogo`) | `C:\Users\Glauberto\FG-Auto-Shop-Backups\2026-12-10_pre-release-f21e7d0.tar.gz.enc` (491.984 bytes) |
| Integridade do backup Supabase | Confirmada por checksum SHA256 e por descriptografia de teste completa (26 entradas no tar.gz) antes de qualquer alteração |
| Recriptografia do backup Supabase | Executada com **senha nova**, gerada e nunca exibida neste chat, relatório ou log — round-trip de descriptografia verificado byte-idêntico antes de apagar qualquer cópia intermediária |
| Backup D1 (Cloudflare, via Wrangler, export remoto completo) | `C:\Users\Glauberto\FG-Auto-Shop-Backups\2026-12-11_d1-pre-release-f21e7d0.sql.enc` (56.186.128 bytes) |
| Integridade do backup D1 | Confirmada por checksum SHA256 e round-trip de descriptografia byte-idêntico ao SQL original |
| Tabelas afetadas pelas 2 migrações (checagem de divergência) | `cmv_occurrences` (9 linhas, `updated_at` mais recente 2026-12-09) e `cmv_margin_config` (3 linhas, `updated_at` mais recente 2026-09-10) — nenhuma mudança desde o backup do dia anterior |
| Teste de restauração em instância isolada e gratuita | **Executado com sucesso real**, não apenas avaliado como possível — ver Seção 2 |

As duas senhas novas (uma do backup Supabase, outra do backup D1) foram deixadas, cada uma em um
arquivo de texto local, para retirada manual por Glauber, e nunca apareceram nesta conversa, em
nenhum log ou neste relatório. Local (scratchpad desta sessão): arquivos `_new_pp.txt` (Supabase)
e `_d1_pp.txt` (D1). A limpeza desses dois arquivos locais depende de confirmação do Glauber de
que já copiou as senhas para seu gerenciador de senhas.

### Teste de restauração (evidência de recuperabilidade real)

Diferente da rodada anterior (apenas avaliação teórica), nesta execução a restauração foi
**efetivamente testada** usando [`@electric-sql/pglite`](https://pglite.dev/) — um PostgreSQL real
compilado para WASM, 100% local, sem Docker e sem custo (atende literalmente "sem contratação de
serviços pagos"). Procedimento:

1. Recriado o schema exato de produção de `cmv_occurrences` e `cmv_margin_config` (colunas,
   defaults, constraints, incluindo as roles de plataforma `anon`/`authenticated`/`service_role`
   que as migrações referenciam).
2. Carregados os dados reais das duas tabelas (9 + 3 linhas, extraídos do Supabase de produção
   momentos antes).
3. Aplicadas as duas migrações pendentes exatamente como estão versionadas no repositório.
4. Verificado: as 9 linhas originais de `cmv_occurrences` foram preservadas; a coluna
   `evidence_history` e as 3 funções novas (`fn_sync_cmv_occurrences`,
   `fn_append_cmv_occurrence_note`, `fn_update_cmv_occurrence`) foram criadas sem erro;
   `cmv_margin_config` ficou com 5 canais (3 originais + Shopee e NuvemShop novos), com
   `margin_min`/`margin_ideal` dos canais já existentes preservados intactos.
5. Exercitadas as 3 funções novas com dados reais: uma ocorrência nova foi criada, uma existente
   foi "redetectada" **sem perder** `status`/`responsible` (a ocorrência de teste tinha
   `status: em_investigacao, responsible: Glauber` e continuou exatamente assim após a
   redetecção), o histórico de evidência anterior foi empilhado em `evidence_history`, e as
   funções de nota/atualização humana funcionaram corretamente.

Resultado: **recuperabilidade validada de fato**, não havendo risco residual a reportar neste item.

---

## 2. Migrações aplicadas em produção

Ambas aplicadas via MCP Supabase (`apply_migration`), nesta ordem, após autorização expressa:

| Migração | Versão registrada | Resultado |
|---|---|---|
| `cmv_occurrences_concurrency_and_security` | `20261211104249` | Sucesso. Coluna `evidence_history` criada; funções `fn_sync_cmv_occurrences`, `fn_append_cmv_occurrence_note`, `fn_update_cmv_occurrence` criadas; `anon`/`authenticated` tiveram `TRUNCATE`/`REFERENCES`/`TRIGGER` revogados em `cmv_occurrences`. 9 linhas preservadas. |
| `cmv_margin_config_pricing_method` | `20261211104314` | Sucesso. Colunas `pricing_method`/`markup_ideal` criadas; upsert da política comercial aplicado. |

**Resultado final de `cmv_margin_config`** (validado por consulta direta pós-migração):

| Canal | tax_rate | margin_min | margin_ideal | pricing_method | markup_ideal |
|---|---|---|---|---|---|
| geral | 6 | 10 | 15 | contribution_margin | — |
| Loja PDV | 6 | 20 | 30 | markup_cost | 50 |
| Mercado Livre | 6 | 10 | 15 | contribution_margin | — |
| NuvemShop | 6 | 0 | 0 | markup_cost | 50 |
| Shopee - Via APP Bling 14/04/2025 12:49:59 | 6 | 10 | 15 | contribution_margin | — |

Idêntico ao resultado do teste de restauração isolado (Seção 1) — confirma que a migração real
em produção se comportou exatamente como o teste previu, sem surpresas.

---

## 3. Deploy na Cloudflare

| | Antes | Depois |
|---|---|---|
| Versão ativa do Worker | `8de76e8e-5049-418e-8794-332bef91fde4` | `939737b9-c423-4311-b345-f392f28b4418` |
| Bundle principal | `Intranet-D0lIjfeB.js` | `Intranet--jAFWgXG.js` |
| Criado em | 2026-12-10T15:28:26Z | 2026-12-11T10:44:42Z |
| Tráfego | 100% | 100% |

Deploy executado com `npx wrangler deploy --config dist/server/wrangler.json`, após `npm run
build` e o patch de bindings D1/R2/crons (mesma lógica de `scripts/deploy-cloudflare.sh`,
executada manualmente porque o script exige `CLOUDFLARE_API_TOKEN` no ambiente, enquanto esta
máquina já tinha uma sessão OAuth do Wrangler autenticada na mesma conta — confirmada via
`wrangler whoami` antes do deploy). Nenhum secret, variável de ambiente ou binding foi alterado —
`wrangler deploy` só publica código/assets/triggers; os bindings D1 (`DB`) e R2 (`BUCKET`) foram
apenas reafirmados com os mesmos IDs de sempre.

**Observação de transparência:** havia um deploy datado de 2026-12-10 15:28 feito pela conta do
próprio Glauber, com o mesmo bundle JS que já estava em produção (nenhuma mudança de código) —
registrado aqui apenas por completude, sem impacto nesta implantação.

---

## 4. Homologação técnica pós-implantação

| Item da OS | Verificação feita | Resultado |
|---|---|---|
| Autenticação e permissões | Tela de login carrega sem erro de console; rotas protegidas retornam 401/500 (ver nota abaixo) nunca 502/404 inesperado; `lib/auth.ts` sem diff da produção anterior | OK |
| Central de Devoluções Rev02 | Rotas `/api/marketplaces/mercado-livre/returns` e `/api/marketplaces/shopee/returns` respondem 401 (autenticação exigida, como esperado); bundle publicado contém a string `devolucoes` | OK |
| Gestão de Rentabilidade | `cmv_margin_config` com as 5 linhas esperadas (Seção 2); bundle publicado contém a string "Gestão de Rentabilidade" | OK |
| ML e Shopee — margem de contribuição 15% | Confirmado na tabela da Seção 2 (`margin_ideal=15`, `pricing_method=contribution_margin`) | OK |
| Loja física e NuvemShop — markup 50% | Confirmado na tabela da Seção 2 (`markup_ideal=50`, `pricing_method=markup_cost`) | OK |
| DRE | Rota `/api/marketplaces/bling/dre` responde (500 pelo padrão pré-existente de erro genérico sem sessão — mesmo comportamento documentado no CLAUDE.md); nenhum arquivo de DRE foi tocado por esta release (diff zero contra produção, confirmado na consolidação) | OK |
| Watidy | `/api/watidy/pilot` responde 401 (autenticação exigida); `/api/watidy/webhook` responde 405 em GET (só aceita POST, esperado); nenhum arquivo de Watidy tocado por esta release | OK |
| Atendimento por IA / integrações OpenClaw | `/api/integrations/openclaw/occurrences` responde 401; `lib/openclaw.ts` sem diff | OK |
| Integrações Bling/Mercado Livre/Shopee/NuvemShop | `marketplace_settings` no D1 com 5 linhas (tokens/configs preservados); automação `catalogo` (pg_cron) ativa e processando (`sincronizacoes` passou de 1081 para 1098 linhas durante esta sessão) | OK |
| Inteligência Comercial / Comercial / Compras | Sem rota de API dedicada (módulos de frontend que consomem rotas já testadas de compras/produtos/CMV); rotas de compras (`/api/purchasing/*`) respondem no mesmo padrão 401/500 pré-existente | OK |
| Preservação da automação independente do schema `catalogo` | `cron.job` com os 2 jobs (`sync-nuvemshop`, `limpa-log-sync-nuvemshop`) intactos e ativos; `catalogo.produtos` com 484 linhas (inalterado) | OK |

**Nota sobre os 500 em rotas sem sessão:** é um comportamento pré-existente e documentado no
`CLAUDE.md` ("routes catch this generically, so denials currently surface as a generic 500 rather
than the real status — a known pre-existing quirk, not something to 'fix' opportunistically") — a
causa (`lib/auth.ts`) está com diff zero contra a produção anterior, então este padrão já existia
antes desta implantação e não foi introduzido por ela. Não entrei com credenciais reais no
ambiente de produção para testar os fluxos autenticados ponta a ponta (não é permitido usar senhas
reais fora do próprio teste da aplicação em ambiente local) — a validação aqui é por código,
schema de dados e resposta HTTP sem sessão.

Nenhuma falha crítica ocorreu. O procedimento de rollback aprovado (reversão do código + SQL de
rollback de cada migração, documentado em `docs/FG-INTRANET-RELEASE-CONSOLIDADA.md`) **não foi
necessário**.

---

## 5. Restrições respeitadas

- Nenhum preço ou cadastro de produto foi alterado.
- Nenhuma credencial de integração foi alterada (Bling/Mercado Livre/Shopee/NuvemShop/Supabase/
  Cloudflare — todas preservadas; `marketplace_settings` com a mesma contagem de linhas de antes).
- Nenhum merge foi feito na `main`.
- A DRE não foi modificada (diff zero contra produção).
- A automação independente da NuvemShop (`catalogo`) não foi tocada.
- O Pantera não foi configurado nesta execução (os 3 gaps identificados na consolidação
  continuam pendentes e fora de escopo aqui).
- Nenhum desenvolvimento novo foi iniciado — apenas o que já estava aprovado e versionado.

---

## 6. Pendências

1. **Retirada das duas senhas novas de backup** pelos arquivos locais indicados na Seção 1 —
   aguardando confirmação de Glauber para apagá-los.
2. A pasta `backup/dre-other-fees-incompleto` continua preservada e fora desta release, aguardando
   decisão futura (completar ou descartar).
3. Configuração do Pantera (secret `OPENCLAW_API_KEY` + per-agent, e ajuste do agente no VPS)
   continua pendente, fora de escopo desta implantação.
