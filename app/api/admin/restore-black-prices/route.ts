import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopApi,nuvemshopFetch} from "../../../../lib/nuvemshop";
import {logAudit} from "../../../../lib/audit";
import {getRuntimeDb} from "../../../../db/runtime";

type AnyRecord=Record<string,unknown>;
type VariantRef={productId:unknown;variantId:unknown;currentPromo:string};
const PER_PAGE=50;

async function buildSkuIndex(){
 const index=new Map<string,VariantRef>();
 let maxPage=1;
 for(let page=1;page<=maxPage;page++){
  const response=await nuvemshopFetch(`/products?page=${page}&per_page=${PER_PAGE}`);
  if(!response.ok){
   const body=await response.text().catch(()=>"");
   throw new Error(`Falha ao listar página ${page} do catálogo (status ${response.status}): ${body.slice(0,200)}`);
  }
  if(page===1){
   const total=Number(response.headers.get("x-total-count"))||0;
   maxPage=Math.max(1,Math.ceil(total/PER_PAGE));
  }
  const products=(await response.json().catch(()=>[])) as AnyRecord[];
  for(const p of products){
   const variants=Array.isArray(p.variants)?p.variants as AnyRecord[]:[];
   for(const v of variants){
    const sku=String(v.sku||"").trim();
    if(sku)index.set(sku,{productId:p.id,variantId:v.id,currentPromo:String(v.promotional_price??"")});
   }
  }
 }
 return index;
}

/** Desliga os preços da Black Friday 2026 — chamado pelo cron de 01/12 00h (Fortaleza) e
 *  também disponível por POST pra teste manual. NUNCA sobrescreve cegamente: só limpa o
 *  preço promocional de um SKU se ele ainda for exatamente o valor que a própria ativação
 *  aplicou (lido de black_friday_prices). Se alguém mudou na mão ou o Bling sincronizou
 *  outro valor por cima nesse meio tempo, só registra a divergência pra revisão manual —
 *  mesma lição do bug do CSV de reversão da campanha Pré-Black em outubro.
 *  Idempotente: rodar de novo com tudo já restaurado não altera nada (restored_at já setado). */
export async function restoreBlackPrices(){
 const db=getRuntimeDb();
 const pending=(await db.prepare("SELECT sku,name,price_before,price_black FROM black_friday_prices WHERE restored_at IS NULL").all<{sku:string;name:string;price_before:string;price_black:string}>()).results||[];
 if(!pending.length)return {total:0,restored:0,diverged:[] as {sku:string;expected:string;found:string}[],failed:[] as {sku:string;error:string}[]};

 const index=await buildSkuIndex();
 const diverged:{sku:string;expected:string;found:string}[]=[],failed:{sku:string;error:string}[]=[];
 let restored=0;
 for(const row of pending){
  const ref=index.get(row.sku);
  if(!ref){failed.push({sku:row.sku,error:"SKU não encontrado no catálogo da NuvemShop"});continue}
  if(ref.currentPromo!==row.price_black){
   diverged.push({sku:row.sku,expected:row.price_black,found:ref.currentPromo});
   continue;
  }
  try{
   // price_before é o promotional_price de antes de ativar a Black (string vazia = não tinha promoção).
   await nuvemshopApi(`/products/${ref.productId}/variants/${ref.variantId}`,{method:"PUT",body:JSON.stringify({promotional_price:row.price_before})});
   await db.prepare("UPDATE black_friday_prices SET restored_at=CURRENT_TIMESTAMP WHERE sku=?").bind(row.sku).run();
   restored++;
  }catch(error){failed.push({sku:row.sku,error:error instanceof Error?error.message:"erro desconhecido"})}
 }

 await logAudit({user:"Automático (cron)",action:"nuvemshop.restore_black_prices",detail:`${restored} restaurado(s) de ${pending.length}${diverged.length?` · ${diverged.length} divergente(s) (não mexido): ${diverged.map(d=>d.sku).join(", ")}`:""}${failed.length?` · falhou: ${failed.map(f=>`${f.sku} (${f.error})`).join(", ")}`:""}`});
 return {total:pending.length,restored,diverged,failed};
}

export async function POST(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master pode restaurar os preços da Black Friday."},{status:403});
  const result=await restoreBlackPrices();
  return NextResponse.json({ok:true,...result});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível restaurar os preços."},{status:500})}
}
