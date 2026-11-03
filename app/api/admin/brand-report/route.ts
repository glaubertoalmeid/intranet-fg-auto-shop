import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>typeof v==="object"&&v?String((v as AnyRecord).pt??(v as AnyRecord).es??(v as AnyRecord).en??""):String(v??"");
const PER_PAGE=50;

/** Lista todos os produtos de uma marca (busca por substring, sem acentuação/caixa) direto
 *  da NuvemShop, um item por SKU/variação, com preço de venda e preço com desconto. Só
 *  leitura — nenhuma escrita na loja. */
export async function GET(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const url=new URL(request.url);
  const brandQuery=(url.searchParams.get("brand")||"").trim().toLowerCase();
  const discountPct=Number(url.searchParams.get("discount"))||10;
  if(!brandQuery)return NextResponse.json({error:"Informe a marca em ?brand="},{status:400});

  const items:{sku:string;name:string;brand:string;price:number;discountedPrice:number}[]=[];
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
    const brand=text(p.brand);
    if(!brand.toLowerCase().includes(brandQuery))continue;
    const variants=Array.isArray(p.variants)?p.variants as AnyRecord[]:[];
    const name=text(p.name);
    for(const v of variants){
     const sku=String(v.sku||"").trim();
     const price=Number(v.price)||0;
     const variantName=[v.values].flat().map((x:AnyRecord)=>text(x)).filter(Boolean).join(" ");
     items.push({
      sku,
      name:variantName&&variantName!=="Único"?`${name} - ${variantName}`:name,
      brand,
      price,
      discountedPrice:Math.round(price*(1-discountPct/100)*100)/100,
     });
    }
   }
  }

  return NextResponse.json({brandQuery,discountPct,count:items.length,items});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível gerar o relatório."},{status:500})}
}
