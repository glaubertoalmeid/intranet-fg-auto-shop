/** FG-CL-005 Entrega 2.1/2.1-validação — camada de escrita da fila operacional (cmv_occurrences).
 *
 *  Cada função aqui usa a RPC transacional correspondente (ver a migração
 *  supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql — NÃO
 *  aplicada em produção, por decisão explícita da OS). Se a função ainda não existir no banco
 *  (migração não aplicada), a gravação é BLOQUEADA — devolve `unavailable:true` sem tocar o
 *  banco — em vez de cair automaticamente no mecanismo antigo de leitura→modificação→gravação em
 *  JavaScript, que não é seguro sob concorrência real (duas chamadas simultâneas podem ler o
 *  mesmo `history` antes de qualquer uma escrever, perdendo uma das duas entradas; ou uma
 *  redetecção e um PATCH humano podem se intercalar sem lock de linha). Essa troca foi decidida
 *  explicitamente na revisão da Entrega 2.1 pelo ChatGPT Work: "não utilizar automaticamente um
 *  mecanismo reconhecidamente inseguro para operações concorrentes" — disponibilidade cede lugar
 *  à segurança até a migração ser aplicada. Consultas (leitura) não passam por este módulo e
 *  continuam funcionando normalmente mesmo com a migração pendente.
 *
 *  O cliente Supabase é recebido por parâmetro (nunca `getSupabase()` chamado aqui dentro) —
 *  de propósito, pra permitir testar a lógica de decisão com um cliente simulado
 *  (ver tests/cmv-occurrences-store.test.mjs), sem bater no banco de produção. */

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
):Promise<{created:number;updated:number;total:number;viaRpc:boolean;unavailable:boolean}>{
 const rpcCandidates=candidates.map(c=>({
  dedupKey:c.dedupKey,classification:c.classification,severity:c.severity,sku:c.sku,productName:c.productName,
  channel:c.channel,channelOrderRef:c.channelOrderRef,dataSource:c.dataSource,evidence:c.evidence,
  diagnosis:c.diagnosis,suggestedAction:c.suggestedAction,periodStart:c.periodStart,periodEnd:c.periodEnd,
 }));
 const {data,error}=await supabase.rpc("fn_sync_cmv_occurrences",{p_candidates:rpcCandidates,p_actor:actor,p_sync_run_id:syncRunId});
 if(!error){
  const row=(Array.isArray(data)?data[0]:data) as {created?:number;updated?:number;total?:number}|undefined;
  return {created:Number(row?.created)||0,updated:Number(row?.updated)||0,total:Number(row?.total)||candidates.length,viaRpc:true,unavailable:false};
 }
 if(!isRpcMissingError(error))throw new Error(error.message||"Falha ao sincronizar a fila de investigação.");
 // Migração não aplicada: bloqueia a gravação (ver cabeçalho do arquivo). Nenhuma linha é lida
 // ou escrita — quem chama decide como comunicar a indisponibilidade.
 return {created:0,updated:0,total:candidates.length,viaRpc:false,unavailable:true};
}

export async function appendOpenClawNote(
 supabase:SupabaseLike,
 id:number,
 by:string,
 note:string,
):Promise<{ok:boolean;duplicate:boolean;notFound:boolean;viaRpc:boolean;unavailable:boolean}>{
 const {data,error}=await supabase.rpc("fn_append_cmv_occurrence_note",{p_id:id,p_by:by,p_note:note});
 if(!error){
  if(data===null)return {ok:false,duplicate:false,notFound:true,viaRpc:true,unavailable:false};
  return {ok:true,duplicate:data===false,notFound:false,viaRpc:true,unavailable:false};
 }
 if(!isRpcMissingError(error))throw new Error(error.message||"Falha ao registrar a nota.");
 return {ok:false,duplicate:false,notFound:false,viaRpc:false,unavailable:true};
}

export async function updateCmvOccurrence(
 supabase:SupabaseLike,
 id:number,
 patch:{status?:string|null;responsible?:string|null;actor:string;note?:string|null},
):Promise<{ok:boolean;notFound:boolean;noChange:boolean;viaRpc:boolean;unavailable:boolean;previousStatus?:string}>{
 const {data,error}=await supabase.rpc("fn_update_cmv_occurrence",{
  p_id:id,p_status:patch.status??null,p_responsible:patch.responsible??null,p_actor:patch.actor,p_note:patch.note??null,
 });
 if(!error){
  if(data===null)return {ok:false,notFound:true,noChange:false,viaRpc:true,unavailable:false};
  return {ok:data===true,notFound:false,noChange:data===false,viaRpc:true,unavailable:false};
 }
 if(!isRpcMissingError(error))throw new Error(error.message||"Falha ao atualizar a ocorrência.");
 return {ok:false,notFound:false,noChange:false,viaRpc:false,unavailable:true};
}
