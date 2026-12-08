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

export type ReturnCase={
 case_key:string;platform:"shopee"|"mercado_livre";account_id:string;return_id:string;
 order_ids:string[];parcel_ids:string[];claim_ids?:string[];provider_status:string;
 logistics_status:string|null;in_transit:boolean|null;
 deadlines:{at:string;actor:"buyer"|"seller"|"carrier"|"platform"|"unknown";kind:string;source_field:string}[];
 physical_receipt:{status:"unknown"|"pending_confirmation"|"confirmed"|"disputed";confirmed_at:string|null;evidence_ref:string|null};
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
 // Recebimento físico: só é seguro afirmar quando validation_type="warehouse_validation" e a
 // Shopee informa explicitamente is_arrived_at_warehouse (1 Pending Inbound, 2 Rejected,
 // 3 Inbound, 4 Cancelled — enum documentado, não inferido). Para validation_type=
 // "seller_validation" a API não dá nenhum sinal de recebimento físico — fica "unknown" por
 // não ter como confirmar, não por omissão nossa.
 const arrivedAtWarehouse=num(raw.is_arrived_at_warehouse);
 const physicalReceiptStatus:"unknown"|"pending_confirmation"|"confirmed"|"disputed"=
  text(raw.validation_type)!=="warehouse_validation"?"unknown"
  :arrivedAtWarehouse===3?"confirmed"
  :arrivedAtWarehouse===1?"pending_confirmation"
  :arrivedAtWarehouse===2?"disputed"
  :"unknown";
 const physicalReceiptEvidence=text(raw.validation_type)==="warehouse_validation"&&arrivedAtWarehouse
  ?`is_arrived_at_warehouse=${arrivedAtWarehouse}`:null;
 return {
  case_key:`shopee:${shopId}:${returnSn}`,
  platform:"shopee",account_id:shopId,return_id:returnSn,
  order_ids:[text(raw.order_sn)].filter(Boolean),
  parcel_ids:[text(raw.tracking_number)].filter(Boolean),
  provider_status:text(raw.status),
  logistics_status:raw.needs_logistics===true?"needs_logistics":raw.needs_logistics===false?"not_needed":null,
  in_transit:null,
  deadlines,
  physical_receipt:{status:physicalReceiptStatus,confirmed_at:null,evidence_ref:physicalReceiptEvidence},
  financial:{
   currency:text(raw.currency)||null,
   refund_amount:raw.refund_amount!=null?String(raw.refund_amount):null,
   seller_compensation:text(raw.seller_compensation_status)||null,
   reconciled:null,
  },
  source:"shopee.get_return_list",observed_at:observedAt,intervention:[],raw,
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
  // reconciled é um conceito de contabilidade interna (foi batido contra o financeiro?), não
  // algo que a API do marketplace informa — status_money ("retained"/"refunded"/"available")
  // diz o que aconteceu com o dinheiro do COMPRADOR, não se o VENDEDOR já conciliou o impacto
  // financeiro no próprio controle. Fica sempre null até existir essa conferência real.
  financial:{
   currency:null,refund_amount:null,seller_compensation:null,reconciled:null,
  },
  source:"mercado_livre.post-purchase.v1.claims+v2.returns",observed_at:observedAt,intervention:[],
  raw:{claim,return:ret},
 };
}

export const isMlClaimAReturn=(claim:AnyRecord)=>claim.type==="return"||list(claim.related_entities).map(text).includes("return");
