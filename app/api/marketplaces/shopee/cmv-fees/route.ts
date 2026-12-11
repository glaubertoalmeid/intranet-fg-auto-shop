import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {logAudit} from "../../../../../lib/audit";
import {shopeeRequest} from "../../../../../lib/shopee";
import {fetchAllRows,getSupabase} from "../../../../../lib/supabase";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const num=(v:unknown)=>Number(v)||0;
const text=(v:unknown)=>String(v??"").trim();
const isDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v);

// O Bling não forma taxas.taxaComissao/custoFrete pra pedidos Shopee (vêm zerados —
// confirmado testando pedido real). Esta rota completa esses pedidos direto na API da
// Shopee, casando pelo numeroLoja do Bling (= order_sn da Shopee), gravado em
// cmv_sales.channel_order_ref no sync principal do CMV.
class Budget{spent=0;constructor(private cap:number){}get ok(){return this.spent<this.cap}use(){this.spent++}}

/** Núcleo reutilizável — chamado tanto pela rota POST (clique manual) quanto pelo cron
 *  agendado em worker/index.ts (sincronização automática, sem sessão de usuário). */
export async function syncShopeeFees(from:string,to:string,force=false){
 const budget=new Budget(38);
 const supabase=getSupabase();

 // force=true reprocessa pedidos já sincronizados — usado uma vez pra corrigir o histórico
 // depois do ajuste do frete líquido/resíduo (ver comentários abaixo); o sync normal (cron e
 // clique manual) continua só com commission=0 pra não gastar orçamento de API à toa.
 const pendingRows=await fetchAllRows<{sale_id:string;channel_order_ref:string;revenue:number}>((from_,to_)=>{
  let query=supabase.from("cmv_sales").select("sale_id,channel_order_ref,revenue").ilike("channel","%shopee%").eq("cancelled",false).gte("sale_date",from).lte("sale_date",to).range(from_,to_);
  if(!force)query=query.eq("commission",0);
  return query;
 });
 const bySaleId=new Map<string,{orderSn:string;revenue:number}>();
 for(const row of pendingRows){
  if(!row.channel_order_ref)continue;
  const entry=bySaleId.get(row.sale_id)||{orderSn:row.channel_order_ref,revenue:0};
  entry.revenue+=num(row.revenue);
  bySaleId.set(row.sale_id,entry);
 }
 const pending=[...bySaleId.entries()];

 let updated=0,cancelled=0;const failed:{orderSn:string;error:string}[]=[];
 for(const [saleId,{orderSn,revenue}] of pending){
  if(!budget.ok)break;
  budget.use();
  try{
   const escrow=await shopeeRequest("/api/v2/payment/get_escrow_detail",{query:{order_sn:orderSn}});
   const income=record(record(escrow.response).order_income);
   // actual_shipping_fee é o custo BRUTO cobrado pelo parceiro logístico — mas a Shopee
   // reembolsa boa parte (ou tudo) dele via shopee_shipping_rebate; sem descontar isso o
   // frete era contado em dobro contra o vendedor (confirmado com pedido real: frete
   // bruto 11,98, rebate 11,98, impacto líquido real = 0,00).
   const commission=num(income.commission_fee);
   const freightCost=Math.max(0,num(income.actual_shipping_fee)-num(income.shopee_shipping_rebate)-num(income.shipping_fee_discount_from_3pl));
   // otherFees como resíduo (revenue − escrow_amount − comissão − frete líquido) em vez de
   // somar campo por campo: a Shopee tem dezenas de taxas possíveis (devolução, imposto
   // cross-border, parcelamento, rateio de cupom em devolução parcial etc.) e esquecer uma
   // já causou repasse errado (pedido real: faltava "shipping_seller_protection_fee_amount"
   // de R$0,49). escrow_amount é o valor líquido que a Shopee realmente deposita — usá-lo
   // como âncora garante que o resíduo sempre bate, não importa qual taxa a Shopee aplicou.
   const escrowAmount=num(income.escrow_amount);
   const otherFees=revenue>0&&escrowAmount>0?Math.max(0,revenue-escrowAmount-commission-freightCost):num(income.service_fee)+num(income.seller_transaction_fee);
   // O Bling não reflete cancelamento/devolução feito do lado da Shopee (confirmado com
   // pedido real: Bling mostrava "Atendido" pra um pedido que a Shopee já tinha marcado
   // CANCELLED) — a própria Shopee é a fonte confiável de status pra esses pedidos.
   budget.use();
   const detail=await shopeeRequest("/api/v2/order/get_order_detail",{query:{order_sn_list:orderSn,response_optional_fields:"order_status"}}).catch(()=>null);
   const orderStatus=detail?text(list(record(detail.response).order_list).map(record)[0]?.order_status):"";
   const isCancelled=orderStatus==="CANCELLED";
   const {error}=await supabase.from("cmv_sales").update({commission,freight_cost:freightCost,other_fees:otherFees,cancelled:isCancelled}).eq("sale_id",saleId);
   budget.use();
   if(error)throw new Error(error.message);
   updated++;if(isCancelled)cancelled++;
  }catch(error){failed.push({orderSn,error:error instanceof Error?error.message:"erro desconhecido"})}
 }

 const remaining=pending.length-updated-failed.length;
 return {pending:pending.length,updated,cancelled,truncated:remaining>0,remaining,failed};
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as {from?:string;to?:string;force?:boolean};
  const now=new Date(),to=isDate(body.to||"")?body.to!:now.toISOString().slice(0,10),fallback=new Date(now.getTime()-31*86400000).toISOString().slice(0,10),from=isDate(body.from||"")?body.from!:fallback;

  try{
   const result=await syncShopeeFees(from,to,Boolean(body.force));
   const coverage=result.truncated?"[cobertura:parcial]":"[cobertura:completa]";
   await logAudit({user:user.name,action:"cmv.shopee_fees_sync",target:`${from}..${to}`,detail:`${result.updated} pedido(s) atualizados${result.cancelled?` · ${result.cancelled} cancelado(s) na Shopee (excluído do relatório)`:""}${result.remaining>0?` · ${result.remaining} restando`:""}${result.failed.length?` · falhou: ${result.failed.map(f=>`${f.orderSn} (${f.error})`).join(", ")}`:""} ${coverage}`});
   return NextResponse.json({ok:true,...result});
  }catch(error){
   const message=error instanceof Error?error.message:"Não foi possível sincronizar as taxas da Shopee.";
   await logAudit({user:user.name,action:"cmv.sync_error",target:"shopee",detail:message});
   return NextResponse.json({error:message},{status:500});
  }
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível sincronizar as taxas da Shopee."},{status:500})}
}
