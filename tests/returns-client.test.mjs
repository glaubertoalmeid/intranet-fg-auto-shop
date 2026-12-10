// FG-CL-004 (revisão de homologação, 08/12/2026, Missão 2 — pontos 2, 3, 4, 5, 9) — testes das
// funções puras de lib/returns-client.ts usadas por app/ReturnsCenterView.tsx pra consumir a
// paginação do Mercado Livre e os mecanismos de continuação da Shopee, consolidar cobertura
// considerando todas as páginas e falhas, e diferenciar devolução aberta de encerrada. Sem
// DOM/rede — import direto do .ts (sem next/* nem React), mesmo padrão de
// tests/shopee-returns-pagination.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
 nextMlPage, mergeMlPages, nextShopeePage, mergeShopeePages, synthesizeUnavailableCoverage, isCaseOpen, MAX_PAGES_PER_PLATFORM,
 isOverdueForSeller, isDueSoonForSeller, isUrgentForSeller, financialState, financialLabel, financialTone, createRequestSequencer,
 primaryDeadline, financialBreakdown, statusDisplay,
} from '../lib/returns-client.ts';

const DAY = 86400000;
const NOW = Date.parse('2026-12-09T12:00:00.000Z');
// Fábrica mínima de ReturnCase — só os campos que isOverdueForSeller/isDueSoonForSeller/
// financialState realmente leem, pra cada teste focar só no que está variando.
const caseWith = ({platform = 'shopee', provider_status = 'PROCESSING', deadlines = [], financial = {currency: null, refund_amount: null, seller_compensation: null, reconciled: null}} = {}) =>
 ({platform, provider_status, deadlines, financial});
const deadline = (actor, at) => ({at: new Date(at).toISOString(), actor, kind: 'x', source_field: 'x'});

const mlCoverage = (status, total) => ({platform: 'mercado_livre', account_id: 'U1', status, open_returns_total: total, source: 'x', window: null, limitations: []});
const shopeeCoverage = (status, window) => ({platform: 'shopee', account_id: 'S1', status, open_returns_total: null, source: 'x', window, limitations: []});

test('nextMlPage para quando a página anterior já confirma cobertura "complete"', () => {
 assert.equal(nextMlPage({ok: true, coverage: mlCoverage('complete', 10), paging: {offset: 0, limit: 10, total: 10}}, 0, 10), null);
});

test('nextMlPage para quando a chamada falhou (não insiste em paginar sobre erro)', () => {
 assert.equal(nextMlPage({ok: false}, 0, 100), null);
});

test('nextMlPage para quando o total é desconhecido (nunca pagina "no escuro")', () => {
 assert.equal(nextMlPage({ok: true, coverage: mlCoverage('partial', null), paging: {offset: 0, limit: 100, total: null}}, 0, 100), null);
});

test('nextMlPage avança o offset exatamente pelo limit quando ainda há mais páginas a cobrir', () => {
 const next = nextMlPage({ok: true, coverage: mlCoverage('partial', 250), paging: {offset: 0, limit: 100, total: 250}}, 0, 100);
 assert.equal(next, 100);
});

test('nextMlPage para quando offset+limit já alcança o total (última página)', () => {
 assert.equal(nextMlPage({ok: true, coverage: mlCoverage('partial', 200), paging: {offset: 100, limit: 100, total: 200}}, 100, 100), null);
});

test('mergeMlPages combina casos de múltiplas páginas sem duplicar por case_key', () => {
 const page1 = {ok: true, coverage: mlCoverage('partial', 2), cases: [{case_key: 'a', x: 1}]};
 const page2 = {ok: true, coverage: mlCoverage('complete', 2), cases: [{case_key: 'a', x: 1}, {case_key: 'b', x: 2}]};
 const merged = mergeMlPages([page1, page2]);
 assert.equal(merged.cases.length, 2);
});

