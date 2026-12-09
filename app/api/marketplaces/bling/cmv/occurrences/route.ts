import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../../lib/auth";
import {logAudit} from "../../../../../../lib/audit";
import {getSupabase} from "../../../../../../lib/supabase";
import {detectOccurrences} from "../../../../../../lib/cmv-intelligence";
import {loadCmvItems,type CmvQueryFilters} from "../route";

const isDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v);
const VALID_STATUS=["aberta","em_investigacao","aprovada","rejeitada","resolvida"];

/** FG-CL-005 Entrega 2 — fila operacional de investigação (persistida em Supabase,
 *  tabela cmv_occurrences). GET lista/filtra; POST roda a inteligência financeira
 *  (lib/cmv-intelligence.ts) sobre o período/filtros pedidos e grava/atualiza a fila sem
 *  nunca sobrescrever status/responsável já definidos por um humano; PATCH é a única
 *  rota que muda status/responsável, sempre com trilha de histórico + audit_log. */
export async function GET(request:Request){
 try{
  await requirePermission("relatorios_cmv");
  const url=new URL(request.url);
  const status=url.searchParams.get("status")||"",classification=url.searchParams.get("classification")||"",sku=url.searchParams.get("sku")||"",channel=url.searchParams.get("channel")||"";
  let query=getSupabase().from("cmv_occurrences").select("*").order("updated_at",{ascending:false}).limit(500);
  if(status)query=query.eq("status",status);
  if(classification)query=query.eq("classification",classification);
  if(sku)query=query.ilike("sku",`%${sku}%`);
  if(channel)query=query.eq("channel",channel);
  const {data,error}=await query;
  if(error)throw new Error(error.message);
  return NextResponse.json({items:data||[]});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar a fila de investigação."},{status:500})}
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as Partial<CmvQueryFilters>;
  const now=new Date(),to=isDate(body.to||"")?body.to!:now.toISOString().slice(0,10),fallback=new Date(now.getTime()-31*86400000).toISOString().slice(0,10),from=isDate(body.from||"")?body.from!:fallback;
  const filters:CmvQueryFilters={from,to,channel:body.channel||"",brand:body.brand||"",category:body.category||"",seller:body.seller||"",product:body.product||"",orderRef:body.orderRef||""};
  const {items}=await loadCmvItems(filters);
  const candidates=detectOccurrences(items,{periodStart:from,periodEnd:to,dataSource:"bling_cmv_sync"});
  if(!candidates.length){
   await logAudit({user:user.name,action:"cmv.occurrences_sync",target:`${from}..${to}`,detail:"0 ocorrência(s) detectada(s) no período"});
   return NextResponse.json({ok:true,created:0,updated:0,total:0});
  }

  const supabase=getSupabase();
  const dedupKeys=candidates.map(c=>c.dedupKey);
  const {data:existingRows,error:fetchError}=await supabase.from("cmv_occurrences").select("*").in("dedup_key",dedupKeys);
  if(fetchError)throw new Error(fetchError.message);
  const existingByKey=new Map((existingRows||[]).map(r=>[r.dedup_key as string,r as Record<string,unknown>]));

  const nowIso=new Date().toISOString();
  let created=0,updated=0;
  const upsertRows=candidates.map(c=>{
   const existing=existingByKey.get(c.dedupKey);
   if(existing){
    updated++;
    const history=[...(Array.isArray(existing.history)?existing.history as unknown[]:[]),{at:nowIso,event:"redetectada",by:user.name,note:"Condição ainda presente na sincronização mais recente — status e responsável preservados."}];
    // Nunca sobrescreve status/responsible aqui — só a evidência/diagnóstico/janela mudam
    // quando a inteligência financeira roda de novo; quem decide o status é a pessoa (PATCH).
    return {...existing,evidence:c.evidence,diagnosis:c.diagnosis,suggested_action:c.suggestedAction,data_source:c.dataSource,occurrences_count:(Number(existing.occurrences_count)||1)+1,last_seen_at:nowIso,updated_at:nowIso,period_start:c.periodStart,period_end:c.periodEnd,history};
   }
   created++;
   return {
    dedup_key:c.dedupKey,classification:c.classification,severity:c.severity,sku:c.sku,product_name:c.productName,channel:c.channel,
    channel_order_ref:c.channelOrderRef,data_source:c.dataSource,evidence:c.evidence,diagnosis:c.diagnosis,diagnosis_confidence:"hipotese",
    suggested_action:c.suggestedAction,status:"aberta",responsible:"",
    history:[{at:nowIso,event:"criada",by:user.name,note:"Detectada automaticamente pela inteligência financeira — hipótese a investigar, não diagnóstico confirmado."}],
    occurrences_count:1,first_seen_at:nowIso,last_seen_at:nowIso,period_start:c.periodStart,period_end:c.periodEnd,created_by:user.name,updated_at:nowIso,
   };
  });

  const {error:upsertError}=await supabase.from("cmv_occurrences").upsert(upsertRows,{onConflict:"dedup_key"});
  if(upsertError)throw new Error(upsertError.message);
  await logAudit({user:user.name,action:"cmv.occurrences_sync",target:`${from}..${to}`,detail:`${created} nova(s), ${updated} atualizada(s) de ${candidates.length} detectada(s)`});
  return NextResponse.json({ok:true,created,updated,total:candidates.length});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível atualizar a fila de investigação."},{status:500})}
}

export async function PATCH(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const id=Number(body.id);
  if(!id)return NextResponse.json({error:"Informe o id."},{status:400});
  const supabase=getSupabase();
  const {data:existing,error:fetchError}=await supabase.from("cmv_occurrences").select("*").eq("id",id).single();
  if(fetchError||!existing)return NextResponse.json({error:"Ocorrência não encontrada."},{status:404});
  const updates:Record<string,unknown>={updated_at:new Date().toISOString()};
  const noteParts:string[]=[];
  if(body.status!==undefined){
   const next=String(body.status);
   if(!VALID_STATUS.includes(next))return NextResponse.json({error:"Status inválido."},{status:400});
   updates.status=next;noteParts.push(`status: ${existing.status} → ${next}`);
  }
  if(body.responsible!==undefined){updates.responsible=String(body.responsible).trim();noteParts.push(`responsável: ${updates.responsible||"(removido)"}`);}
  if(typeof body.note==="string"&&body.note.trim())noteParts.push(body.note.trim());
  if(!noteParts.length)return NextResponse.json({error:"Nenhuma alteração informada."},{status:400});
  const history=[...(Array.isArray(existing.history)?existing.history as unknown[]:[]),{at:updates.updated_at,event:"atualizada",by:user.name,note:noteParts.join(" · ")}];
  updates.history=history;
  const {error}=await supabase.from("cmv_occurrences").update(updates).eq("id",id);
  if(error)throw new Error(error.message);
  await logAudit({user:user.name,action:"cmv.occurrence_update",target:String(id),detail:noteParts.join(" · ")});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível atualizar a ocorrência."},{status:500})}
}
