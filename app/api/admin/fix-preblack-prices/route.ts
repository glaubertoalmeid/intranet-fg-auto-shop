import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopApi,nuvemshopFetch} from "../../../../lib/nuvemshop";
import {logAudit} from "../../../../lib/audit";
import items from "./preblack-items.json";

type Item={realSku:string;name:string;restorePrice:number|null};
type AnyRecord=Record<string,unknown>;
type VariantRef={productId:unknown;variantId:unknown;promotionalPrice:string};

/** Corrige em massa o preço promocional dos produtos da campanha Pré-Black direto pela API
 *  da NuvemShop (não pelo importador de CSV em massa — esse trata célula vazia em
 *  "Preço promocional" como "não mexer", não como "remover", e por isso deixou 78 dos 79
 *  produtos presos no preço da campanha depois do fim dela em 31/10).
 *
 *  GET /products não filtra por SKU (esse campo vive na variação, não no produto — o
 *  parâmetro é simplesmente ignorado e devolve a página padrão). Por isso é preciso listar
 *  o catálogo paginado (per_page=200) e montar um índice sku→variação antes de corrigir.
 *  Processa em lotes (offset/limit) pra não estourar o teto de sub-requisições por
 *  invocação do Worker — a listagem gasta ~3 chamadas (477 produtos / 200 por página) mais
 *  1 PUT por item do lote. */
const PER_PAGE=50;
async function buildSkuIndex(){
 const index=new Map<string,VariantRef>();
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
   for(const v of variants){
    const sku=String(v.sku||"").trim();
    if(sku)index.set(sku,{productId:p.id,variantId:v.id,promotionalPrice:String(v.promotional_price??"")});
   }
  }
 }
 return index;
}

/** Checagem só-leitura: compara o preço promocional atual de cada um dos 79 itens com o
 *  esperado (vazio, ou o valor de restorePrice pro único item que já tinha promoção
 *  anterior) e aponta quais ainda estão presos no preço da campanha. */
export async function GET(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const all=items as Item[];
  const index=await buildSkuIndex();
  const stillOnCampaign:{sku:string;name:string;currentPromo:string;expected:string}[]=[];
  const notFound:string[]=[];
  for(const item of all){
   const ref=index.get(item.realSku);
   if(!ref){notFound.push(item.realSku);continue}
   const expected=item.restorePrice===null?"":String(item.restorePrice);
   if(ref.promotionalPrice!==expected){
    stillOnCampaign.push({sku:item.realSku,name:item.name,currentPromo:ref.promotionalPrice,expected});
   }
  }
  return NextResponse.json({total:all.length,indexSize:index.size,stillOnCampaignCount:stillOnCampaign.length,stillOnCampaign,notFound});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível checar o status."},{status:500})}
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master pode corrigir preços em massa na NuvemShop."},{status:403});

  const body=await request.json().catch(()=>({})) as {offset?:number;limit?:number};
  const offset=Math.max(0,Number(body.offset)||0),limit=Math.min(25,Math.max(1,Number(body.limit)||20));
  const all=items as Item[];
  const batch=all.slice(offset,offset+limit);

  const index=await buildSkuIndex();
  const updated:string[]=[],failed:{sku:string;error:string}[]=[];
  for(const item of batch){
   const ref=index.get(item.realSku);
   if(!ref){failed.push({sku:item.realSku,error:"SKU não encontrado no catálogo da NuvemShop"});continue}
   try{
    await nuvemshopApi(`/products/${ref.productId}/variants/${ref.variantId}`,{method:"PUT",body:JSON.stringify({promotional_price:item.restorePrice===null?"":String(item.restorePrice)})});
    updated.push(item.realSku);
   }catch(error){failed.push({sku:item.realSku,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  const nextOffset=offset+limit,done=nextOffset>=all.length;
  await logAudit({user:user.name,action:"nuvemshop.fix_preblack_prices",detail:`lote ${offset}-${offset+batch.length} de ${all.length} · índice: ${index.size} skus · ${updated.length} corrigido(s)${failed.length?` · falhou: ${failed.map(f=>`${f.sku} (${f.error})`).join(", ")}`:""}`});
  return NextResponse.json({ok:true,offset,limit,total:all.length,processed:batch.length,indexSize:index.size,updated:updated.length,failed,done,nextOffset:done?null:nextOffset});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível corrigir os preços na NuvemShop."},{status:500})}
}