test('mergeMlPages só declara "complete" quando a ÚLTIMA página confirma e NENHUMA página falhou', () => {
 const ok1 = {ok: true, coverage: mlCoverage('partial', 2), cases: [{case_key: 'a'}]};
 const fail = {ok: false};
 const ok2 = {ok: true, coverage: mlCoverage('complete', 2), cases: [{case_key: 'b'}]};
 // mesmo que a última página isolada diga "complete", uma falha no meio do laço de paginação
 // nunca deve deixar a cobertura consolidada "complete" — cobertura completa precisa considerar
 // todas as páginas E falhas, não só a última chamada isolada.
 const merged = mergeMlPages([ok1, fail, ok2]);
 assert.equal(merged.coverage.status, 'partial');
 assert.equal(merged.cases.length, 2); // dados das páginas que tiveram sucesso são preservados
});

test('mergeMlPages soma claims_without_return_skipped de todas as páginas', () => {
 const page1 = {ok: true, coverage: mlCoverage('partial', 2), cases: [], claims_without_return_skipped: 2};
 const page2 = {ok: true, coverage: mlCoverage('complete', 2), cases: [], claims_without_return_skipped: 3};
 assert.equal(mergeMlPages([page1, page2]).claimsSkipped, 5);
});

test('mergeMlPages retorna null quando NENHUMA página teve sucesso (caller deve sintetizar "unavailable")', () => {
 assert.equal(mergeMlPages([{ok: false}, {ok: false}]), null);
});

test('nextShopeePage lê continue_to/continue_page do coverage.window devolvido pela rota', () => {
 const prev = {ok: true, coverage: shopeeCoverage('partial', {continue_to: 500, continue_page: 3})};
 assert.deepEqual(nextShopeePage(prev), {to: 500, page: 3});
});

test('nextShopeePage para quando não há continue_to (cobertura completa ou janela esgotada)', () => {
 assert.equal(nextShopeePage({ok: true, coverage: shopeeCoverage('complete', {continue_to: null, continue_page: null})}), null);
 assert.equal(nextShopeePage({ok: true, coverage: shopeeCoverage('partial', {})}), null);
});

test('mergeShopeePages dedup por case_key e só "complete" sem falhas em nenhuma página', () => {
 const ok1 = {ok: true, coverage: shopeeCoverage('partial', {}), cases: [{case_key: 'x'}]};
 const ok2 = {ok: true, coverage: shopeeCoverage('complete', {}), cases: [{case_key: 'x'}, {case_key: 'y'}]};
 const merged = mergeShopeePages([ok1, ok2]);
 assert.equal(merged.cases.length, 2);
 assert.equal(merged.coverage.status, 'complete');
});

test('synthesizeUnavailableCoverage nunca omite a plataforma — sempre produz uma entrada "unavailable" explícita', () => {
 const c = synthesizeUnavailableCoverage('shopee', 'shopee.get_return_list');
 assert.equal(c.platform, 'shopee');
 assert.equal(c.status, 'unavailable');
 assert.equal(c.open_returns_total, null);
 assert.ok(c.limitations.length > 0);
});

test('isCaseOpen: Mercado Livre usa a regra binária documentada (status "closed" é o único estado encerrado)', () => {
 assert.equal(isCaseOpen({platform: 'mercado_livre', provider_status: 'opened'}), true);
 assert.equal(isCaseOpen({platform: 'mercado_livre', provider_status: 'closed'}), false);
});

test('isCaseOpen: Shopee trata só os status terminais documentados como encerrados, qualquer outro (inclusive desconhecido) como aberto', () => {
 assert.equal(isCaseOpen({platform: 'shopee', provider_status: 'CANCELLED'}), false);
 assert.equal(isCaseOpen({platform: 'shopee', provider_status: 'CLOSED'}), false);
 assert.equal(isCaseOpen({platform: 'shopee', provider_status: 'REJECTED'}), false);
 assert.equal(isCaseOpen({platform: 'shopee', provider_status: 'PROCESSING'}), true);
 assert.equal(isCaseOpen({platform: 'shopee', provider_status: 'ALGO_NUNCA_VISTO'}), true); // nunca presume encerramento
});

test('MAX_PAGES_PER_PLATFORM é um teto finito e positivo (evita loop sem limite no cliente)', () => {
 assert.ok(Number.isInteger(MAX_PAGES_PER_PLATFORM) && MAX_PAGES_PER_PLATFORM > 0);
});

