import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>typeof v==="object"&&v?String((v as AnyRecord).pt??(v as AnyRecord).es??(v as AnyRecord).en??""):String(v??"");
const PER_PAGE=50;

/** Lista somente-leitura: pagina o catálogo inteiro e retorna todo produto cujo nome
 *  contenha "nitro", com SKU, productId e variantId de cada variação — pra identificar
 *  quais têm zero à esquerda no SKU antes de corrigir no Bling e na NuvemShop. */
export async function GET(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const found:AnyRecord[]=[];
  let page=1,maxPage=1;
  do{
   const response=await nuvemshopFetch(`/products?page=${page}&per_page=${PER_PAGE}`);
   if(!response.ok)throw new Error(`Falha na página ${page} (status ${response.status})`);
   if(page===1){
    const total=Number(response.headers.get("x-total-count"))||0;
    maxPage=Math.max(1,Math.ceil(total/PER_PAGE));
   }
   const products=(await response.json().catch(()=>[])) as AnyRecord[];
   for(const p of products){
    const name=text(p.name);
    if(!name.toLowerCase().includes("nitro"))continue;
    const brand=typeof p.brand==="object"&&p.brand?text((p.brand as AnyRecord).name??p.brand):text(p.brand);
    const variants=Array.isArray(p.variants)?p.variants as AnyRecord[]:[];
    for(const v of variants){
     const sku=String(v.sku||"").trim();
     found.push({productId:p.id,variantId:v.id,sku,name,brand,temZeroEsquerda:/^0+\d/.test(sku)});
    }
   }
   page++;
  }while(page<=maxPage);

  return NextResponse.json({total:found.length,comZeroEsquerda:found.filter(f=>f.temZeroEsquerda).length,produtos:found});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
