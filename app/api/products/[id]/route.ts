import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {getRuntimeDb} from "../../../../db/runtime";
import {computeAlerts} from "../../../../lib/products";
import {logAudit} from "../../../../lib/audit";
import {getSupabase} from "../../../../lib/supabase";
import {summarizeProductPurchases} from "../../../../lib/purchase-history-map";
import {FIRST_SEEN_UNKNOWN_SENTINEL} from "../../../../lib/stock-intelligence";

const num=(v:unknown)=>Number.isFinite(Number(v))?Number(v):0;

/** Histórico de vendas por canal (OS Sprint 02, item 3) — primeira/última venda e
 *  quantidade por canal, a partir de cmv_sales (sem limite de 90 dias aqui, é o histórico
 *  completo já sincronizado; "incompleto" só no sentido de cobrir desde quando a
 *  sincronização começou, nunca antes disso — nunca inventa venda anterior). */
/** Lucro bruto por canal (receita − custo do próprio cmv_sales) — não é a margem de
 *  contribuição completa da Gestão de Rentabilidade (essa precisa de comissão/frete/imposto,
 *  calculados ao vivo a partir das taxas do canal em app/api/marketplaces/bling/cmv/route.ts,
 *  não armazenados aqui); rotulado como "lucro bruto" de propósito, nunca como margem líquida,
 *  pra não sugerir uma precisão que o dado disponível não tem. */
function summarizeSalesByChannel(rows:{channel:string;quantity:number;revenue:number;cost:number;sale_date:string}[]){
 const byChannel=new Map<string,{quantity:number;revenue:number;cost:number;firstSaleDate:string|null;lastSaleDate:string|null}>();
 for(const r of rows){
  const channel=r.channel||"Sem canal";
  const agg=byChannel.get(channel)||{quantity:0,revenue:0,cost:0,firstSaleDate:null,lastSaleDate:null};
  agg.quantity+=Number(r.quantity)||0;agg.revenue+=Number(r.revenue)||0;agg.cost+=Number(r.cost)||0;
  if(!agg.firstSaleDate||r.sale_date<agg.firstSaleDate)agg.firstSaleDate=r.sale_date;
  if(!agg.lastSaleDate||r.sale_date>agg.lastSaleDate)agg.lastSaleDate=r.sale_date;
  byChannel.set(channel,agg);
 }
 return [...byChannel.entries()].map(([channel,agg])=>({channel,...agg,grossProfit:agg.revenue-agg.cost,grossMarginPct:agg.revenue>0?((agg.revenue-agg.cost)/agg.revenue)*100:null})).sort((a,b)=>b.quantity-a.quantity);
}

export async function GET(_:Request,{params}:{params:Promise<{id:string}>}){
 try{
  await requirePermission("produtos");
  const {id}=await params;
  const {data:product,error}=await getSupabase().from("products").select("*").eq("id",Number(id)).maybeSingle();
  if(error)throw new Error(error.message);
  if(!product)return NextResponse.json({error:"Produto não encontrado."},{status:404});

  const blingId=String(product.bling_product_id||""),sku=String(product.sku||"");
  const [{data:salesRows},{data:purchaseRows},{data:stockAlerts}]=await Promise.all([
   getSupabase().from("cmv_sales").select("quantity,revenue,cost,sale_date,channel").eq("product_id",blingId),
   sku?getSupabase().from("purchase_history").select("sku,supplier_name,nfe_date,unit_cost,quantity,nfe_numero").eq("sku",sku).then(r=>r,()=>({data:[]})):Promise.resolve({data:[]}),
   getSupabase().from("action_plan").select("id,title,priority,status,created_at").eq("domain","estoque").eq("bling_product_id",blingId).neq("status","concluido").then(r=>r,()=>({data:[]})),
  ]);
  const day30=Date.now()-30*86400000,day60=Date.now()-60*86400000,day90=Date.now()-90*86400000;
  const sales=(salesRows||[]).reduce((a,r:{quantity:number;revenue:number;sale_date:string})=>{
   const t=new Date(r.sale_date).getTime(),qty=Number(r.quantity)||0,rev=Number(r.revenue)||0;
   if(t>=day30){a.qty30+=qty;a.revenue30+=rev}
   if(t>=day60)a.qty60+=qty;
   if(t>=day90)a.qty90+=qty;
   return a;
  },{qty30:0,qty60:0,qty90:0,revenue30:0});
  const salesByChannel=summarizeSalesByChannel((salesRows||[]) as {channel:string;quantity:number;revenue:number;cost:number;sale_date:string}[]);
  const firstSaleDate=salesByChannel.length?salesByChannel.reduce((min,c)=>!min||(c.firstSaleDate&&c.firstSaleDate<min)?c.firstSaleDate:min,null as string|null):null;
  const lastSaleDate=String(product.last_sale_at||"")||null;

  const purchases=summarizeProductPurchases((purchaseRows||[]) as {sku:string;supplier_name:string;nfe_date:string;unit_cost:number;quantity:number;nfe_numero:string}[]);

  const listings=(await getRuntimeDb().prepare("SELECT id,platform,status,sale_price,ml_permalink,ml_publish_status,shopee_item_id,shopee_publish_status FROM listings WHERE bling_product_id=?").bind(blingId).all<Record<string,unknown>>().catch(()=>({results:[]}))).results||[];

  const alerts=computeAlerts({stock_physical:num(product.stock_physical),min_stock:num(product.min_stock),max_stock:num(product.max_stock),last_sale_at:String(product.last_sale_at||"")});
  const avgDaily=sales.qty30/30;
  const daysOfCoverage=avgDaily>0?num(product.stock_physical)/avgDaily:null;
  const needsPurchase=alerts.includes("zerado")||alerts.includes("abaixo_minimo");
  const isKit=String(product.format||"")==="E";
  const capitalInvested=isKit?0:num(product.stock_physical)*num(product.cost);
  const firstSeenAt=String(product.first_seen_at||"");
  const firstSeenUnknown=!firstSeenAt||firstSeenAt===FIRST_SEEN_UNKNOWN_SENTINEL;

  return NextResponse.json({
   product,sales,salesByChannel,firstSaleDate,lastSaleDate,listings,alerts,daysOfCoverage,needsPurchase,
   capitalInvested,isKit,firstSeenAt:firstSeenUnknown?null:firstSeenAt,
   purchases,stockAlerts:stockAlerts||[],
  });
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar o produto."},{status:500})}
}

export async function PATCH(request:Request,{params}:{params:Promise<{id:string}>}){
 try{
  const user=await requirePermission("produtos");
  const {id}=await params;
  const body=await request.json() as {minStock?:number;maxStock?:number;location?:string;subcategory?:string;supplierId?:number|null};
  const supabase=getSupabase();
  const {data:before}=await supabase.from("products").select("name,min_stock,max_stock,location").eq("id",Number(id)).maybeSingle();
  if(!before)return NextResponse.json({error:"Produto não encontrado."},{status:404});
  const {error}=await supabase.from("products").update({
   min_stock:num(body.minStock),max_stock:num(body.maxStock),location:String(body.location||"").trim(),
   subcategory:String(body.subcategory||"").trim(),supplier_id:body.supplierId||null,updated_by:user.name,
  }).eq("id",Number(id));
  if(error)throw new Error(error.message);
  await logAudit({user:user.name,action:"products.update_local",target:String(before.name||`#${id}`),detail:`min ${before.min_stock}→${num(body.minStock)} · max ${before.max_stock}→${num(body.maxStock)}`});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível salvar."},{status:500})}
}