// --- V2.2, item técnico 1: isOverdueForSeller / isDueSoonForSeller / isUrgentForSeller ---------

test('isOverdueForSeller é false para um caso ENCERRADO mesmo com prazo do vendedor no passado', () => {
 const c = caseWith({platform: 'shopee', provider_status: 'CLOSED', deadlines: [deadline('seller', NOW - DAY)]});
 assert.equal(isOverdueForSeller(c, NOW), false);
});

test('isOverdueForSeller é false quando o prazo vencido é de ação de TERCEIROS (comprador/transportadora/marketplace)', () => {
 for (const actor of ['buyer', 'carrier', 'platform', 'unknown']) {
  const c = caseWith({deadlines: [deadline(actor, NOW - DAY)]});
  assert.equal(isOverdueForSeller(c, NOW), false, `actor ${actor} não deveria contar`);
 }
});

test('isOverdueForSeller é true para caso ABERTO com prazo do VENDEDOR já vencido', () => {
 const c = caseWith({deadlines: [deadline('seller', NOW - DAY)]});
 assert.equal(isOverdueForSeller(c, NOW), true);
});

test('isDueSoonForSeller é false para um caso ENCERRADO mesmo com prazo do vendedor vencendo em 1 dia', () => {
 const c = caseWith({platform: 'mercado_livre', provider_status: 'closed', deadlines: [deadline('seller', NOW + DAY)]});
 assert.equal(isDueSoonForSeller(c, NOW), false);
});

test('isDueSoonForSeller é false quando o prazo que vence em breve é de ação de terceiros', () => {
 const c = caseWith({deadlines: [deadline('buyer', NOW + DAY)]});
 assert.equal(isDueSoonForSeller(c, NOW), false);
});

test('isDueSoonForSeller é true só dentro da janela de 3 dias (não antes, não depois)', () => {
 assert.equal(isDueSoonForSeller(caseWith({deadlines: [deadline('seller', NOW + 2 * DAY)]}), NOW), true);
 assert.equal(isDueSoonForSeller(caseWith({deadlines: [deadline('seller', NOW + 4 * DAY)]}), NOW), false);
});

test('isUrgentForSeller combina vencido OU vence-em-breve, sempre restrito a caso aberto + ação do vendedor', () => {
 assert.equal(isUrgentForSeller(caseWith({deadlines: [deadline('seller', NOW - DAY)]}), NOW), true);
 assert.equal(isUrgentForSeller(caseWith({deadlines: [deadline('seller', NOW + DAY)]}), NOW), true);
 assert.equal(isUrgentForSeller(caseWith({provider_status: 'CLOSED', deadlines: [deadline('seller', NOW - DAY)]}), NOW), false);
 assert.equal(isUrgentForSeller(caseWith({deadlines: [deadline('buyer', NOW - DAY)]}), NOW), false);
});

// --- V2.2, item técnico 2: financialState / financialLabel / financialTone ---------------------

test('financialState: sem refund_amount e sem seller_compensation é sempre "sem_valor", mesmo que reconciled seja true/false', () => {
 assert.equal(financialState(caseWith()).valueOf(), 'sem_valor');
 assert.equal(financialState(caseWith({financial: {currency: null, refund_amount: null, seller_compensation: null, reconciled: true}})), 'sem_valor');
});

test('financialState: reconciled===true é sempre "conciliado" quando há valor', () => {
 const c = caseWith({financial: {currency: 'BRL', refund_amount: '100.00', seller_compensation: null, reconciled: true}});
 assert.equal(financialState(c), 'conciliado');
});

test('financialState: reconciled===false com valor é "pendente" (confirmado como ainda não conciliado)', () => {
 const c = caseWith({financial: {currency: 'BRL', refund_amount: '100.00', seller_compensation: null, reconciled: false}});
 assert.equal(financialState(c), 'pendente');
});

test('financialState: reconciled===null com valor é "desconhecido" — não presume "pendente" sem confirmação', () => {
 const c = caseWith({financial: {currency: 'BRL', refund_amount: '100.00', seller_compensation: null, reconciled: null}});
 assert.equal(financialState(c), 'desconhecido');
});

