import type {CostConfidence,MarginStatusValue} from "./cmv-client.ts";
import {isConfirmedLoss,isProvisionalLoss,isBelowFloor,isBelowIdeal,isCostAbsent,isFeesPending} from "./cmv-client.ts";

/** FG-CL-005 Entrega 2 — "Inteligência financeira". Identifica situações que PEDEM
 *  investigação; nunca confirma diagnóstico. Toda ocorrência gerada aqui é hipótese — quem
 *  decide se é real é a pessoa (ou o OpenClaw, só registrando nota auditável, nunca
 *  decidindo) que investiga. Puro: não lê nem grava nada; cmv/occurrences/route.ts é quem
 *  persiste o resultado na fila operacional. */
export type OccurrenceClassification=
 "negativa_confirmada"|"negativa_provisoria"|"abaixo_piso"|"abaixo_ideal"|
 "custo_ausente"|"custo_estimado"|"taxa_pendente"|"inconsistencia_financeira"|"recorrencia_sku_canal"|"aumento_custo";

export type OccurrenceSeverity="alta"|"media"|"baixa";
export interface OccurrenceEvidence{label:string;value:string}

export interface OccurrenceCandidate{
 dedupKey:string;
 classification:OccurrenceClassification;
 severity:OccurrenceSeverity;
 sku:string;
 productName:string;
 channel:string;
 channelOrderRef:string;
 dataSource:string;
 evidence:OccurrenceEvidence[];
 diagnosis:string;
 suggestedAction:string;
 periodStart:string;
 periodEnd:string;
}

export type IntelItem={sale_id:string;item_id:string;product_id:string;sku:string;product_name:string;channel:string;channel_order_ref:string;revenue:number;cost:number;commission:number;freight:number;discount:number;tax:number;netPayout:number;result:number;margin:number;marginStatus:MarginStatusValue;costConfidence:CostConfidence;feesPending:boolean};

const money=(v:number)=>`R$ ${v.toFixed(2).replace(".",",")}`;
const pct=(v:number)=>`${v.toFixed(1).replace(".",",")}%`;

const SEVERITY:Record<OccurrenceClassification,OccurrenceSeverity>={
 negativa_confirmada:"alta",abaixo_piso:"alta",inconsistencia_financeira:"alta",recorrencia_sku_canal:"alta",
 negativa_provisoria:"media",abaixo_ideal:"media",custo_ausente:"media",taxa_pendente:"media",aumento_custo:"media",
 custo_estimado:"baixa",
};

