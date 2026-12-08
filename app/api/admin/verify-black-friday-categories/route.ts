import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";
import skuCategoria from "./sku-categoria.json";
import categoryIds from "./category-ids.json";
import fiveLSkus from "./5l-skus.json";

type AnyRecord=Record<string,unknown>;

const approvedByCategoria=new Map<string,Set<string>>();
for(const row of skuCategoria as {sku:string;categoria:string}[]){
 if(!approvedByCategoria.has(row.categoria))approvedByCategoria.set(row.categoria,new Set());
 approvedByCategoria.get(row.categoria)!.add(row.sku.replace(/^0+(?=\d)/,""));
}
const fiveLSet=new Set((fiveLSkus as string[]).map(s=>s.replace(/^0+(?=\d)/,"")));

/** Auditoria somente-leitura: para cada subcategoria da Black Friday, lista os SKUs que a
 *  NuvemShop REALMENTE retorna via GET /products?category_id=X (fonte da verdade do que a
 *  vitrine nativa exibe), e compara com os SKUs aprovados pra essa categoria na planilha.
 *  Aponta tanto SKUs a mais (não aprovados, não deveriam estar ali) quanto SKUs faltando
 *  (aprovados mas que a API não devolve pra essa categoria). */
export async function GET(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const results:AnyRecord[]=[];
  for(const sub of categoryIds.subcategories as {id:number;name:string}[]){
   const expected=sub.name==="Linha Profissional 5L"?fiveLSet:(approvedByCategoria.get(sub.name)||new Set());
   const realSkus=new Set<string>();
   const realDetails:{sku:string;name:string;productId:number}[]=[];
   let page=1,maxPage=1;
   do{
    const response=await nuvemshopFetch(`/products?category_id=${sub.id}&page=${page}&per_page=50`);
    if(!response.ok)throw new Error(`Falha categoria ${sub.name} página ${page} (status ${response.status})`);
    if(page===1){
     const total=Number(response.headers.get("x-total-count"))||0;
     maxPage=Math.max(1,Math.ceil(total/50));
    }
    const products=(await response.json().catch(()=>[])) as AnyRecord[];
    for(const p of products){
     const variants=Array.isArray(p.variants)?p.variants as AnyRecord[]:[];
     const name=typeof p.name==="object"&&p.name?String((p.name as AnyRecord).pt??""):String(p.name??"");
     for(const v of variants){
      const sku=String(v.sku||"").trim();
      const skuNorm=sku.replace(/^0+(?=\d)/,"");
      if(sku){realSkus.add(skuNorm);realDetails.push({sku,name,productId:p.id as number})}
     }
    }
    page++;
   }while(page<=maxPage);

   const extras=[...realSkus].filter(s=>!expected.has(s)).map(s=>realDetails.find(d=>d.sku.replace(/^0+(?=\d)/,"")===s));
   const missing=[...expected].filter(s=>!realSkus.has(s));
   results.push({
    categoria:sub.name,
    categoryId:sub.id,
    totalReal:realSkus.size,
    totalEsperado:expected.size,
    extras,
    missing,
   });
  }

  const totalExtras=results.reduce((s,r)=>s+(r.extras as unknown[]).length,0);
  const totalMissing=results.reduce((s,r)=>s+(r.missing as unknown[]).length,0);
  return NextResponse.json({totalExtras,totalMissing,results});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
