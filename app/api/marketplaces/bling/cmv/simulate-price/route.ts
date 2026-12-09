import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../../lib/auth";
import {serverPrice} from "../../../../../../lib/pricing-server";
import {suggestedListPrice} from "../../../../../../lib/pricing-engine";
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
  const packagingCostConfirmed=body.packagingCost!==undefined&&body.packagingCost!==null&&body.packagingCost!=="";
  const extraCostConfirmed=body.extraCost!==undefined&&body.extraCost!==null&&body.extraCost!=="";
  let cost=num(body.cost);
  const extraCost=num(body.extraCost);
  let weight=num(body.weight),height=num(body.height),width=num(body.width),length=num(body.length);
  const costGivenManually=cost>0,dimsGivenManually=!!(weight&&height&&width&&length);
  const sku=String(body.sku||"").trim();
  let productFound=false,costFromCatalog=false,dimsFromCatalog=false;
  if(sku&&(!cost||!weight||!height||!width||!length)){
   const {data:product}=await getSupabase().from("products").select("cost,weight,height,width,length").eq("sku",sku).limit(1).maybeSingle();
   if(product){
    productFound=true;
    if(!cost&&num(product.cost)){cost=num(product.cost);costFromCatalog=true;}
    if(!weight&&num(product.weight)){weight=num(product.weight);dimsFromCatalog=true;}
    if(!height&&num(product.height)){height=num(product.height);dimsFromCatalog=true;}
    if(!width&&num(product.width)){width=num(product.width);dimsFromCatalog=true;}
    if(!length&&num(product.length)){length=num(product.length);dimsFromCatalog=true;}
   }
  }
  const costSource=costGivenManually?"informado_manualmente":costFromCatalog?"catalogo_sincronizado_bling":"indisponivel";
  const dimsSource=dimsGivenManually?"informado_manualmente":dimsFromCatalog?"catalogo_sincronizado_bling_parcial_ou_completo":"indisponivel";
  // O motor (lib/pricing-engine.ts) não modela desconto percentual por pedido e NÃO é
  // alterado aqui — ele continua calculando salePrice como o preço líquido que preserva a
  // margem configurada. Um desconto médio histórico incide sobre o PREÇO DE VENDA (o que o
  // comprador efetivamente paga a menos), não sobre o custo do produto — são grandezas muito
  // diferentes (o preço de venda já embute margem+comissão+imposto por cima do custo), então
  // somar `cost*avgDiscountRate` ao custo SUBESTIMA sistematicamente o impacto real do
  // desconto (quanto maior a margem/comissão do canal, maior o erro). Correção: em vez de
  // inflar o custo, sugerimos um preço de TABELA maior que, após o desconto médio ser
  // aplicado no checkout, resulta no `salePrice` calculado pelo motor (preço líquido-alvo) —
  // o motor em si nunca vê nem precisa saber do desconto.
  const avgDiscountRate=Math.max(0,Math.min(0.9,num(body.avgDiscountRate)));

  if(!cost)return NextResponse.json({error:"Custo indisponível para simulação — informe o custo manualmente ou cadastre-o no Bling.",limitation:true,productFound});

  try{
   const result=await serverPrice({platform,modality:body.modality,cost,packagingCost,extraCost,weight,height,width,length});
   let listPriceSuggested:number|null=null;
   let discountNote="";
   if(avgDiscountRate>0){
    listPriceSuggested=suggestedListPrice(result.salePrice,avgDiscountRate);
    discountNote=` · desconto médio histórico (${(avgDiscountRate*100).toFixed(1)}%): o "salePrice" abaixo é o preço LÍQUIDO (pós-desconto) necessário pra manter a margem configurada — ESTIMATIVA, não garantia; para obter esse líquido após dar o desconto médio no checkout, o preço de TABELA sugerido é R$ ${listPriceSuggested.toFixed(2)}.`;
   }
   const assumptions={
    costSource,dimsSource,
    packagingCostIsZeroAssumed:!packagingCostConfirmed,
    extraCostIsZeroAssumed:!extraCostConfirmed,
    rateConfigUpdatedAt:result.rateConfigUpdatedAt,
    rateConfigUpdatedBy:result.rateConfigUpdatedBy,
    rateConfigIsDefault:result.rateConfigIsDefault,
   };
   return NextResponse.json({ok:true,...result,listPriceSuggested,assumptions,note:`Simulação apenas — nenhum preço foi salvo ou publicado. Margem projetada é uma estimativa com os parâmetros informados, não garantia de rentabilidade.${discountNote}`});
  }catch(error){
   return NextResponse.json({error:`${error instanceof Error?error.message:"Não foi possível simular este preço."} — limitação identificada pelo motor de precificação, não erro do sistema.`,limitation:true});
  }
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível simular o preço."},{status:500})}
}
