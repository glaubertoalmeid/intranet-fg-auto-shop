import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {blingApi,getBlingConfig} from "../../../../../lib/bling";
import {getShopeeConfig} from "../../../../../lib/shopee";
import {getMercadoLivreConfig} from "../../../../../lib/mercado-livre";
import {logAudit} from "../../../../../lib/audit";
import {fetchAllRows,getSupabase} from "../../../../../lib/supabase";
import {getRuntimeDb} from "../../../../../db/runtime";
import {costConfidence,marginStatusOf,marginConfidenceOf,consolidateBySkuChannel,classifySourceStatus,costCoverageOf,requestedWithinSyncedWindow} from "../../../../../lib/cmv-client";
import {currentCorrectionFor,type CostCorrection} from "../../../../../lib/cost-corrections";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const num=(v:unknown)=>Number(v)||0;
const text=(v:unknown)=>String(v??"").trim();
const isDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v);
// marca/categoria do Bling às vezes vêm como string direto, às vezes como {descricao}.
// Nunca cair pro objeto cru — text(objeto) vira o literal "[object Object]" no banco.
const label=(v:unknown)=>typeof v==="string"?v.trim():text(record(v).descricao);

type CmvSaleRow={sale_id:string;item_id:string;product_id:string;sku:string;product_name:string;quantity:number;revenue:number;cost:number;cost_estimated:boolean;sale_date:string;channel:string;seller:string;brand:string;category:string;customer_name:string;commission:number;freight_cost:number;other_fees:number;channel_order_ref:string};
export type CostInfo={cost:number;brand:string;category:string};

// O Workers tem um teto de sub-requisições por execução (50 no plano gratuito da
// Cloudflare) — cada chamada ao Bling ou ao Supabase conta (D1 via binding não conta,
// mas todo fetch externo conta). O teto anterior só era checado antes de começar cada
// *venda* — um pedido com muitos itens sem custo registrado podia sozinho estourar o
// limite no meio do processamento. Agora toda chamada de rede passa por budget.use()
// e o código nunca faz uma chamada sem antes checar budget.ok.
export class Budget{
 spent=0;
 // `cap` não é mais private (ajuste da autorização condicionada de implantação, Sprint 02,
 // item 4): precisa ter exatamente o mesmo formato público de SubrequestBudget (lib/
 // subrequest-budget.ts) pra um orçamento COMPARTILHADO do cron de produtos poder ser passado
 // aqui como `sharedBudget` em syncSalesRange — TypeScript só aceita isso estruturalmente
 // (sem erro) quando nenhum membro da classe é private/protected.
 constructor(readonly cap:number){}
 get ok(){return this.spent<this.cap}
 use(){this.spent++}
}

async function componentCost(productId:string,cache:Map<string,CostInfo>,budget:Budget):Promise<number>{
 if(!budget.ok)return 0;
 budget.use();
 try{
  const p=record((await blingApi(`/produtos/${productId}`)).data);
  return num(p.precoCusto||p.custo||record(p.fornecedor).precoCusto);
 }catch{return 0}
}

export async function costLookup(productId:string,cache:Map<string,CostInfo>,budget:Budget):Promise<CostInfo>{
 const cached=cache.get(productId);if(cached)return cached;
 const info:CostInfo={cost:0,brand:"",category:""};
 if(budget.ok){
  budget.use();
  try{
   const p=record((await blingApi(`/produtos/${productId}`)).data);
   info.cost=num(p.precoCusto||p.custo||record(p.fornecedor).precoCusto);
   info.brand=label(p.marca);
   info.category=label(p.categoria);
   // Kit (formato "E") não guarda custo no próprio registro — o estoque é virtual e o
   // custo real é a soma dos componentes da estrutura (confirmado com dado real: Bling
   // devolve precoCusto:0 no kit, mas estrutura.componentes lista os produtos que formam
   // o preço). Cada componente gasta 1 chamada extra, então só segue se sobrar orçamento.
   if(info.cost<=0&&text(p.formato)==="E"){
    const componentes=list(record(p.estrutura).componentes).map(record);
    let sum=0;
    for(const comp of componentes){
     const compId=text(record(comp.produto).id);if(!compId)continue;
     if(!budget.ok)break;
     sum+=await componentCost(compId,cache,budget)*num(comp.quantidade);
    }
    if(sum>0)info.cost=sum;
   }
  }catch{/* mantém custo zerado e sinaliza estimativa */}
 }
 cache.set(productId,info);
 return info;
}

