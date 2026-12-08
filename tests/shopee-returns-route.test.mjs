// DEV-01 (FG-CL-004, Missão 3) — testes de paginação e falha parcial da rota real de devoluções
// Shopee, pedidos pela revisão ChatGPT Work de 08/12/2026 (item 2 e item 6: "testes de
// paginação", "testes de falhas parciais"). Usa o mesmo padrão de vm+transpile já estabelecido
// em tests/stage2-safety.test.mjs pra rodar a rota real (não uma reimplementação) sem precisar
// do runtime completo do Next/Workers — injeta shopeeRequest/getShopeeConfig fake, sem rede.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {buildTimeWindows} from '../lib/shopee-returns-pagination.ts';

const transpile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText.replace(/^import .*;\s*$/gm, '').replace(/export /g, '');

function shopeeReturn(sn, extra = {}) {
 return {return_sn: sn, status: 'ACCEPTED', order_sn: `ORD-${sn}`, ...extra};
}

// requestLog regista cada chamada (window boundaries + page_no) pra provar continuidade exata
// sem refazer páginas já obtidas.
function shopeeRouteContext({pages, failOn = []}) {
 const requestLog = [];
 const ctx = {
  Response, Request, URL, console,
  NextResponse: {json: (v, o) => Response.json(v, o)},
  requirePermission: async () => ({name: 'tester'}),
  getShopeeConfig: async () => ({partnerId: 'P1', shopId: 'S1', environment: 'production'}),
  shopeeRequest: async (path, {query}) => {
   requestLog.push({page_no: query.page_no, from: query.update_time_from, to: query.update_time_to});
   const key = `${query.update_time_from}-${query.update_time_to}-${query.page_no}`;
   if (failOn.includes(key)) throw new Error(`falha simulada na página ${query.page_no}`);
   const nextKey = `${query.update_time_from}-${query.update_time_to}-${query.page_no + 1}`;
   const batch = pages[key] || [];
   const hasNext = Object.prototype.hasOwnProperty.call(pages, nextKey) || failOn.includes(nextKey);
   return {response: {return: batch, more: batch.length > 0 && hasNext}};
  },
  mapShopeeReturn: (raw, shopId) => ({case_key: `shopee:${shopId}:${raw.return_sn}`, return_id: raw.return_sn, raw}),
  buildTimeWindows,
 };
 vm.createContext(ctx);
 vm.runInContext(transpile('../app/api/marketplaces/shopee/returns/route.ts'), ctx);
 return {ctx, requestLog, send: url => ctx.GET(new Request(url))};
}

test('falha numa página isolada não descarta os casos já coletados nem aborta as demais janelas', async () => {
 const now = 2_000_000;
 // janela única, 2 páginas: página 0 ok (1 caso), página 1 falha
 const {send, requestLog} = shopeeRouteContext({
  pages: {[`${now - 86400}-${now}-0`]: [shopeeReturn('A1')]},
  failOn: [`${now - 86400}-${now}-1`],
 });
 const res = await send(`https://test?from=${now - 86400}&to=${now}`);
 const body = await res.json();
 assert.equal(body.ok, true);
 assert.equal(body.cases.length, 1); // caso da página 0 preservado
 assert.equal(body.cases[0].return_id, 'A1');
 assert.equal(body.coverage.status, 'partial'); // nunca "complete" quando há falha
 assert.ok(body.coverage.limitations.some(l => l.includes('Falha parcial')));
 assert.equal(requestLog.length, 2); // tentou as duas páginas, não abortou na primeira falha
});

test('nenhuma duplicação quando o mesmo return_sn aparece em páginas diferentes (dedup por return_sn)', async () => {
 const now = 2_000_000;
 const key0 = `${now - 86400}-${now}-0`, key1 = `${now - 86400}-${now}-1`;
 const {send} = shopeeRouteContext({pages: {[key0]: [shopeeReturn('DUP')], [key1]: [shopeeReturn('DUP')]}});
 const res = await send(`https://test?from=${now - 86400}&to=${now}&pageSize=1`);
 const body = await res.json();
 assert.equal(body.cases.length, 1);
});

test('orçamento esgotado no meio de uma janela preserva a janela E a página exatas de continuação, sem perder o que já coletou', async () => {
 const now = 10_000_000;
 const from = now - 40 * 86400; // > 15 dias -> múltiplas janelas
 // monta páginas pra cada uma das primeiras janelas com 1 item cada, pra consumir o orçamento (35) rápido
 const windowSeconds = 15 * 86400;
 const pages = {};
 let windowEnd = now, idx = 0;
 const windowBounds = [];
 while (windowEnd > from && idx < 40) {
  const windowStart = Math.max(from, windowEnd - windowSeconds + 1);
  windowBounds.push({from: windowStart, to: windowEnd});
  // cada janela tem 100 páginas com 1 item cada (more=true sempre) pra garantir que o orçamento (35) esgota no meio
  for (let p = 0; p < 100; p++) pages[`${windowStart}-${windowEnd}-${p}`] = [shopeeReturn(`W${idx}P${p}`)];
  windowEnd = windowStart - 1;
  idx++;
 }
 const {send, requestLog} = shopeeRouteContext({pages});
 const res = await send(`https://test?from=${from}&to=${now}`);
 const body = await res.json();
 assert.equal(body.ok, true);
 assert.equal(requestLog.length, 35); // orçamento de 35 sub-requisições respeitado
 assert.ok(body.cases.length > 0); // dados já coletados preservados, não descartados
 assert.equal(body.coverage.status, 'partial');
 assert.ok(body.coverage.window.continue_to !== null);
 assert.ok(Number.isInteger(body.coverage.window.continue_page));
 // a página de continuação é exatamente a próxima não obtida na janela onde o orçamento parou —
 // nunca 0 (o que forçaria reobter páginas já coletadas daquela janela)
 const firstWindowPagesFetched = requestLog.filter(r => r.to === windowBounds[0].to).length;
 if (firstWindowPagesFetched < 100) assert.equal(body.coverage.window.continue_page, firstWindowPagesFetched);
});

// CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 7) — mesma correção da rota do Mercado
// Livre: não converter o Response (401/403) de requirePermission genericamente em 500.
for (const deniedStatus of [401, 403]) {
 test(`preserva o status HTTP ${deniedStatus} lançado por requirePermission, não converte em 500`, async () => {
  const {ctx, send} = shopeeRouteContext({pages: {}});
  ctx.requirePermission = async () => { throw new Response(deniedStatus === 401 ? 'Não autenticado' : 'Sem permissão', {status: deniedStatus}); };
  const response = await send('https://test?from=0&to=100');
  assert.equal(response.status, deniedStatus);
 });
}
