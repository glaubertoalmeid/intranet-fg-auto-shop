export type CostConfidence="confirmado"|"estimado"|"ausente";
/** Custo zerado/negativo é tratado como ausente mesmo quando cost_estimated===false — a
 *  venda pode ter vindo com valorCusto zerado do próprio Bling (produto nunca comprado),
 *  o que não é "confirmado", é a ausência de dado disfarçada de confirmação. */
export function costConfidence(cost:number,costEstimated:boolean):CostConfidence{
 if(cost<=0)return "ausente";
 return costEstimated?"estimado":"confirmado";
}

export type MarginStatusValue="negativa"|"abaixo_piso"|"abaixo_ideal"|"bom"|"desconhecida";
/** 5 estados mutuamente exclusivos (revisão ChatGPT Work, Entrega 1.1): antes só existia
 *  "critical" cobrindo negativa E abaixo do piso ao mesmo tempo, o que inflava a contagem
 *  de "abaixo do piso" com pedidos que na verdade eram prejuízo. "abaixo_ideal" (antes
 *  "warning") é margem entre o piso e a meta ideal, não abaixo do piso. "desconhecida"
 *  (custo ausente) sempre vence as outras, mesmo que a conta pareça saudável. */
export function marginStatusOf(margin:number,cfg:{margin_min:number;margin_ideal:number},confidence:CostConfidence):MarginStatusValue{
 if(confidence==="ausente")return "desconhecida";
 if(margin<0)return "negativa";
 if(margin<cfg.margin_min)return "abaixo_piso";
 if(margin<cfg.margin_ideal)return "abaixo_ideal";
 return "bom";
}

export type MarginConfidence="confiavel"|"provisoria";
/** "Confiável" substitui o que antes era chamado de "definitiva" (termo proibido pela
 *  revisão — nada aqui é definitivo enquanto não houver conciliação bancária real, Entrega 3).
 *  Provisória sempre que o custo não é o registrado na própria venda (estimado/ausente)
 *  ou quando alguma taxa do pedido ainda não foi sincronizada. */
export function marginConfidenceOf(confidence:CostConfidence,feesPending:boolean):MarginConfidence{
 return confidence==="confirmado"&&!feesPending?"confiavel":"provisoria";
}

/** "Crítico" = precisa de atenção por estar no/abaixo do piso (negativa ou abaixo_piso),
 *  nunca inclui "desconhecida" — um custo ausente não é "crítico" por margem, é
 *  "não confiável"; os dois são sinalizados separadamente e nunca somados como se fossem
 *  o mesmo risco (ver needsAttention). */
export const isCritical=(item:{marginStatus:string})=>item.marginStatus==="negativa"||item.marginStatus==="abaixo_piso";
export const isNegative=(item:{marginStatus:string})=>item.marginStatus==="negativa";
export const isBelowFloor=(item:{marginStatus:string})=>item.marginStatus==="abaixo_piso";
export const isBelowIdeal=(item:{marginStatus:string})=>item.marginStatus==="abaixo_ideal";
export const isCostUnknown=(item:{costConfidence:CostConfidence})=>item.costConfidence!=="confirmado";
export const isCostAbsent=(item:{costConfidence:CostConfidence})=>item.costConfidence==="ausente";
export const isFeesPending=(item:{feesPending:boolean})=>item.feesPending;
/** Nunca conta "desconhecida" como prejuízo confirmado — só como falta de dado. */
export const needsAttention=(item:{marginStatus:string;costConfidence:CostConfidence;feesPending:boolean})=>
 isCritical(item)||isCostUnknown(item)||isFeesPending(item);

/** % da receita (não da contagem de itens) com custo confirmado — pondera por peso
 *  financeiro: 1 item caro com custo confirmado pesa mais que 10 itens baratos sem custo. */
export function costCoverageOf(items:{revenue:number;costConfidence:CostConfidence}[]):{confirmedShare:number;totalRevenue:number}{
 const totalRevenue=items.reduce((a,i)=>a+i.revenue,0);
 const confirmedRevenue=items.filter(i=>i.costConfidence==="confirmado").reduce((a,i)=>a+i.revenue,0);
 return {confirmedShare:totalRevenue?confirmedRevenue/totalRevenue:0,totalRevenue};
}

