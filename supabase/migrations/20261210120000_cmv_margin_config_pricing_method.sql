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