/** loja/vendedor no pedido só trazem {id} — o nome vem de endpoints à parte
 *  (/canais-venda e /vendedores). Busca cada um uma única vez por execução e cacheia. */
async function nameLookup(endpoint:string,extractName:(row:AnyRecord)=>string,budget:Budget):Promise<Map<string,string>>{
 const map=new Map<string,string>();
 let page=1;
 while(page<=10&&budget.ok){
  budget.use();
  const result=await blingApi(`/${endpoint}?pagina=${page}&limite=100`);
  const rows=list(result.data).map(record);
  for(const row of rows){const id=text(row.id);const name=extractName(row);if(id&&name)map.set(id,name)}
  if(rows.length<100)break;
  page++;
 }
 return map;
}
export const channelsLookup=(budget:Budget)=>nameLookup("canais-venda",row=>text(row.descricao),budget);
const sellersLookup=(budget:Budget)=>nameLookup("vendedores",row=>text(record(row.contato).nome),budget);

async function saleRows(saleId:string,summary:AnyRecord,cache:Map<string,CostInfo>,channels:Map<string,string>,sellers:Map<string,string>,budget:Budget):Promise<CmvSaleRow[]>{
 if(!budget.ok)throw new Error("Sem orçamento de sub-requisições sobrando nesta execução.");
 budget.use();
 const detail=record((await blingApi(`/pedidos/vendas/${saleId}`)).data),items=list(detail.itens).map(record);
 const saleDate=text(detail.data||summary.data).slice(0,10);
 const channelId=text(record(detail.loja).id||record(summary.loja).id),sellerId=text(record(detail.vendedor).id||record(summary.vendedor).id);
 const channel=channels.get(channelId)||"",seller=sellers.get(sellerId)||"",customerName=text(record(detail.contato).nome||record(summary.contato).nome);
 // Comissão/frete de marketplace vêm no nível do PEDIDO, não por item — o Bling forma
 // esses valores de forma confiável pro Mercado Livre, mas não pra Shopee (vem zerado lá;
 // ver sync específico da Shopee que casa por channel_order_ref/numeroLoja e sobrescreve).
 // numeroLoja só vem preenchido pra pedido vindo de canal externo (Mercado Livre, Shopee —
 // aí sim é o id real do pedido na plataforma). Pra Loja PDV (venda direta/frente de caixa)
 // vem vazio — nesse caso o "número do pedido" que o usuário reconhece é o campo "numero"
 // do próprio Bling (ex. "11148"), não o id interno numérico (saleId), que nunca aparece em
 // lugar nenhum da tela do Bling e confundiu a conferência manual contra o pedido real.
 const taxas=record(detail.taxas),commission=num(taxas.taxaComissao),freightCost=num(taxas.custoFrete),otherFees=num(record(detail.desconto).valor)+num(detail.outrasDespesas),channelOrderRef=text(detail.numeroLoja)||text(detail.numero);
 const rows:CmvSaleRow[]=[];
 for(let index=0;index<items.length;index++){
  // item.valor já vem LÍQUIDO do desconto por item (confirmado com pedido real: preço de
  // lista 42,90, desconto 10 → valor 38,61 = 42,90×0,9 — ou seja "10" é 10%, não R$10, e já
  // está embutido no valor). Subtrair item.desconto de novo aqui descontava em dobro — "Total"
  // ficava R$10,00 menor que o "Preço total" real da linha no Bling.
  const item=items[index],product=record(item.produto),productId=text(product.id),quantity=num(item.quantidade),unitPrice=num(item.valor||item.preco||item.valorUnitario),revenue=quantity*unitPrice;
  let cost=num(item.valorCusto||item.custo);let brand="",category="";const estimated=cost<=0;
  if(productId&&estimated){const info=await costLookup(productId,cache,budget);cost=info.cost;brand=info.brand;category=info.category}
  rows.push({sale_id:saleId,item_id:text(item.id||index),product_id:productId,sku:text(item.codigo||product.codigo),product_name:text(item.descricao||product.nome),quantity,revenue,cost,cost_estimated:estimated,sale_date:saleDate,channel,seller,brand,category,customer_name:customerName,commission,freight_cost:freightCost,other_fees:otherFees,channel_order_ref:channelOrderRef});
 }
 return rows;
}

