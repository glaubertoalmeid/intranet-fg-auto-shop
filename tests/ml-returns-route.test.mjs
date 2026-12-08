// DEV-01 (FG-CL-004, Missão 3) — testes da rota real de devoluções Mercado Livre, pedidos pela
// revisão ChatGPT Work de 08/12/2026 (item 1: "não usar paging.total de claims/search
// diretamente como total de devoluções", "só declarar cobertura completa após consultar todas
// as páginas e os detalhes necessários, sem lacunas"). Mesmo padrão de vm+transpile de
// tests/stage2-safety.test.mjs — roda a rota real, sem rede.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {mapMlClaimReturn, isMlClaimAReturn} from '../lib/returns-mapping.ts';

const transpile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText.replace(/^import .*;\s*$/gm, '').replace(/export /g, '');

function mlRouteContext({searchResult, returnDetailFor = {}, claimFor = {}}) {
 const searchCalls = [];
 const ctx = {
  Response, Request, URL, URLSearchParams, console,
  NextResponse: {json: (v, o) => Response.json(v, o)},
  requirePermission: async () => ({name: 'tester'}),
  getMercadoLivreConfig: async () => ({mlUserId: 'U1'}),
  mercadoLivreFetch: async path => {
   if (path.startsWith('/post-purchase/v1/claims/search')) {
    searchCalls.push(path);
    return Response.json(searchResult);
   }
   const returnsMatch = path.match(/\/post-purchase\/v2\/claims\/(\w+)\/returns/);
   if (returnsMatch) {
    const claimId = returnsMatch[1];
    const r = returnDetailFor[claimId];
    if (r === 'fail') return new Response(null, {status: 500});
    return Response.json(r || {});
   }
   const claimMatch = path.match(/\/post-purchase\/v1\/claims\/(\w+)$/);
   if (claimMatch) return Response.json(claimFor[claimMatch[1]] || {});
   return new Response(null, {status: 404});
  },
  mapMlClaimReturn, isMlClaimAReturn,
 };
 vm.createContext(ctx);
 vm.runInContext(transpile('../app/api/marketplaces/mercado-livre/returns/route.ts'), ctx);
 return {ctx, searchCalls, send: url => ctx.GET(new Request(url))};
}

test('a busca automática filtra por type=return — nunca conta reclamações de outra natureza como devolução', async () => {
 const {send, searchCalls} = mlRouteContext({searchResult: {data: [], paging: {total: 0}}});
 await send('https://test');
 assert.equal(searchCalls.length, 1);
 const params = new URLSearchParams(searchCalls[0].split('?')[1]);
 assert.equal(params.get('type'), 'return');
});

test('open_returns_total vem do paging.total JÁ filtrado por type=return, não de reclamações de qualquer tipo', async () => {
 const claim1 = {id: '1', type: 'return', resource_id: 'R1', players: []};
 const {send} = mlRouteContext({
  searchResult: {data: [claim1], paging: {total: 1}},
  returnDetailFor: {1: {id: 'RET1'}},
 });
 const body = await (await send('https://test')).json();
 assert.equal(body.coverage.open_returns_total, 1);
 assert.equal(body.cases.length, 1);
});

test('cobertura só é "complete" quando todas as páginas E todos os detalhes de devolução necessários foram resolvidos sem falha', async () => {
 const claim1 = {id: '1', type: 'return', resource_id: 'R1', players: []};
 const claim2 = {id: '2', type: 'return', resource_id: 'R2', players: []};
 // paging.total=2 mas offset+limit(30)>=2 — paginação "completa" NO PAPEL, mas claim2 falha ao
 // buscar o detalhe da devolução: isso sozinho deve impedir "complete".
 const {send} = mlRouteContext({
  searchResult: {data: [claim1, claim2], paging: {total: 2}},
  returnDetailFor: {1: {id: 'RET1'}, 2: 'fail'},
 });
 const body = await (await send('https://test')).json();
 assert.equal(body.coverage.status, 'partial');
 assert.equal(body.failed.length, 1);
 assert.equal(body.failed[0].claimId, '2');
 assert.equal(body.cases.length, 1); // claim1 preservado, claim2 não entra como devolução não confirmada
});

test('cobertura é "complete" só quando a paginação cobre o total E não há nenhuma falha', async () => {
 const claim1 = {id: '1', type: 'return', resource_id: 'R1', players: []};
 const {send} = mlRouteContext({
  searchResult: {data: [claim1], paging: {total: 1}},
  returnDetailFor: {1: {id: 'RET1'}},
 });
 const body = await (await send('https://test')).json();
 assert.equal(body.coverage.status, 'complete');
});

test('reclamação sem devolução associada (type != return, mesmo que o filtro deixe passar por algum motivo) não entra como caso de devolução', async () => {
 const claimMediation = {id: '9', type: 'mediations', resource_id: 'R9', players: [], related_entities: []};
 const {send} = mlRouteContext({searchResult: {data: [claimMediation], paging: {total: 1}}});
 const body = await (await send('https://test')).json();
 assert.equal(body.cases.length, 0);
 assert.equal(body.claims_without_return_skipped, 1);
});

test('claimIds explícitos também exigem devolução efetiva — reclamação sem devolução é contabilizada, não listada como caso', async () => {
 const {send} = mlRouteContext({
  searchResult: {data: [], paging: {total: 0}},
  claimFor: {55: {id: '55', type: 'mediations', resource_id: 'R55', players: [], related_entities: []}},
 });
 const body = await (await send('https://test?claimIds=55')).json();
 assert.equal(body.cases.length, 0);
 assert.equal(body.claims_without_return_skipped, 1);
 assert.equal(body.failed.length, 0); // não é uma falha, é uma exclusão legítima
});

test('falha na busca automática (claims/search) não quebra o endpoint — reporta "unavailable" sem dados, "partial" se claimIds explícitos trouxerem algo', async () => {
 const ctx = mlRouteContext({searchResult: null});
 ctx.ctx.mercadoLivreFetch = async path => path.startsWith('/post-purchase/v1/claims/search') ? new Response(null, {status: 500}) : new Response(null, {status: 404});
 const body = await (await ctx.send('https://test')).json();
 assert.equal(body.coverage.status, 'unavailable');
 assert.equal(body.cases.length, 0);
});
