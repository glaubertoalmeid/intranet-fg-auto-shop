import {NextResponse} from "next/server";
import {canAccess,currentUser} from "../../../../lib/auth";
import {logAudit} from "../../../../lib/audit";
import {getSupabase} from "../../../../lib/supabase";

const text=(v:unknown)=>String(v??"").trim();

/** Esta tabela/rota agora serve dois módulos — Inteligência Comercial (relatorios_cmv) e a
 *  "central de atenção" de estoque dentro de Gestão de Suprimentos (produtos). Qualquer uma
 *  das duas permissões basta; requirePermission (uma permissão só) não serve mais aqui. */
async function requireActionPlanAccess(){
 const user=await currentUser();
 if(!user)throw new Response("Não autenticado",{status:401});
 if(!canAccess(user,"relatorios_cmv")&&!canAccess(user,"produtos"))throw new Response("Sem permissão",{status:403});
 return user;
}

/** Etapa 8 — Plano de ação. Cada linha tem problema/evidência/ação/indicador, conforme
 *  pedido explicitamente no plano ("Cada recomendação terá: problema identificado,
 *  evidência, ação proposta, prioridade e indicador para acompanhar"). Pode nascer de uma
 *  oportunidade da Etapa 6 (bling_product_id/opportunity_type preenchidos) ou ser criada
 *  solta pela equipe.
 *
 *  Sprint 02 (Estoque Inteligente) reaproveita esta mesma tabela/rota pra sua "central de
 *  atenção" de estoque, em vez de criar uma fila paralela — só com domain='estoque'
 *  (gerado por app/api/stock-intelligence/detect) em vez de 'comercial' (Etapa 8, como já
 *  era). `?domain=estoque` filtra; sem o parâmetro, devolve tudo, exatamente como antes. */
export async function GET(request:Request){
 try{
  await requireActionPlanAccess();
  const domain=new URL(request.url).searchParams.get("domain");
  let query=getSupabase().from("action_plan").select("*").order("created_at",{ascending:false});
  if(domain==="estoque"||domain==="comercial")query=query.eq("domain",domain);
  const {data,error}=await query;
  if(error)throw new Error(error.message);
  return NextResponse.json({items:data||[]});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar o plano de ação."},{status:500})}
}

export async function POST(request:Request){
 try{
  const user=await requireActionPlanAccess();
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const title=text(body.title);
  if(!title)return NextResponse.json({error:"Informe o título."},{status:400});
  const row={
   title,problem:text(body.problem),evidence:text(body.evidence),action:text(body.action),indicator:text(body.indicator),
   priority:["alta","média","baixa"].includes(text(body.priority))?text(body.priority):"média",
   status:"pendente",responsible:text(body.responsible),
   bling_product_id:text(body.blingProductId),opportunity_type:text(body.opportunityType),
   created_by:user.name,
  };
  const {data,error}=await getSupabase().from("action_plan").insert(row).select("id").single();
  if(error)throw new Error(error.message);
  await logAudit({user:user.name,action:"intelligence.action_plan_create",target:title,detail:row.responsible?`responsável: ${row.responsible}`:""});
  return NextResponse.json({ok:true,id:data.id},{status:201});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível criar a ação."},{status:500})}
}

export async function PATCH(request:Request){
 try{
  const user=await requireActionPlanAccess();
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const id=Number(body.id);
  if(!id)return NextResponse.json({error:"Informe o id."},{status:400});
  const updates:Record<string,unknown>={updated_at:new Date().toISOString()};
  if(body.status!==undefined&&["pendente","em_andamento","concluido"].includes(text(body.status)))updates.status=text(body.status);
  if(body.responsible!==undefined)updates.responsible=text(body.responsible);
  if(body.priority!==undefined&&["alta","média","baixa"].includes(text(body.priority)))updates.priority=text(body.priority);
  // Histórico de acompanhamento (OS Sprint 02, item 5) — só registrado quando algo muda de
  // fato (status/responsável) ou a pessoa escreveu uma nota; não registra toda vez que só o
  // priority muda sozinho, pra não poluir o histórico de linhas antigas (Etapa 8) que nunca
  // tiveram esse campo.
  const note=text(body.note);
  if(updates.status!==undefined||updates.responsible!==undefined||note){
   const {data:current}=await getSupabase().from("action_plan").select("history,status,responsible").eq("id",id).maybeSingle();
   const parts:string[]=[];
   if(updates.status!==undefined&&updates.status!==current?.status)parts.push(`status → ${updates.status}`);
   if(updates.responsible!==undefined&&updates.responsible!==current?.responsible)parts.push(`responsável → ${updates.responsible||"(removido)"}`);
   if(note)parts.push(note);
   if(parts.length){
    const history=[...(Array.isArray(current?.history)?current!.history:[]),{at:new Date().toISOString(),event:"atualizada",by:user.name,note:parts.join(" · ")}];
    updates.history=history;
   }
  }
  const {error}=await getSupabase().from("action_plan").update(updates).eq("id",id);
  if(error)throw new Error(error.message);
  await logAudit({user:user.name,action:"intelligence.action_plan_update",target:String(id),detail:JSON.stringify(updates)});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível atualizar a ação."},{status:500})}
}
