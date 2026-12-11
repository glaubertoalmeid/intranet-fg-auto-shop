import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {fetchAllRows,getSupabase} from "../../../../lib/supabase";
import {blingApi} from "../../../../lib/bling";
import {Budget,channelsLookup,loadCmvItems} from "../../marketplaces/bling/cmv/route";
import {consolidateBySkuChannel} from "../../../../lib/cmv-client";
import {recommendedPrice,projectedContributionMarginPct,effectiveMarkup,type PricingMethod} from "../../../../lib/pricing-policy";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const num=(v:unknown)=>Number(v)||0;
const text=(v:unknown)=>String(v??"").trim();

/** Etapa 3 — calcula preço mínimo e preço para margem ideal, por produto e canal.
 *  Comissão/frete/outras despesas não são configurados à mão: são a MÉDIA OBSERVADA
 *  nas vendas reais dos últimos 90 dias daquele canal (% sobre o faturamento) — dado real
 *  em vez de suposição, consistente com o resto do módulo de CMV. Se não houver histórico
 *  suficiente, o cálculo é sinalizado como incompleto em vez de assumir taxa zero.
 *  O preço "atual" vem de /produtos/lojas (preço por loja/canal do Bling), NÃO do
 *  produtos.sale_price único — confirmado com dado real que um mesmo produto tem preço
 *  diferente registrado em cada canal (ex.: R$119 no ML, R$104 na Shopee, R$89,90 na loja).
 *
 *  FIN-01 Gestão de Rentabilidade Rev01: além do preço "estimado com taxas históricas" já
 *  existente (priceMin/priceIdeal, que esta etapa preserva como parâmetro anterior), passa
 *  a calcular o preço RECOMENDADO pela política comercial aprovada (margem de contribuição
 *  ideal 15% para Mercado Livre/Shopee, markup 50% sobre custo para Loja física/Nuvemshop —
 *  ver lib/pricing-policy.ts), o markup efetivo do preço hoje praticado, a margem de
 *  contribuição PREVISTA se o preço recomendado for praticado, e a margem de contribuição
 *  REALIZADA nas vendas reais desse produto/canal nos últimos 90 dias (reaproveita
 *  consolidateBySkuChannel sobre os mesmos itens já decompostos do módulo de CMV — nunca
 *  recalcula comissão/frete/desconto/imposto do zero). */
