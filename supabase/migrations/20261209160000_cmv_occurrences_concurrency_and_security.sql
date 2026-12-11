-- FG-CL-005 Entrega 2.1 — correções de concorrência/integridade e segurança da fila
-- cmv_occurrences (Supabase de PRODUÇÃO, projeto fg-auto-shop, uityzvmrzneqedxkbyrx).
--
-- ESTA MIGRAÇÃO NÃO FOI APLICADA. Está versionada no repositório para revisão e aplicação
-- futura, mediante autorização específica de Glauber, conforme:
--   "Preparar as migrações corretivas como arquivos SQL versionados no repositório."
--   "Não executar novas alterações em produção."
--   "Aguardar autorização específica para aplicação de migrações em produção."
--
-- IMPORTANTE — ORDEM DE ROLLOUT: o código em app/api/marketplaces/bling/cmv/occurrences/route.ts
-- e app/api/integrations/openclaw/occurrences/route.ts tenta chamar as funções RPC abaixo e,
-- se elas não existirem ainda (função não encontrada), cai automaticamente no caminho antigo
-- (upsert direto / update direto) — ver "fallback" nos dois arquivos. Isso significa que é
-- seguro implantar o CÓDIGO antes desta migração (ele continua funcionando com o
-- comportamento antigo até a migração ser aplicada) — não é seguro, no entanto, aplicar só a
-- migração sem o código atualizado, porque o código antigo nunca chama essas funções. A ordem
-- recomendada, quando autorizada, é: aplicar esta migração primeiro, depois (ou junto) publicar
-- o código que passa a usá-la — mas a ordem inversa também não quebra nada, graças ao fallback.

begin;

-- 1) Coluna nova: histórico de evidência anterior (preserva a versão antes de ser sobrescrita).
--    "Atualizações de evidências preservam a versão anterior" (Entrega 2.1, item 2).
alter table public.cmv_occurrences
  add column if not exists evidence_history jsonb not null default '[]'::jsonb;

-- 2) fn_sync_cmv_occurrences — substitui o upsert em lote (app/api/.../cmv/occurrences
--    POST). Processa um lote inteiro de candidatos em UMA chamada (preserva o processamento
--    em lote e o limite de 50 sub-requisições do Cloudflare Workers — continua sendo UMA
--    chamada RPC/sub-requisição por sincronização, não uma por ocorrência).
--
--    Garantias desta função (cada uma corresponde a um item pedido na Entrega 2.1):
--    - "Redetecção nunca sobrescreve status ou responsável humano": a cláusula UPDATE SET
--      desta função NUNCA contém as colunas status/responsible — não é um cuidado de lógica,
--      é estrutural: essas colunas não aparecem no SET, então não há como esta função
--      escrever um valor novo nelas, não importa a ordem de chegada das chamadas.
--    - "Atualizações de evidências preservam a versão anterior": antes de sobrescrever
--      `evidence`, o valor atual é empilhado em `evidence_history`.
--    - "Contadores são atualizados atomicamente": `occurrences_count = occurrences_count + 1`
--      é computado pelo próprio Postgres dentro do UPDATE, sob o lock de linha (`for update`)
--      pego no início da iteração — nunca um read-modify-write feito em JavaScript.
--    - "Retries utilizam identificadores de idempotência": `p_sync_run_id` (gerado pelo
--      chamador, um por clique de sincronização) é comparado com o sync_run_id da ÚLTIMA
--      entrada do histórico; se já bater, a linha é pulada (nem incrementa contador, nem
--      duplica entrada de histórico) — um retry de rede do mesmo lote não tem efeito duplo.
--    - "Ocorrências resolvidas não são reabertas automaticamente": consequência direta da
--      primeira garantia (status nunca é tocado pelo merge).
--    - "Novas recorrências são diferenciadas de eventos antigos": first_seen_at nunca está
--      no SET (preserva o valor original); last_seen_at e occurrences_count sim.
--    - "Anotações simultâneas não perdem entradas do histórico": o `history || novo_item` é
--      computado a partir do valor da linha JÁ TRAVADA por `for update` dentro da MESMA
--      instrução SQL — nunca a partir de um array lido em JavaScript antes do lock.
create or replace function public.fn_sync_cmv_occurrences(
  p_candidates jsonb,   -- array de OccurrenceCandidate (mesmo shape de lib/cmv-intelligence.ts)
  p_actor text,         -- nome de quem disparou a sincronização (user.name da sessão)
  p_sync_run_id text    -- identificador único desta execução de sync (idempotência de retry)
) returns table(created int, updated int, skipped_idempotent int, total int)
language plpgsql
security definer
set search_path = public
as $$
declare
  c jsonb;
  v_created int := 0;
  v_updated int := 0;
  v_skipped int := 0;
  v_total int := 0;
  v_existing record;
  v_last_run_id text;
  v_new_id bigint;
