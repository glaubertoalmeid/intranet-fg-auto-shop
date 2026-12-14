# Backup de produção e ambiente local de teste do Supabase

Procedimentos reutilizáveis em qualquer sprint futura que precise (a) tirar um backup
verificável de D1/Supabase antes de mexer em algo sensível, ou (b) testar uma migração
Supabase num ambiente isolado antes de aplicar em produção.

Contexto do projeto (ver `CLAUDE.md`): existe **um único** D1 e **um único** Supabase —
não há staging separado. Produção é sempre produção.

## 1. Backup do D1 (produção)

```powershell
npx wrangler d1 export intranet-fg-auto-shop-db --remote --output=backups/d1-intranet-fg-auto-shop-<data>.sql
```

- `--remote` exporta o banco real da Cloudflare (não o D1 local do Miniflare).
- Gera um dump `.sql` completo (schema + dados), restaurável com `wrangler d1 execute ... --file=`.
- Aviso do próprio `wrangler`: o banco fica indisponível por alguns segundos durante a exportação.
- Verificação: conferir `wc -l` do arquivo e `grep -c "^CREATE TABLE"` pra bater com o número de
  tabelas esperado.

## 2. Backup do Supabase (produção)

```powershell
node scripts/backup-supabase.mjs
```

- Lê `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` do `.dev.vars` local (mesmas credenciais do
  dev local — não gera segredo novo, nunca imprime a chave).
- Pagina via `Range` header na REST API (PostgREST) e grava um `.json` por tabela em
  `backups/supabase-<timestamp>/`, mais um `MANIFEST.json` com contagem de linhas e sha256 de
  cada tabela (verificação sem reabrir os dados).
- **Atualize a lista `tables` no topo do script** sempre que uma tabela nova for criada no
  Supabase (ver `CLAUDE.md` → "Two databases, mid-migration").
- `backups/` está no `.gitignore` — os dumps nunca vão pro repositório (contêm dados reais:
  vendas, hash de senha do D1, etc.).

## 3. Ambiente local isolado do Supabase (pra testar migração antes de produção)

O projeto `fg-auto-shop` está num plano do Supabase que **não inclui branching** (erro
`PaymentRequiredException: Branching is supported only on the Pro plan or above` ao tentar
`create_branch` via MCP) — então a forma gratuita de isolar um teste é rodar o Supabase
localmente via Docker, com a própria CLI do Supabase. Isso replica Postgres + PostgREST
localmente, com o mesmo schema de produção, mas dados fictícios (nunca os reais).

**Pré-requisitos (checados nesta máquina em 2026-12-13):**
- Windows 11 (build 10.0.26300) — compatível com WSL2.
- WSL2 **não estava instalado** nesta máquina — precisou ser instalado manualmente por quem
  tem conta de Administrador local (`wsl --install` numa PowerShell/Prompt **como
  Administrador**, depois reiniciar o Windows). Não dá pra fazer isso sem elevação.
- Docker Desktop instalado depois do WSL2 ativo (também precisa de Administrador).

**Depois que Docker Desktop estiver rodando:**

```powershell
npx supabase init          # se ainda não existir supabase/config.toml do CLI (o projeto já tem /supabase/migrations)
npx supabase start         # sobe Postgres+PostgREST+Studio locais, aplica todas as migrações do repo
```

- `supabase start` imprime a URL local da API e as chaves (`anon`/`service_role`) **locais** —
  nunca as mesmas de produção.
- Pra testar com os dados do app apontando pro Supabase local em vez do de produção, usar um
  `.dev.vars` temporário (não commitado) com essas chaves locais, só durante o teste, e
  restaurar o `.dev.vars` original depois.
- `npx supabase stop` derruba o ambiente local quando terminar (libera os containers Docker).
- `npx supabase db reset` reaplica as migrações do zero num ambiente local, útil pra repetir
  o teste de uma migração nova (como `20261212000000_cost_corrections.sql`) do início.

Esse ambiente é **inteiramente local** (containers Docker na própria máquina) — nenhum
projeto novo é criado na nuvem do Supabase, não gera cobrança nenhuma.

## 4. Recuperação (restore) a partir de um backup

**D1** — restaura o dump completo (schema + dados) num banco D1 (produção ou um banco novo,
nunca testar `--remote` contra produção sem necessidade real):

```powershell
npx wrangler d1 execute intranet-fg-auto-shop-db --remote --file=backups/d1-intranet-fg-auto-shop-<data>.sql
```

**Supabase** — o backup é por tabela (`backups/supabase-<timestamp>/<tabela>.json`), não um dump
SQL único. Restaurar uma tabela específica é reinserir as linhas via upsert na REST API (ou
`db_write`/`execute_sql` do conector MCP), usando o `MANIFEST.json` pra conferir a contagem de
linhas e o sha256 do arquivo-fonte antes de reinserir. **Isso só reconstrói dados** — o schema
(tabelas, colunas, constraints, policies) depende das migrações em `supabase/migrations/`, que
hoje **não cobrem 18 das 21 migrações já aplicadas em produção** (achado registrado em
`FG-GESTAO-SUPRIMENTOS-SPRINT01-PRE-DEPLOY.md` — pendente de registrar como item de backlog
técnico). Enquanto isso não for resolvido, uma recuperação completa do Supabase do zero (schema +
dados) não é 100% reproduzível só com o que está neste repositório — os backups aqui cobrem a
recuperação dos **dados**, não do schema inteiro.
