import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {getShopeeConfig,shopeeRequest} from "../../../../../lib/shopee";
import {mapShopeeReturn} from "../../../../../lib/returns-mapping";
import {buildTimeWindows} from "../../../../../lib/shopee-returns-pagination";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const num=(v:unknown)=>Number(v)||0;
const iso=(unixSeconds:unknown)=>num(unixSeconds)?new Date(num(unixSeconds)*1000).toISOString():null;
const WINDOW_SECONDS=15*86400; // teto documentado da Shopee: create_time_from/to e update_time_from/to não podem exceder 15 dias

class Budget{spent=0;constructor(private cap:number){}get ok(){return this.spent<this.cap}use(){this.spent++}}

// DEV-01 (FG-CL-004, Missão 2) — leitura paginada de devoluções Shopee via
// GET /api/v2/returns/get_return_list (confirmado na documentação oficial do Shopee Open
// Platform, open.shopee.com/documents/v2/v2.returns.get_return_list). Rota nova: busca
// exaustiva em todo o histórico Git (todas as branches, reflog e objetos soltos verificados)
// confirmou que ela nunca existiu neste repositório — o HTTP 404 relatado pelo Pantera era o
// endpoint inexistente, não falha de deploy/roteamento. Não foi possível confirmar o que a
// análise anterior do OpenClaw observou fora deste repositório (ferramenta/processo externo);
// dentro deste repositório a ausência é um fato verificado, não uma hipótese. Somente leitura.
//
// CORREÇÃO (revisão ChatGPT Work, 08/12/2026) — pontos endereçados nesta versão:
// 1. Paginação integral: a entrega anterior cobria só uma janela de ≤15 dias (limite real da
//    Shopee, confirmado no Error Codes da doc: "The period between update_time_from and
//    update_time_to must not more than 15 days"). Agora o intervalo [from,to] pedido pelo
//    chamador é dividido em múltiplas janelas de ≤15 dias, percorridas da mais recente pra mais
//    antiga, cada uma paginada integralmente — cobrindo intervalos maiores que 15 dias em várias
//    chamadas à API da Shopee dentro do mesmo orçamento de sub-requisições.
// 2. Devoluções antigas ainda abertas: ao permitir um `from` arbitrariamente antigo (não só os
//    últimos 15 dias), esta rota consegue alcançar devoluções abertas há muito tempo, limitada
//    apenas pelo orçamento de sub-requisições do Worker — ver `remaining_from` abaixo para
//    continuação quando o orçamento não alcança todo o intervalo pedido.
// 3. Erros parciais: antes, uma falha em qualquer página fazia a rota inteira retornar HTTP 500,
//    descartando as páginas já obtidas. Agora cada chamada é isolada em try/catch — uma falha
//    interrompe só a janela corrente, preserva os casos já coletados e é reportada em
//    `coverage.limitations`, nunca mascarada como "0 devoluções".
export async function GET(request:Request){
 try{
  await requirePermission("devolucoes");
  const url=new URL(request.url);
  const config=await getShopeeConfig();
  if(!config.partnerId||!config.shopId)return NextResponse.json({ok:false,error:"Shopee não conectada."},{status:400});

  // Validação de identidade — confere a loja/ambiente realmente conectados contra o que o
  // chamador espera, em vez de assumir que "conectado" significa "a loja certa" (a mesma lição
  // já registrada: não usar flags connected como prova).
  const expectedEnvironment=url.searchParams.get("expectedEnvironment");
  const expectedPartnerId=url.searchParams.get("expectedPartnerId");
  const expectedShopId=url.searchParams.get("expectedShopId");
  const identityMismatch:string[]=[];
  if(expectedEnvironment&&expectedEnvironment!==config.environment)identityMismatch.push(`environment esperado=${expectedEnvironment}, conectado=${config.environment}`);
  if(expectedPartnerId&&expectedPartnerId!==config.partnerId)identityMismatch.push(`partnerId esperado=${expectedPartnerId}, conectado=${config.partnerId}`);
  if(expectedShopId&&expectedShopId!==config.shopId)identityMismatch.push(`shopId esperado=${expectedShopId}, conectado=${config.shopId}`);
  if(identityMismatch.length)return NextResponse.json({ok:false,error:"Identidade da loja não confere com o esperado.",identityMismatch},{status:409});

  const now=Math.floor(Date.now()/1000);
  const to=Number(url.searchParams.get("to"))||now;
  const from=Math.min(to-1,Number(url.searchParams.get("from"))||to-WINDOW_SECONDS);
  if(from>=to)return NextResponse.json({ok:false,error:"'from' deve ser anterior a 'to'."},{status:400});
  const timeField=url.searchParams.get("timeField")==="create"?"create":"update";
  const status=url.searchParams.get("status")||undefined;
  const negotiationStatus=url.searchParams.get("negotiationStatus")||undefined;
  const sellerProofStatus=url.searchParams.get("sellerProofStatus")||undefined;
  const sellerCompensationStatus=url.searchParams.get("sellerCompensationStatus")||undefined;
  const pageSize=Math.min(100,Number(url.searchParams.get("pageSize"))||40);
  const startPage=Math.max(0,Number(url.searchParams.get("page"))||0);

  // Divide [from,to] em janelas de no máximo 15 dias, da mais recente pra mais antiga — devolve
  // primeiro o que é mais urgente de ver (casos recentes) se o orçamento não cobrir tudo.
  const windows=buildTimeWindows(from,to,WINDOW_SECONDS);

  const budget=new Budget(35);
  const byReturnSn=new Map<string,AnyRecord>();
  const pageErrors:string[]=[];
  let pagesFetched=0;
  let remainingFromWindowIndex=-1;
  let remainingFromPageNo=0;

  outer:
  for(let w=0;w<windows.length;w++){
   const win=windows[w];
   const query:Record<string,string|number>={page_size:pageSize,[`${timeField}_time_from`]:win.from,[`${timeField}_time_to`]:win.to};
   if(status)query.status=status;
   if(negotiationStatus)query.negotiation_status=negotiationStatus;
   if(sellerProofStatus)query.seller_proof_status=sellerProofStatus;
   if(sellerCompensationStatus)query.seller_compensation_status=sellerCompensationStatus;

   let pageNo=w===0?startPage:0,more=true;
   while(more){
    // Preserva a janela E a página exatas de continuação: ao parar aqui, a próxima chamada deve
    // retomar nesta mesma janela (to=windows[w].to) a partir desta mesma página, sem refazer
    // páginas já obtidas (revisão ChatGPT Work, 08/12/2026, item 2).
    if(!budget.ok){remainingFromWindowIndex=w;remainingFromPageNo=pageNo;break outer}
    budget.use();pagesFetched++;
    try{
     const result=await shopeeRequest("/api/v2/returns/get_return_list",{query:{...query,page_no:pageNo}}) as AnyRecord;
     const response=record(result.response);
     const batch=list(response.return).map(record);
     for(const r of batch){const sn=String(r.return_sn||"");if(sn)byReturnSn.set(sn,r)}
     more=Boolean(response.more)&&batch.length>0;
     pageNo++;
    }catch(error){
     pageErrors.push(`janela ${iso(win.from)}–${iso(win.to)}, página ${pageNo}: ${error instanceof Error?error.message:"erro desconhecido"}`);
     more=false; // essa janela fica incompleta, mas não aborta as demais nem descarta o que já foi coletado
    }
   }
  }

  const returns=Array.from(byReturnSn.values());
  const cases=returns.map(r=>mapShopeeReturn(r,config.shopId));
  const windowsFetched=remainingFromWindowIndex===-1?windows.length:remainingFromWindowIndex;
  const coveredFully=remainingFromWindowIndex===-1&&pageErrors.length===0;
  const coverageStatus=coveredFully?"complete":(returns.length>0||windowsFetched>0?"partial":(pageErrors.length>0?"unavailable":"partial"));
  const continueTo=remainingFromWindowIndex!==-1?windows[remainingFromWindowIndex].to:null;
  const continuePage=remainingFromWindowIndex!==-1?remainingFromPageNo:null;

  const limitations:string[]=[...pageErrors.map(e=>`Falha parcial: ${e}`)];
  if(continueTo!==null){
   limitations.push(`Orçamento de sub-requisições esgotado antes de cobrir todo o intervalo pedido — faltou cobrir de ${iso(from)} até ${iso(continueTo)}. Repita a chamada com to=${continueTo}&page=${continuePage} (mesmo from) para continuar exatamente da página onde parou, sem refazer páginas já obtidas.`);
  }
  limitations.push("Cobertura de devoluções muito antigas e sem atualização recente depende do timeField=create e de um 'from' explícito — sem isso, o padrão de 15 dias cobre só o período recente.");

  return NextResponse.json({
   ok:true,
   coverage:{
    platform:"shopee",account_id:config.shopId,
    status:coverageStatus,
    open_returns_total:returns.length,
    source:"shopee.get_return_list",
    window:{time_field:timeField,from:iso(from),to:iso(to),windows_fetched:windowsFetched,windows_total:windows.length,continue_to:continueTo,continue_page:continuePage},
    limitations,
   },
   cases,
   pagesFetched,
   truncated:continueTo!==null,
  });
 }catch(error){
  // CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 7) — ver nota equivalente na rota do
  // Mercado Livre: não converter o Response (401/403) de requirePermission genericamente em 500.
  if(error instanceof Response)return error;
  return NextResponse.json({ok:false,error:error instanceof Error?error.message:"Não foi possível consultar devoluções na Shopee."},{status:500});
 }
}
