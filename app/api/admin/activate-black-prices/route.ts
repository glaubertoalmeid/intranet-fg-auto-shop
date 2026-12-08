import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopApi,nuvemshopFetch} from "../../../../lib/nuvemshop";
import {logAudit} from "../../../../lib/audit";
import {getRuntimeDb} from "../../../../db/runtime";
import items from "./black-prices.json";

type Item={sku:string;name:string;blackPrice:number};
type AnyRecord=Record<string,unknown>;
type VariantRef={productId:unknown;variantId:unknown;currentPrice:number;currentPromo:string};
const PER_PAGE=50;

/** Liga os preços promocionais da Black Friday 2026 — mesmo padrão de busca do
 *  fix-preblack-prices (a listagem /products não devolve o preço em formato confiável
 *  pra filtro, então monta um índice sku→variação paginando o catálogo inteiro).
 *  Grava em black_friday_prices o preço real de venda ANTES de aplicar, pra o restore
 *  automático de 01/12 saber comparar e nunca sobrescrever cegamente. */
async function initTable(){
 await getRuntimeDb().prepare(`CREATE TABLE IF NOT EXISTS black_friday_prices (
  sku TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  price_before TEXT NOT NULL DEFAULT '',
  price_black TEXT NOT NULL DEFAULT '',
  activated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  restored_at TEXT
 )`).run();
}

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
    if(sku)index.set(sku.replace(/^0+(?=\d)/,""),{productId:p.id,variantId:v.id,currentPrice:Number(v.price)||0,currentPromo:String(v.promotional_price??"")});
   }
  }
 }
 return index;
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master pode ligar os preços da Black Friday."},{status:403});
  await initTable();

  const body=await request.json().catch(()=>({})) as {offset?:number;limit?:number};
  const offset=Math.max(0,Number(body.offset)||0),limit=Math.min(20,Math.max(1,Number(body.limit)||20));
  const all=items as Item[];
  const batch=all.slice(offset,offset+limit);

  const index=await buildSkuIndex();
  const db=getRuntimeDb();
  const updated:string[]=[],failed:{sku:string;error:string}[]=[];
  for(const item of batch){
   const ref=index.get(item.sku.replace(/^0+(?=\d)/,""));
   if(!ref){failed.push({sku:item.sku,error:"SKU não encontrado no catálogo da NuvemShop"});continue}
   try{
    await nuvemshopApi(`/products/${ref.productId}/variants/${ref.variantId}`,{method:"PUT",body:JSON.stringify({promotional_price:String(item.blackPrice)})});
    await db.prepare(`INSERT INTO black_friday_prices(sku,name,price_before,price_black,activated_at,restored_at)
     VALUES(?,?,?,?,CURRENT_TIMESTAMP,NULL)
     ON CONFLICT(sku) DO UPDATE SET name=excluded.name,price_before=excluded.price_before,price_black=excluded.price_black,activated_at=CURRENT_TIMESTAMP,restored_at=NULL`)
     .bind(item.sku,item.name,ref.currentPromo||String(ref.currentPrice),String(item.blackPrice)).run();
    updated.push(item.sku);
   }catch(error){failed.push({sku:item.sku,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  const nextOffset=offset+limit,done=nextOffset>=all.length;
  await logAudit({user:user.name,action:"nuvemshop.activate_black_prices",detail:`lote ${offset}-${offset+batch.length} de ${all.length} · ${updated.length} ligado(s)${failed.length?` · falhou: ${failed.map(f=>`${f.sku} (${f.error})`).join(", ")}`:""}`});
  return NextResponse.json({ok:true,offset,limit,total:all.length,processed:batch.length,updated:updated.length,failed,done,nextOffset:done?null:nextOffset});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível ligar os preços da Black Friday."},{status:500})}
}
