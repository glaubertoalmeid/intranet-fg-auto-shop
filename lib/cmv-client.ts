export type CostConfidence="confirmado"|"estimado"|"ausente";
/** Custo zerado/negativo é tratado como ausente mesmo quando cost_estimated===false — a
 *  venda pode ter vindo com valorCusto zerado do próprio Bling (produto nunca comprado),
 *  o que não é "confirmado", é a ausência de dado disfarçada de confirmação. */
export function costConfidence(cost:number,costEstimated:boolean):CostConfidence{
 if(cost<=0)return "ausente";
 return costEstimated?"estimado":"confirmado";
}

export type MarginStatusValue="critical"|"warning"|"good"|"desconhecida";
/** Nunca retorna "good"/"warning" quando o custo é ausente — por mais saudável que a
 *  conta pareça com custo zerado, o dado não é suficiente pra afirmar isso. */
export function marginStatusOf(margin:number,cfg:{margin_min:number;margin_ideal:number},confidence:CostConfidence):MarginStatusValue{
 if(confidence==="ausente")return "desconhecida";
 if(margin<cfg.margin_min)return "critical";
 if(margin<cfg.margin_ideal)return "warning";
 return "good";
}

export type MarginConfidence="definitiva"|"provisoria";
/** Provisória sempre que o custo não é o registrado na própria venda (estimado/ausente)
 *  ou quando alguma taxa do pedido ainda não foi sincronizada — a margem pode mudar
 *  quando o dado real chegar, mesmo que hoje pareça boa. */
export function marginConfidenceOf(confidence:CostConfidence,feesPending:boolean):MarginConfidence{
 return confidence==="confirmado"&&!feesPending?"definitiva":"provisoria";
}

export const isCritical=(item:{marginStatus:string})=>item.marginStatus==="critical";
export const isBelowFloor=(item:{marginStatus:string})=>item.marginStatus==="warning";
export const isCostUnknown=(item:{costConfidence:CostConfidence})=>item.costConfidence!=="confirmado";
export const isCostAbsent=(item:{costConfidence:CostConfidence})=>item.costConfidence==="ausente";
export const isFeesPending=(item:{feesPending:boolean})=>item.feesPending;
export const needsAttention=(item:{marginStatus:string;costConfidence:CostConfidence;feesPending:boolean})=>
 isCritical(item)||isBelowFloor(item)||isCostUnknown(item)||isFeesPending(item);

export type SkuChannelRow={product_id:string;sku:string;product_name:string;channel:string;quantity:number;revenue:number;cost:number;cost_estimated:boolean};
export type ProductByChannel={product_id:string;sku:string;product_name:string;channel:string;quantity:number;revenue:number;cmv:number;profit:number;margin:number;markup:number;costEstimated:boolean;costAbsent:boolean};
/** Granularidade adicional pedida pela revisão (SKU + canal), calculada à parte — não
 *  substitui nem reaproveita o cálculo de `products` já existente em cmv/route.ts, que
 *  continua exatamente como está (contrato preservado). Pondera por receita (soma
 *  contribuição ÷ soma receita), nunca média aritmética das margens individuais. */
export function consolidateBySkuChannel(rows:SkuChannelRow[]):ProductByChannel[]{
 const map=new Map<string,{product_id:string;sku:string;product_name:string;channel:string;quantity:number;revenue:number;cmv:number;cost_estimated:boolean;cost_absent:boolean}>();
 for(const row of rows){
  const key=`${row.product_id} ${row.sku} ${row.channel} ${row.product_name}`;
  const agg=map.get(key)||{product_id:row.product_id,sku:row.sku,product_name:row.product_name,channel:row.channel,quantity:0,revenue:0,cmv:0,cost_estimated:false,cost_absent:false};
  agg.quantity+=row.quantity;agg.revenue+=row.revenue;agg.cmv+=row.quantity*row.cost;
  if(row.cost_estimated)agg.cost_estimated=true;
  if(row.cost<=0)agg.cost_absent=true;
  map.set(key,agg);
 }
 return [...map.values()].map(p=>{
  const profit=p.revenue-p.cmv,margin=p.revenue?profit/p.revenue*100:0,markup=p.cmv?p.revenue/p.cmv:0;
  return {product_id:p.product_id,sku:p.sku,product_name:p.product_name,channel:p.channel,quantity:p.quantity,revenue:p.revenue,cmv:p.cmv,profit,margin,markup,costEstimated:p.cost_estimated,costAbsent:p.cost_absent};
 }).sort((a,b)=>b.revenue-a.revenue);
}

export type SourceState="nunca_consultada"|"indisponivel"|"falha"|"parcial"|"integral";
export interface SourceAuditEntry{created_at:string;detail:string}
export interface SourceStatus{state:SourceState;lastSuccessAt:string|null;lastAttemptAt:string|null;note:string}
/** Diferencia os 4 estados pedidos: nunca consultada (sem nenhum registro ainda),
 *  indisponível (fonte não conectada agora, independente do histórico), falha (a
 *  tentativa mais recente — sucesso ou falha, o que for mais novo — foi uma falha) e
 *  cobertura parcial vs. integral (lida do marcador `[cobertura:parcial]`/`[cobertura:completa]`
 *  que os endpoints de sync anexam ao detail). Nunca classifica parcial como integral. */
export function classifySourceStatus(opts:{connected:boolean;lastSuccess:SourceAuditEntry|null;lastFailure:SourceAuditEntry|null}):SourceStatus{
 const {connected,lastSuccess,lastFailure}=opts;
 if(!connected)return {state:"indisponivel",lastSuccessAt:lastSuccess?.created_at??null,lastAttemptAt:latestOf(lastSuccess,lastFailure),note:"Fonte não conectada/configurada no momento."};
 if(!lastSuccess&&!lastFailure)return {state:"nunca_consultada",lastSuccessAt:null,lastAttemptAt:null,note:"Nenhuma sincronização registrada ainda."};
 const successTime=lastSuccess?Date.parse(lastSuccess.created_at):-Infinity;
 const failureTime=lastFailure?Date.parse(lastFailure.created_at):-Infinity;
 if(failureTime>successTime)return {state:"falha",lastSuccessAt:lastSuccess?.created_at??null,lastAttemptAt:lastFailure!.created_at,note:lastFailure!.detail};
 const partial=lastSuccess!.detail.includes("[cobertura:parcial]");
 return {state:partial?"parcial":"integral",lastSuccessAt:lastSuccess!.created_at,lastAttemptAt:lastSuccess!.created_at,note:lastSuccess!.detail};
}
function latestOf(a:SourceAuditEntry|null,b:SourceAuditEntry|null):string|null{
 if(!a)return b?.created_at??null;
 if(!b)return a.created_at;
 return Date.parse(a.created_at)>=Date.parse(b.created_at)?a.created_at:b.created_at;
}
