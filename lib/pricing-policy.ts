export type PricingMethod="contribution_margin"|"markup_cost";

/** Política comercial de um canal (OS FIN-01 Gestão de Rentabilidade Rev01). Nunca
 *  confundir markupIdealPct com marginIdealPct — são dois condutores de preço mutuamente
 *  exclusivos, cada um só usado quando pricingMethod corresponde (ver recommendedPrice). */
export type ChannelPolicyConfig={pricingMethod:PricingMethod;marginIdealPct:number;markupIdealPct:number|null};

export type VariableRates={commissionRate:number;freightRate:number;otherFeesRate:number;taxRate:number};

/** Preço recomendado pela política comercial aprovada:
 *  - contribution_margin (Mercado Livre/Shopee): preço = (custo+despesas fixas) ÷
 *    (1 − despesas variáveis% − margem de contribuição ideal%) — mesma fórmula que já
 *    gerava o "preço ideal" com taxas históricas (motor B); só muda o que alimenta
 *    marginIdealPct (agora o valor da política, não um número arbitrário).
 *  - markup_cost (Loja física/Nuvemshop): preço = custo final × (1 + markup ideal%),
 *    nunca function de despesas variáveis — é literal a fórmula da Seção 3 da OS.
 *  Retorna null quando o cálculo não é possível (denominador ≤ 0, custo ausente, ou
 *  markup não configurado para o canal). */
export function recommendedPrice(fixedCost:number,cost:number,policy:ChannelPolicyConfig,rates:VariableRates):number|null{
 if(policy.pricingMethod==="markup_cost"){
  if(policy.markupIdealPct==null||!(cost>0))return null;
  return cost*(1+policy.markupIdealPct/100);
 }
 const denom=1-rates.commissionRate-rates.freightRate-rates.otherFeesRate-rates.taxRate-policy.marginIdealPct/100;
 if(denom<=0||!(fixedCost>0))return null;
 return fixedCost/denom;
}

/** Margem de contribuição PREVISTA se o preço recomendado for de fato praticado — sempre
 *  recalculada a partir do preço e das taxas reais do canal, nunca assumida igual ao % da
 *  política. Em markup_cost isso é o ponto central pedido pela OS: um markup de 50% sobre
 *  o custo não garante nenhuma margem de contribuição específica (pode até ser negativa,
 *  se as despesas variáveis do canal forem altas) — por isso a projeção é sempre mostrada
 *  separada do markup, nunca reaproveitando o mesmo número. */
export function projectedContributionMarginPct(price:number|null,fixedCost:number,rates:VariableRates):number|null{
 if(price==null||price<=0)return null;
 const variableCosts=price*(rates.commissionRate+rates.freightRate+rates.otherFeesRate+rates.taxRate);
 return (price-variableCosts-fixedCost)/price*100;
}

/** Markup efetivo do preço realmente praticado hoje no canal (preço ÷ custo) — não tem
 *  relação direta com a margem de contribuição; é só a razão preço/custo, exibida
 *  separadamente para nunca ser confundida com margem (ver nota da OS). */
export const effectiveMarkup=(practicedPrice:number|null,cost:number):number|null=>
 practicedPrice!=null&&cost>0?practicedPrice/cost:null;
