import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../../lib/auth";
import {logAudit} from "../../../../../../lib/audit";
import {getSupabase} from "../../../../../../lib/supabase";
import {detectOccurrences} from "../../../../../../lib/cmv-intelligence";
import {syncCmvOccurrences,updateCmvOccurrence} from "../../../../../../lib/cmv-occurrences-store";
import {loadCmvItems,type CmvQueryFilters} from "../route";

const isDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v);
const VALID_STATUS=["aberta","em_investigacao","aprovada","rejeitada","resolvida"];
const VALID_CLASSIFICATION=["negativa_confirmada","negativa_provisoria","abaixo_piso","abaixo_ideal","custo_ausente","custo_estimado","taxa_pendente","inconsistencia_financeira","recorrencia_sku_canal","aumento_custo"];
const MAX_NOTE_LEN=2000,MAX_PAGE_SIZE=200,DEFAULT_PAGE_SIZE=100;
const RPC_UNAVAILABLE_MSG="Gravação concorrente-segura ainda não disponível nesta instância (migração transacional pendente de aplicação em produção — ver supabase/migrations/20261209160000_cmv_occurrences_concurrency_and_security.sql). Nenhuma alteração foi feita; tente novamente após a migração ser aplicada.";

/** FG-CL-005 Entrega 2 — fila operacional de investigação (persistida em Supabase,
 *  tabela cmv_occurrences). GET lista/filtra (paginado); POST roda a inteligência financeira
 *  (lib/cmv-intelligence.ts) e grava/atualiza a fila via lib/cmv-occurrences-store.ts (RPC
 *  transacional com fallback) sem nunca sobrescrever status/responsável já definidos por um
 *  humano; PATCH é a única rota que muda status/responsável, sempre com trilha de
 *  histórico + audit_log. */

