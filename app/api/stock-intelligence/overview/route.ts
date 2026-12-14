import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {getRuntimeDb} from "../../../../db/runtime";
import {fetchAllRows,getSupabase} from "../../../../lib/supabase";
import {getBlingConfig} from "../../../../lib/bling";
import {classifySourceStatus} from "../../../../lib/cmv-client";
import {DEFAULT_STOCK_INTEL_CONFIG,computeStockOverview,type StockIntelConfig,type StockProductInput} from "../../../../lib/stock-intelligence";

type ProductRow={bling_product_id:string;sku:string;name:string;brand:string;category:string;cost:number;stock_physical:number;format:string;status:string;kit_components:{productId:string;quantity:number}[]|null;first_seen_at:string|null;last_sale_at:string|null};
type ConfigRow={dias_leve:number;dias_moderado:number;dias_severo:number;dias_critico:number;dias_abandono:number;dias_carencia_recem_chegado:number;multiplicador_excesso:number;cobertura_ruptura_dias:number};

async function loadConfig():Promise<StockIntelConfig>{
 const {data}=await getSupabase().from("stock_intelligence_config").select("*").eq("id",1).maybeSingle().then(r=>r,()=>({data:null}));
 if(!data)return DEFAULT_STOCK_INTEL_CONFIG;
 const r=data as ConfigRow;
 return {diasLeve:r.dias_leve,diasModerado:r.dias_moderado,diasSevero:r.dias_severo,diasCritico:r.dias_critico,diasAbandono:r.dias_abandono,diasCarenciaRecemChegado:r.dias_carencia_recem_chegado,multiplicadorExcesso:r.multiplicador_excesso,coberturaRupturaDias:r.cobertura_ruptura_dias};
}

async function lastRun(action:string){
 const row=await getRuntimeDb().prepare("SELECT created_at,detail FROM audit_log WHERE action=? ORDER BY id DESC LIMIT 1").bind(action).first<{created_at:string;detail:string}>().catch(()=>null);
 return row||null;
}

/** "Central de atenção" / indicadores da aba Estoque (OS Sprint 02, itens 4 e 5) — agrega
 *  products (Supabase) + cmv_sales (Supabase) + listings (D1, presença de anúncio) num só
 *  payload pra Visão geral e Estoque não precisarem repetir a mesma consulta pesada. */
