// DEV-01 (FG-CL-004, Missão 2/3) — função pura de particionamento de janelas de tempo pra
// paginação de devoluções Shopee. Extraída da rota pra ser testada deterministicamente sem rede
// (revisão ChatGPT Work, 08/12/2026, item 2: "testar devoluções antigas que permanecem abertas").
//
// A Shopee limita create_time_from/to e update_time_from/to a no máximo 15 dias por chamada
// (confirmado no Error Codes da doc oficial, open.shopee.com/documents/v2/v2.returns.get_return_list).
// Para cobrir um intervalo [from,to] maior, o intervalo é dividido em janelas de até
// `windowSeconds`, da mais recente pra mais antiga — isso é o que permite alcançar devoluções
// antigas que permanecem abertas (um `from` arbitrariamente distante no passado), limitado só
// pelo orçamento de sub-requisições do Worker, nunca pela janela de 15 dias em si.
export function buildTimeWindows(from:number,to:number,windowSeconds:number,maxWindows=60):{from:number;to:number}[]{
 const windows:{from:number;to:number}[]=[];
 let windowEnd=to;
 while(windowEnd>from&&windows.length<maxWindows){
  const windowStart=Math.max(from,windowEnd-windowSeconds+1);
  windows.push({from:windowStart,to:windowEnd});
  windowEnd=windowStart-1;
 }
 return windows;
}
