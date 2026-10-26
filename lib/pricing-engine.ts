export type PriceConfig={margem:number;imposto:number;tacos:number;divisor_cubico:number;ml_comissao_classico:number;ml_comissao_premium:number;ml_frete:{max:number;frete:number[][]}[];shopee_faixas:{min:number;max:number;comissao:number;fixa:number}[]};
export function validatePriceConfig(c:PriceConfig){
 const rate=(v:number)=>Number.isFinite(v)&&v>=0&&v<1;
 if(!c||![c.margem,c.imposto,c.tacos,c.ml_comissao_classico,c.ml_comissao_premium].every(rate)||!Number.isFinite(c.divisor_cubico)||c.divisor_cubico<=0)throw new Error('Configuração de taxas ou cubagem inválida.');
 const validCommission=(v:number)=>rate(v)&&v+c.imposto+c.tacos+c.margem<1;
 if(![c.ml_comissao_classico,c.ml_comissao_premium].every(validCommission))throw new Error('Comissão, despesas e margem somam 100% ou mais.');
 if(!Array.isArray(c.ml_frete)||!c.ml_frete.length||!Array.isArray(c.shopee_faixas)||!c.shopee_faixas.length)throw new Error('Tabelas de tarifas ausentes.');
 let weight=0;
 for(const band of c.ml_frete){
  if(!Number.isFinite(band.max)||band.max<=weight||!Array.isArray(band.frete)||!band.frete.length)throw new Error('Faixas de peso inválidas.');
  weight=band.max;let price=-1;
  for(const entry of band.frete){
   if(!Array.isArray(entry)||entry.length!==2||!Number.isFinite(entry[0])||entry[0]<=price||!Number.isFinite(entry[1])||entry[1]<0)throw new Error('Tabela de frete inválida.');
   price=entry[0];
  }
 }
 let max=-1;
 for(const band of c.shopee_faixas){
  if(![band.min,band.max,band.fixa].every(v=>Number.isFinite(v)&&v>=0)||band.min<=max||band.max<band.min||!validCommission(band.comissao))throw new Error('Faixas Shopee inválidas.');
  max=band.max;
 }
}
export function calculatePrice(b:Record<string,unknown>,c:PriceConfig){
 validatePriceConfig(c);
 const n=(key:string,positive=false)=>{const v=Number(b[key]??0);if(!Number.isFinite(v)||v<0||(positive&&v===0))throw new Error(`Valor inválido: ${key}`);return v};
 const cost=n('cost',true),packagingCost=n('packagingCost'),extraCost=n('extraCost');
 const weight=n('weight'),height=n('height'),width=n('width'),length=n('length');
 if(![c.margem,c.imposto,c.tacos].every(v=>Number.isFinite(v)&&v>=0&&v<1)||!Number.isFinite(c.divisor_cubico)||c.divisor_cubico<=0)throw new Error('Configuração de margem, despesas ou cubagem inválida.');
 const cubicWeight=height*width*length/c.divisor_cubico,chargedWeight=Math.max(weight,cubicWeight);
 const base=cost+packagingCost+extraCost;
 const bands:{min:number;max:number;commission:number;fixed:number}[]=[];
 if(b.platform==='ml'){
  if(weight<=0||height<=0||width<=0||length<=0)throw new Error('Informe peso e dimensões da embalagem.');
  const band=c.ml_frete.find(f=>chargedWeight<=f.max);
  if(!band)throw new Error('Peso fora da tabela de frete configurada.');
  const commission=b.modality==='Premium'||b.modality==='premium'?c.ml_comissao_premium:c.ml_comissao_classico;
  let min=0;
  for(const [max,fixed] of band.frete){bands.push({min,max,commission,fixed});min=max+0.01}
 }else if(b.platform==='shopee'){
  for(const f of c.shopee_faixas)bands.push({min:f.min,max:f.max,commission:f.comissao,fixed:f.fixa});
 }else throw new Error('Plataforma inválida.');
 const choices=[];
 for(const f of bands){
  if(![f.min,f.max,f.fixed,f.commission].every(v=>Number.isFinite(v)&&v>=0)||f.max<f.min)throw new Error('Tabela de tarifas inválida.');
  const denominator=1-f.commission-c.imposto-c.tacos-c.margem;
  if(denominator<=0)throw new Error('Comissão, despesas e margem somam 100% ou mais.');
  const salePrice=Math.ceil(Math.max(f.min,(base+f.fixed)/denominator)*100)/100;
  if(!Number.isFinite(salePrice)||salePrice<=0||salePrice>f.max)continue;
  const profit=salePrice*(1-f.commission-c.imposto-c.tacos)-base-f.fixed;
  if(profit/salePrice+1e-10<c.margem)continue;
  choices.push({cost,packagingCost,extraCost,weight,height,width,length,cubicWeight,chargedWeight,salePrice,profit,margin:profit/salePrice,fee:f.fixed});
 }
 if(!choices.length)throw new Error('Nenhum preço válido nas faixas configuradas.');
 return choices.sort((a,b)=>a.salePrice-b.salePrice)[0];
}
