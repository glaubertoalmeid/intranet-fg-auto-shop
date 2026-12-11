import {test} from "node:test";
import assert from "node:assert/strict";
import {syncCmvOccurrences,appendOpenClawNote,updateCmvOccurrence,isRpcMissingError} from "../lib/cmv-occurrences-store.ts";

/** FG-CL-005 Entrega 2.1 — item 6: "Testar concorrência, idempotência, autenticação,
 *  permissões e simulação em ambiente isolado ou com dependências simuladas." Nenhum destes
 *  testes toca o Supabase de produção — o "banco" aqui é um array em memória, e o "RPC" é um
 *  dublê (fakeRpcSuccess) que replica fielmente as regras da migração SQL (ver
 *  supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql), pra
 *  provar a LÓGICA de negócio em isolamento. A execução real da função SQL em si só pode ser
 *  verificada depois que a migração for aplicada (fora do escopo desta etapa). */

function makeFakeDb(rows=[]){
 const table=rows.map(r=>({...r}));
 function chain(){
  let filtered=table;
  const builder={
   eq(col,val){filtered=filtered.filter(r=>r[col]===val);return builder},
   in(col,vals){filtered=filtered.filter(r=>vals.includes(r[col]));return builder},
   single(){return Promise.resolve(filtered[0]?{data:filtered[0],error:null}:{data:null,error:{message:"not found"}})},
   then(resolve){resolve({data:filtered,error:null})},
  };
  return builder;
 }
 const supabase={
  from(){
   return {
    select(){return chain()},
    upsert(rowsIn){for(const r of rowsIn){const idx=table.findIndex(t=>t.dedup_key===r.dedup_key);if(idx>=0)table[idx]=r;else table.push(r)}return Promise.resolve({error:null})},
    update(patch){return {eq(col,val){const idx=table.findIndex(t=>t[col]===val);if(idx>=0)Object.assign(table[idx],patch);return Promise.resolve({error:null})}}},
   };
  },
  rpc(){throw new Error("rpc() não configurado neste teste — use withRpc()")},
  _table:table,
 };
 return supabase;
}

const RPC_MISSING_ERROR={code:"PGRST202",message:'Could not find the function public.fn_x in the schema cache'};

function withRpc(supabase,impl){return {...supabase,rpc:impl,_table:supabase._table}}

/** Dublê fiel da função SQL fn_sync_cmv_occurrences — mesmas regras, em JS, operando sobre
 *  o array em memória de makeFakeDb. */
function fakeSyncRpc(supabase){
 return async(name,args)=>{
  assert.equal(name,"fn_sync_cmv_occurrences");
  const table=supabase._table;
  let created=0,updated=0,skipped=0;
  for(const c of args.p_candidates){
   const idx=table.findIndex(r=>r.dedup_key===c.dedupKey);
   if(idx<0){
    table.push({
     dedup_key:c.dedupKey,classification:c.classification,severity:c.severity,sku:c.sku,
     product_name:c.productName,channel:c.channel,channel_order_ref:c.channelOrderRef,
     data_source:c.dataSource,evidence:c.evidence,diagnosis:c.diagnosis,diagnosis_confidence:"hipotese",
     suggested_action:c.suggestedAction,status:"aberta",responsible:"",
     history:[{at:"now",event:"criada",by:args.p_actor,sync_run_id:args.p_sync_run_id}],
     occurrences_count:1,first_seen_at:"now",last_seen_at:"now",
     period_start:c.periodStart,period_end:c.periodEnd,created_by:args.p_actor,updated_at:"now",
    });
    created++;continue;
   }
   const row=table[idx];
   const lastEntry=row.history[row.history.length-1];
   if(args.p_sync_run_id!=null&&lastEntry?.sync_run_id===args.p_sync_run_id){skipped++;continue}
   row.evidence_history=[...(row.evidence_history||[]),{at:"now",evidence:row.evidence}];
   row.evidence=c.evidence;row.diagnosis=c.diagnosis;row.suggested_action=c.suggestedAction;
   row.data_source=c.dataSource;row.occurrences_count=(row.occurrences_count||1)+1;
   row.last_seen_at="now";row.updated_at="now";row.period_start=c.periodStart;row.period_end=c.periodEnd;
   row.history=[...row.history,{at:"now",event:"redetectada",by:args.p_actor,sync_run_id:args.p_sync_run_id}];
   // status/responsible: ausentes de propósito — mesma regra da função SQL real.
   updated++;
  }
  return {data:[{created,updated,skipped_idempotent:skipped,total:args.p_candidates.length}],error:null};
 };
}