test('financialLabel usa a compensação bruta do vendedor quando o marketplace informa uma, mesmo com reconciled null', () => {
 const c = caseWith({financial: {currency: 'BRL', refund_amount: '100.00', seller_compensation: 'PENDING_REQUEST', reconciled: null}});
 assert.equal(financialLabel(c), 'PENDING_REQUEST');
});

test('financialLabel distingue os 4 rótulos conforme financialState', () => {
 assert.equal(financialLabel(caseWith()), 'Sem valor registrado');
 assert.equal(financialLabel(caseWith({financial: {currency: 'BRL', refund_amount: '1', seller_compensation: null, reconciled: null}})), 'Desconhecido');
 assert.equal(financialLabel(caseWith({financial: {currency: 'BRL', refund_amount: '1', seller_compensation: null, reconciled: false}})), 'Pendente de conciliação');
 assert.equal(financialLabel(caseWith({financial: {currency: 'BRL', refund_amount: '1', seller_compensation: null, reconciled: true}})), 'Conferido');
});

test('financialTone não destaca "sem_valor" (sem pendência real) mas destaca pendente/desconhecido', () => {
 assert.equal(financialTone(caseWith()), '');
 assert.equal(financialTone(caseWith({financial: {currency: 'BRL', refund_amount: '1', seller_compensation: null, reconciled: false}})), 'pending');
 assert.equal(financialTone(caseWith({financial: {currency: 'BRL', refund_amount: '1', seller_compensation: null, reconciled: null}})), 'pending');
 assert.equal(financialTone(caseWith({financial: {currency: 'BRL', refund_amount: '1', seller_compensation: null, reconciled: true}})), 'good');
});

// --- V2.2, item técnico 4: createRequestSequencer (concorrência entre buscas/filtros/simulado) -

test('createRequestSequencer: token de uma chamada mais antiga deixa de ser "atual" assim que uma nova começa', () => {
 const seqr = createRequestSequencer();
 const older = seqr.next();
 const newer = seqr.next();
 // Simula a resposta mais antiga chegando DEPOIS da mais nova ter começado — não deve aplicar.
 assert.equal(seqr.isCurrent(older), false);
 assert.equal(seqr.isCurrent(newer), true);
});

test('createRequestSequencer: invalidate() descarta uma busca em andamento sem precisar começar outra (ex.: alternar o modo simulado)', () => {
 const seqr = createRequestSequencer();
 const inFlight = seqr.next();
 seqr.invalidate();
 assert.equal(seqr.isCurrent(inFlight), false);
});

test('createRequestSequencer: uma única chamada em andamento, sem nenhuma nova nem invalidate(), continua válida', () => {
 const seqr = createRequestSequencer();
 const only = seqr.next();
 assert.equal(seqr.isCurrent(only), true);
});

// --- Correção pós-homologação FG-PT-004, P1 "Regras operacionais": primaryDeadline -------------

test('primaryDeadline prioriza o prazo do VENDEDOR mesmo quando não é o cronologicamente mais próximo', () => {
 const c = caseWith({deadlines: [deadline('buyer', NOW - 5 * DAY), deadline('seller', NOW + DAY)]});
 const d = primaryDeadline(c);
 assert.equal(d.actor, 'seller');
});

test('primaryDeadline cai pro prazo mais próximo de qualquer ator quando não há prazo do vendedor', () => {
 const c = caseWith({deadlines: [deadline('carrier', NOW + 3 * DAY), deadline('buyer', NOW + DAY)]});
 const d = primaryDeadline(c);
 assert.equal(d.actor, 'buyer');
});

test('primaryDeadline retorna null quando o caso não tem nenhum prazo informado', () => {
 assert.equal(primaryDeadline(caseWith({deadlines: []})), null);
});

// --- Correção pós-homologação FG-PT-004, P1 "Financeiro": financialBreakdown -------------------