export type SkuChannelRow={product_id:string;sku:string;product_name:string;channel:string;quantity:number;revenue:number;cost:number;costConfidence:CostConfidence;commission:number;freight:number;discount:number;tax:number;result:number};
export type ProductByChannel={product_id:string;sku:string;product_name:string;channel:string;quantity:number;revenue:number;cmv:number;grossProfit:number;grossMarginPct:number;contributionMargin:number;contributionMarginPct:number;markup:number;costEstimated:boolean;costAbsent:boolean};
/** Granularidade adicional pedida na Entrega 1 (SKU + canal), calculada à parte — não
 *  substitui nem reaproveita o cálculo de `products` já existente em cmv/route.ts, que
 *  continua exatamente como está (contrato preservado).
 *
 *  Entrega 1.1 (correção da revisão ChatGPT Work): recebe as linhas JÁ decompostas por
 *  item (o mesmo array `items` que cmv/route.ts monta para a aba Pedidos, com
 *  commission/freight/discount/tax/result já rateados por pedido) — nunca as linhas brutas
 *  de cmv_sales. Isso separa explicitamente:
 *   - grossProfit/grossMarginPct = lucro bruto (receita − CMV), sem taxas.
 *   - contributionMargin/contributionMarginPct = margem de contribuição real (soma do
 *     `result` já líquido de comissão/frete/desconto/imposto por item), reaproveitando os
 *     mesmos números da aba Pedidos — nunca recalculado do zero, então nunca há dupla
 *     dedução das mesmas taxas.
 *  Pondera por soma de receita/resultado, nunca média aritmética das margens individuais. */
export function consolidateBySkuChannel(rows:SkuChannelRow[]):ProductByChannel[]{
 const map=new Map<string,{product_id:string;sku:string;product_name:string;channel:string;quantity:number;revenue:number;cmv:number;contribution:number;cost_estimated:boolean;cost_absent:boolean}>();
 for(const row of rows){
  const key=`${row.product_id} ${row.sku} ${row.channel} ${row.product_name}`;
  const agg=map.get(key)||{product_id:row.product_id,sku:row.sku,product_name:row.product_name,channel:row.channel,quantity:0,revenue:0,cmv:0,contribution:0,cost_estimated:false,cost_absent:false};
  agg.quantity+=row.quantity;agg.revenue+=row.revenue;agg.cmv+=row.cost;agg.contribution+=row.result;
  if(row.costConfidence==="estimado")agg.cost_estimated=true;
  if(row.costConfidence==="ausente")agg.cost_absent=true;
  map.set(key,agg);
 }
 return [...map.values()].map(p=>{
  const grossProfit=p.revenue-p.cmv,grossMarginPct=p.revenue?grossProfit/p.revenue*100:0,markup=p.cmv?p.revenue/p.cmv:0;
  const contributionMarginPct=p.revenue?p.contribution/p.revenue*100:0;
  return {product_id:p.product_id,sku:p.sku,product_name:p.product_name,channel:p.channel,quantity:p.quantity,revenue:p.revenue,cmv:p.cmv,grossProfit,grossMarginPct,contributionMargin:p.contribution,contributionMarginPct,markup,costEstimated:p.cost_estimated,costAbsent:p.cost_absent};
 }).sort((a,b)=>b.revenue-a.revenue);
}

export type CoverageState="completa"|"parcial"|"desconhecida";
/** Uma execução com registros que falharam nunca é "completa", mesmo sem truncamento —
 *  usado pelas 3 rotinas de sync (worker/index.ts) para decidir o marcador gravado no
 *  audit_log antes de qualquer classificação de fonte ler esse histórico. */
export function coverageTag(result:{truncated:boolean;failedCount:number}):"[cobertura:parcial]"|"[cobertura:completa]"{
 return result.truncated||result.failedCount>0?"[cobertura:parcial]":"[cobertura:completa]";
}

