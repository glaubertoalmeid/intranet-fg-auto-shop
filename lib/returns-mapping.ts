// DEV-01 (FG-CL-004, Missão 2) — funções puras que traduzem a resposta crua de cada
// marketplace pro contrato comum de devolucoes-observacoes.json (case_key, platform,
// account_id, return_id, order_ids, parcel_ids, provider_status, deadlines, physical_receipt,
// financial, source, observed_at, intervention). Isoladas em lib pra serem testadas sem rede.
type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const text=(v:unknown)=>String(v??"").trim();
const num=(v:unknown)=>Number(v)||0;
const iso=(unixSeconds:unknown)=>num(unixSeconds)?new Date(num(unixSeconds)*1000).toISOString():null;

// FG-CL-004 (revisão de homologação, ponto 6) — `raw` é exposto na interface (painel "Dados
// brutos da API (debug)"). Lista de permissão (allowlist) em vez de bloqueio (blacklist): só os
// campos abaixo, confirmados na documentação oficial de cada API e já consumidos por esta função,
// chegam no `raw`. Qualquer campo novo que a API comece a devolver fica de fora até ser
// explicitamente revisado e adicionado aqui — nunca o objeto crú inteiro.
const SHOPEE_RAW_ALLOWLIST=[
 "return_sn","order_sn","status","tracking_number","return_ship_due_date","return_seller_due_date",
 "due_date","is_arrived_at_warehouse","validation_type","needs_logistics","currency","refund_amount",
 "seller_compensation_status","create_time","update_time",
] as const;
const ML_CLAIM_RAW_ALLOWLIST=[
 "id","type","status","stage","resource","resource_id","related_entities","players","date_created","last_updated",
] as const;
const ML_RETURN_RAW_ALLOWLIST=["id","status","type","subtype","shipments","date_created"] as const;
const pickAllowed=(obj:AnyRecord,allowlist:readonly string[]):AnyRecord=>{
 const out:AnyRecord={};
 for(const key of allowlist)if(key in obj)out[key]=obj[key];
 return out;
};

export type ReturnCase={
 case_key:string;platform:"shopee"|"mercado_livre";account_id:string;return_id:string;
 order_ids:string[];parcel_ids:string[];claim_ids?:string[];provider_status:string;
 logistics_status:string|null;in_transit:boolean|null;
 deadlines:{at:string;actor:"buyer"|"seller"|"carrier"|"platform"|"unknown";kind:string;source_field:string}[];
 // physical_receipt é exclusivamente a confirmação INTERNA da FG Auto Shop de que o item chegou
 // fisicamente aqui — a FG Auto Shop não tem hoje nenhum mecanismo de confirmação desse tipo, então
 // fica sempre "unknown". Nunca derivar isso de um sinal logístico do marketplace/operador — ver
 // logistics_checkpoint para o que o marketplace de fato informa (chegada num CD/3PL é um evento
 // logístico do marketplace, não prova de recebimento físico pela FG Auto Shop).
 physical_receipt:{status:"unknown"|"pending_confirmation"|"confirmed"|"disputed";confirmed_at:string|null;evidence_ref:string|null};
 // Checkpoint logístico informado pelo marketplace/operador (ex.: Shopee is_arrived_at_warehouse) —
 // só diz que o item chegou num centro logístico/validador da Shopee, não na FG Auto Shop.
 logistics_checkpoint:{status:string|null;source_field:string|null};
 financial:{currency:string|null;refund_amount:string|null;seller_compensation:string|null;reconciled:boolean|null};
 source:string;observed_at:string;intervention:string[];raw:AnyRecord;
};

/** Mapeia um item de response.return de GET /api/v2/returns/get_return_list (Shopee, campos
 *  confirmados na documentação oficial — open.shopee.com/documents/v2/v2.returns.get_return_list,
 *  não um palpite) pro contrato comum. */
