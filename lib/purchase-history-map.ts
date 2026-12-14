/** Resumo de compras por produto — função pura, sem nenhuma chamada de rede ou de banco.
 *  Separado de lib/purchase-history.ts de propósito, mesmo motivo documentado em
 *  lib/bling-product-mapper.ts: lib/purchase-history.ts importa blingApi/getSupabase (cadeia
 *  pesada de dependências que puxa db/runtime.ts), o que impede testar esta função isolada
 *  com o test runner nativo do Node sem simular tudo isso. Ver tests/purchase-history.test.mjs. */

export type ProductPurchaseSummary={
 firstPurchaseDate:string|null;lastPurchaseDate:string|null;lastPurchaseCost:number|null;
 suppliers:string[];history:{date:string;supplier:string;unitCost:number;quantity:number;nfeNumero:string}[];
 hasData:boolean;
};

export function summarizeProductPurchases(rows:{sku:string;supplier_name:string;nfe_date:string;unit_cost:number;quantity:number;nfe_numero:string}[]):ProductPurchaseSummary{
 if(!rows.length)return {firstPurchaseDate:null,lastPurchaseDate:null,lastPurchaseCost:null,suppliers:[],history:[],hasData:false};
 const sorted=[...rows].sort((a,b)=>a.nfe_date<b.nfe_date?1:-1);
 return {
  firstPurchaseDate:sorted[sorted.length-1].nfe_date,
  lastPurchaseDate:sorted[0].nfe_date,
  lastPurchaseCost:sorted[0].unit_cost,
  suppliers:[...new Set(rows.map(r=>r.supplier_name).filter(Boolean))],
  history:sorted.map(r=>({date:r.nfe_date,supplier:r.supplier_name,unitCost:r.unit_cost,quantity:r.quantity,nfeNumero:r.nfe_numero})),
  hasData:true,
 };
}
