import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>typeof v==="object"&&v?String((v as AnyRecord).pt??(v as AnyRecord).es??(v as AnyRecord).en??""):String(v??"");
const PER_PAGE=50;

/** Diagnóstico temporário: lista nome + marca + SKUs de todo o catálogo, pra comparar
 *  "marca contém X" vs "nome contém X" e achar itens de uma linha cujo campo brand não
 *  foi preenchido no cadastro da NuvemShop. */
export async function GET(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const all:{id:unknown;name:string;brand:string;skus:string[]}[]=[];
  let maxPage=1;
  for(let page=1;page<=maxPage;page++){
   const response=await nuvemshopFetch(`/products?page=${page}&per_page=${PER_PAGE}`);
   if(!response.ok)throw new Error(`Falha na página ${page} (status ${response.status})`);
   if(page===1){
    const total=Number(response.headers.get("x-total-count"))||0;
    maxPage=Math.max(1,Math.ceil(total/PER_PAGE));
   }
   const products=(await response.json().catch(()=>[])) as AnyRecord[];
   for(const p of products){
    const variants=Array.isArray(p.variants)?p.variants as AnyRecord[]:[];
    all.push({id:p.id,name:text(p.name),brand:text(p.brand),skus:variants.map(v=>String(v.sku||""))});
   }
  }

  return NextResponse.json({total:all.length,products:all});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