export function mapShopeeReturn(raw:AnyRecord,shopId:string,observedAt=new Date().toISOString()):ReturnCase{
 const returnSn=text(raw.return_sn);
 const deadlines=[
  {at:iso(raw.return_ship_due_date),actor:"buyer" as const,kind:"return_ship_due_date",source_field:"return_ship_due_date"},
  {at:iso(raw.return_seller_due_date),actor:"seller" as const,kind:"return_seller_due_date",source_field:"return_seller_due_date"},
  {at:iso(raw.due_date),actor:"seller" as const,kind:"due_date",source_field:"due_date"},
 ].filter((d):d is {at:string;actor:"buyer"|"seller";kind:string;source_field:string}=>Boolean(d.at));
 // is_arrived_at_warehouse (1 Pending Inbound, 2 Rejected, 3 Inbound, 4 Cancelled — enum
 // documentado) só é significativo quando validation_type="warehouse_validation", e mesmo assim
 // é um checkpoint logístico da Shopee/operador — nunca uma confirmação de recebimento físico pela
 // FG Auto Shop (ver nota em ReturnCase.physical_receipt). Fica num campo separado e claramente
 // rotulado, nunca alimenta physical_receipt.
 const arrivedAtWarehouse=num(raw.is_arrived_at_warehouse);
 const logisticsCheckpointStatus=text(raw.validation_type)==="warehouse_validation"&&arrivedAtWarehouse
  ?({1:"pending_inbound",2:"rejected",3:"inbound",4:"cancelled"} as Record<number,string>)[arrivedAtWarehouse]??null
  :null;
 return {
  case_key:`shopee:${shopId}:${returnSn}`,
  platform:"shopee",account_id:shopId,return_id:returnSn,
  order_ids:[text(raw.order_sn)].filter(Boolean),
  parcel_ids:[text(raw.tracking_number)].filter(Boolean),
  provider_status:text(raw.status),
  logistics_status:raw.needs_logistics===true?"needs_logistics":raw.needs_logistics===false?"not_needed":null,
  in_transit:null,
  deadlines,
  physical_receipt:{status:"unknown",confirmed_at:null,evidence_ref:null},
  logistics_checkpoint:{status:logisticsCheckpointStatus,source_field:logisticsCheckpointStatus?"is_arrived_at_warehouse":null},
  financial:{
   currency:text(raw.currency)||null,
   refund_amount:raw.refund_amount!=null?String(raw.refund_amount):null,
   seller_compensation:text(raw.seller_compensation_status)||null,
   reconciled:null,
  },
  source:"shopee.get_return_list",observed_at:observedAt,intervention:[],raw:pickAllowed(raw,SHOPEE_RAW_ALLOWLIST),
 };
}

/** Mapeia a combinação de GET /post-purchase/v1/claims/{id} + GET
 *  /post-purchase/v2/claims/{id}/returns (Mercado Livre, campos confirmados na documentação
 *  oficial — developers.mercadolivre.com.br/pt-br/gerenciar-reclamacoes e
 *  .../pt_br/gerenciar-devolucoes) pro contrato comum. `ret` pode ser {} quando o claim não tem
 *  devolução associada (type !== "return" e "return" não está em related_entities). */
export function mapMlClaimReturn(claim:AnyRecord,ret:AnyRecord,mlUserId:string,claimId:string,observedAt=new Date().toISOString()):ReturnCase{
 const players=list(claim.players).map(record);
 const deadlines=players.flatMap(p=>list(p.available_actions).map(record).filter(a=>a.due_date).map(a=>({
  at:text(a.due_date),
  actor:(text(p.role)==="respondent"?"seller":text(p.role)==="complainant"?"buyer":"unknown") as "seller"|"buyer"|"unknown",
  kind:text(a.action),source_field:"players[].available_actions[].due_date",
 })));
 const shipments=list(ret.shipments).map(record);
 return {
  case_key:`mercado_livre:${mlUserId}:${claimId}`,
  platform:"mercado_livre",account_id:mlUserId,
  return_id:text(ret.id)||claimId,
  order_ids:[text(claim.resource_id)].filter(Boolean),
  parcel_ids:shipments.map(s=>text(s.shipment_id)).filter(Boolean),
  claim_ids:[claimId],
  provider_status:text(claim.status),
  logistics_status:shipments[0]?text(shipments[0].status):null,
  in_transit:null,
  deadlines,
  physical_receipt:{status:"unknown",confirmed_at:null,evidence_ref:null},
  logistics_checkpoint:{status:null,source_field:null},
  // reconciled é um conceito de contabilidade interna (foi batido contra o financeiro?), não
  // algo que a API do marketplace informa — status_money ("retained"/"refunded"/"available")
  // diz o que aconteceu com o dinheiro do COMPRADOR, não se o VENDEDOR já conciliou o impacto
  // financeiro no próprio controle. Fica sempre null até existir essa conferência real.
  financial:{
   currency:null,refund_amount:null,seller_compensation:null,reconciled:null,
  },
  source:"mercado_livre.post-purchase.v1.claims+v2.returns",observed_at:observedAt,intervention:[],
  raw:{claim:pickAllowed(claim,ML_CLAIM_RAW_ALLOWLIST),return:pickAllowed(ret,ML_RETURN_RAW_ALLOWLIST)},
 };
}

export const isMlClaimAReturn=(claim:AnyRecord)=>claim.type==="return"||list(claim.related_entities).map(text).includes("return");