/** Pulls sales for a date range, skips ones already imported (fica barato reprocessar o
 *  período: cada clique em "Sincronizar" avança nas vendas novas até o teto de
 *  sub-requisições, sem reimportar o que já está no Supabase), e grava tudo num único
 *  upsert em lote. Um pedido que falhe (erro do Bling, dado inesperado) não derruba os
 *  outros já processados na mesma execução — antes um erro no meio do loop perdia o lote
 *  inteiro, porque a exceção interrompia antes do upsert final.
 *
 *  `sharedBudget` opcional (autorização condicionada de implantação, Sprint 02, item 4):
 *  usado pela recuperação histórica incremental de vendas (lib/sales-backfill.ts), que roda de
 *  carona no mesmo cron de produtos e precisa consumir do MESMO cofre compartilhado (ver
 *  lib/subrequest-budget.ts) — nunca do teto de 38 abaixo, que é só pra uma chamada isolada
 *  (botão "Sincronizar" da UI ou o cron de vendas recentes de 15 em 15 min, ambos inalterados). */
export async function syncSalesRange(from:string,to:string,sharedBudget?:Budget){
 // Cap conservador (bem abaixo do teto real de 50) porque toda chamada — listagem,
 // checagem de já-sincronizado, canais, vendedores, detalhe de cada venda, custo de
 // cada item novo, e o upsert final — soma pro mesmo orçamento desta execução.
 const budget=sharedBudget||new Budget(38);
 let page=1;const sales:AnyRecord[]=[];let listTruncated=false;
 while(page<=10){
  if(!budget.ok){listTruncated=true;break}
  budget.use();
  const result=await blingApi(`/pedidos/vendas?pagina=${page}&limite=100&dataInicial=${from}&dataFinal=${to}`),batch=list(result.data).map(record);
  sales.push(...batch);
  if(batch.length<100)break;
  page++;
 }

 const supabase=getSupabase();
 const alreadySynced=new Set<string>();
 if(sales.length&&budget.ok){
  budget.use();
  const existing=await fetchAllRows<{sale_id:string}>((from_,to_)=>supabase.from("cmv_sales").select("sale_id").gte("sale_date",from).lte("sale_date",to).range(from_,to_));
  for(const row of existing)alreadySynced.add(row.sale_id);
 }
 const pending=sales.filter(s=>!alreadySynced.has(text(s.id)));

 const [channels,sellers]=await Promise.all([channelsLookup(budget),sellersLookup(budget)]);
 const cache=new Map<string,CostInfo>();
 const allRows:CmvSaleRow[]=[];
 const failed:{saleId:string;error:string}[]=[];
 let processed=0;
 for(const summary of pending){
  if(!budget.ok)break;
  const saleId=text(summary.id);if(!saleId)continue;
  try{
   allRows.push(...await saleRows(saleId,summary,cache,channels,sellers,budget));
   processed++;
  }catch(error){
   failed.push({saleId,error:error instanceof Error?error.message:"erro desconhecido"});
  }
 }

 if(allRows.length){
  const {error}=await supabase.from("cmv_sales").upsert(allRows,{onConflict:"sale_id,item_id"});
  if(error)throw new Error(error.message);
 }
 const remaining=pending.length-processed-failed.length;
 return {sales:sales.length,newSales:processed,alreadySynced:alreadySynced.size,items:allRows.length,truncated:listTruncated||remaining>0,remaining,failed};
}

/** Um único pedido — usado pelo webhook do Bling pra manter o CMV em dia em tempo real
 *  a cada venda nova, sem depender do sync manual por período. */
