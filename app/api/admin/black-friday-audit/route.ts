import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";
import approvedPrices from "./approved-prices.json";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>typeof v==="object"&&v?String((v as AnyRecord).pt??(v as AnyRecord).es??(v as AnyRecord).en??""):String(v??"");
const PER_PAGE=50;

/** Auditoria somente-leitura: para cada um dos SKUs aprovados na planilha Black Friday,
 *  busca o cadastro REAL na NuvemShop (variação, categorias já atribuídas, estoque, situação,
 *  preço atual e promotional_price atual) via paginação completa do catálogo. Não escreve nada.
 *  Também testa se GET /categories responde, pra confirmar suporte à associação por categoria. */
export async function GET(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const url=new URL(request.url);
  const wantCategories=url.searchParams.get("categories")==="1";

  const approved=approvedPrices as {sku:string;desc:string;estoque:number;custo:number;atual:number;black:number}[];
  const wanted=new Map(approved.map(a=>[a.sku.replace(/^0+(?=\d)/,""),a]));

  const found=new Map<string,AnyRecord>();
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
    const images=Array.isArray(p.images)?p.images as AnyRecord[]:[];
    const categories=Array.isArray(p.categories)?(p.categories as AnyRecord[]).map(c=>({id:c.id,name:text(c.name)})):[];
    for(const v of variants){
     const skuRaw=String(v.sku||"").trim();
     const skuNorm=skuRaw.replace(/^0+(?=\d)/,"");
     if(skuRaw&&wanted.has(skuNorm)){
      found.set(skuNorm,{
       sku:skuRaw,
       productId:p.id,
       variantId:v.id,
       name:text(p.name),
       handle:text(p.handle),
       image:text(images[0]?.src),
       categories,
       published:p.published,
       stockVariant:v.stock,
       priceVariant:v.price,
       promotionalPriceVariant:v.promotional_price,
      });
     }
    }
   }
  }

  const rows=approved.map(a=>{
   const skuNorm=a.sku.replace(/^0+(?=\d)/,"");
   const real=found.get(skuNorm);
   return {
    sku:a.sku,
    descPlanilha:a.desc,
    estoquePlanilha:a.estoque,
    custoPlanilha:a.custo,
    precoAtualPlanilha:a.atual,
    precoBlackAprovado:a.black,
    encontradoNaNuvemshop:!!real,
    ...(real?{
     productId:real.productId,
     variantId:real.variantId,
     nomeReal:real.name,
     handleReal:real.handle,
     imagemReal:real.image,
     urlReal:real.handle?`/${real.handle}/`:null,
     categoriasReais:real.categories,
     categoriaIdsAtuais:(real.categories as {id:number}[]).map(c=>c.id),
     publicado:real.published,
     estoqueReal:real.stockVariant,
     precoAtualReal:real.priceVariant,
     promotionalPriceAtual:real.promotionalPriceVariant,
     precoDivergeDaPlanilha:Number(real.priceVariant)!==Number(a.atual),
    }:{}),
   };
  });

  const missing=rows.filter(r=>!r.encontradoNaNuvemshop);
  const priceDivergent=rows.filter(r=>r.encontradoNaNuvemshop&&r.precoDivergeDaPlanilha);
  const alreadyHasPromo=rows.filter(r=>r.encontradoNaNuvemshop&&r.promotionalPriceAtual);

  let categoriesTest:AnyRecord={tested:false};
  if(wantCategories){
   const catResp=await nuvemshopFetch(`/categories?per_page=50`);
   const catBody=await catResp.json().catch(()=>null);
   categoriesTest={tested:true,status:catResp.status,ok:catResp.ok,sample:Array.isArray(catBody)?catBody.slice(0,5).map((c:AnyRecord)=>({id:c.id,name:text(c.name)})):catBody};
  }

  return NextResponse.json({
   totalAprovados:approved.length,
   encontrados:found.size,
   faltando:missing.length,
   skusFaltando:missing.map(r=>r.sku),
   precoAtualDivergeDaPlanilha:priceDivergent.length,
   jaTemPromotionalPrice:alreadyHasPromo.length,
   categoriesTest,
   rows,
  });
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