test('financialBreakdown reproduz a amostra do relatório FG-PT-004: 7 casos R$2.481,75; 4 cancelados R$2.059,85; 3 ativos R$421,90', () => {
 const activeCase = (amount, reconciled = null) => caseWith({provider_status: 'PROCESSING', financial: {currency: 'BRL', refund_amount: amount, seller_compensation: null, reconciled}});
 const cancelledCase = (amount) => caseWith({provider_status: 'CANCELLED', financial: {currency: 'BRL', refund_amount: amount, seller_compensation: null, reconciled: null}});
 const cases = [
  activeCase('140.63'), activeCase('140.63'), activeCase('140.64'), // 3 ativos somando 421.90
  cancelledCase('514.96'), cancelledCase('514.96'), cancelledCase('514.96'), cancelledCase('514.97'), // 4 cancelados somando 2059.85
 ];
 const b = financialBreakdown(cases);
 assert.equal(b.total.BRL.toFixed(2), '2481.75');
 assert.equal(b.active.BRL.toFixed(2), '421.90');
 // nenhum dos 7 casos acima tem reconciled===true, então "confirmado" fica vazio — nunca inventado.
 assert.equal(b.confirmed.BRL, undefined);
});

test('financialBreakdown: "active" nunca inclui valor de caso encerrado/cancelado, mesmo que "total" inclua', () => {
 const cases = [caseWith({provider_status: 'closed', platform: 'mercado_livre', financial: {currency: 'BRL', refund_amount: '300.00', seller_compensation: null, reconciled: null}})];
 const b = financialBreakdown(cases);
 assert.equal(b.total.BRL, 300);
 assert.equal(b.active.BRL, undefined);
});

test('financialBreakdown: "confirmed" só soma casos com financialState()==="conciliado" (reconciled===true)', () => {
 const cases = [
  caseWith({financial: {currency: 'BRL', refund_amount: '100.00', seller_compensation: null, reconciled: true}}),
  caseWith({financial: {currency: 'BRL', refund_amount: '50.00', seller_compensation: null, reconciled: false}}),
  caseWith({financial: {currency: 'BRL', refund_amount: '25.00', seller_compensation: null, reconciled: null}}),
 ];
 const b = financialBreakdown(cases);
 assert.equal(b.confirmed.BRL, 100);
 assert.equal(b.total.BRL, 175);
});

test('financialBreakdown separa por moeda e ignora casos sem valor nominal', () => {
 const cases = [
  caseWith({financial: {currency: 'BRL', refund_amount: '10.00', seller_compensation: null, reconciled: null}}),
  caseWith({financial: {currency: 'USD', refund_amount: '5.00', seller_compensation: null, reconciled: null}}),
  caseWith({financial: {currency: null, refund_amount: null, seller_compensation: null, reconciled: null}}),
 ];
 const b = financialBreakdown(cases);
 assert.equal(b.total.BRL, 10);
 assert.equal(b.total.USD, 5);
 assert.equal(Object.keys(b.total).length, 2); // o caso sem valor nominal não entra em nenhum bucket
});

// --- Correção pós-homologação FG-PT-004, P2 "Apresentação": statusDisplay ----------------------

test('statusDisplay traduz os status já confirmados contra a documentação oficial citada neste código, preservando o código original', () => {
 assert.equal(statusDisplay(caseWith({platform: 'mercado_livre', provider_status: 'opened'})), 'Aberta (opened)');
 assert.equal(statusDisplay(caseWith({platform: 'mercado_livre', provider_status: 'closed'})), 'Encerrada (closed)');
 assert.equal(statusDisplay(caseWith({platform: 'shopee', provider_status: 'CANCELLED'})), 'Cancelada (CANCELLED)');
 assert.equal(statusDisplay(caseWith({platform: 'shopee', provider_status: 'CLOSED'})), 'Encerrada (CLOSED)');
 assert.equal(statusDisplay(caseWith({platform: 'shopee', provider_status: 'REJECTED'})), 'Rejeitada (REJECTED)');
});

test('statusDisplay nunca inventa tradução pra um status não confirmado — mostra só o código original', () => {
 assert.equal(statusDisplay(caseWith({platform: 'shopee', provider_status: 'PROCESSING'})), 'PROCESSING');
 assert.equal(statusDisplay(caseWith({platform: 'shopee', provider_status: 'ACCEPTED'})), 'ACCEPTED');
});

test('statusDisplay devolve "—" quando o provedor não informou status', () => {
 assert.equal(statusDisplay(caseWith({provider_status: ''})), '—');
});