export async function syncSingleSale(saleId:string,summary:AnyRecord={}){
 const budget=new Budget(38);
 const [channels,sellers]=await Promise.all([channelsLookup(budget),sellersLookup(budget)]);
 const cache=new Map<string,CostInfo>();
 const rows=await saleRows(saleId,summary,cache,channels,sellers,budget);
 if(!rows.length)return 0;
 const {error}=await getSupabase().from("cmv_sales").upsert(rows,{onConflict:"sale_id,item_id"});
 if(error)throw new Error(error.message);
 return rows.length;
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as {from?:string;to?:string};
  const now=new Date(),to=isDate(body.to||"")?body.to!:now.toISOString().slice(0,10),fallback=new Date(now.getTime()-31*86400000).toISOString().slice(0,10),from=isDate(body.from||"")?body.from!:fallback;
  try{
   const result=await syncSalesRange(from,to);
   const coverage=result.truncated?"[cobertura:parcial]":"[cobertura:completa]";
   await logAudit({user:user.name,action:"cmv.sync",target:`${from}..${to}`,detail:`${result.newSales} venda(s) nova(s), ${result.items} item(ns)${result.truncated?` · ${result.remaining} venda(s) restando, clique em Sincronizar de novo`:""}${result.failed.length?` · falhou: ${result.failed.map(f=>`#${f.saleId} (${f.error})`).join(", ")}`:""} ${coverage}`});
   return NextResponse.json({ok:true,...result,from,to});
  }catch(error){
   const message=error instanceof Error?error.message:"Não foi possível sincronizar as vendas.";
   await logAudit({user:user.name,action:"cmv.sync_error",target:"bling",detail:message});
   return NextResponse.json({error:message},{status:500});
  }
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível sincronizar as vendas."},{status:500})}
}

export type CmvQueryFilters={from:string;to:string;channel:string;brand:string;category:string;seller:string;product:string;orderRef:string};
export type DecomposedItem={sale_id:string;item_id:string;product_id:string;channel_order_ref:string;sale_date:string;channel:string;product_name:string;sku:string;quantity:number;revenue:number;cost:number;commission:number;freight:number;discount:number;tax:number;netPayout:number;result:number;margin:number;marginStatus:ReturnType<typeof marginStatusOf>;costConfidence:ReturnType<typeof costConfidence>;marginConfidence:ReturnType<typeof marginConfidenceOf>;feesPending:boolean};

/** Carrega e decompõe os itens de venda do período/filtros pedidos — extraído do GET
 *  original (Entrega 2) pra ser reaproveitado também pela fila de ocorrências
 *  (cmv/occurrences/route.ts), que precisa dos mesmos itens já decompostos pra rodar a
 *  detecção. Nunca duplicar esta lógica em outro arquivo — qualquer ajuste no rateio de
 *  comissão/frete/imposto/desconto tem que valer para os dois consumidores ao mesmo tempo. */
