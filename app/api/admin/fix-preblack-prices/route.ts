import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopApi} from "../../../../lib/nuvemshop";
import {logAudit} from "../../../../lib/audit";
import items from "./preblack-items.json";

type Item={realSku:string;name:string;restorePrice:number|null};
type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};

/** Corrige em massa o preço promocional dos produtos da campanha Pré-Black direto pela API
 *  da NuvemShop (não pelo importador de CSV em massa — esse trata célula vazia em
 *  "Preço promocional" como "não mexer", não como "remover", e por isso deixou 78 dos 79
 *  produtos presos no preço da campanha depois do fim dela em 31/10). Processa em lotes
 *  (offset/limit) pra não estourar o teto de sub-requisições por invocação do Worker —
 *  cada item gasta até 2 chamadas externas (busca por SKU + PUT na variação). */
async function fixOne(item:Item){
 const search=record(await nuvemshopApi(`/products?sku=${encodeURIComponent(item.realSku)}`));
 const products=Array.isArray(search)?search:(Array.isArray((search as AnyRecord).products)?(search as AnyRecord).products as unknown[]:[]);
 for(const p of (Array.isArray(search)?search:products) as AnyRecord[]){
  const variants=Array.isArray(p.variants)?p.variants as AnyRecord[]:[];
  const variant=variants.find(v=>String(v.sku||"").trim()===item.realSku);
  if(!variant)continue;
  await nuvemshopApi(`/products/${p.id}/variants/${variant.id}`,{method:"PUT",body:JSON.stringify({promotional_price:item.restorePrice===null?"":String(item.restorePrice)})});
  return true;
 }
 throw new Error(`SKU ${item.realSku} não encontrado na NuvemShop`);
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master pode corrigir preços em massa na NuvemShop."},{status:403});

  const body=await request.json().catch(()=>({})) as {offset?:number;limit?:number};
  const offset=Math.max(0,Number(body.offset)||0),limit=Math.min(25,Math.max(1,Number(body.limit)||20));
  const all=items as Item[];
  const batch=all.slice(offset,offset+limit);

  const updated:string[]=[],failed:{sku:string;error:string}[]=[];
  for(const item of batch){
   try{await fixOne(item);updated.push(item.realSku)}
   catch(error){failed.push({sku:item.realSku,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  const nextOffset=offset+limit,done=nextOffset>=all.length;
  await logAudit({user:user.name,action:"nuvemshop.fix_preblack_prices",detail:`lote ${offset}-${offset+batch.length} de ${all.length} · ${updated.length} corrigido(s)${failed.length?` · falhou: ${failed.map(f=>`${f.sku} (${f.error})`).join(", ")}`:""}`});
  return NextResponse.json({ok:true,offset,limit,total:all.length,processed:batch.length,updated:updated.length,failed,done,nextOffset:done?null:nextOffset});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível corrigir os preços na NuvemShop."},{status:500})}
}
