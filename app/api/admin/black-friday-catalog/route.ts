import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";
import items from "../activate-black-prices/black-prices.json";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>typeof v==="object"&&v?String((v as AnyRecord).pt??(v as AnyRecord).es??(v as AnyRecord).en??""):String(v??"");
const PER_PAGE=50;

/** Busca, pros 153 SKUs da Black Friday, a imagem e a URL (handle) reais já cadastradas
 *  na NuvemShop — pra montar a vitrine usando as fotos originais do produto, sem recriar
 *  nada. Só leitura. */
export async function GET(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const wanted=new Set((items as {sku:string}[]).map(i=>i.sku));
  const found=new Map<string,{name:string;image:string;handle:string}>();
  let maxPage=1;
  for(let page=1;page<=maxPage&&found.size<wanted.size;page++){
   const response=await nuvemshopFetch(`/products?page=${page}&per_page=${PER_PAGE}`);
   if(!response.ok)throw new Error(`Falha na página ${page} (status ${response.status})`);
   if(page===1){
    const total=Number(response.headers.get("x-total-count"))||0;
    maxPage=Math.max(1,Math.ceil(total/PER_PAGE));
   }
   const products=(await response.json().catch(()=>[])) as AnyRecord[];
   for(const p of products){
    const variants=Array.isArray(p.variants)?p.variants as AnyRecord[]:[];
    const images=Array.isArray(p.images)?p.images as AnyRecord[]:[];
    const image=text(images[0]?.src);
    const handle=text(p.handle);
    const name=text(p.name);
    for(const v of variants){
     const sku=String(v.sku||"").trim();
     if(sku&&wanted.has(sku))found.set(sku,{name,image,handle});
    }
   }
  }

  const missing=[...wanted].filter(s=>!found.has(s));
  return NextResponse.json({count:found.size,missing,catalog:Object.fromEntries(found)});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
