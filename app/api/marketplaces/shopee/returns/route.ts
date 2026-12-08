import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {getShopeeConfig,shopeeRequest} from "../../../../../lib/shopee";
import {mapShopeeReturn} from "../../../../../lib/returns-mapping";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const num=(v:unknown)=>Number(v)||0;
const iso=(unixSeconds:unknown)=>num(unixSeconds)?new Date(num(unixSeconds)*1000).toISOString():null;

class Budget{spent=0;constructor(private cap:number){}get ok(){return this.spent<this.cap}use(){this.spent++}}

// DEV-01 (FG-CL-004, Missão 2) — leitura paginada de devoluções Shopee via
// GET /api/v2/returns/get_return_list (confirmado na documentação oficial do Shopee Open
// Platform, open.shopee.com/documents/v2/v2.returns.get_return_list — não um palpite). Rota
// nova: nenhuma versão anterior desta rota existia em nenhuma branch deste repositório (causa
// real do HTTP 404 reportado pelo Pantera — não era bug de implantação/roteamento, o endpoint
// nunca tinha sido criado). Somente leitura: nenhuma chamada de escrita (confirm/dispute/offer/
// accept_offer) é feita aqui.
//
// Contrato de query mantém exatamente os nomes que o ensaio do Pantera já usou
// (shopee-returns-read.json): expectedEnvironment, expectedPartnerId, expectedShopId, from, to,
// page, pageSize — pra o mesmo teste de homologação já escrito funcionar sem reescrever.
export async function GET(request:Request){
 try{
  await requirePermission("relatorios_cmv");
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
  let from=Number(url.searchParams.get("from"))||to-15*86400;
  const maxRangeClamped=to-from>15*86400;
  if(maxRangeClamped)from=to-15*86400; // limite documentado da Shopee: no máximo 15 dias por chamada
  const timeField=url.searchParams.get("timeField")==="create"?"create":"update";
  const status=url.searchParams.get("status")||undefined;
  const pageSize=Math.min(100,Number(url.searchParams.get("pageSize"))||40);
  const startPage=Math.max(0,Number(url.searchParams.get("page"))||0);

  const budget=new Budget(30);
  const query:Record<string,string|number>={page_size:pageSize,[`${timeField}_time_from`]:from,[`${timeField}_time_to`]:to};
  if(status)query.status=status;

  const returns:AnyRecord[]=[];
  let pageNo=startPage,more=true,pagesFetched=0;
  while(more&&budget.ok){
   budget.use();pagesFetched++;
   const result=await shopeeRequest("/api/v2/returns/get_return_list",{query:{...query,page_no:pageNo}}) as AnyRecord;
   const response=record(result.response);
   const batch=list(response.return).map(record);
   returns.push(...batch);
   more=Boolean(response.more)&&batch.length>0;
   pageNo++;
  }

  const cases=returns.map(r=>mapShopeeReturn(r,config.shopId));

  return NextResponse.json({
   ok:true,
   coverage:{
    platform:"shopee",account_id:config.shopId,
    status:budget.ok?"complete":"partial",
    open_returns_total:returns.length,
    source:"shopee.get_return_list",
    window:{time_field:timeField,from:iso(from),to:iso(to),clamped_to_15_days:maxRangeClamped},
    limitations:budget.ok?[]:["Orçamento de sub-requisições desta execução esgotado antes de esgotar as páginas — resultado parcial, não total real."],
   },
   cases,
   pagesFetched,
   truncated:!budget.ok,
  });
 }catch(error){return NextResponse.json({ok:false,error:error instanceof Error?error.message:"Não foi possível consultar devoluções na Shopee."},{status:500})}
}
