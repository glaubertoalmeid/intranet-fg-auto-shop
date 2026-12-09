/** FG-CL-005 Entrega 2.1 — camada de escrita da fila operacional (cmv_occurrences).
 *
 *  Cada função aqui tenta primeiro a RPC transacional correspondente (ver a migração
 *  supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql — NÃO
 *  aplicada em produção nesta etapa, por decisão explícita da OS) e, se a função ainda não
 *  existir no banco (migração não aplicada), cai automaticamente no caminho antigo
 *  (upsert/update direto, idêntico ao que já rodava antes desta etapa). Isso deixa o deploy
 *  deste código seguro em qualquer ordem em relação à aplicação da migração: funciona hoje
 *  (via fallback) e passa a usar o caminho atômico sozinho assim que a migração for aplicada,
 *  sem precisar de um segundo deploy.
 *
 *  O cliente Supabase é recebido por parâmetro (nunca `getSupabase()` chamado aqui dentro) —
 *  de propósito, pra permitir testar a lógica de fallback/decisão com um cliente simulado
 *  (ver tests/cmv-occurrences-store.test.mjs), sem bater no banco de produção. */
import {isDuplicateOpenClawNote} from "./openclaw.ts";

export type SupabaseLike={
 rpc:(fn:string,args:Record<string,unknown>)=>PromiseLike<{data:unknown;error:{code?:string;message?:string}|null}>;
 from:(table:string)=>any; // eslint-disable-line @typescript-eslint/no-explicit-any -- mesma superfície mínima usada pelo supabase-js real
};

export function isRpcMissingError(error:{code?:string;message?:string}|null|undefined):boolean{
 if(!error)return false;
 if(error.code==="PGRST202")return true;
 const msg=(error.message||"").toLowerCase();
 return msg.includes("could not find the function")||msg.includes("does not exist")&&msg.includes("function");
}

export interface OccurrenceCandidateRow{
 dedupKey:string;classification:string;severity:string;sku:string;productName:string;channel:string;
 channelOrderRef:string;dataSource:string;evidence:unknown;diagnosis:string;suggestedAction:string;
 periodStart:string;periodEnd:string;
}

export async function syncCmvOccurrences(
 supabase:SupabaseLike,
 candidates:OccurrenceCandidateRow[],
 actor:string,
 syncRunId:string,
):Promise<{created:number;updated:number;total:number;viaRpc:boolean}>{
 const rpcCandidates=candidates.map(c=>({
  dedupKey:c.dedupKey,classification:c.classification,severity:c.severity,sku:c.sku,productName:c.productName,
  channel:c.channel,channelOrderRef:c.channelOrderRef,dataSource:c.dataSource,evidence:c.evidence,
  diagnosis:c.diagnosis,suggestedAction:c.suggestedAction,periodStart:c.periodStart,periodEnd:c.periodEnd,
 }));
 const {data,error}=await supabase.rpc("fn_sync_cmv_occurrences",{p_candidates:rpcCandidates,p_actor:actor,p_sync_run_id:syncRunId});
 if(!error){
  const row=(Array.isArray(data)?data[0]:data) as {created?:number;updated?:number;total?:number}|undefined;
  return {created:Number(row?.created)||0,updated:Number(row?.updated)||0,total:Number(row?.total)||candidates.length,viaRpc:true};
 }
 if(!isRpcMissingError(error))throw new Error(error.message||"Falha ao sincronizar a fila de investigação.");

 // Fallback — migração ainda não aplicada: caminho antigo (upsert em lote único, sem lock de
 // linha; sujeito à janela de corrida já documentada no relatório de fechamento da Entrega 2).
 const dedupKeys=candidates.map(c=>c.dedupKey);
 const {data:existingRows,error:fetchError}=await supabase.from("cmv_occurrences").select("*").in("dedup_key",dedupKeys);
 if(fetchError)throw new Error(fetchError.message||"Falha ao consultar ocorrências existentes.");
 const existingByKey=new Map(((existingRows as Record<string,unknown>[])||[]).map(r=>[r.dedup_key as string,r]));
 const nowIso=new Date().toISOString();
 let created=0,updated=0;
 const upsertRows=candidates.map(c=>{
  const existing=existingByKey.get(c.dedupKey);
  if(existing){
   updated++;
   const history=[...(Array.isArray(existing.history)?existing.history as unknown[]:[]),{at:nowIso,event:"redetectada",by:actor,note:"Condição ainda presente na sincronização mais recente — status e responsável preservados.",sync_run_id:syncRunId}];
   return {...existing,evidence:c.evidence,diagnosis:c.diagnosis,suggested_action:c.suggestedAction,data_source:c.dataSource,occurrences_count:(Number(existing.occurrences_count)||1)+1,last_seen_at:nowIso,updated_at:nowIso,period_start:c.periodStart,period_end:c.periodEnd,history};
  }
  created++;
  return {
   dedup_key:c.dedupKey,classification:c.classification,severity:c.severity,sku:c.sku,product_name:c.productName,channel:c.channel,
   channel_order_ref:c.channelOrderRef,data_source:c.dataSource,evidence:c.evidence,diagnosis:c.diagnosis,diagnosis_confidence:"hipotese",
   suggested_action:c.suggestedAction,status:"aberta",responsible:"",
   history:[{at:nowIso,event:"criada",by:actor,note:"Detectada automaticamente pela inteligência financeira — hipótese a investigar, não diagnóstico confirmado.",sync_run_id:syncRunId}],
   occurrences_count:1,first_seen_at:nowIso,last_seen_at:nowIso,period_start:c.periodStart,period_end:c.periodEnd,created_by:actor,updated_at:nowIso,
  };
 });
 const {error:upsertError}=await supabase.from("cmv_occurrences").upsert(upsertRows,{onConflict:"dedup_key"});
 if(upsertError)throw new Error(upsertError.message||"Falha ao gravar a fila de investigação.");
 return {created,updated,total:candidates.length,viaRpc:false};
}

