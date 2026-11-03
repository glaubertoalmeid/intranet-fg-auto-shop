import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>typeof v==="object"&&v?String((v as AnyRecord).pt??(v as AnyRecord).es??(v as AnyRecord).en??""):String(v??"");

/** Diagnóstico temporário: lista categorias da NuvemShop (pra achar a "Esquenta Pré-Black")
 *  e mostra como os produtos da campanha têm suas categorias montadas hoje, antes de
 *  qualquer alteração. */
export async function GET(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const catResponse=await nuvemshopFetch("/categories?per_page=100");
  const categories=(await catResponse.json().catch(()=>[])) as AnyRecord[];
  const categorySummary=(Array.isArray(categories)?categories:[]).map(c=>({id:c.id,name:text(c.name)}));

  const checkSkus=["0000000776","2011090","DHCI014","2026027"];
  const productSummary=[];
  for(let page=1;page<=10;page++){
   const r=await nuvemshopFetch(`/products?page=${page}&per_page=50`);
   const products=(await r.json().catch(()=>[])) as AnyRecord[];
   if(!Array.isArray(products)||!products.length)break;
   for(const p of products){
    const variants=(Array.isArray(p.variants)?p.variants as AnyRecord[]:[]);
    const sku=String(variants[0]?.sku||"");
    if(checkSkus.includes(sku)){
     productSummary.push({
      id:p.id,name:text(p.name),sku,
      price:variants[0]?.price,promotional_price:variants[0]?.promotional_price,
      categories:(Array.isArray(p.categories)?p.categories as AnyRecord[]:[]).map(c=>({id:c.id,name:text(c.name)})),
     });
    }
   }
   if(productSummary.length>=checkSkus.length)break;
  }

  return NextResponse.json({catStatus:catResponse.status,categorySummary,productSummary});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
