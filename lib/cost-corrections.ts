export type CorrectionClassification="ausente"|"estimado"|"inconsistente"|"aumento_custo"|"divergencia_kit";
export type CostCorrection={
 id:number;blingProductId:string;sku:string;productName:string;classification:CorrectionClassification;
 previousCost:number|null;correctedCost:number;evidence:string;validFrom:string;validTo:string|null;
 sourceOccurrenceDedupKey:string|null;superseded:boolean;createdBy:string;createdAt:string;
};

const inWindow=(date:string,validFrom:string,validTo:string|null)=>date>=validFrom&&(validTo===null||date<=validTo);

/** A correção que vale pra uma venda de uma data específica — nunca aplica o custo corrigido
 *  fora da janela de validade (regra obrigatória: não aplicar custo atual indiscriminadamente
 *  ao histórico). Quando mais de uma correção cobre a mesma data (ex. uma 2ª correção
 *  registrada depois, sobre o mesmo período), a mais recente por `createdAt` vence — nunca
 *  depende do campo `superseded` (que é só sinalização pra UI/histórico, não a fonte da
 *  verdade da resolução). */
export function currentCorrectionFor(corrections:CostCorrection[],blingProductId:string,saleDate:string):CostCorrection|null{
 const candidates=corrections.filter(c=>c.blingProductId===blingProductId&&inWindow(saleDate,c.validFrom,c.validTo));
 if(!candidates.length)return null;
 return candidates.reduce((latest,c)=>Date.parse(c.createdAt)>Date.parse(latest.createdAt)?c:latest);
}

/** Marca como `superseded` toda correção existente do mesmo produto cuja janela se sobrepõe
 *  à da nova correção que está entrando — só sinalização/histórico (ver currentCorrectionFor),
 *  nunca apaga nem edita o valor corrigido de uma linha antiga. */
export function overlaps(a:{validFrom:string;validTo:string|null},b:{validFrom:string;validTo:string|null}):boolean{
 const aEnd=a.validTo??"9999-12-31",bEnd=b.validTo??"9999-12-31";
 return a.validFrom<=bEnd&&b.validFrom<=aEnd;
}

export function groupByProduct(corrections:CostCorrection[]):Map<string,CostCorrection[]>{
 const map=new Map<string,CostCorrection[]>();
 for(const c of corrections){
  const list=map.get(c.blingProductId)||[];
  list.push(c);
  map.set(c.blingProductId,list);
 }
 for(const list of map.values())list.sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
 return map;
}

export const classificationLabel:Record<CorrectionClassification,string>={
 ausente:"Custo ausente",estimado:"Custo estimado",inconsistente:"Custo inconsistente",
 aumento_custo:"Aumento de custo",divergencia_kit:"Divergência de kit/unidade",
};
