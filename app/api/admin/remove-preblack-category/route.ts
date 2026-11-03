import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";
import {logAudit} from "../../../../lib/audit";
import items from "../fix-preblack-prices/preblack-items.json";

const PREBLACK_CATEGORY_ID=41706462;
const PER_PAGE=50;

type Item={realSku:string;name:string};
type AnyRecord=Record<string,unknown>;
type ProductInfo={productId:unknown;categoryIds:number[]};

/** Desvincula os 79 produtos da campanha Pré-Black da categoria "Esquenta Pré-Black"
 *  (id 41706462) sem mexer nas outras categorias que cada produto tenha — o PUT da
 *  NuvemShop substitui a lista inteira de categorias, então é preciso ler a lista atual
 *  de cada produto e só remover essa, preservando o resto. Não apaga nenhum produto. */
async function buildProductIndex(){
 const index=new Map<string,ProductInfo>();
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
   const categoryIds=(Array.isArray(p.categories)?p.categories as AnyRecord[]:[]).map(c=>Number(c.id)).filter(Boolean);
   for(const v of variants){
    const sku=String(v.sku||"").trim();
    if(sku)index.set(sku,{productId:p.id,categoryIds});
   }
  }
 }
 return index;
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master pode alterar categorias em massa na NuvemShop."},{status:403});

  const body=await request.json().catch(()=>({})) as {offset?:number;limit?:number};
  const offset=Math.max(0,Number(body.offset)||0),limit=Math.min(25,Math.max(1,Number(body.limit)||20));
  const all=items as Item[];
  const batch=all.slice(offset,offset+limit);

  const index=await buildProductIndex();
  const updated:string[]=[],skipped:string[]=[],failed:{sku:string;error:string}[]=[];
  for(const item of batch){
   const ref=index.get(item.realSku);
   if(!ref){failed.push({sku:item.realSku,error:"SKU não encontrado no catálogo da NuvemShop"});continue}
   if(!ref.categoryIds.includes(PREBLACK_CATEGORY_ID)){skipped.push(item.realSku);continue}
   try{
    const remaining=ref.categoryIds.filter(id=>id!==PREBLACK_CATEGORY_ID);
    const response=await nuvemshopFetch(`/products/${ref.productId}`,{method:"PUT",body:JSON.stringify({categories:remaining})});
    if(!response.ok){
     const errBody=await response.text().catch(()=>"");
     throw new Error(`status ${response.status}: ${errBody.slice(0,150)}`);
    }
    updated.push(item.realSku);
   }catch(error){failed.push({sku:item.realSku,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  const nextOffset=offset+limit,done=nextOffset>=all.length;
  await logAudit({user:user.name,action:"nuvemshop.remove_preblack_category",detail:`lote ${offset}-${offset+batch.length} de ${all.length} · ${updated.length} removido(s) · ${skipped.length} já sem categoria${failed.length?` · falhou: ${failed.map(f=>`${f.sku} (${f.error})`).join(", ")}`:""}`});
  return NextResponse.json({ok:true,offset,limit,total:all.length,processed:batch.length,updated:updated.length,skipped:skipped.length,failed,done,nextOffset:done?null:nextOffset});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível remover a categoria na NuvemShop."},{status:500})}
}
