import {NextResponse} from "next/server";
import {isAllowedOpenClawAgent,identifyOpenClawAgent,isDuplicateOpenClawNote} from "../../../../../lib/openclaw";
import {logAudit} from "../../../../../lib/audit";
import {getSupabase} from "../../../../../lib/supabase";

const VALID_STATUS=["pendente","em_andamento","concluido"];
const VALID_PRIORITY=["alta","média","baixa"];
const MAX_FIELD_LEN=2000,MAX_PAGE_SIZE=200,DEFAULT_PAGE_SIZE=100;

/** FG-GESTAO-SUPRIMENTOS Sprint 02, item 7 — addendum ao contrato OpenClaw (ver
 *  docs/CONTRATO-OPENCLAW.md) cobrindo a "central de atenção" de estoque (action_plan,
 *  domain='estoque'), gerada por app/api/stock-intelligence/detect. Mesma autenticação e
 *  mesma régua de permissões do contrato original — ver esse arquivo pros detalhes de cada
 *  mecanismo (allow-list, credencial dedicada opcional, limites de tamanho de campo):
 *  - GET é só leitura, paginada, nunca expõe nada fora de action_plan/domain=estoque.
 *  - POST só ACRESCENTA uma nota ao histórico — nunca muda status/responsible (ignorado
 *    silenciosamente se enviado), e nunca é usado pra aprovar/executar nenhuma ação
 *    comercial (publicar anúncio, mudar preço, criar pedido de compra) — a OS é explícita:
 *    "autonomia do Pantera será de leitura, análise, recomendação e acompanhamento, não
 *    execução", nesta etapa.
 *  Diferença deliberada do endpoint original: a gravação da nota aqui é read-then-write
 *  (sem a RPC transacional com lock de linha que cmv_occurrences tem) — aceitável porque o
 *  volume de escrita esperado nesta fila é baixo; a proteção contra nota duplicada (mesmo
 *  texto, mesmo agente, última entrada) continua valendo igual. */
export async function GET(request:Request){
 // Aceita tanto o segredo compartilhado quanto uma credencial dedicada por agente (quando/se
 // provisionada) — mesmo ajuste de app/api/integrations/openclaw/occurrences/route.ts.
 if(!identifyOpenClawAgent(request).authenticated)return NextResponse.json({error:"Não autorizado."},{status:401});
 try{
  const url=new URL(request.url);
  const status=url.searchParams.get("status")||"",priority=url.searchParams.get("priority")||"";
  if(status&&!VALID_STATUS.includes(status))return NextResponse.json({error:"Status inválido."},{status:400});
  if(priority&&!VALID_PRIORITY.includes(priority))return NextResponse.json({error:"Prioridade inválida."},{status:400});
  const limitParam=Number(url.searchParams.get("limit"));
  const offsetParam=Number(url.searchParams.get("offset"));
  const limit=Number.isFinite(limitParam)&&limitParam>0?Math.min(limitParam,MAX_PAGE_SIZE):DEFAULT_PAGE_SIZE;
  const offset=Number.isFinite(offsetParam)&&offsetParam>0?offsetParam:0;
  // Ordenado por capital imobilizado (maior primeiro) — OS item 7: "priorizar oportunidades
  // pelo capital imobilizado". nullsFirst:false pra capital nulo (não calculável) nunca
  // aparecer antes de um valor real.
  let query=getSupabase().from("action_plan").select("*",{count:"exact"}).eq("domain","estoque").order("capital_tied_up",{ascending:false,nullsFirst:false}).range(offset,offset+limit-1);
  if(status)query=query.eq("status",status);
  if(priority)query=query.eq("priority",priority);
  const {data,error,count}=await query;
  if(error)throw new Error(error.message);
  return NextResponse.json({items:data||[],total:count??null,limit,offset});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar os alertas de estoque."},{status:500})}
}

export async function POST(request:Request){
 const identity=identifyOpenClawAgent(request);
 if(!identity.authenticated)return NextResponse.json({error:"Não autorizado."},{status:401});
 try{
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const id=Number(body.id);
  const agentRaw=String(body.agent||"").trim();
  const note=String(body.note||"").trim();
  const recommendation=typeof body.recommendation==="string"?body.recommendation.trim():"";
  if(!id||!Number.isFinite(id))return NextResponse.json({error:"Informe o id do alerta."},{status:400});

  let agent:string;
  if(identity.viaDedicatedCredential&&identity.agent){
   agent=identity.agent;
   if(agentRaw&&agentRaw.toLowerCase()!==agent)return NextResponse.json({error:`A credencial usada identifica o agente "${agent}", mas o corpo informou "${agentRaw}". Remova o campo "agent" ou corrija-o.`},{status:400});
  }else{
   if(!agentRaw)return NextResponse.json({error:"Informe o agente (ex.: pantera, senhor_barriga)."},{status:400});
   if(!isAllowedOpenClawAgent(agentRaw))return NextResponse.json({error:`Agente "${agentRaw}" não está na lista de agentes autorizados deste contrato.`},{status:403});
   agent=agentRaw.toLowerCase();
  }
  if(!note&&!recommendation)return NextResponse.json({error:"Informe nota ou recomendação."},{status:400});
  for(const [field,value] of [["note",note],["recommendation",recommendation]] as const){
   if(value.length>MAX_FIELD_LEN)return NextResponse.json({error:`Campo "${field}" é longo demais (máx. ${MAX_FIELD_LEN} caracteres).`},{status:400});
  }
  const noteText=[note,recommendation?`recomendação: ${recommendation}`:""].filter(Boolean).join(" · ");

  const supabase=getSupabase();
  const {data:row,error:readError}=await supabase.from("action_plan").select("id,domain,history").eq("id",id).maybeSingle();
  if(readError)throw new Error(readError.message);
  if(!row||row.domain!=="estoque")return NextResponse.json({error:"Alerta de estoque não encontrado."},{status:404});
  const by=`openclaw:${agent}`;
  if(isDuplicateOpenClawNote(row.history,agent,noteText))return NextResponse.json({ok:true,duplicate:true});
  const history=[...(Array.isArray(row.history)?row.history:[]),{at:new Date().toISOString(),event:"nota_openclaw",by,note:noteText}];
  const {error:updateError}=await supabase.from("action_plan").update({history,updated_at:new Date().toISOString()}).eq("id",id);
  if(updateError)throw new Error(updateError.message);
  await logAudit({user:by,action:"stock_intelligence.occurrence_openclaw_note",target:String(id),detail:`${noteText}${identity.viaDedicatedCredential?"":" · identidade via allow-list (sem credencial dedicada)"}`});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível registrar a nota."},{status:500})}
}