function fakeAppendNoteRpc(supabase){
 return async(name,args)=>{
  assert.equal(name,"fn_append_cmv_occurrence_note");
  const row=supabase._table.find(r=>r.id===args.p_id);
  if(!row)return {data:null,error:null};
  const last=row.history[row.history.length-1];
  if(last&&last.by===args.p_by&&last.note===args.p_note)return {data:false,error:null};
  row.history=[...row.history,{at:"now",event:"nota_openclaw",by:args.p_by,note:args.p_note}];
  return {data:true,error:null};
 };
}

function fakeUpdateOccRpc(supabase){
 return async(name,args)=>{
  assert.equal(name,"fn_update_cmv_occurrence");
  const row=supabase._table.find(r=>r.id===args.p_id);
  if(!row)return {data:null,error:null};
  const parts=[];
  if(args.p_status!=null&&args.p_status!==row.status)parts.push(`status: ${row.status} → ${args.p_status}`);
  if(args.p_responsible!=null&&args.p_responsible!==row.responsible)parts.push(`responsável: ${args.p_responsible||"(removido)"}`);
  if(args.p_note)parts.push(args.p_note);
  if(!parts.length)return {data:false,error:null};
  if(args.p_status!=null)row.status=args.p_status;
  if(args.p_responsible!=null)row.responsible=args.p_responsible;
  row.history=[...row.history,{at:"now",event:"atualizada",by:args.p_actor,note:parts.join(" · ")}];
  return {data:true,error:null};
 };
}

// ---------- isRpcMissingError ----------
test("isRpcMissingError: reconhece PGRST202 (função não encontrada)",()=>{
 assert.equal(isRpcMissingError({code:"PGRST202",message:"x"}),true);
});
test("isRpcMissingError: reconhece mensagem 'could not find the function' sem o código",()=>{
 assert.equal(isRpcMissingError({message:"Could not find the function public.fn_x"}),true);
});
test("isRpcMissingError: NÃO confunde um erro genérico de banco com RPC ausente",()=>{
 assert.equal(isRpcMissingError({code:"23505",message:"duplicate key value violates unique constraint"}),false);
});
test("isRpcMissingError: null/undefined nunca é 'ausente' (não há erro algum)",()=>{
 assert.equal(isRpcMissingError(null),false);
 assert.equal(isRpcMissingError(undefined),false);
});