begin
  for c in select * from jsonb_array_elements(p_candidates)
  loop
    v_total := v_total + 1;

    insert into public.cmv_occurrences(
      dedup_key, classification, severity, sku, product_name, channel,
      channel_order_ref, data_source, evidence, diagnosis, diagnosis_confidence,
      suggested_action, status, responsible, history, occurrences_count,
      first_seen_at, last_seen_at, period_start, period_end, created_by, updated_at
    ) values (
      c->>'dedupKey', c->>'classification', c->>'severity', coalesce(c->>'sku',''),
      coalesce(c->>'productName',''), coalesce(c->>'channel',''),
      coalesce(c->>'channelOrderRef',''), coalesce(c->>'dataSource',''),
      coalesce(c->'evidence','[]'::jsonb), coalesce(c->>'diagnosis',''), 'hipotese',
      coalesce(c->>'suggestedAction',''), 'aberta', '',
      jsonb_build_array(jsonb_build_object(
        'at', now(), 'event','criada','by',p_actor,
        'note','Detectada automaticamente pela inteligência financeira — hipótese a investigar, não diagnóstico confirmado.',
        'sync_run_id', p_sync_run_id
      )),
      1, now(), now(),
      nullif(c->>'periodStart','')::date, nullif(c->>'periodEnd','')::date,
      p_actor, now()
    )
    on conflict (dedup_key) do nothing
    returning id into v_new_id;

    if v_new_id is not null then
      v_created := v_created + 1;
      continue;
    end if;

    -- Não inseriu (já existia, ou perdeu uma corrida de inserção concorrente pro mesmo
    -- dedup_key novo — os dois casos caem aqui e são tratados da mesma forma: trava a linha
    -- existente e faz o merge que preserva status/responsible).
    select * into v_existing from public.cmv_occurrences
     where dedup_key = c->>'dedupKey'
     for update;

    if not found then
      -- Não deveria acontecer (insert->conflict implica que a linha existe), mas não falha
      -- o lote inteiro por uma linha — conta como pulada e segue pras próximas.
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_last_run_id := case
      when jsonb_array_length(coalesce(v_existing.history,'[]'::jsonb)) > 0
        then v_existing.history -> (jsonb_array_length(v_existing.history) - 1) ->> 'sync_run_id'
      else null
    end;

    if p_sync_run_id is not null and v_last_run_id is not distinct from p_sync_run_id then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    update public.cmv_occurrences set
      evidence_history = coalesce(evidence_history,'[]'::jsonb)
        || jsonb_build_array(jsonb_build_object('at', now(), 'evidence', evidence)),
      evidence = coalesce(c->'evidence','[]'::jsonb),
      diagnosis = coalesce(c->>'diagnosis',''),
      suggested_action = coalesce(c->>'suggestedAction',''),
      data_source = coalesce(c->>'dataSource',''),
      occurrences_count = occurrences_count + 1,
      last_seen_at = now(),
      updated_at = now(),
      period_start = nullif(c->>'periodStart','')::date,
      period_end = nullif(c->>'periodEnd','')::date,
      history = history || jsonb_build_array(jsonb_build_object(
        'at', now(), 'event','redetectada','by',p_actor,
        'note','Condição ainda presente na sincronização mais recente — status e responsável preservados.',
        'sync_run_id', p_sync_run_id
      ))
      -- status e responsible: ausentes de propósito — ver comentário da função acima.
    where id = v_existing.id;

    v_updated := v_updated + 1;
  end loop;

  return query select v_created, v_updated, v_skipped, v_total;
end;
$$;

revoke all on function public.fn_sync_cmv_occurrences(jsonb,text,text) from public;
grant execute on function public.fn_sync_cmv_occurrences(jsonb,text,text) to service_role;

-- 3) fn_append_cmv_occurrence_note — substitui o read-modify-write em JavaScript do contrato
--    OpenClaw (app/api/integrations/openclaw/occurrences/route.ts POST). Faz a checagem de
--    duplicidade (mesmo agente, mesma nota, última entrada) E o append do histórico numa
--    única instrução atômica, sob lock de linha — duas chamadas concorrentes (ex.: dois
--    agentes anotando ao mesmo tempo, ou um retry de rede) nunca perdem uma entrada nem
--    duplicam indevidamente, porque a decisão "é duplicata?" e a escrita acontecem dentro da
--    mesma transação/lock, nunca em dois passos (ler em JS, decidir em JS, escrever depois).
create or replace function public.fn_append_cmv_occurrence_note(
  p_id bigint,
  p_by text,     -- já deve vir como "openclaw:<agent>" (ver lib/openclaw.ts)
  p_note text
) returns boolean -- null = ocorrência não encontrada; false = duplicata ignorada; true = acrescentada
language plpgsql
security definer
set search_path = public
as $$
declare
  v_history jsonb;
  v_last_by text;
  v_last_note text;