function perItemOccurrences(item:IntelItem,opts:{periodStart:string;periodEnd:string;dataSource:string}):OccurrenceCandidate[]{
 const out:OccurrenceCandidate[]=[];
 const base={sku:item.sku,productName:item.product_name,channel:item.channel,channelOrderRef:item.channel_order_ref,dataSource:opts.dataSource,periodStart:opts.periodStart,periodEnd:opts.periodEnd};
 const orderKey=`${item.sale_id}:${item.item_id}`;
 const push=(classification:OccurrenceClassification,diagnosis:string,suggestedAction:string,evidence:OccurrenceEvidence[])=>{
  out.push({...base,classification,severity:SEVERITY[classification],dedupKey:`${classification}:${orderKey}`,diagnosis,suggestedAction,evidence});
 };
 const marginEvidence=[{label:"Margem calculada",value:pct(item.margin)},{label:"Resultado",value:money(item.result)},{label:"Receita",value:money(item.revenue)}];
 // Mutuamente exclusivo com os próximos dois (marginStatus só assume um valor por vez) —
 // mas nunca junto com custo_ausente/estimado/taxa_pendente/inconsistência abaixo, que são
 // checagens independentes sobre a MESMA linha.
 if(isConfirmedLoss(item)){
  push("negativa_confirmada","Resultado negativo com custo confirmado e nenhuma taxa pendente — hipótese de prejuízo real neste pedido, a confirmar por quem investigar.","Revisar o preço de venda ou o custo cadastrado deste SKU no canal.",marginEvidence);
 }else if(isProvisionalLoss(item)){
  const why=item.costConfidence!=="confirmado"?`custo ${item.costConfidence}`:"taxa do pedido ainda pendente de sincronização";
  push("negativa_provisoria",`Resultado negativo, mas ainda provisório (${why}) — pode deixar de ser negativo assim que o dado que falta chegar.`,"Aguardar o dado pendente antes de tratar como prejuízo; se persistir após a confirmação, reabrir como prejuízo confirmado.",marginEvidence);
 }else if(isBelowFloor(item)){
  push("abaixo_piso","Margem positiva, porém abaixo do piso configurado para o canal.","Revisar preço, custo ou taxas deste SKU no canal.",marginEvidence);
 }else if(isBelowIdeal(item)){
  push("abaixo_ideal","Margem acima do piso, mas abaixo da meta ideal configurada.","Avaliar oportunidade de reajuste de preço quando o mercado permitir.",marginEvidence);
 }
 if(isCostAbsent(item)){
  push("custo_ausente","Nenhum custo encontrado para este item — margem calculada não é confiável.","Cadastrar/confirmar o custo deste produto no Bling.",[{label:"Custo",value:money(item.cost)}]);
 }else if(item.costConfidence==="estimado"){
  push("custo_estimado","Custo estimado (última compra ou componentes do kit), não o valor registrado na própria venda.","Confirmar o custo real do período junto ao Bling quando possível.",[{label:"Custo",value:money(item.cost)}]);
 }
 if(isFeesPending(item)){
  push("taxa_pendente","Comissão/frete deste pedido ainda não foram sincronizados com a plataforma do canal.","Rodar a sincronização de taxas específica do canal (ex.: Taxas Shopee).",[{label:"Comissão",value:money(item.commission)},{label:"Frete",value:money(item.freight)}]);
 }
 if(item.netPayout<0){
  push("inconsistencia_financeira","Repasse estimado negativo — soma de comissão, frete e desconto superou a receita do item. Sinal de possível erro de dado, não necessariamente prejuízo real.","Conferir manualmente este pedido no Bling e na plataforma do canal antes de qualquer ação.",[{label:"Repasse estimado",value:money(item.netPayout)},{label:"Comissão",value:money(item.commission)},{label:"Frete",value:money(item.freight)},{label:"Desconto",value:money(item.discount)}]);
 }
 return out;
}

const RECURRENCE_THRESHOLD=3;
/** "Problemas recorrentes por SKU e canal" — contagem dentro do PERÍODO ANALISADO (não
 *  um histórico mais amplo: isso exigiria consultar o Supabase fora da janela carregada,
 *  o que custaria sub-requisições extras no Worker sem necessidade). Documentado como
 *  limitação explícita no contrato de entrega — nunca apresentado como histórico completo. */
function recurrenceOccurrences(items:IntelItem[],opts:{periodStart:string;periodEnd:string;dataSource:string}):OccurrenceCandidate[]{
 // Conta PEDIDOS distintos (sale_id), nunca linhas de item — um mesmo pedido pode ter mais
 // de uma linha do mesmo SKU/canal (ex.: kit expandido em componentes) e isso não deve inflar
 // o contador de recorrência como se fossem pedidos diferentes.
 const groups=new Map<string,{sku:string;productName:string;channel:string;orderIds:Set<string>;affectedRevenue:number}>();
 for(const item of items){
  if(!(isConfirmedLoss(item)||isBelowFloor(item)))continue;
  const key=`${item.sku}|${item.channel}`;
  const g=groups.get(key)||{sku:item.sku,productName:item.product_name,channel:item.channel,orderIds:new Set<string>(),affectedRevenue:0};
  g.orderIds.add(item.sale_id);g.affectedRevenue+=item.revenue;
  groups.set(key,g);
 }
 const out:OccurrenceCandidate[]=[];
 for(const g of groups.values()){
  const orderCount=g.orderIds.size;
  if(orderCount<RECURRENCE_THRESHOLD)continue;
  out.push({
   // dedupKey NÃO inclui o período (diferente de uma versão anterior que incluía) — duas
   // janelas de data diferentes (mesmo sobrepostas) sobre o mesmo SKU/canal recorrente devem
   // se fundir na mesma ocorrência, nunca virar linhas duplicadas. O período efetivamente
   // analisado continua registrado nas colunas period_start/period_end (atualizadas a cada
   // redetecção pelo merge em app/api/.../occurrences/route.ts), só não faz parte da chave.
   dedupKey:`recorrencia_sku_canal:${g.sku}:${g.channel}`,
   classification:"recorrencia_sku_canal",severity:SEVERITY.recorrencia_sku_canal,
   sku:g.sku,productName:g.productName,channel:g.channel,channelOrderRef:"",dataSource:opts.dataSource,
   periodStart:opts.periodStart,periodEnd:opts.periodEnd,
   diagnosis:`${orderCount} pedidos distintos deste SKU neste canal, no período analisado, com prejuízo ou margem abaixo do piso — padrão recorrente, não um caso isolado.`,
   suggestedAction:"Investigar preço/custo estrutural deste SKU no canal (não só o pedido individual).",
   evidence:[{label:"Pedidos distintos afetados no período",value:String(orderCount)},{label:"Receita afetada",value:money(g.affectedRevenue)}],
  });
 }
 return out;
}

