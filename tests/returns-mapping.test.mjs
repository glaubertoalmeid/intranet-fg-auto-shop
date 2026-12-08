// DEV-01 (FG-CL-004, Missão 2) — teste local da tradução Shopee/Mercado Livre -> contrato
// comum de devolucoes-observacoes.json. Sem rede: os fixtures abaixo são os próprios exemplos
// de resposta das documentações oficiais (Shopee Open Platform v2.returns.get_return_list;
// Mercado Livre /post-purchase/v1/claims e /post-purchase/v2/claims/{id}/returns), copiados
// literalmente, não inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mapShopeeReturn, mapMlClaimReturn, isMlClaimAReturn} from '../lib/returns-mapping.ts';

// Exemplo real do doc oficial (open.shopee.com/documents/v2/v2.returns.get_return_list)
const shopeeRawReturn = {
 return_sn: '200203171852695',
 status: 'CANCELLED',
 reason: 'PHYSICAL_DMG',
 refund_amount: 1409.0,
 currency: 'SGD',
 create_time: 1580721513,
 update_time: 1580729377,
 due_date: 1580721513,
 tracking_number: 'RNSHS00177569',
 needs_logistics: true,
 amount_before_discount: 1409.0,
 order_sn: '200203C6W0AR27',
 return_ship_due_date: 1655438336,
 return_seller_due_date: 1655438336,
 negotiation_status: 'PENDING_RESPOND',
 seller_proof_status: 'PENDING',
 seller_compensation_status: 'PENDING_REQUEST',
};

test('mapShopeeReturn preserva status cru da Shopee sem traduzir pra "resolvido"', () => {
 const c = mapShopeeReturn(shopeeRawReturn, '349832449');
 assert.equal(c.case_key, 'shopee:349832449:200203171852695');
 assert.equal(c.platform, 'shopee');
 assert.equal(c.return_id, '200203171852695');
 assert.deepEqual(c.order_ids, ['200203C6W0AR27']);
 assert.deepEqual(c.parcel_ids, ['RNSHS00177569']);
 assert.equal(c.provider_status, 'CANCELLED'); // cru, não interpretado
 assert.equal(c.financial.refund_amount, '1409');
 assert.equal(c.financial.currency, 'SGD');
 // regra da Missão 3: status CANCELLED/CLOSED no marketplace não comprova recebimento físico
 assert.equal(c.physical_receipt.status, 'unknown');
 assert.equal(c.deadlines.length, 3);
});

test('mapShopeeReturn nunca inventa dado ausente (currency/refund vazios viram null, não "0")', () => {
 const c = mapShopeeReturn({return_sn: 'X1', status: 'REQUESTED'}, '349832449');
 assert.equal(c.financial.currency, null);
 assert.equal(c.financial.refund_amount, null);
 assert.equal(c.order_ids.length, 0);
 assert.equal(c.deadlines.length, 0);
});

// Campos is_arrived_at_warehouse/validation_type documentados em
// open.shopee.com/documents/v2/v2.returns.get_return_list (Update Log 2025-11-28).
//
// CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 4): a versão anterior deste teste cobrava que
// physical_receipt.status refletisse is_arrived_at_warehouse — exatamente o erro apontado pela
// revisão (chegada ao centro logístico da Shopee != recebimento físico pela FG Auto Shop, que
// não tem hoje nenhum mecanismo de confirmação interna). Agora physical_receipt.status fica
// SEMPRE "unknown" vindo da Shopee, e o sinal de checkpoint logístico migra pro campo separado
// logistics_checkpoint — nunca confundidos.
test('mapShopeeReturn nunca afirma recebimento físico pela FG Auto Shop a partir de checkpoint logístico da Shopee', () => {
 const base = {return_sn: 'X2', status: 'ACCEPTED', validation_type: 'warehouse_validation'};
 for (const arrived of [1, 2, 3, 4]) {
  assert.equal(mapShopeeReturn({...base, is_arrived_at_warehouse: arrived}, 'S').physical_receipt.status, 'unknown');
 }
 assert.equal(mapShopeeReturn({return_sn: 'X3', status: 'ACCEPTED', validation_type: 'seller_validation', is_arrived_at_warehouse: 3}, 'S').physical_receipt.status, 'unknown');
});

test('mapShopeeReturn expõe o checkpoint logístico da Shopee separado do recebimento físico interno', () => {
 const base = {return_sn: 'X2', status: 'ACCEPTED', validation_type: 'warehouse_validation'};
 assert.equal(mapShopeeReturn({...base, is_arrived_at_warehouse: 3}, 'S').logistics_checkpoint.status, 'inbound');
 assert.equal(mapShopeeReturn({...base, is_arrived_at_warehouse: 1}, 'S').logistics_checkpoint.status, 'pending_inbound');
 assert.equal(mapShopeeReturn({...base, is_arrived_at_warehouse: 2}, 'S').logistics_checkpoint.status, 'rejected');
 assert.equal(mapShopeeReturn({...base, is_arrived_at_warehouse: 4}, 'S').logistics_checkpoint.status, 'cancelled');
 // seller_validation (sem conferência de armazém) não tem checkpoint, mesmo com o campo presente
 assert.equal(mapShopeeReturn({return_sn: 'X3', status: 'ACCEPTED', validation_type: 'seller_validation', is_arrived_at_warehouse: 3}, 'S').logistics_checkpoint.status, null);
});

