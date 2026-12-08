import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {blingApi} from "../../../../../lib/bling";
import {logAudit} from "../../../../../lib/audit";
import {fetchAllRows,getSupabase} from "../../../../../lib/supabase";
import {Budget,costLookup,type CostInfo} from "../cmv/route";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const num=(v:unknown)=>Number(v)||0;
const text=(v:unknown)=>String(v??"").trim();

/** Terceira tentativa de custo, depois de "custo próprio" e "soma dos componentes do kit"
 *  (ambas em costLookup): produto nunca teve custo de fornecedor cadastrado no Bling, mas
 *  pode já ter sido comprado — o Bling calcula um "preço da última compra" pra esses casos
 *  (visto no relatório Visão Financeira do Estoque), lendo o valor unitário da nota de
 *  entrada mais recente que contém o produto. A API v3 não expõe esse campo pronto, então
 *  isso varre notas fiscais de entrada (mais recentes primeiro) até achar cada produto
 *  pendente ou estourar o orçamento — fica incompleto se a compra for antiga demais pra
 *  caber nas páginas varridas numa execução; completa nas próximas rodadas (mesmo loop de
 *  "rounds" que a tela já usa pro recálculo de kits).
 *  Orçamento curto de propósito: cada nota custa 1 chamada, e o restante do orçamento real
 *  de 50 sub-requisições já foi usado por fetchAllRows, costLookup e os updates no Supabase.*/
async function nfeLastPurchaseCosts(productIds:Set<string>,budget:Budget):Promise<Map<string,number>>{
 const found=new Map<string,number>();
 let page=1;
 while(productIds.size&&budget.ok&&page<=20){
  budget.use();
  let notes:AnyRecord[];
  try{notes=list((await blingApi(`/nfe?tipo=0&pagina=${page}&limite=100`)).data).map(record)}catch{break}
  if(!notes.length)break;
  for(const n of notes){
   if(!productIds.size||!budget.ok)break;
   budget.use();
   let detail:AnyRecord;
   try{detail=record((await blingApi(`/nfe/${text(n.id)}`)).data)}catch{continue}
   for(const item of list(detail.itens).map(record)){
    const pid=text(record(item.produto).id);
    if(pid&&productIds.has(pid)){
     const cost=num(item.valorUnitario||item.valor);
     if(cost>0){found.set(pid,cost);productIds.delete(pid)}
    }
   }
  }
  if(notes.length<100)break;
  page++;
 }
 return found;
}

/** Kits (formato "E" no Bling) não guardam custo no próprio registro — o valor real é a
 *  soma dos componentes da estrutura (ver costLookup em cmv/route.ts). Vendas sincronizadas
 *  antes desse ajuste ficaram com custo 0 pra sempre, porque o sync normal não revisita
 *  quem já está no banco. Esta é uma correção de migração pontual (venda nova já calcula
 *  certo na hora) — só a rota manual usa, não entra no cron automático. */
export async function backfillCost(from?:string,to?:string){
 // Cap mais conservador que os outros backfills: um kit pode gastar 1 chamada pro
 // produto pai + 1 por componente (visto na prática: até 5), e a listagem inicial de
 // product_id pendentes (fetchAllRows) já gasta chamadas fora deste orçamento — margem
 // maior evita estourar o teto real de 50 sub-requisições do Worker.
 const budget=new Budget(20);
 const supabase=getSupabase();

 const pendingRows=await fetchAllRows<{product_id:string}>((from_,to_)=>{
  let query=supabase.from("cmv_sales").select("product_id").eq("cost",0).neq("product_id","").range(from_,to_);
  if(from)query=query.gte("sale_date",from);
  if(to)query=query.lte("sale_date",to);
  return query;
 });
 const productIds=[...new Set(pendingRows.map(r=>r.product_id))];

 const cache=new Map<string,CostInfo>();
 let updated=0;const failed:{productId:string;error:string}[]=[];
 for(const productId of productIds){
  if(!budget.ok)break;
  try{
   const info=await costLookup(productId,cache,budget);
   if(info.cost>0){
    const {error}=await supabase.from("cmv_sales").update({cost:info.cost,cost_estimated:true}).eq("product_id",productId).eq("cost",0);
    if(error)throw new Error(error.message);
    updated++;
   }
  }catch(error){failed.push({productId,error:error instanceof Error?error.message:"erro desconhecido"})}
 }

 let fromPurchaseHistory=0;
 const failedIds=new Set(failed.map(f=>f.productId));
 const stillZero=new Set(productIds.filter(id=>!failedIds.has(id)&&(cache.get(id)?.cost??0)<=0));
 if(stillZero.size){
  const nfeBudget=new Budget(10);
  const purchaseCosts=await nfeLastPurchaseCosts(stillZero,nfeBudget);
  for(const [productId,cost] of purchaseCosts){
   try{
    const {error}=await supabase.from("cmv_sales").update({cost,cost_estimated:true}).eq("product_id",productId).eq("cost",0);
    if(error)throw new Error(error.message);
    updated++;fromPurchaseHistory++;
   }catch(error){failed.push({productId,error:error instanceof Error?error.message:"erro desconhecido"})}
  }
 }

 const remaining=productIds.length-updated-failed.length;
 return {pending:productIds.length,updated,fromPurchaseHistory,truncated:remaining>0,remaining,failed};
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as {from?:string;to?:string};
  const result=await backfillCost(body.from,body.to);
  await logAudit({user:user.name,action:"cmv.cost_backfill",target:`${result.pending} produto(s) pendentes`,detail:`${result.updated} atualizados${result.remaining>0?` · ${result.remaining} restando`:""}`});
  return NextResponse.json({ok:true,...result});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível recalcular os custos."},{status:500})}
}
