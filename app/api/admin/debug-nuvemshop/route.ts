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

  const prodResponse=await nuvemshopFetch("/products?page=1&per_page=5");
  const products=(await prodResponse.json().catch(()=>[])) as AnyRecord[];
  const productSummary=(Array.isArray(products)?products:[]).map(p=>({
   id:p.id,
   name:text(p.name),
   skus:(Array.isArray(p.variants)?p.variants as AnyRecord[]:[]).map(v=>v.sku),
   categories:(Array.isArray(p.categories)?p.categories as AnyRecord[]:[]).map(c=>({id:c.id,name:text(c.name)})),
  }));

  return NextResponse.json({catStatus:catResponse.status,categorySummary,prodStatus:prodResponse.status,productSummary});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