export async function GET(request:Request){
 try{
  await requirePermission("relatorios_cmv");
  const url=new URL(request.url);
  const productId=url.searchParams.get("productId")||"";
  const channel=url.searchParams.get("channel")||"";
  if(!productId||!channel)return NextResponse.json({error:"Informe productId e channel."},{status:400});

  const supabase=getSupabase();
  const incomplete:string[]=[];

  const {data:product}=await supabase.from("products").select("bling_product_id,product_name:name,sku,cost,sale_price").eq("bling_product_id",productId).maybeSingle();
  if(!product)return NextResponse.json({error:`Produto ${productId} não encontrado.`},{status:404});
  const cost=num(product.cost);
  if(cost<=0)incomplete.push("Produto sem custo cadastrado no Bling — preço mínimo não pode ser calculado.");

  const {data:settings}=await supabase.from("product_settings").select("packaging_cost,extra_cost").eq("bling_product_id",productId).maybeSingle();
  const packaging=num(settings?.packaging_cost),extra=num(settings?.extra_cost);
  if(!settings)incomplete.push("Sem embalagem/despesa extra configurada — assumindo R$0 (pode estar subestimando o custo).");

  const {data:marginRow}=await supabase.from("cmv_margin_config").select("tax_rate,margin_min,margin_ideal,pricing_method,markup_ideal").eq("channel",channel).maybeSingle();
  const {data:generalRow}=marginRow?{data:null}:await supabase.from("cmv_margin_config").select("tax_rate,margin_min,margin_ideal,pricing_method,markup_ideal").eq("channel","geral").maybeSingle();
  const cfg=marginRow||generalRow;
  if(!cfg)incomplete.push(`Canal "${channel}" sem imposto/margem configurados (Gestão de Rentabilidade → % Margem de contribuição).`);
  const taxRate=num(cfg?.tax_rate)/100,marginMin=num(cfg?.margin_min)/100,marginIdeal=num(cfg?.margin_ideal)/100;
  // Canal sem linha própria cai no fallback "geral", que nunca tem método/markup
  // dedicados pela política — sinalizado abaixo como herança, não decisão explícita pra
  // este canal (ver OS Seção 6 — configuração individual por canal).
  const pricingMethod=(text(cfg?.pricing_method)||"contribution_margin") as PricingMethod;
  const markupIdeal=cfg?.markup_ideal!=null?num(cfg.markup_ideal):null;
  if(!marginRow&&generalRow)incomplete.push(`Canal "${channel}" sem política própria configurada — usando o método/parâmetros da regra geral como herança (Gestão de Rentabilidade → Regras e automações).`);

  // Taxa de comissão/frete observada de verdade no canal — não é por produto (produto
  // novo não tem histórico próprio), é a média do canal nos últimos 90 dias.
  const from=new Date(Date.now()-90*86400000).toISOString().slice(0,10);
  const channelSales=await fetchAllRows<{revenue:number;commission:number;freight_cost:number;other_fees:number}>((from_,to_)=>
   supabase.from("cmv_sales").select("revenue,commission,freight_cost,other_fees").eq("channel",channel).eq("cancelled",false).gte("sale_date",from).range(from_,to_)
  );
  const totalRevenue=channelSales.reduce((s,r)=>s+num(r.revenue),0);
  let commissionRate=0,freightRate=0,otherFeesRate=0;
  if(totalRevenue>0){
   commissionRate=channelSales.reduce((s,r)=>s+num(r.commission),0)/totalRevenue;
   freightRate=channelSales.reduce((s,r)=>s+num(r.freight_cost),0)/totalRevenue;
   otherFeesRate=channelSales.reduce((s,r)=>s+num(r.other_fees),0)/totalRevenue;
  }else{
   incomplete.push(`Sem histórico de vendas do canal "${channel}" nos últimos 90 dias — comissão/frete assumidos como 0% (provavelmente subestimado).`);
  }

  // Preço real vigente nesse canal — /produtos/lojas devolve um preço por loja do Bling;
  // resolve o nome de cada loja via /canais-venda (mesmo lookup usado no sync do CMV).
  let currentChannelPrice:number|null=null;
  try{
   const budget=new Budget(20);
   const [lojasResp,channels]=await Promise.all([blingApi(`/produtos/lojas?idProduto=${productId}`),channelsLookup(budget)]);
   const lojaRows=list(lojasResp.data).map(record);
   const match=lojaRows.find(row=>channels.get(text(record(row.loja).id))===channel);
   if(match)currentChannelPrice=num(match.precoPromocional)||num(match.preco);
   else if(lojaRows.length)incomplete.push(`Produto tem preço cadastrado em outra(s) loja(s) do Bling, mas nenhuma corresponde ao canal "${channel}" — confira o vínculo de canal de venda.`);
  }catch{incomplete.push("Não foi possível consultar o preço por loja no Bling agora.")}

  const fixedCost=cost+packaging+extra;
  const rates={commissionRate,freightRate,otherFeesRate,taxRate};
  // "Estimado com taxas históricas" — cálculo já existente (parâmetro anterior),
  // preservado sem alteração: continua respondendo "que preço faria esse % de margem de
  // contribuição, dadas as taxas reais observadas", independente da política nova.
  const computePrice=(marginPct:number)=>{
   const denom=1-commissionRate-freightRate-otherFeesRate-taxRate-marginPct;
   if(denom<=0)return null;
   return fixedCost/denom;
  };
  const priceMin=computePrice(marginMin);
  const priceIdeal=computePrice(marginIdeal);
  if(priceMin===null||priceIdeal===null)incomplete.push("Comissão+frete+imposto+margem somam 100% ou mais da venda — não existe preço que cubra esses custos nesse canal com a margem configurada.");

  // "Recomendado pela política comercial" — NOVO (FIN-01 Gestão de Rentabilidade Rev01):
  // margem de contribuição ideal 15% (ML/Shopee) ou markup 50% sobre custo (Loja
  // física/Nuvemshop), conforme o método configurado para o canal (ver migração
  // supabase/migrations/20261210120000_cmv_margin_config_pricing_method.sql).
  const priceRecommended=recommendedPrice(fixedCost,cost,{pricingMethod,marginIdealPct:marginIdeal*100,markupIdealPct:markupIdeal},rates);
  if(priceRecommended===null)incomplete.push(pricingMethod==="markup_cost"?"Markup ideal não configurado para este canal — preço recomendado pela política não pode ser calculado.":"Comissão+frete+imposto+margem ideal somam 100% ou mais da venda — preço recomendado pela política não existe nesse canal.");
  const contributionMarginProjetada=projectedContributionMarginPct(priceRecommended,fixedCost,rates);
  const markupEfetivo=effectiveMarkup(currentChannelPrice,cost);
  const divergenciaPrecoPraticado=currentChannelPrice!=null&&priceRecommended!=null?currentChannelPrice-priceRecommended:null;
  // Tolerância de 2% pra não sinalizar como "abaixo da política" uma diferença de
  // centavos de arredondamento — só divergência real conta.
  const abaixoDaPolitica=divergenciaPrecoPraticado!=null&&priceRecommended!=null?divergenciaPrecoPraticado<(-0.02*priceRecommended):null;

  // "Margem de contribuição realizada" — das vendas REAIS desse produto/canal nos últimos
  // 90 dias, reaproveitando a mesma decomposição por item (comissão/frete/desconto/
  // imposto) do módulo de CMV, nunca recalculada à parte (ver cmv/route.ts, loadCmvItems).
  let contributionMarginRealizada:number|null=null,realizedSalesCount=0;
  try{
   const sku=text(product.sku);
   const {items}=await loadCmvItems({from,to:new Date().toISOString().slice(0,10),channel,brand:"",category:"",seller:"",product:sku,orderRef:""});
   const matching=items.filter(i=>i.product_id===productId);
   realizedSalesCount=matching.length;
   if(matching.length){
    const [row]=consolidateBySkuChannel(matching.map(i=>({product_id:i.product_id,sku:i.sku,product_name:i.product_name,channel:i.channel,quantity:i.quantity,revenue:i.revenue,cost:i.cost,costConfidence:i.costConfidence,commission:i.commission,freight:i.freight,discount:i.discount,tax:i.tax,result:i.result,feesPending:i.feesPending})));
    if(row)contributionMarginRealizada=row.contributionMarginPct;
   }else{
    incomplete.push(`Sem venda real deste produto no canal "${channel}" nos últimos 90 dias — margem de contribuição realizada não pode ser calculada (não é o mesmo que a margem PREVISTA, que é uma projeção).`);
   }
  }catch{incomplete.push("Não foi possível consultar as vendas reais deste produto para calcular a margem de contribuição realizada.")}

  return NextResponse.json({
   productId,productName:product.product_name,channel,
   inputs:{cost,packaging,extra,taxRatePct:taxRate*100,marginMinPct:marginMin*100,marginIdealPct:marginIdeal*100,commissionRatePct:commissionRate*100,freightRatePct:freightRate*100,otherFeesRatePct:otherFeesRate*100,observedSalesCount:channelSales.length},
   pricingMethod,markupIdealPct:markupIdeal,
   priceMin,priceIdeal,priceRecommended,currentChannelPrice,blingDefaultPrice:num(product.sale_price),
   markupEfetivo,contributionMarginProjetada,contributionMarginRealizada,realizedSalesCount,
   divergenciaPrecoPraticado,abaixoDaPolitica,
   complete:incomplete.length===0,incomplete,
  });
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível calcular o preço."},{status:500})}
}
