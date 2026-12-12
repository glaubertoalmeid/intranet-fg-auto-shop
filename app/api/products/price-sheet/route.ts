import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {fetchAllRows,getSupabase} from "../../../../lib/supabase";
import {getRuntimeDb} from "../../../../db/runtime";
import {logAudit} from "../../../../lib/audit";

const num=(v:unknown)=>Number(v)||0;

async function initPriceSheetHistory(){
 await getRuntimeDb().prepare(`CREATE TABLE IF NOT EXISTS price_sheet_imports (id INTEGER PRIMARY KEY AUTOINCREMENT,channel TEXT NOT NULL,sku_count INTEGER NOT NULL DEFAULT 0,divergence_count INTEGER NOT NULL DEFAULT 0,notes TEXT NOT NULL DEFAULT '',created_by TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`).run();
}

/** Base pra Edição de preços em massa pelo Excel (OS Sprint 01, seção 5). Só leitura —
 *  política comercial vigente (cmv_margin_config, mesma fonte da Gestão de Rentabilidade,
 *  nunca duplicada/redefinida aqui) e preço médio realmente praticado nos últimos 30 dias
 *  (cmv_sales), pra comparar com o preço novo que vier da planilha. Nada aqui grava preço
 *  em lugar nenhum — essa entrega não habilita gravação em sistemas externos. */
export async function GET(request:Request){
 try{
  await requirePermission("produtos");
  const supabase=getSupabase();
  const url=new URL(request.url),channel=(url.searchParams.get("channel")||"").trim();

  const {data:configRows,error:configError}=await supabase.from("cmv_margin_config").select("channel,tax_rate,margin_min,margin_ideal,pricing_method,markup_ideal,active").eq("active",true).neq("channel","geral").order("channel");
  if(configError)throw new Error(configError.message);
  const channels=(configRows||[]).map(c=>({channel:String(c.channel),pricingMethod:String(c.pricing_method),marginMin:num(c.margin_min),marginIdeal:num(c.margin_ideal),markupIdeal:c.markup_ideal==null?null:num(c.markup_ideal),taxRate:num(c.tax_rate)}));

  await initPriceSheetHistory();
  if(!channel){
   const history=await getRuntimeDb().prepare(`SELECT id,channel,sku_count,divergence_count,notes,created_by,created_at FROM price_sheet_imports ORDER BY id DESC LIMIT 50`).all();
   return NextResponse.json({channels,history:history.results});
  }

  const policy=channels.find(c=>c.channel===channel);
  if(!policy)return NextResponse.json({error:"Este canal não tem política comercial configurada em Gestão de Rentabilidade."},{status:400});

  const since=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Fortaleza"}).format(new Date(Date.now()-30*86400000));
  const saleRows=await fetchAllRows<{product_id:string;revenue:number;quantity:number;commission:number;freight_cost:number;other_fees:number}>((from_,to_)=>
   supabase.from("cmv_sales").select("product_id,revenue,quantity,commission,freight_cost,other_fees").eq("channel",channel).eq("cancelled",false).gte("sale_date",since).range(from_,to_)
  );
  const practiced=new Map<string,{revenue:number;quantity:number}>();
  let channelRevenue=0,channelVariableFees=0;
  for(const r of saleRows){
   const agg=practiced.get(r.product_id)||{revenue:0,quantity:0};
   agg.revenue+=num(r.revenue);agg.quantity+=num(r.quantity);
   practiced.set(r.product_id,agg);
   channelRevenue+=num(r.revenue);channelVariableFees+=num(r.commission)+num(r.freight_cost)+num(r.other_fees);
  }
  const practicedPrices=Object.fromEntries([...practiced.entries()].map(([productId,agg])=>[productId,{currentPrice:agg.quantity>0?agg.revenue/agg.quantity:null,saleCount30d:agg.quantity}]));
  // Comissão/frete/outras despesas não existem como alíquota configurável em cmv_margin_config
  // (vêm de cada pedido real do Bling) — pra simular margem de contribuição aqui, usamos a taxa
  // variável média observada nos últimos 30 dias neste canal. É estimativa, não garantia.
  const observedVariableFeeRate=channelRevenue>0?channelVariableFees/channelRevenue:null;

  const history=await getRuntimeDb().prepare(`SELECT id,channel,sku_count,divergence_count,notes,created_by,created_at FROM price_sheet_imports WHERE channel=? ORDER BY id DESC LIMIT 20`).bind(channel).all();
  return NextResponse.json({channel,policy,practicedPrices,observedVariableFeeRate,history:history.results});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar a planilha de preços."},{status:500})}
}

/** Registra no histórico que uma planilha foi importada/simulada — não altera preço
 *  nenhum, é só rastreabilidade de quando/quem/quantos SKUs/quantas divergências. */
export async function POST(request:Request){
 try{
  const user=await requirePermission("produtos");
  const body=await request.json().catch(()=>({})) as {channel?:string;skuCount?:number;divergenceCount?:number;notes?:string};
  const channel=String(body.channel??"").trim();
  if(!channel)return NextResponse.json({error:"Informe o canal."},{status:400});
  const skuCount=Math.max(0,Math.floor(Number(body.skuCount)||0)),divergenceCount=Math.max(0,Math.floor(Number(body.divergenceCount)||0)),notes=String(body.notes??"").slice(0,500);
  await initPriceSheetHistory();
  await getRuntimeDb().prepare(`INSERT INTO price_sheet_imports(channel,sku_count,divergence_count,notes,created_by) VALUES(?,?,?,?,?)`).bind(channel,skuCount,divergenceCount,notes,user.name).run();
  await logAudit({user:user.name,action:"price_sheet.import_simulated",target:channel,detail:`${skuCount} SKU(s) importado(s) · ${divergenceCount} divergência(s) de política comercial encontrada(s)`});
  const history=await getRuntimeDb().prepare(`SELECT id,channel,sku_count,divergence_count,notes,created_by,created_at FROM price_sheet_imports WHERE channel=? ORDER BY id DESC LIMIT 20`).bind(channel).all();
  return NextResponse.json({ok:true,history:history.results});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível registrar o histórico."},{status:500})}
}