/** FIN-01 Gestão de Rentabilidade Rev01 — "produtos com aumento de custo" (OS Seção 7).
 *  Compara o custo ATUAL do produto (Supabase/Bling, hoje) com o custo médio registrado
 *  nas vendas do período analisado — nunca o contrário, pra não confundir uma queda de
 *  custo (sem risco) com um aumento (risco real de margem). Só considera aumento >10%
 *  sobre uma base de custo CONFIRMADA (nunca estimada/ausente) no período — custo
 *  estimado/ausente já tem ocorrência própria (custo_estimado/custo_ausente) e não deve
 *  gerar um segundo alerta por uma comparação instável. */
const COST_INCREASE_THRESHOLD=0.10;
function costIncreaseOccurrences(items:IntelItem[],currentCostByProduct:Map<string,number>,opts:{periodStart:string;periodEnd:string;dataSource:string}):OccurrenceCandidate[]{
 const groups=new Map<string,{sku:string;productName:string;channels:Set<string>;costSum:number;count:number}>();
 for(const item of items){
  if(!item.product_id||item.costConfidence!=="confirmado")continue;
  const g=groups.get(item.product_id)||{sku:item.sku,productName:item.product_name,channels:new Set<string>(),costSum:0,count:0};
  g.channels.add(item.channel);g.costSum+=item.cost;g.count++;
  groups.set(item.product_id,g);
 }
 const out:OccurrenceCandidate[]=[];
 for(const [productId,g] of groups){
  const currentCost=currentCostByProduct.get(productId);
  if(!currentCost||currentCost<=0)continue;
  const avgSaleCost=g.costSum/g.count;
  if(avgSaleCost<=0)continue;
  const increasePct=(currentCost-avgSaleCost)/avgSaleCost*100;
  if(increasePct<COST_INCREASE_THRESHOLD*100)continue;
  const channel=[...g.channels][0]||"";
  out.push({
   dedupKey:`aumento_custo:${productId}`,
   classification:"aumento_custo",severity:SEVERITY.aumento_custo,
   sku:g.sku,productName:g.productName,channel,channelOrderRef:"",dataSource:opts.dataSource,
   periodStart:opts.periodStart,periodEnd:opts.periodEnd,
   diagnosis:`Custo atual (${money(currentCost)}) está ${increasePct.toFixed(1).replace(".",",")}% acima do custo médio registrado nas vendas do período (${money(avgSaleCost)}) — preços praticados com base no custo antigo podem já estar com margem menor do que o relatório mostra.`,
   suggestedAction:"Conferir se o preço de venda já reflete o novo custo; recalcular o preço recomendado pela política em Inteligência Comercial → Preços e margens.",
   evidence:[{label:"Custo atual",value:money(currentCost)},{label:"Custo médio no período",value:money(avgSaleCost)},{label:"Canal(is) no período",value:[...g.channels].join(", ")}],
  });
 }
 return out;
}

export function detectOccurrences(items:IntelItem[],opts:{periodStart:string;periodEnd:string;dataSource:string},currentCostByProduct:Map<string,number>=new Map()):OccurrenceCandidate[]{
 return [...items.flatMap(i=>perItemOccurrences(i,opts)),...recurrenceOccurrences(items,opts),...costIncreaseOccurrences(items,currentCostByProduct,opts)];
}