export async function appendOpenClawNote(
 supabase:SupabaseLike,
 id:number,
 by:string,
 note:string,
):Promise<{ok:boolean;duplicate:boolean;notFound:boolean;viaRpc:boolean}>{
 const {data,error}=await supabase.rpc("fn_append_cmv_occurrence_note",{p_id:id,p_by:by,p_note:note});
 if(!error){
  if(data===null)return {ok:false,duplicate:false,notFound:true,viaRpc:true};
  return {ok:true,duplicate:data===false,notFound:false,viaRpc:true};
 }
 if(!isRpcMissingError(error))throw new Error(error.message||"Falha ao registrar a nota.");

 // Fallback — migração ainda não aplicada: read-modify-write em JS (mesma lógica de antes).
 const {data:existing,error:fetchError}=await supabase.from("cmv_occurrences").select("*").eq("id",id).single();
 if(fetchError||!existing)return {ok:false,duplicate:false,notFound:true,viaRpc:false};
 const existingHistory=Array.isArray((existing as Record<string,unknown>).history)?(existing as Record<string,unknown>).history as {by?:string;note?:string}[]:[];
 if(isDuplicateOpenClawNote(existingHistory,by.replace(/^openclaw:/,""),note))return {ok:true,duplicate:true,notFound:false,viaRpc:false};
 const nowIso=new Date().toISOString();
 const history=[...existingHistory,{at:nowIso,event:"nota_openclaw",by,note}];
 const {error:updateError}=await supabase.from("cmv_occurrences").update({history,updated_at:nowIso}).eq("id",id);
 if(updateError)throw new Error(updateError.message||"Falha ao registrar a nota.");
 return {ok:true,duplicate:false,notFound:false,viaRpc:false};
}

export async function updateCmvOccurrence(
 supabase:SupabaseLike,
 id:number,
 patch:{status?:string|null;responsible?:string|null;actor:string;note?:string|null},
):Promise<{ok:boolean;notFound:boolean;noChange:boolean;viaRpc:boolean;previousStatus?:string}>{
 const {data,error}=await supabase.rpc("fn_update_cmv_occurrence",{
  p_id:id,p_status:patch.status??null,p_responsible:patch.responsible??null,p_actor:patch.actor,p_note:patch.note??null,
 });
 if(!error){
  if(data===null)return {ok:false,notFound:true,noChange:false,viaRpc:true};
  return {ok:data===true,notFound:false,noChange:data===false,viaRpc:true};
 }
 if(!isRpcMissingError(error))throw new Error(error.message||"Falha ao atualizar a ocorrência.");

 // Fallback — migração ainda não aplicada: read-modify-write em JS (mesma lógica de antes).
 const {data:existing,error:fetchError}=await supabase.from("cmv_occurrences").select("*").eq("id",id).single();
 if(fetchError||!existing)return {ok:false,notFound:true,noChange:false,viaRpc:false};
 const row=existing as Record<string,unknown>;
 const updates:Record<string,unknown>={updated_at:new Date().toISOString()};
 const noteParts:string[]=[];
 if(patch.status!=null&&patch.status!==row.status){updates.status=patch.status;noteParts.push(`status: ${row.status} → ${patch.status}`);}
 if(patch.responsible!=null&&patch.responsible!==row.responsible){updates.responsible=patch.responsible;noteParts.push(`responsável: ${patch.responsible||"(removido)"}`);}
 if(patch.note&&patch.note.trim())noteParts.push(patch.note.trim());
 if(!noteParts.length)return {ok:false,notFound:false,noChange:true,viaRpc:false};
 const history=[...(Array.isArray(row.history)?row.history as unknown[]:[]),{at:updates.updated_at,event:"atualizada",by:patch.actor,note:noteParts.join(" · ")}];
 updates.history=history;
 const {error:updateError}=await supabase.from("cmv_occurrences").update(updates).eq("id",id);
 if(updateError)throw new Error(updateError.message||"Falha ao atualizar a ocorrência.");
 return {ok:true,notFound:false,noChange:false,viaRpc:false};
}