/** Entrega 1.1: "parcial"/"integral" como ESTADO foram removidos daqui — afirmar "integral"
 *  no mesmo campo que descreve a tentativa (sucesso/falha) sugeria conclusão mesmo quando a
 *  cobertura real era desconhecida. Agora `state` descreve só o resultado da tentativa;
 *  `coverage` (3 estados, só presente quando state==="sucesso") descreve separadamente o
 *  quanto daquela tentativa foi efetivamente coberto — nunca assume "completa" por omissão. */
export type SourceState="nunca_consultada"|"indisponivel"|"falha"|"sucesso";
export interface SourceAuditEntry{created_at:string;detail:string}
export interface SourceStatus{state:SourceState;coverage:CoverageState|null;lastSuccessAt:string|null;lastAttemptAt:string|null;stale:boolean;syncedWindow:string|null;note:string}
const STALE_AFTER_MS=24*60*60*1000;
/** Diferencia os estados pedidos: nunca consultada (sem nenhum registro ainda),
 *  indisponível (fonte não conectada agora, independente do histórico — nunca confundida
 *  com "nunca consultada", que é sobre o histórico, não sobre a conexão atual), falha (a
 *  tentativa mais recente — sucesso ou falha, o que for mais novo — foi uma falha).
 *
 *  `coverage` tem 3 saídas: um sucesso sem NENHUM marcador no detail (log anterior a este
 *  recurso, ou de uma fonte que ainda não usa coverageTag) retorna "desconhecida", nunca
 *  "completa" por omissão (proibido pela revisão). `stale` sinaliza quando a última
 *  sincronização bem-sucedida passou de 24h. `syncedWindow` extrai o período de datas do
 *  próprio `target` do log (formato "de..até"), quando presente. */
export function classifySourceStatus(opts:{connected:boolean;lastSuccess:SourceAuditEntry|null;lastFailure:SourceAuditEntry|null;syncedWindowTarget?:string|null}):SourceStatus{
 const {connected,lastSuccess,lastFailure,syncedWindowTarget}=opts;
 const window=syncedWindowTarget&&syncedWindowTarget.includes("..")?syncedWindowTarget:null;
 if(!connected)return {state:"indisponivel",coverage:null,lastSuccessAt:lastSuccess?.created_at??null,lastAttemptAt:latestOf(lastSuccess,lastFailure),stale:false,syncedWindow:null,note:"Fonte não conectada/configurada no momento."};
 if(!lastSuccess&&!lastFailure)return {state:"nunca_consultada",coverage:null,lastSuccessAt:null,lastAttemptAt:null,stale:false,syncedWindow:null,note:"Nenhuma sincronização registrada ainda."};
 const successTime=lastSuccess?Date.parse(lastSuccess.created_at):-Infinity;
 const failureTime=lastFailure?Date.parse(lastFailure.created_at):-Infinity;
 if(failureTime>successTime)return {state:"falha",coverage:null,lastSuccessAt:lastSuccess?.created_at??null,lastAttemptAt:lastFailure!.created_at,stale:lastSuccess?Date.now()-Date.parse(lastSuccess.created_at)>STALE_AFTER_MS:true,syncedWindow:window,note:lastFailure!.detail};
 const coverage:CoverageState=lastSuccess!.detail.includes("[cobertura:parcial]")?"parcial":lastSuccess!.detail.includes("[cobertura:completa]")?"completa":"desconhecida";
 return {state:"sucesso",coverage,lastSuccessAt:lastSuccess!.created_at,lastAttemptAt:lastSuccess!.created_at,stale:Date.now()-successTime>STALE_AFTER_MS,syncedWindow:window,note:lastSuccess!.detail};
}
function latestOf(a:SourceAuditEntry|null,b:SourceAuditEntry|null):string|null{
 if(!a)return b?.created_at??null;
 if(!b)return a.created_at;
 return Date.parse(a.created_at)>=Date.parse(b.created_at)?a.created_at:b.created_at;
}
