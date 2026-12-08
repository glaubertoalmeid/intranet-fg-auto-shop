// FG-CL-004 (revisão de homologação, 08/12/2026, Missão 1) — dados de EXEMPLO usados só pelas
// duas propostas visuais da Central de Devoluções (app/devolucoes-preview/page.tsx), pra
// screenshot/avaliação de layout. NUNCA usados na tela real (app/ReturnsCenterView.tsx, que
// mantém seus próprios fixtures/carregamento inalterados por esta Missão). Mais variados que os
// fixtures de produção propositalmente, pra exercitar todos os estados visuais relevantes
// (vencido, desconhecido, encerrado, em disputa) num único recorte.
import type {ReturnCase} from "./returns-mapping";
import type {Coverage} from "./returns-client";

const DAY = 86400000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

export const PREVIEW_CASES: ReturnCase[] = [
 {
  case_key: "shopee:PREVIEW:RET-7701", platform: "shopee", account_id: "PREVIEW", return_id: "RET-7701",
  order_ids: ["PED-4471"], parcel_ids: ["RN8810023"], provider_status: "PROCESSING",
  logistics_status: "needs_logistics", in_transit: null,
  deadlines: [{at: iso(-2 * DAY), actor: "seller", kind: "return_seller_due_date", source_field: "return_seller_due_date"}],
  physical_receipt: {status: "unknown", confirmed_at: null, evidence_ref: null},
  logistics_checkpoint: {status: "pending_inbound", source_field: "is_arrived_at_warehouse"},
  financial: {currency: "BRL", refund_amount: "189.90", seller_compensation: "PENDING_REQUEST", reconciled: null},
  source: "preview", observed_at: iso(-3 * 3600000), intervention: [], raw: {},
 },
 {
  case_key: "mercado_livre:PREVIEW:6200441", platform: "mercado_livre", account_id: "PREVIEW", return_id: "6200441",
  order_ids: ["PED-4502"], parcel_ids: [], claim_ids: ["6200441"], provider_status: "opened",
  logistics_status: "shipped", in_transit: null,
  deadlines: [{at: iso(1 * DAY), actor: "seller", kind: "send_message_to_complainant", source_field: "players[].available_actions[].due_date"}],
  physical_receipt: {status: "unknown", confirmed_at: null, evidence_ref: null},
  logistics_checkpoint: {status: null, source_field: null},
  financial: {currency: null, refund_amount: null, seller_compensation: null, reconciled: null},
  source: "preview", observed_at: iso(-5 * 3600000), intervention: [], raw: {},
 },
 {
  case_key: "shopee:PREVIEW:RET-7702", platform: "shopee", account_id: "PREVIEW", return_id: "RET-7702",
  order_ids: ["PED-4388"], parcel_ids: ["RN8810099"], provider_status: "CANCELLED",
  logistics_status: null, in_transit: null,
  deadlines: [],
  physical_receipt: {status: "confirmed", confirmed_at: iso(-10 * DAY), evidence_ref: "nf-devolucao-4388"},
  logistics_checkpoint: {status: "cancelled", source_field: "is_arrived_at_warehouse"},
  financial: {currency: "BRL", refund_amount: "92.50", seller_compensation: null, reconciled: true},
  source: "preview", observed_at: iso(-9 * DAY), intervention: [], raw: {},
 },
 {
  case_key: "mercado_livre:PREVIEW:6198230", platform: "mercado_livre", account_id: "PREVIEW", return_id: "6198230",
  order_ids: ["PED-4390"], parcel_ids: ["94008812200"], claim_ids: ["6198230"], provider_status: "closed",
  logistics_status: null, in_transit: null,
  deadlines: [],
  physical_receipt: {status: "unknown", confirmed_at: null, evidence_ref: null},
  logistics_checkpoint: {status: null, source_field: null},
  financial: {currency: "BRL", refund_amount: "310.00", seller_compensation: null, reconciled: false},
  source: "preview", observed_at: iso(-12 * DAY), intervention: [], raw: {},
 },
 {
  case_key: "shopee:PREVIEW:RET-7703", platform: "shopee", account_id: "PREVIEW", return_id: "RET-7703",
  order_ids: ["PED-4518"], parcel_ids: ["RN8810150"], provider_status: "ACCEPTED",
  logistics_status: "needs_logistics", in_transit: true,
  deadlines: [{at: iso(2 * DAY), actor: "buyer", kind: "return_ship_due_date", source_field: "return_ship_due_date"}],
  physical_receipt: {status: "disputed", confirmed_at: null, evidence_ref: "contestacao-nf-4518"},
  logistics_checkpoint: {status: "inbound", source_field: "is_arrived_at_warehouse"},
  financial: {currency: "BRL", refund_amount: "640.00", seller_compensation: "PENDING_REQUEST", reconciled: null},
  source: "preview", observed_at: iso(-8 * 3600000), intervention: [], raw: {},
 },
 {
  case_key: "mercado_livre:PREVIEW:6201100", platform: "mercado_livre", account_id: "PREVIEW", return_id: "6201100",
  order_ids: ["PED-4530"], parcel_ids: ["94008899301"], claim_ids: ["6201100"], provider_status: "opened",
  logistics_status: "shipped", in_transit: null,
  deadlines: [{at: iso(-5 * 3600000), actor: "buyer", kind: "respond_to_complainant", source_field: "players[].available_actions[].due_date"}],
  physical_receipt: {status: "pending_confirmation", confirmed_at: null, evidence_ref: null},
  logistics_checkpoint: {status: null, source_field: null},
  financial: {currency: null, refund_amount: null, seller_compensation: null, reconciled: null},
  source: "preview", observed_at: iso(-2 * 3600000), intervention: [], raw: {},
 },
];

export const PREVIEW_COVERAGE: Coverage[] = [
 {platform: "shopee", account_id: "PREVIEW", status: "complete", open_returns_total: 3, source: "preview", window: null, limitations: []},
 {platform: "mercado_livre", account_id: "PREVIEW", status: "partial", open_returns_total: 3, source: "preview", window: null, limitations: ["Exemplo: orçamento de sub-requisições esgotado antes de cobrir todo o intervalo pedido."]},
];
