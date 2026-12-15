import {NextResponse} from "next/server";
import {isAllowedOpenClawAgent,identifyOpenClawAgent} from "../../../../../lib/openclaw";
import {logAudit} from "../../../../../lib/audit";
import {getSupabase} from "../../../../../lib/supabase";
import {appendOpenClawNote} from "../../../../../lib/cmv-occurrences-store";

const VALID_STATUS=["aberta","em_investigacao","aprovada","rejeitada","resolvida"];
const VALID_CLASSIFICATION=["negativa_confirmada","negativa_provisoria","abaixo_piso","abaixo_ideal","custo_ausente","custo_estimado","taxa_pendente","inconsistencia_financeira","recorrencia_sku_canal"];
const MAX_FIELD_LEN=2000,MAX_PAGE_SIZE=200,DEFAULT_PAGE_SIZE=100;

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
 // Aceita tanto o segredo compartilhado quanto uma credencial dedicada por agente (quando/se
 // provisionada) — ver identifyOpenClawAgent em lib/openclaw.ts. Antes, só o segredo
 // compartilhado funcionava aqui, mesmo já existindo suporte a credencial dedicada no POST.
 if(!identifyOpenClawAgent(request).authenticated)return NextResponse.json({error:"Não autorizado."},{status:401});
 try{
  const url=new URL(request.url);
  const status=url.searchParams.get("status")||"",classification=url.searchParams.get("classification")||"";
  if(status&&!VALID_STATUS.includes(status))return NextResponse.json({error:"Status inválido."},{status:400});
  if(classification&&!VALID_CLASSIFICATION.includes(classification))return NextResponse.json({error:"Classificação inválida."},{status:400});
  const limitParam=Number(url.searchParams.get("limit"));
  const offsetParam=Number(url.searchParams.get("offset"));
  const limit=Number.isFinite(limitParam)&&limitParam>0?Math.min(limitParam,MAX_PAGE_SIZE):DEFAULT_PAGE_SIZE;
  const offset=Number.isFinite(offsetParam)&&offsetParam>0?offsetParam:0;
  let query=getSupabase().from("cmv_occurrences").select("*",{count:"exact"}).order("updated_at",{ascending:false}).range(offset,offset+limit-1);
  if(status)query=query.eq("status",status);
  if(classification)query=query.eq("classification",classification);
  const {data,error,count}=await query;
  if(error)throw new Error(error.message);
  return NextResponse.json({items:data||[],total:count??null,limit,offset});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar as ocorrências."},{status:500})}
}

export async function POST(request:Request){
 // Identidade vem da autenticação, nunca só do corpo — ver identifyOpenClawAgent. Com segredo
 // dedicado configurado por agente, `identity.agent` já vem resolvido e viaDedicatedCredential é
 // true; sem isso (modo de hoje, nenhuma credencial dedicada provisionada), identity.agent vem
 // null e o `agent` do corpo ainda decide a identidade, restrito à allow-list — ver
 // docs/CONTRATO-OPENCLAW.md pra essa distinção ser honesta com quem audita o contrato.
 const identity=identifyOpenClawAgent(request);
 if(!identity.authenticated)return NextResponse.json({error:"Não autorizado."},{status:401});
 try{
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const id=Number(body.id);
  const agentRaw=String(body.agent||"").trim();
  const note=String(body.note||"").trim();
  const diagnosis=typeof body.diagnosis==="string"?body.diagnosis.trim():"";
  const suggestedAction=typeof body.suggestedAction==="string"?body.suggestedAction.trim():"";
  if(!id||!Number.isFinite(id))return NextResponse.json({error:"Informe o id da ocorrência."},{status:400});

  let agent:string;
  if(identity.viaDedicatedCredential&&identity.agent){
   agent=identity.agent;
   if(agentRaw&&agentRaw.toLowerCase()!==agent)return NextResponse.json({error:`A credencial usada identifica o agente "${agent}", mas o corpo informou "${agentRaw}". Remova o campo "agent" ou corrija-o.`},{status:400});
  }else{
   if(!agentRaw)return NextResponse.json({error:"Informe o agente (ex.: pantera, senhor_barriga)."},{status:400});
   if(!isAllowedOpenClawAgent(agentRaw))return NextResponse.json({error:`Agente "${agentRaw}" não está na lista de agentes autorizados deste contrato.`},{status:403});
   agent=agentRaw.toLowerCase();
  }
  if(!note&&!diagnosis&&!suggestedAction)return NextResponse.json({error:"Informe nota, diagnóstico ou sugestão."},{status:400});
  for(const [field,value] of [["note",note],["diagnosis",diagnosis],["suggestedAction",suggestedAction]] as const){
   if(value.length>MAX_FIELD_LEN)return NextResponse.json({error:`Campo "${field}" é longo demais (máx. ${MAX_FIELD_LEN} caracteres).`},{status:400});
  }

  const parts=[note,diagnosis?`diagnóstico sugerido: ${diagnosis}`:"",suggestedAction?`ação sugerida: ${suggestedAction}`:""].filter(Boolean);
  const noteText=parts.join(" · ");
  const result=await appendOpenClawNote(getSupabase(),id,`openclaw:${agent}`,noteText);
  if(result.unavailable)return NextResponse.json({error:"Gravação concorrente-segura ainda não disponível nesta instância (migração transacional pendente de aplicação em produção). Nenhuma nota foi gravada.",unavailable:true},{status:503});
  if(result.notFound)return NextResponse.json({error:"Ocorrência não encontrada."},{status:404});
  if(result.duplicate)return NextResponse.json({ok:true,duplicate:true});
  await logAudit({user:`openclaw:${agent}`,action:"cmv.occurrence_openclaw_note",target:String(id),detail:`${noteText}${identity.viaDedicatedCredential?"":" · identidade via allow-list (sem credencial dedicada)"}`});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível registrar a nota."},{status:500})}
}