// ---------- syncCmvOccurrences ----------
test("syncCmvOccurrences: caminho RPC — cria ocorrência nova",async()=>{
 const db=makeFakeDb();
 const supabase=withRpc(db,fakeSyncRpc(db));
 const r=await syncCmvOccurrences(supabase,[{dedupKey:"k1",classification:"custo_estimado",severity:"baixa",sku:"S1",productName:"P1",channel:"Shopee",channelOrderRef:"R1",dataSource:"bling_cmv_sync",evidence:[],diagnosis:"d",suggestedAction:"a",periodStart:"2026-01-01",periodEnd:"2026-01-31"}],"Fulano","run-1");
 assert.equal(r.viaRpc,true);
 assert.equal(r.created,1);
 assert.equal(r.updated,0);
});
test("syncCmvOccurrences: caminho RPC — redetecção preserva status/responsável já definidos por humano",async()=>{
 const db=makeFakeDb([{id:1,dedup_key:"k1",status:"em_investigacao",responsible:"Glauber",occurrences_count:1,evidence:{old:true},history:[{at:"t0",event:"criada",by:"Fulano"}]}]);
 const supabase=withRpc(db,fakeSyncRpc(db));
 await syncCmvOccurrences(supabase,[{dedupKey:"k1",classification:"custo_estimado",severity:"baixa",sku:"S1",productName:"P1",channel:"Shopee",channelOrderRef:"R1",dataSource:"bling_cmv_sync",evidence:{new:true},diagnosis:"d2",suggestedAction:"a2",periodStart:"2026-02-01",periodEnd:"2026-02-28"}],"Fulano","run-2");
 const row=db._table.find(r=>r.dedup_key==="k1");
 assert.equal(row.status,"em_investigacao");
 assert.equal(row.responsible,"Glauber");
 assert.equal(row.occurrences_count,2);
});
test("syncCmvOccurrences: caminho RPC — evidência anterior é preservada em evidence_history antes de ser sobrescrita",async()=>{
 const db=makeFakeDb([{id:1,dedup_key:"k1",status:"aberta",responsible:"",occurrences_count:1,evidence:{old:true},history:[{at:"t0",event:"criada",by:"Fulano"}]}]);
 const supabase=withRpc(db,fakeSyncRpc(db));
 await syncCmvOccurrences(supabase,[{dedupKey:"k1",classification:"custo_estimado",severity:"baixa",sku:"S1",productName:"P1",channel:"Shopee",channelOrderRef:"R1",dataSource:"bling_cmv_sync",evidence:{new:true},diagnosis:"",suggestedAction:"",periodStart:"2026-02-01",periodEnd:"2026-02-28"}],"Fulano","run-2");
 const row=db._table.find(r=>r.dedup_key==="k1");
 assert.deepEqual(row.evidence_history,[{at:"now",evidence:{old:true}}]);
 assert.deepEqual(row.evidence,{new:true});
});
test("syncCmvOccurrences: idempotência — o mesmo sync_run_id repetido (retry) não incrementa o contador nem duplica histórico",async()=>{
 const db=makeFakeDb([{id:1,dedup_key:"k1",status:"aberta",responsible:"",occurrences_count:1,evidence:{},history:[{at:"t0",event:"criada",by:"Fulano",sync_run_id:"run-1"}]}]);
 const supabase=withRpc(db,fakeSyncRpc(db));
 const candidate={dedupKey:"k1",classification:"custo_estimado",severity:"baixa",sku:"S1",productName:"P1",channel:"Shopee",channelOrderRef:"R1",dataSource:"bling_cmv_sync",evidence:{},diagnosis:"",suggestedAction:"",periodStart:"2026-02-01",periodEnd:"2026-02-28"};
 // Mesma chamada, mesmo run_id (ex.: retry de rede do cliente) repetida 2x:
 await syncCmvOccurrences(supabase,[candidate],"Fulano","run-2");
 await syncCmvOccurrences(supabase,[candidate],"Fulano","run-2");
 const row=db._table.find(r=>r.dedup_key==="k1");
 assert.equal(row.occurrences_count,2); // só incrementou 1 vez, não 2
 assert.equal(row.history.length,2); // "criada" + 1 "redetectada", nunca 2 "redetectada"
});
test("syncCmvOccurrences: um sync_run_id DIFERENTE de uma nova sincronização real aplica normalmente (não é idempotência indevida)",async()=>{
 const db=makeFakeDb([{id:1,dedup_key:"k1",status:"aberta",responsible:"",occurrences_count:1,evidence:{},history:[{at:"t0",event:"criada",by:"Fulano",sync_run_id:"run-1"}]}]);
 const supabase=withRpc(db,fakeSyncRpc(db));
 const candidate={dedupKey:"k1",classification:"custo_estimado",severity:"baixa",sku:"S1",productName:"P1",channel:"Shopee",channelOrderRef:"R1",dataSource:"bling_cmv_sync",evidence:{},diagnosis:"",suggestedAction:"",periodStart:"2026-02-01",periodEnd:"2026-02-28"};
 await syncCmvOccurrences(supabase,[candidate],"Fulano","run-2");
 await syncCmvOccurrences(supabase,[candidate],"Fulano","run-3");
 const row=db._table.find(r=>r.dedup_key==="k1");
 assert.equal(row.occurrences_count,3);
});
test("syncCmvOccurrences: RPC ausente BLOQUEIA a gravação — não cai no mecanismo antigo inseguro sob concorrência",async()=>{
 const db=makeFakeDb([{dedup_key:"k1",status:"resolvida",responsible:"Glauber",occurrences_count:1,evidence:[],history:[{at:"t0",event:"criada",by:"Fulano"}]}]);
 const supabase=withRpc(db,async()=>({data:null,error:RPC_MISSING_ERROR}));
 const r=await syncCmvOccurrences(supabase,[{dedupKey:"k1",classification:"custo_estimado",severity:"baixa",sku:"S1",productName:"P1",channel:"Shopee",channelOrderRef:"R1",dataSource:"bling_cmv_sync",evidence:[],diagnosis:"",suggestedAction:"",periodStart:"2026-02-01",periodEnd:"2026-02-28"}],"Fulano","run-x");
 assert.equal(r.viaRpc,false);
 assert.equal(r.unavailable,true);
 assert.equal(r.created,0);
 assert.equal(r.updated,0);
 // nada no banco foi tocado — nem o registro existente, nem uma linha nova
 const row=db._table.find(r=>r.dedup_key==="k1");
 assert.equal(row.status,"resolvida");
 assert.equal(row.occurrences_count,1);
 assert.equal(row.history.length,1);
 assert.equal(db._table.length,1);
});
test("syncCmvOccurrences: erro de RPC que NÃO é 'função ausente' propaga (não vira fallback silencioso)",async()=>{
 const db=makeFakeDb();
 const supabase=withRpc(db,async()=>({data:null,error:{code:"42501",message:"permission denied"}}));
 await assert.rejects(()=>syncCmvOccurrences(supabase,[{dedupKey:"k1",classification:"custo_estimado",severity:"baixa",sku:"S1",productName:"P1",channel:"Shopee",channelOrderRef:"R1",dataSource:"x",evidence:[],diagnosis:"",suggestedAction:"",periodStart:"2026-01-01",periodEnd:"2026-01-31"}],"Fulano","run-1"));
});