export async function GET(){
 try{
  await requirePermission("produtos");
  const config=await loadConfig();
  const [productsRaw,salesRows,capitalRecoveredRows,blingCfg,syncSuccess,syncFailure,purchaseSyncSuccess,purchaseSyncFailure,salesBackfillSuccess,salesBackfillFailure,detectSuccess,detectFailure]=await Promise.all([
   fetchAllRows<ProductRow>((from_,to_)=>getSupabase().from("products").select("bling_product_id,sku,name,brand,category,cost,stock_physical,format,status,kit_components,first_seen_at,last_sale_at").eq("status","ativo").range(from_,to_)),
   fetchAllRows<{product_id:string;quantity:number;sale_date:string}>((from_,to_)=>getSupabase().from("cmv_sales").select("product_id,quantity,sale_date").eq("cancelled",false).gte("sale_date",new Date(Date.now()-90*86400000).toISOString().slice(0,10)).range(from_,to_)),
   // Capital REAL recuperado por venda confirmada (autorização condicionada de implantação,
   // item 5: "mensurar o custo correspondente às quantidades efetivamente vendidas") — soma de
   // todo alerta de estoque já resolvido com essa causa, nunca a estimativa de capital_tied_up.
   fetchAllRows<{capital_recovered:number|null}>((from_,to_)=>getSupabase().from("action_plan").select("capital_recovered").eq("domain","estoque").not("capital_recovered","is",null).range(from_,to_)),
   getBlingConfig(),
   lastRun("products.sync"),lastRun("products.sync_error"),
   lastRun("products.purchase_history_sync"),lastRun("products.purchase_history_sync_error"),
   lastRun("products.sales_backfill"),lastRun("products.sales_backfill_error"),
   lastRun("stock_intelligence.detect"),lastRun("stock_intelligence.detect_error"),
  ]);
  const capitalRecuperadoConfirmado=Math.round(capitalRecoveredRows.reduce((sum:number,r:{capital_recovered:number|null})=>sum+(Number(r.capital_recovered)||0),0)*100)/100;

  const qty30=new Map<string,number>(),qty90=new Map<string,number>();
  const day30=Date.now()-30*86400000;
  for(const row of salesRows){
   if(!row.product_id)continue;
   const qty=Number(row.quantity)||0;
   qty90.set(row.product_id,(qty90.get(row.product_id)||0)+qty);
   if(new Date(row.sale_date).getTime()>=day30)qty30.set(row.product_id,(qty30.get(row.product_id)||0)+qty);
  }
  const salesByProduct=new Map<string,{qty30:number;monthlyAverage:number}>();
  for(const p of productsRaw){
   const q30=qty30.get(p.bling_product_id)||0,q90=qty90.get(p.bling_product_id)||0;
   salesByProduct.set(p.bling_product_id,{qty30:q30,monthlyAverage:Math.round((q90/90)*30*100)/100});
  }

  const products:StockProductInput[]=productsRaw.map((p:ProductRow)=>({
   blingProductId:p.bling_product_id,sku:p.sku,name:p.name,brand:p.brand,category:p.category,
   cost:Number(p.cost)||0,stockPhysical:Number(p.stock_physical)||0,format:p.format||"",status:p.status,
   kitComponents:p.kit_components||[],firstSeenAt:p.first_seen_at||"",lastSaleAt:p.last_sale_at||"",
  }));
  const {overview}=computeStockOverview(products,salesByProduct,config,Date.now());

  // Presença em anúncios (D1 listings) — só pra produtos simples (kit não se anuncia sozinho
  // na maioria dos casos aqui) com estoque disponível, igual ao recorte do pedido ("produtos
  // disponíveis mas sem anúncios nos canais digitais").
  const blingIds=products.filter((p:StockProductInput)=>p.format!=="E"&&p.stockPhysical>0).map((p:StockProductInput)=>p.blingProductId).filter(Boolean);
  const withListing=new Set<string>();
  if(blingIds.length){
   const placeholders=blingIds.map(()=>"?").join(",");
   const rows=await getRuntimeDb().prepare(`SELECT DISTINCT bling_product_id FROM listings WHERE bling_product_id IN (${placeholders})`).bind(...blingIds).all<{bling_product_id:string}>().catch(()=>({results:[]}));
   for(const r of rows.results||[])withListing.add(r.bling_product_id);
  }
  const semAnuncioCount=blingIds.filter(id=>!withListing.has(id)).length;

  const productsSync=classifySourceStatus({connected:Boolean(blingCfg.accessToken&&blingCfg.refreshToken),lastSuccess:syncSuccess,lastFailure:syncFailure});
  const purchaseHistorySync=classifySourceStatus({connected:Boolean(blingCfg.accessToken&&blingCfg.refreshToken),lastSuccess:purchaseSyncSuccess,lastFailure:purchaseSyncFailure});
  // Detecção de alertas (item 5) não depende do Bling (só lê products/cmv_sales já
  // sincronizados e escreve em action_plan) — connected:true sempre, "indisponível" não se
  // aplica a ela; só nunca_consultada/falha/sucesso importam aqui.
  const detectionSync=classifySourceStatus({connected:true,lastSuccess:detectSuccess,lastFailure:detectFailure});
  // Backfill de vendas (NOVO — item 4) também não depende diretamente do Bling pra "existir"
  // na central de atenção (ele PRECISA do Bling pra rodar de fato, mas sua ausência de
  // histórico de execução não deve ser lida como "integração desconectada" — mesmo raciocínio
  // de detectionSync acima).
  const salesBackfillSync=classifySourceStatus({connected:Boolean(blingCfg.accessToken&&blingCfg.refreshToken),lastSuccess:salesBackfillSuccess,lastFailure:salesBackfillFailure});

  return NextResponse.json({overview,semAnuncioCount,config,capitalRecuperadoConfirmado,syncStatus:{products:productsSync,purchaseHistory:purchaseHistorySync,salesBackfill:salesBackfillSync,detection:detectionSync}});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar os indicadores de estoque."},{status:500})}
}