test('mapShopeeReturn remove PII do comprador (user.email/username/portrait) do raw exposto na interface', () => {
 const c = mapShopeeReturn({return_sn: 'X4', status: 'ACCEPTED', user: {username: 'comprador1', email: 'comprador1@example.com', portrait: 'https://example.com/p.jpg'}}, 'S');
 assert.equal(c.raw.user, undefined);
});

// CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 6) — `raw` passou de blacklist (remove só o
// que é conhecidamente sensível) pra allowlist (só o que é explicitamente permitido). Qualquer
// campo novo/desconhecido que a API venha a devolver precisa ficar de fora até ser revisado,
// mesmo que não seja PII — nunca "tudo que não está na lista de bloqueio".
test('mapShopeeReturn só expõe em raw os campos da allowlist — um campo novo/desconhecido nunca aparece', () => {
 const c = mapShopeeReturn({...shopeeRawReturn, campo_novo_desconhecido: 'segredo-interno', buyer_address: {city: 'X'}}, 'S');
 assert.equal(c.raw.campo_novo_desconhecido, undefined);
 assert.equal(c.raw.buyer_address, undefined);
 assert.equal(c.raw.return_sn, shopeeRawReturn.return_sn); // campos permitidos continuam presentes
 assert.equal(c.raw.status, shopeeRawReturn.status);
});

test('mapMlClaimReturn só expõe em raw os campos da allowlist, tanto do claim quanto da devolução', () => {
 const c = mapMlClaimReturn({...mlClaim, secret_internal_field: 'segredo'}, {...mlReturn, secret_internal_field: 'segredo'}, '1088524009', '5256749420');
 assert.equal(c.raw.claim.secret_internal_field, undefined);
 assert.equal(c.raw.return.secret_internal_field, undefined);
 assert.equal(c.raw.claim.id, mlClaim.id); // campos permitidos continuam presentes
 assert.equal(c.raw.claim.status, mlClaim.status);
 assert.equal(c.raw.return.id, mlReturn.id);
});

// Exemplo real do doc oficial (developers.mercadolivre.com.br/pt-br/gerenciar-reclamacoes)
const mlClaim = {
 id: 5256749420, resource_id: 2000007819609432, status: 'closed', type: 'mediations',
 stage: 'claim', resource: 'order', reason_id: 'PDD9549', fulfilled: true,
 players: [
  {role: 'complainant', type: 'buyer', user_id: 1325224382, available_actions: []},
  {role: 'respondent', type: 'seller', user_id: 1330467461, available_actions: [
   {action: 'send_message_to_complainant', mandatory: true, due_date: '2024-03-20T00:00:00.000-04:00'},
  ]},
 ],
 related_entities: [],
};
// Exemplo real do doc oficial (developers.mercadolivre.com.br/pt_br/gerenciar-devolucoes)
const mlReturn = {
 id: 57341011, last_updated: '2024-09-10T17:26:41.704+00:00',
 shipments: [{shipment_id: 43810672299, status: 'delivered', type: 'return'}],
 refund_at: 'delivered', date_closed: null, resource_type: 'order',
 claim_id: 5298178312, status_money: 'retained', resource_id: 2000009229357366,
 subtype: 'return_total', status: 'delivered',
};

test('isMlClaimAReturn não confunde mediação comum com devolução', () => {
 assert.equal(isMlClaimAReturn(mlClaim), false); // type:"mediations", sem related_entities "return"
 assert.equal(isMlClaimAReturn({...mlClaim, type: 'return'}), true);
 assert.equal(isMlClaimAReturn({...mlClaim, related_entities: ['return']}), true);
});

test('mapMlClaimReturn junta claim+return no contrato comum, preservando prazos reais do claim', () => {
 const c = mapMlClaimReturn(mlClaim, mlReturn, '1088524009', '5256749420');
 assert.equal(c.case_key, 'mercado_livre:1088524009:5256749420');
 assert.equal(c.return_id, '57341011'); // usa o id da devolução, não o claim_id, quando existe
 assert.deepEqual(c.order_ids, ['2000007819609432']);
 assert.deepEqual(c.parcel_ids, ['43810672299']);
 assert.equal(c.logistics_status, 'delivered');
 assert.equal(c.deadlines.length, 1);
 assert.equal(c.deadlines[0].actor, 'seller');
 assert.equal(c.physical_receipt.status, 'unknown'); // "delivered" do envio != recebimento físico confirmado
 assert.equal(c.financial.reconciled, null); // status_money é do comprador, não concilia nosso financeiro
});

test('mapMlClaimReturn cai no claim_id como return_id quando não há devolução associada', () => {
 const c = mapMlClaimReturn(mlClaim, {}, '1088524009', '5256749420');
 assert.equal(c.return_id, '5256749420');
 assert.equal(c.logistics_status, null);
});
