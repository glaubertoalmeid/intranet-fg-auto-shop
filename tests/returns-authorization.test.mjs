// DEV-01 (FG-CL-004, Missão 3) — teste de autorização da permissão "devolucoes", pedido pela
// revisão ChatGPT Work de 08/12/2026 (item 5: "validar a permissão devolucoes para todos os
// perfis existentes"). Exercita a decisão real de autorização (lib/auth.ts#canAccess, usada por
// requirePermission) para master e usuário comum, com e sem a permissão concedida — sem mockar a
// própria regra, só os dados de entrada (usuário).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import {readFileSync} from 'node:fs';

// lib/auth.ts importa "next/headers" e "../db/runtime" no topo — um import direto deste módulo
// fora do runtime do Next falha a resolução de módulo. Mesmo padrão de vm+transpile já usado em
// tests/stage2-safety.test.mjs: transpila e avalia o código real (não uma reimplementação) num
// contexto isolado, sem precisar dessas dependências pra testar canAccess/PERMISSIONS/
// requirePermission (que não as usa — só currentUser usa, e é substituída abaixo).
const transpile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}}).outputText.replace(/^import .*;\s*$/gm, '').replace(/export /g, '');

function authContext(user) {
 const ctx = {Response, console, crypto};
 vm.createContext(ctx);
 // const/let de topo de módulo não ficam acessíveis como propriedade do contexto (só function
 // declarations ficam) — expõe PERMISSIONS/canAccess explicitamente pro teste poder lê-las.
 const source = transpile('../lib/auth.ts')+';globalThis.PERMISSIONS=PERMISSIONS;globalThis.canAccess=canAccess;';
 vm.runInContext(source, ctx);
 // currentUser é uma function declaration de topo de módulo — vira literalmente uma propriedade
 // do objeto global do contexto, então reatribuí-la aqui redireciona a MESMA ligação que
 // requirePermission já resolve internamente, sem precisar mockar cookies()/D1 antes de avaliar
 // o módulo real.
 ctx.currentUser = async () => user;
 return ctx;
}

const {canAccess, PERMISSIONS} = authContext(null);

test('master acessa "devolucoes" (e qualquer outra permissão) mesmo sem ela na lista', () => {
 assert.equal(canAccess({role: 'master', permissions: []}, 'devolucoes'), true);
 for (const p of PERMISSIONS) assert.equal(canAccess({role: 'master', permissions: []}, p), true);
});

test('usuário comum sem a permissão "devolucoes" é bloqueado, mesmo tendo outras permissões', () => {
 assert.equal(canAccess({role: 'user', permissions: ['painel', 'comercial']}, 'devolucoes'), false);
});

test('usuário comum com a permissão "devolucoes" explicitamente concedida é autorizado', () => {
 assert.equal(canAccess({role: 'user', permissions: ['devolucoes']}, 'devolucoes'), true);
});

test('ausência de usuário autenticado nunca autoriza nada, nem pra master implícito', () => {
 assert.equal(canAccess(null, 'devolucoes'), false);
});

test('"devolucoes" segue exatamente a mesma regra de qualquer outra permissão do sistema (nenhum caso especial)', () => {
 for (const p of PERMISSIONS) {
  assert.equal(canAccess({role: 'user', permissions: []}, p), false);
  assert.equal(canAccess({role: 'user', permissions: [p]}, p), true);
 }
});

test('requirePermission("devolucoes") via rota real: 401 sem sessão, 403 sem permissão, ok com permissão ou master', async () => {
 for (const [user, expected] of [
  [null, 401],
  [{id: 1, role: 'user', permissions: []}, 403],
  [{id: 1, role: 'user', permissions: ['devolucoes']}, 'ok'],
  [{id: 1, role: 'master', permissions: []}, 'ok'],
 ]) {
  const ctx = authContext(user);
  if (expected === 'ok') {
   const result = await ctx.requirePermission('devolucoes');
   assert.deepEqual(result, user);
  } else {
   await assert.rejects(() => ctx.requirePermission('devolucoes'), err => {
    assert.ok(err instanceof Response);
    assert.equal(err.status, expected);
    return true;
   });
  }
 }
});
