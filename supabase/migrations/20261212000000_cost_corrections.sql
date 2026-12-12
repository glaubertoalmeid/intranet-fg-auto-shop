-- FG-GESTAO-SUPRIMENTOS Sprint 01, seção 3 "Gestão de custos".
--
-- Tabela interna, append-only, pra correção manual de custo (ausente/estimado/inconsistente/
-- aumento/divergência de kit) usada SÓ pra análise e rentabilidade dentro da intranet — nunca
-- escreve de volta no Bling, preço de venda, marketplace, Nuvemshop, estoque ou documento
-- fiscal (regra obrigatória da OS). Fica inteiramente separada de `products`/`cmv_sales`
-- (que continuam só refletindo o que o Bling sincroniza) — por isso uma nova sincronização do
-- Bling nunca apaga ou sobrescreve uma correção aqui: elas vivem em tabelas diferentes.
--
-- Nunca faz UPDATE/DELETE de uma correção existente — cada correção nova é uma linha nova
-- (histórico completo, sem perda). Quando uma correção nova cobre o mesmo produto+período de
-- uma anterior, a anterior é marcada `superseded=true` (sinalização, não apagada) — dá pra
-- reconstruir "qual valor valia em cada momento" só lendo esta tabela.
--
-- NÃO APLICAR em produção sem autorização expressa de Glauber — este projeto tem um único
-- Supabase, sem ambiente de homologação separado (ver CLAUDE.md, "Produção é sempre
-- produção"). Arquivo versionado no repositório, aguardando essa autorização.

create table if not exists public.cost_corrections (
  id bigint generated always as identity primary key,
  bling_product_id text not null,
  sku text not null default '',
  product_name text not null default '',
  classification text not null default 'inconsistente'
    check (classification in ('ausente','estimado','inconsistente','aumento_custo','divergencia_kit')),
  previous_cost numeric null,
  corrected_cost numeric not null check (corrected_cost > 0),
  evidence text not null default '',
  valid_from date not null,
  valid_to date null check (valid_to is null or valid_to >= valid_from),
  source_occurrence_dedup_key text null,
  superseded boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now()
);

comment on table public.cost_corrections is
  'Correções manuais de custo (uso interno da intranet, só pra análise/rentabilidade). Nunca escreve no Bling/preços/estoque/fiscal. Append-only — ver fn/rotina de leitura em lib/cost-corrections.ts.';
comment on column public.cost_corrections.bling_product_id is
  'Mesmo identificador usado em cmv_sales.product_id e products.bling_product_id — não é products.id (integer interno).';
comment on column public.cost_corrections.valid_to is
  'NULL = correção vale indefinidamente a partir de valid_from. Nunca aplicar o custo corrigido a vendas fora dessa janela (regra obrigatória: não aplicar custo atual indiscriminadamente ao histórico).';
comment on column public.cost_corrections.superseded is
  'true quando uma correção mais nova passou a cobrir o mesmo produto+período — mantém o histórico completo, nunca apaga a linha antiga.';

create index if not exists cost_corrections_product_idx on public.cost_corrections(bling_product_id, valid_from, valid_to);
create index if not exists cost_corrections_sku_idx on public.cost_corrections(sku);

alter table public.cost_corrections enable row level security;
-- Sem policy pra anon/authenticated (mesmo padrão de suppliers/purchase_orders/cmv_occurrences
-- — bloqueado pra esses dois, service_role já ignora RLS por ser o client de serviço).
grant all on public.cost_corrections to service_role;
