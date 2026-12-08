import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopApi,nuvemshopFetch} from "../../../../lib/nuvemshop";
import {logAudit} from "../../../../lib/audit";
import skuCategoria from "./sku-categoria.json";
import categoryIds from "./category-ids.json";
import fiveLSkus from "./5l-skus.json";

type AnyRecord=Record<string,unknown>;
type ProductRef={productId:number;categoryIds:number[]};

const PER_PAGE=50;
const categoryIdByName=new Map<string,number>(
 (categoryIds.subcategories as {id:number;name:string}[]).map(c=>[c.name,c.id])
);
const fiveLSet=new Set(fiveLSkus as string[]);
const skuToCategoria=new Map<string,string>((skuCategoria as {sku:string;categoria:string}[]).map(r=>[r.sku,r.categoria]));

/** Associa cada um dos 153 SKUs da Black Friday à sua subcategoria de finalidade (criada em
 *  create-black-friday-categories), SOMANDO ao array de categorias já existente do produto —
 *  nunca substituindo. PUT /products/{id} com "categories" é um array que REPLACE a lista
 *  inteira (confirmado na doc oficial): por isso sempre leio as categorias atuais do produto
 *  e só então escrevo [atuais + nova(s)], nunca a nova sozinha. Os 8 SKUs da "Linha
 *  Profissional 5L" recebem também essa subcategoria, além da sua categoria de finalidade —
 *  mesmo cadastro, nenhum produto novo. Processa em lotes (offset/limit) pelo mesmo motivo do
 *  fix-preblack-prices: listar o catálogo já gasta ~1 sub-requisição por página de 50 itens. */
async function buildProductIndex(){
 const index=new Map<string,ProductRef>();
 let maxPage=1;
 for(let page=1;page<=maxPage;page++){
  const response=await nuvemshopFetch(`/products?page=${page}&per_page=${PER_PAGE}`);
  if(!response.ok)throw new Error(`Falha ao listar página ${page} (status ${response.status})`);
  if(page===1){
   const total=Number(response.headers.get("x-total-count"))||0;
   maxPage=Math.max(1,Math.ceil(total/PER_PAGE));
  }
  const products=(await response.json().catch(()=>[])) as AnyRecord[];
  for(const p of products){
   const variants=Array.isArray(p.variants)?p.variants as AnyRecord[]:[];
   const categories=Array.isArray(p.categories)?(p.categories as AnyRecord[]).map(c=>Number(c.id)):[];
   for(const v of variants){
    const sku=String(v.sku||"").trim();
    if(sku&&skuToCategoria.has(sku))index.set(sku,{productId:p.id as number,categoryIds:categories});
   }
  }
 }
 return index;
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const body=await request.json().catch(()=>({})) as {offset?:number;limit?:number};
  const offset=Math.max(0,Number(body.offset)||0),limit=Math.min(25,Math.max(1,Number(body.limit)||20));
  const allSkus=[...skuToCategoria.keys()];
  const batch=allSkus.slice(offset,offset+limit);

  const index=await buildProductIndex();
  const updated:{sku:string;categoriasAntes:number[];categoriasDepois:number[]}[]=[];
  const skipped:{sku:string;motivo:string}[]=[];
  const failed:{sku:string;error:string}[]=[];

  for(const sku of batch){
   const categoria=skuToCategoria.get(sku)!;
   const targetId=categoryIdByName.get(categoria);
   if(!targetId){failed.push({sku,error:`categoria desconhecida: ${categoria}`});continue}
   const ref=index.get(sku);
   if(!ref){failed.push({sku,error:"SKU não encontrado no catálogo"});continue}

   const wanted=new Set(ref.categoryIds);
   wanted.add(targetId);
   wanted.add(categoryIds.parentId as number);
   if(fiveLSet.has(sku)){
    const fiveLId=categoryIdByName.get("Linha Profissional 5L");
    if(fiveLId)wanted.add(fiveLId);
   }
   const novo=[...wanted].sort((a,b)=>a-b);
   const atual=[...ref.categoryIds].sort((a,b)=>a-b);
   if(JSON.stringify(novo)===JSON.stringify(atual)){
    skipped.push({sku,motivo:"já associado, nada a fazer"});
    continue;
   }
   try{
    await nuvemshopApi(`/products/${ref.productId}`,{method:"PUT",body:JSON.stringify({categories:novo})});
    updated.push({sku,categoriasAntes:atual,categoriasDepois:novo});
   }catch(error){failed.push({sku,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  const nextOffset=offset+limit,done=nextOffset>=allSkus.length;
  await logAudit({user:user.name,action:"nuvemshop.associate_black_friday_categories",detail:`lote ${offset}-${offset+batch.length} de ${allSkus.length} · ${updated.length} associado(s) · ${skipped.length} já ok · ${failed.length?`falhou: ${failed.map(f=>f.sku).join(", ")}`:"sem falhas"}`});
  return NextResponse.json({ok:true,offset,limit,total:allSkus.length,processed:batch.length,updated,skipped,failed,done,nextOffset:done?null:nextOffset});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
