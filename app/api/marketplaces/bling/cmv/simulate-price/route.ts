import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../../lib/auth";
import {serverPrice} from "../../../../../../lib/pricing-server";
import {getSupabase} from "../../../../../../lib/supabase";

const num=(v:unknown)=>Number(v)||0;

function platformOf(channel:string):"ml"|"shopee"|null{
 if(/mercado livre/i.test(channel))return "ml";
 if(/shopee/i.test(channel))return "shopee";
 return null;
}

/** FG-CL-005 Entrega 2 — "Simulação de reajustes". Reaproveita o motor de precificação
 *  existente (lib/pricing-engine.ts via lib/pricing-server.ts `serverPrice` — o mesmo
 *  motor usado pela tela de Configuração de preços e pelo calculador HTML), nunca recria
 *  o cálculo. Só simula: não grava preço comercial nem publica nada em marketplace algum.
 *
 *  Quando faltar dado suficiente (canal sem suporte no motor, custo indisponível, peso/
 *  dimensões ausentes para Mercado Livre), a resposta identifica a limitação explicitamente
 *  (campo `limitation:true`) em vez de simular com valores inventados ou devolver um
 *  número silenciosamente incompleto. */
export async function POST(request:Request){
 try{
  await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as Record<string,unknown>;
  const channel=String(body.channel||"");
  const platform=platformOf(channel);
  if(!platform)return NextResponse.json({error:`Simulação não suportada para o canal "${channel||"desconhecido"}" — o motor de precificação cobre apenas Mercado Livre e Shopee.`,limitation:true});

  const packagingCost=num(body.packagingCost);
  let cost=num(body.cost),extraCost=num(body.extraCost);
  let weight=num(body.weight),height=num(body.height),width=num(body.width),length=num(body.length);
  const sku=String(body.sku||"").trim();
  let productFound=false;
  if(sku&&(!cost||!weight||!height||!width||!length)){
   const {data:product}=await getSupabase().from("products").select("cost,weight,height,width,length").eq("sku",sku).limit(1).maybeSingle();
   if(product){
    productFound=true;
    cost=cost||num(product.cost);weight=weight||num(product.weight);height=height||num(product.height);width=width||num(product.width);length=length||num(product.length);
   }
  }
  // O motor não modela desconto percentual por pedido — quando o SKU/canal tem desconto
  // médio histórico relevante, soma-se como custo adicional estimado, com a ressalva
  // explícita na nota de retorno (nunca escondido dentro do número final).
  const avgDiscountRate=Math.max(0,Math.min(0.9,num(body.avgDiscountRate)));
  const discountNote=avgDiscountRate>0?` · desconto médio histórico (${(avgDiscountRate*100).toFixed(1)}%) somado como custo adicional estimado`:"";
  if(avgDiscountRate>0)extraCost+=cost*avgDiscountRate;

  if(!cost)return NextResponse.json({error:"Custo indisponível para simulação — informe o custo manualmente ou cadastre-o no Bling.",limitation:true,productFound});

  try{
   const result=await serverPrice({platform,modality:body.modality,cost,packagingCost,extraCost,weight,height,width,length});
   return NextResponse.json({ok:true,...result,note:`Simulação apenas — nenhum preço foi salvo ou publicado.${discountNote}`});
  }catch(error){
   return NextResponse.json({error:`${error instanceof Error?error.message:"Não foi possível simular este preço."} — limitação identificada pelo motor de precificação, não erro do sistema.`,limitation:true});
  }
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível simular o preço."},{status:500})}
}