export async function GET(request:Request){
 try{
  await requirePermission("relatorios_cmv");
  const url=new URL(request.url);
  const status=url.searchParams.get("status")||"",classification=url.searchParams.get("classification")||"",sku=url.searchParams.get("sku")||"",channel=url.searchParams.get("channel")||"";
  if(status&&!VALID_STATUS.includes(status))return NextResponse.json({error:"Status inválido."},{status:400});
  if(classification&&!VALID_CLASSIFICATION.includes(classification))return NextResponse.json({error:"Classificação inválida."},{status:400});
  if(sku.length>200)return NextResponse.json({error:"SKU/produto informado é longo demais."},{status:400});
  const limitParam=Number(url.searchParams.get("limit"));
  const offsetParam=Number(url.searchParams.get("offset"));
  const limit=Number.isFinite(limitParam)&&limitParam>0?Math.min(limitParam,MAX_PAGE_SIZE):DEFAULT_PAGE_SIZE;
  const offset=Number.isFinite(offsetParam)&&offsetParam>0?offsetParam:0;
  let query=getSupabase().from("cmv_occurrences").select("*",{count:"exact"}).order("updated_at",{ascending:false}).range(offset,offset+limit-1);
  if(status)query=query.eq("status",status);
  if(classification)query=query.eq("classification",classification);
  if(sku)query=query.ilike("sku",`%${sku}%`);
  if(channel)query=query.eq("channel",channel);
  const {data,error,count}=await query;
  if(error)throw new Error(error.message);
  return NextResponse.json({items:data||[],total:count??null,limit,offset});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar a fila de investigação."},{status:500})}
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as Partial<CmvQueryFilters>;
  const now=new Date(),to=isDate(body.to||"")?body.to!:now.toISOString().slice(0,10),fallback=new Date(now.getTime()-31*86400000).toISOString().slice(0,10),from=isDate(body.from||"")?body.from!:fallback;
  const filters:CmvQueryFilters={from,to,channel:body.channel||"",brand:body.brand||"",category:body.category||"",seller:body.seller||"",product:body.product||"",orderRef:body.orderRef||""};
  const {items}=await loadCmvItems(filters);
  // FIN-01 Gestão de Rentabilidade Rev01 — custo ATUAL de cada produto do período, pra
  // detecção de "aumento de custo" (compara contra o custo médio registrado nas vendas,
  // dentro de lib/cmv-intelligence.ts). Uma única consulta em lote ao Supabase — nunca ao
  // Bling — então não consome o orçamento de sub-requisições do Worker.
  const productIds=[...new Set(items.map(i=>i.product_id).filter(Boolean))];
  const currentCostByProduct=new Map<string,number>();
  if(productIds.length){
   const {data:currentCosts}=await getSupabase().from("products").select("bling_product_id,cost").in("bling_product_id",productIds);
   for(const row of currentCosts||[])if(row.cost>0)currentCostByProduct.set(row.bling_product_id,Number(row.cost));
  }
  const candidates=detectOccurrences(items,{periodStart:from,periodEnd:to,dataSource:"bling_cmv_sync"},currentCostByProduct);
  if(!candidates.length){
   await logAudit({user:user.name,action:"cmv.occurrences_sync",target:`${from}..${to}`,detail:"0 ocorrência(s) detectada(s) no período"});
   return NextResponse.json({ok:true,created:0,updated:0,total:0});
  }

  const supabase=getSupabase();
  const syncRunId=crypto.randomUUID();
  const result=await syncCmvOccurrences(supabase,candidates,user.name,syncRunId);
  if(result.unavailable){
   await logAudit({user:user.name,action:"cmv.occurrences_sync_blocked",target:`${from}..${to}`,detail:`${result.total} ocorrência(s) detectada(s), gravação bloqueada — RPC transacional não aplicada`});
   return NextResponse.json({error:RPC_UNAVAILABLE_MSG,unavailable:true},{status:503});
  }
  const {created,updated,total,viaRpc}=result;
  await logAudit({user:user.name,action:"cmv.occurrences_sync",target:`${from}..${to}`,detail:`${created} nova(s), ${updated} atualizada(s) de ${total} detectada(s)`});
  return NextResponse.json({ok:true,created,updated,total,viaRpc});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível atualizar a fila de investigação."},{status:500})}
}

export async function PATCH(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const id=Number(body.id);
  if(!id)return NextResponse.json({error:"Informe o id."},{status:400});
  let status:string|null=null;
  if(body.status!==undefined){
   status=String(body.status);
   if(!VALID_STATUS.includes(status))return NextResponse.json({error:"Status inválido."},{status:400});
  }
  const responsible=body.responsible!==undefined?String(body.responsible).trim():null;
  const note=typeof body.note==="string"?body.note.trim():null;
  if(responsible&&responsible.length>200)return NextResponse.json({error:"Nome do responsável é longo demais (máx. 200 caracteres)."},{status:400});
  if(note&&note.length>MAX_NOTE_LEN)return NextResponse.json({error:`Nota é longa demais (máx. ${MAX_NOTE_LEN} caracteres).`},{status:400});
  if(status===null&&responsible===null&&!note)return NextResponse.json({error:"Nenhuma alteração informada."},{status:400});

  const result=await updateCmvOccurrence(getSupabase(),id,{status,responsible,actor:user.name,note});
  if(result.unavailable)return NextResponse.json({error:RPC_UNAVAILABLE_MSG,unavailable:true},{status:503});
  if(result.notFound)return NextResponse.json({error:"Ocorrência não encontrada."},{status:404});
  if(result.noChange)return NextResponse.json({error:"Nenhuma alteração informada."},{status:400});
  await logAudit({user:user.name,action:"cmv.occurrence_update",target:String(id),detail:[status?`status → ${status}`:"",responsible!==null?`responsável → ${responsible||"(removido)"}`:"",note||""].filter(Boolean).join(" · ")});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível atualizar a ocorrência."},{status:500})}
}