// ---------- appendOpenClawNote ----------
test("appendOpenClawNote: caminho RPC — primeira nota é acrescentada normalmente",async()=>{
 const db=makeFakeDb([{id:1,history:[]}]);
 const supabase=withRpc(db,fakeAppendNoteRpc(db));
 const r=await appendOpenClawNote(supabase,1,"openclaw:pantera","custo confirmado");
 assert.equal(r.ok,true);
 assert.equal(r.duplicate,false);
});
test("appendOpenClawNote: caminho RPC — nota idêntica repetida (retry) é tratada como duplicata, não gera 2ª entrada",async()=>{
 const db=makeFakeDb([{id:1,history:[{at:"t0",event:"nota_openclaw",by:"openclaw:pantera",note:"custo confirmado"}]}]);
 const supabase=withRpc(db,fakeAppendNoteRpc(db));
 const r=await appendOpenClawNote(supabase,1,"openclaw:pantera","custo confirmado");
 assert.equal(r.duplicate,true);
 assert.equal(db._table[0].history.length,1);
});
test("appendOpenClawNote: RPC ausente BLOQUEIA a gravação — não cai no read-modify-write antigo",async()=>{
 const db=makeFakeDb([{id:1,history:[{at:"t0",event:"nota_openclaw",by:"openclaw:pantera",note:"custo confirmado"}]}]);
 const supabase=withRpc(db,async()=>({data:null,error:RPC_MISSING_ERROR}));
 const r=await appendOpenClawNote(supabase,1,"openclaw:pantera","nota nova, diferente da última");
 assert.equal(r.viaRpc,false);
 assert.equal(r.unavailable,true);
 assert.equal(r.ok,false);
 assert.equal(db._table[0].history.length,1); // histórico não mudou
});
test("appendOpenClawNote: ocorrência inexistente retorna notFound=true, distinto de duplicata (RPC devolve null, não false)",async()=>{
 const db=makeFakeDb([]);
 const supabase=withRpc(db,fakeAppendNoteRpc(db));
 const r=await appendOpenClawNote(supabase,999,"openclaw:pantera","x");
 assert.equal(r.notFound,true);
 assert.equal(r.duplicate,false);
 assert.equal(r.ok,false);
});

// ---------- updateCmvOccurrence (PATCH humano) ----------
test("updateCmvOccurrence: caminho RPC — muda status e responsável, grava histórico",async()=>{
 const db=makeFakeDb([{id:1,status:"aberta",responsible:"",history:[]}]);
 const supabase=withRpc(db,fakeUpdateOccRpc(db));
 const r=await updateCmvOccurrence(supabase,1,{status:"em_investigacao",responsible:"Glauber",actor:"Glauber",note:null});
 assert.equal(r.ok,true);
 assert.equal(db._table[0].status,"em_investigacao");
 assert.equal(db._table[0].responsible,"Glauber");
 assert.equal(db._table[0].history.length,1);
});
test("updateCmvOccurrence: nenhuma alteração real informada retorna noChange, sem gravar nada",async()=>{
 const db=makeFakeDb([{id:1,status:"aberta",responsible:"Glauber",history:[]}]);
 const supabase=withRpc(db,fakeUpdateOccRpc(db));
 const r=await updateCmvOccurrence(supabase,1,{status:"aberta",responsible:"Glauber",actor:"Glauber",note:null});
 assert.equal(r.noChange,true);
 assert.equal(db._table[0].history.length,0);
});
test("updateCmvOccurrence: caminho RPC — ocorrência inexistente retorna notFound=true, distinto de 'nada mudou'",async()=>{
 const db=makeFakeDb([]);
 const supabase=withRpc(db,fakeUpdateOccRpc(db));
 const r=await updateCmvOccurrence(supabase,999,{status:"aberta",responsible:null,actor:"Glauber",note:null});
 assert.equal(r.notFound,true);
 assert.equal(r.noChange,false);
});
test("updateCmvOccurrence: RPC ausente BLOQUEIA a gravação, mesmo pra uma mudança real de status — não cai no read-modify-write antigo",async()=>{
 const db=makeFakeDb([{id:1,status:"aberta",responsible:"Glauber",history:[]}]);
 const supabase=withRpc(db,async()=>({data:null,error:RPC_MISSING_ERROR}));
 const r=await updateCmvOccurrence(supabase,1,{status:"em_investigacao",responsible:"Glauber",actor:"Glauber",note:null});
 assert.equal(r.viaRpc,false);
 assert.equal(r.unavailable,true);
 assert.equal(r.ok,false);
 assert.equal(db._table[0].status,"aberta"); // nada foi escrito
});
