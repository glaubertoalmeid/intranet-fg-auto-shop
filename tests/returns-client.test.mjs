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
} from '../lib/returns-client.ts';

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