export async function loadCmvItems(filters:CmvQueryFilters):Promise<{rows:(CmvSaleRow&{item_id:string})[];items:DecomposedItem[]}>{
 const {from,to,channel,brand,category,seller,product,orderRef}=filters;
 const supabase=getSupabase();
 const rows=await fetchAllRows<CmvSaleRow&{item_id:string}>((from_,to_)=>{
  // Pedidos cancelados/devolvidos na Shopee ou no Mercado Livre não aparecem assim no
  // Bling (confirmado: Bling mostrava "Atendido" num pedido que a própria Shopee já
  // tinha marcado CANCELLED) — por isso o filtro de cancelamento usa o status verificado
  // direto na plataforma (ver syncShopeeFees / checkMlStatus), não o que o Bling diz.
  let query=supabase.from("cmv_sales").select("sale_id,item_id,sale_date,product_id,sku,product_name,quantity,revenue,cost,cost_estimated,channel,seller,customer_name,commission,freight_cost,other_fees,channel_order_ref").eq("cancelled",false).range(from_,to_);
  if(isDate(from))query=query.gte("sale_date",from);
  if(isDate(to))query=query.lte("sale_date",to);
  if(channel)query=query.eq("channel",channel);
  if(brand)query=query.eq("brand",brand);
  if(category)query=query.eq("category",category);
  if(seller)query=query.eq("seller",seller);
  if(product)query=query.or(`product_name.ilike.%${product}%,sku.ilike.%${product}%`);
  if(orderRef)query=query.or(`channel_order_ref.ilike.%${orderRef}%,sale_id.ilike.%${orderRef}%`);
  return query;
 });

 // "Imposto" não existe em nenhum campo do Bling nem das APIs de marketplace (confirmado
 // testando pedidos reais) — é o usuário quem configura a alíquota por canal.
 const {data:marginRows}=await supabase.from("cmv_margin_config").select("channel,tax_rate,margin_min,margin_ideal,active").eq("active",true);
 const marginByChannel=new Map((marginRows||[]).map(m=>[m.channel,m as {tax_rate:number;margin_min:number;margin_ideal:number}]));
 const marginFor=(ch:string)=>marginByChannel.get(ch)||marginByChannel.get("geral")||{tax_rate:0,margin_min:0,margin_ideal:0};

 // Comissão/frete/desconto vêm gravados no nível do PEDIDO (duplicados em cada item do
 // mesmo pedido — ver saleRows), então primeiro soma-se o faturamento por pedido pra
 // ratear proporcionalmente ao valor de cada item, igual o JoddaIA faz.
 const orderRevenue=new Map<string,number>();
 for(const row of rows)orderRevenue.set(row.sale_id,(orderRevenue.get(row.sale_id)||0)+num(row.revenue));

 // Gestão de Custos (FG-GESTAO-SUPRIMENTOS Sprint 01): uma correção manual de custo
 // (lib/cost-corrections.ts, tabela interna cost_corrections — nunca escreve no Bling)
 // substitui o custo bruto do Bling SÓ dentro da janela de validade da própria correção,
 // nunca retroativa/indiscriminadamente pro histórico inteiro. Isso recalcula CMV, margem,
 // costConfidence e todos os agregados que dependem de `items` (ordersTotals, products,
 // productsByChannel, costCoverage, riskCounts) a partir da mesma única fonte.
 // A tabela cost_corrections só existe depois que a migração for aplicada em produção
 // (autorização separada de Glauber — ver supabase/migrations/20261212000000_cost_corrections.sql).
 // Até lá (e em qualquer outra falha pontual do Supabase aqui), o relatório inteiro de
 // Rentabilidade não pode parar de funcionar por causa de um recurso complementar — por
 // isso nunca propaga erro, só segue sem nenhuma correção aplicada.
 const productIds=[...new Set(rows.map(r=>r.product_id).filter(Boolean))];
 const correctionRows=productIds.length?await fetchAllRows<{bling_product_id:string;valid_from:string;valid_to:string|null;corrected_cost:number;created_at:string}>((from_,to_)=>
  supabase.from("cost_corrections").select("bling_product_id,valid_from,valid_to,corrected_cost,created_at").in("bling_product_id",productIds).range(from_,to_)
 ).catch(()=>[]):[];
 const corrections:CostCorrection[]=correctionRows.map(c=>({id:0,blingProductId:c.bling_product_id,sku:"",productName:"",classification:"inconsistente",previousCost:null,correctedCost:c.corrected_cost,evidence:"",validFrom:c.valid_from,validTo:c.valid_to,sourceOccurrenceDedupKey:null,superseded:false,createdBy:"",createdAt:c.created_at}));
 const correctionsForRow=(productId:string,saleDate:string)=>currentCorrectionFor(corrections,productId,saleDate);

 const items=rows.map(row=>{
  const totalRevenue=orderRevenue.get(row.sale_id)||0,share=totalRevenue?num(row.revenue)/totalRevenue:0;
  const commission=num(row.commission)*share,freight=num(row.freight_cost)*share,discount=num(row.other_fees)*share;
  const cfg=marginFor(row.channel),tax=num(row.revenue)*(num(cfg.tax_rate)/100);
  const correction=correctionsForRow(row.product_id,row.sale_date);
  const resolvedCost=correction?correction.correctedCost:num(row.cost),costWasCorrected=correction!==null;
  // "Repasse" precisa bater exatamente com o valor que o Mercado Livre/Shopee realmente
  // depositam (pra servir de conferência contra a tela deles) — o imposto não é descontado
  // por nenhuma das duas plataformas, é uma obrigação própria do vendedor, então só entra
  // no cálculo de "Resultado" (lucro real), nunca no "Repasse".
  const cmv=num(row.quantity)*resolvedCost,netPayout=num(row.revenue)-commission-freight-discount,result=netPayout-tax-cmv;
  const margin=row.revenue?result/row.revenue*100:0;
  const confidence=costConfidence(resolvedCost,costWasCorrected?false:Boolean(row.cost_estimated));
  const marginStatus=marginStatusOf(margin,{margin_min:num(cfg.margin_min),margin_ideal:num(cfg.margin_ideal)},confidence);
  const feesPending=commission===0&&freight===0&&/shopee/i.test(row.channel);
  const marginConfidence=marginConfidenceOf(confidence,feesPending);
  return {sale_id:row.sale_id,item_id:row.item_id,product_id:row.product_id,channel_order_ref:row.channel_order_ref,sale_date:row.sale_date,channel:row.channel,product_name:row.product_name,sku:row.sku,quantity:row.quantity,revenue:num(row.revenue),cost:cmv,commission,freight,discount,tax,netPayout,result,margin,marginStatus,costConfidence:confidence,marginConfidence,feesPending};
 // Ordena por data e, dentro do mesmo dia, mantém os itens de um mesmo pedido juntos
 // (sale_id) em vez de intercalar com itens de outro pedido só porque caíram na mesma
 // data — e dentro do pedido preserva a ordem original dos itens (item_id).
 }).sort((a,b)=>b.sale_date.localeCompare(a.sale_date)||a.sale_id.localeCompare(b.sale_id)||a.item_id.localeCompare(b.item_id));

 return {rows,items};
}