begin
  select history into v_history from public.cmv_occurrences where id = p_id for update;
  if not found then
    return null;
  end if;

  if jsonb_array_length(coalesce(v_history,'[]'::jsonb)) > 0 then
    v_last_by := v_history -> (jsonb_array_length(v_history)-1) ->> 'by';
    v_last_note := v_history -> (jsonb_array_length(v_history)-1) ->> 'note';
    if v_last_by is not distinct from p_by and v_last_note is not distinct from p_note then
      return false; -- duplicata: mesmo agente, mesma nota, já é a última entrada
    end if;
  end if;

  update public.cmv_occurrences set
    history = coalesce(v_history,'[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'at', now(), 'event','nota_openclaw','by',p_by,'note',p_note
    )),
    updated_at = now()
  where id = p_id;

  return true;
end;
$$;

revoke all on function public.fn_append_cmv_occurrence_note(bigint,text,text) from public;
grant execute on function public.fn_append_cmv_occurrence_note(bigint,text,text) to service_role;

-- 4) fn_update_cmv_occurrence — substitui o read-modify-write em JavaScript do PATCH humano
--    (app/api/marketplaces/bling/cmv/occurrences/route.ts PATCH). Única rota que tem
--    permissão de escrever status/responsible — aqui faz sentido que apareçam no SET, ao
--    contrário das duas funções acima. O ganho de atomicidade é o mesmo: duas pessoas
--    salvando a mesma ocorrência ao mesmo tempo não perdem a entrada de histórico uma da
--    outra (cada UPDATE lê o histórico já travado pela linha, nunca um array stale de JS).
create or replace function public.fn_update_cmv_occurrence(
  p_id bigint,
  p_status text,       -- null = não mexe no status
  p_responsible text,  -- null = não mexe no responsável ('' é um valor válido: remover)
  p_actor text,
  p_note text           -- null/'' = sem nota livre adicional
) returns boolean -- null = ocorrência não encontrada; false = nada a mudar; true = atualizada
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row record;
  v_parts text[] := array[]::text[];
begin
  select * into v_row from public.cmv_occurrences where id = p_id for update;
  if not found then
    return null;
  end if;

  if p_status is not null and p_status is distinct from v_row.status then
    v_parts := array_append(v_parts, 'status: '||v_row.status||' → '||p_status);
  end if;
  if p_responsible is not null and p_responsible is distinct from v_row.responsible then
    v_parts := array_append(v_parts, 'responsável: '||coalesce(nullif(p_responsible,''),'(removido)'));
  end if;
  if p_note is not null and length(trim(p_note)) > 0 then
    v_parts := array_append(v_parts, trim(p_note));
  end if;

  if array_length(v_parts,1) is null then
    return false; -- nenhuma alteração real informada
  end if;

  update public.cmv_occurrences set
    status = coalesce(p_status, status),
    responsible = coalesce(p_responsible, responsible),
    history = history || jsonb_build_array(jsonb_build_object(
      'at', now(), 'event','atualizada','by',p_actor,'note',array_to_string(v_parts,' · ')
    )),
    updated_at = now()
  where id = p_id;

  return true;
end;
$$;

revoke all on function public.fn_update_cmv_occurrence(bigint,text,text,text,text) from public;
grant execute on function public.fn_update_cmv_occurrence(bigint,text,text,text,text) to service_role;

-- 5) Segurança: revoga privilégios desnecessários de anon/authenticated em cmv_occurrences.
--    Hoje (ver evidências da Entrega 2) essas duas roles têm REFERENCES/TRIGGER/TRUNCATE por
--    um default de plataforma do Supabase (mesmo padrão em todas as outras tabelas do
--    projeto, não introduzido por esta tabela) — mas nenhuma delas é necessária aqui: RLS
--    sem nenhuma policy já bloqueia TODO acesso via PostgREST para essas roles; TRUNCATE em
--    particular não é mediado por RLS (é uma operação de tabela inteira), então revogá-lo
--    fecha a única via teórica de um dano amplo caso uma dessas roles seja um dia usada por
--    engano num contexto que não passa pelo PostgREST.
revoke truncate, references, trigger on public.cmv_occurrences from anon, authenticated;

commit;

-- ROLLBACK desta migração específica (não a migração original create_cmv_occurrences):
-- begin;
-- revoke execute on function public.fn_sync_cmv_occurrences(jsonb,text,text) from service_role;
-- revoke execute on function public.fn_append_cmv_occurrence_note(bigint,text,text) from service_role;
-- revoke execute on function public.fn_update_cmv_occurrence(bigint,text,text,text,text) from service_role;
-- drop function if exists public.fn_sync_cmv_occurrences(jsonb,text,text);
-- drop function if exists public.fn_append_cmv_occurrence_note(bigint,text,text);
-- drop function if exists public.fn_update_cmv_occurrence(bigint,text,text,text,text);
-- alter table public.cmv_occurrences drop column if exists evidence_history;
-- grant truncate, references, trigger on public.cmv_occurrences to anon, authenticated; -- restaura o default anterior, se desejado
-- commit;
-- Nota: o código em produção precisa estar na versão com fallback (ou revertido) ANTES deste
-- rollback — caso contrário as rotas voltam a tentar chamar funções que não existem mais.
