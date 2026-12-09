import {NextResponse} from "next/server";
import {verifyOpenClawRequest,isDuplicateOpenClawNote} from "../../../../../lib/openclaw";
import {logAudit} from "../../../../../lib/audit";
import {getSupabase} from "../../../../../lib/supabase";

/** FG-CL-005 Entrega 2 — contrato de integração com o OpenClaw (agentes Pantera e Senhor
 *  Barriga). Ver docs/CONTRATO-OPENCLAW.md para o contrato completo (payloads, exemplos,
 *  limites). Resumo das garantias de segurança desta rota:
 *  - Autenticação por segredo compartilhado (Authorization: Bearer), nunca por sessão de
 *    usuário — este é um contrato agente-a-agente, não uma sessão de pessoa logada.
 *  - GET é só leitura das ocorrências já na fila (nunca expõe dado fora dela).
 *  - POST só ACRESCENTA uma nota auditável (diagnóstico/sugestão) ao histórico da
 *    ocorrência — nunca muda status, responsável ou qualquer dado comercial. Mudar
 *    status/responsável continua exclusivo da rota humana
 *    (app/api/marketplaces/bling/cmv/occurrences/route.ts PATCH), por decisão explícita
 *    da Entrega 2: "não permitir alteração comercial automática nesta etapa". */
export async function GET(request:Request){
 if(!verifyOpenClawRequest(request))return NextResponse.json({error:"Não autorizado."},{status:401});
 try{
  const url=new URL(request.url);
  const status=url.searchParams.get("status")||"",classification=url.searchParams.get("classification")||"";
  let query=getSupabase().from("cmv_occurrences").select("*").order("updated_at",{ascending:false}).limit(500);
  if(status)query=query.eq("status",status);
  if(classification)query=query.eq("classification",classification);
  const {data,error}=await query;
  if(error)throw new Error(error.message);
  return NextResponse.json({items:data||[]});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar as ocorrências."},{status:500})}
}

export async function POST(request:Request){
 if(!verifyOpenClawRequest(request))return NextResponse.json({error:"Não autorizado."},{status:401});
 try{
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const id=Number(body.id);
  const agent=String(body.agent||"").trim();
  const note=String(body.note||"").trim();
  const diagnosis=typeof body.diagnosis==="string"?body.diagnosis.trim():"";
  const suggestedAction=typeof body.suggestedAction==="string"?body.suggestedAction.trim():"";
  if(!id)return NextResponse.json({error:"Informe o id da ocorrência."},{status:400});
  if(!agent)return NextResponse.json({error:"Informe o agente (ex.: pantera, senhor_barriga)."},{status:400});
  if(!note&&!diagnosis&&!suggestedAction)return NextResponse.json({error:"Informe nota, diagnóstico ou sugestão."},{status:400});

  const supabase=getSupabase();
  const {data:existing,error:fetchError}=await supabase.from("cmv_occurrences").select("*").eq("id",id).single();
  if(fetchError||!existing)return NextResponse.json({error:"Ocorrência não encontrada."},{status:404});

  const nowIso=new Date().toISOString();
  const parts=[note,diagnosis?`diagnóstico sugerido: ${diagnosis}`:"",suggestedAction?`ação sugerida: ${suggestedAction}`:""].filter(Boolean);
  const noteText=parts.join(" · ");
  const existingHistory=Array.isArray(existing.history)?existing.history as {by?:string;note?:string}[]:[];
  if(isDuplicateOpenClawNote(existingHistory,agent,noteText)){
   return NextResponse.json({ok:true,duplicate:true});
  }
  const history=[...existingHistory,{at:nowIso,event:"nota_openclaw",by:`openclaw:${agent}`,note:noteText}];
  // Status e responsável NUNCA são tocados aqui — só o histórico ganha a nota auditável.
  const {error}=await supabase.from("cmv_occurrences").update({history,updated_at:nowIso}).eq("id",id);
  if(error)throw new Error(error.message);
  await logAudit({user:`openclaw:${agent}`,action:"cmv.occurrence_openclaw_note",target:String(id),detail:noteText});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível registrar a nota."},{status:500})}
}