export async function GET(request:Request){
 try{
  await requirePermission("relatorios_cmv");
  const url=new URL(request.url);
  const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
  const channel=url.searchParams.get("channel")||"",brand=url.searchParams.get("brand")||"",category=url.searchParams.get("category")||"",seller=url.searchParams.get("seller")||"",product=url.searchParams.get("product")||"",orderRef=url.searchParams.get("orderRef")||"";

  const supabase=getSupabase();
  const {rows,items}=await loadCmvItems({from,to,channel,brand,category,seller,product,orderRef});

  const byProduct=new Map<string,{product_id:string;sku:string;product_name:string;quantity:number;revenue:number;cmv:number;cost_estimated:boolean}>();
  for(const row of rows){
   const key=`${row.product_id} ${row.sku} ${row.product_name}`;
   const agg=byProduct.get(key)||{product_id:row.product_id,sku:row.sku,product_name:row.product_name,quantity:0,revenue:0,cmv:0,cost_estimated:false};
   agg.quantity+=num(row.quantity);agg.revenue+=num(row.revenue);agg.cmv+=num(row.quantity)*num(row.cost);
   if(row.cost_estimated)agg.cost_estimated=true;
   byProduct.set(key,agg);
  }
  const products=[...byProduct.values()].map(p=>{const profit=p.revenue-p.cmv;return{...p,profit,margin:p.revenue?profit/p.revenue*100:0,markup:p.cmv?p.revenue/p.cmv:0,costEstimated:p.cost_estimated}}).sort((a,b)=>b.revenue-a.revenue);
  const totals=products.reduce((a,p)=>({revenue:a.revenue+p.revenue,cmv:a.cmv+p.cmv,profit:a.profit+p.profit}),{revenue:0,cmv:0,profit:0});

  const ordersTotals=items.reduce((a,o)=>({revenue:a.revenue+o.revenue,commission:a.commission+o.commission,freight_cost:a.freight_cost+o.freight,other_fees:a.other_fees+o.discount,tax:a.tax+o.tax,netPayout:a.netPayout+o.netPayout,result:a.result+o.result}),{revenue:0,commission:0,freight_cost:0,other_fees:0,tax:0,netPayout:0,result:0});
  const orderCount=new Set(rows.map(r=>r.sale_id)).size;

  // Filter option lists reflect only the period, so choosing one filter never empties the others.
  const periodRows=await fetchAllRows<{channel:string;brand:string;category:string;seller:string}>((from_,to_)=>{
   let query=supabase.from("cmv_sales").select("channel,brand,category,seller").range(from_,to_);
   if(isDate(from))query=query.gte("sale_date",from);
   if(isDate(to))query=query.lte("sale_date",to);
   return query;
  });
  const distinct=(col:"channel"|"brand"|"category"|"seller")=>[...new Set(periodRows.map(r=>r[col]).filter(Boolean))].sort();

  // Granularidade adicional (SKU + canal) pedida na revisão — calculada à parte do
  // agregado `products` acima, que continua exatamente como estava (contrato preservado).
  // Entrega 1.1: recebe `items` (já decomposto por comissão/frete/desconto/imposto), não
  // `rows` cru — senão a margem de contribuição por SKU/canal viraria só lucro bruto de
  // novo, igual o erro apontado pela revisão.
  const productsByChannel=consolidateBySkuChannel(items.map(i=>({product_id:i.product_id,sku:i.sku,product_name:i.product_name,channel:i.channel,quantity:i.quantity,revenue:i.revenue,cost:i.cost,costConfidence:i.costConfidence,commission:i.commission,freight:i.freight,discount:i.discount,tax:i.tax,result:i.result,feesPending:i.feesPending})));
  const skuCount=new Set(rows.map(r=>r.sku).filter(Boolean)).size;
  const costCoverage=costCoverageOf(items);

  // Última tentativa/sucesso/falha por fonte (Bling, Shopee, Mercado Livre), lido do mesmo
  // D1 audit_log já usado pela Inteligência Comercial — nunca classifica uma sincronização
  // parcial como sucesso integral (ver classifySourceStatus em lib/cmv-client.ts).
  const auditDb=getRuntimeDb();
  const lastRun=async(action:string,target?:string)=>{
   const row=target
    ?await auditDb.prepare("SELECT created_at,detail,target FROM audit_log WHERE action=? AND target=? ORDER BY id DESC LIMIT 1").bind(action,target).first<{created_at:string;detail:string;target:string}>()
    :await auditDb.prepare("SELECT created_at,detail,target FROM audit_log WHERE action=? ORDER BY id DESC LIMIT 1").bind(action).first<{created_at:string;detail:string;target:string}>();
   return row||null;
  };
  const [blingCfg,shopeeCfg,mlCfg]=await Promise.all([getBlingConfig(),getShopeeConfig(),getMercadoLivreConfig()]);
  const [blingSuccess,blingFailure,shopeeSuccess,shopeeFailure,mlSuccess,mlFailure]=await Promise.all([
   lastRun("cmv.sync"),lastRun("cmv.sync_error","bling"),
   lastRun("cmv.shopee_fees_sync"),lastRun("cmv.sync_error","shopee"),
   lastRun("cmv.ml_status_check"),lastRun("cmv.sync_error","mercado_livre"),
  ]);
  // Entrega 2 (ajuste residual pedido na revisão): janela SOLICITADA (o período que a
  // pessoa está filtrando agora) é um conceito diferente de janela SINCRONIZADA (o que a
  // fonte cobriu na última sincronização) — withinSyncedWindow deixa explícito quando o
  // período pedido pode não estar totalmente coberto pelo que já foi sincronizado.
  const requestedWindow={from:isDate(from)?from:"",to:isDate(to)?to:""};
  const withSync=(status:ReturnType<typeof classifySourceStatus>)=>({...status,withinSyncedWindow:requestedWithinSyncedWindow(requestedWindow,status.syncedWindow)});
  const syncStatus={
   bling:withSync(classifySourceStatus({connected:Boolean(blingCfg.accessToken&&blingCfg.refreshToken),lastSuccess:blingSuccess,lastFailure:blingFailure,syncedWindowTarget:blingSuccess?.target})),
   shopee:withSync(classifySourceStatus({connected:Boolean(shopeeCfg.accessToken&&shopeeCfg.refreshToken),lastSuccess:shopeeSuccess,lastFailure:shopeeFailure,syncedWindowTarget:shopeeSuccess?.target})),
   mercado_livre:withSync(classifySourceStatus({connected:Boolean(mlCfg.accessToken&&mlCfg.refreshToken),lastSuccess:mlSuccess,lastFailure:mlFailure,syncedWindowTarget:mlSuccess?.target})),
  };

  return NextResponse.json({
   products,productsByChannel,totals:{...totals,margin:totals.revenue?totals.profit/totals.revenue*100:0},
   items,itemCount:items.length,skuCount,costCoverage,
   ordersTotals:{...ordersTotals,orderCount,ticketMedio:orderCount?ordersTotals.revenue/orderCount:0,margin:ordersTotals.revenue?ordersTotals.result/ordersTotals.revenue*100:0},
   filters:{channels:distinct("channel"),brands:distinct("brand"),categories:distinct("category"),sellers:distinct("seller")},
   syncStatus,requestedWindow,
  });
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar o relatório."},{status:500})}
}
