import {test} from "node:test";
import assert from "node:assert/strict";
import {computeBackfillWindow,decideBackfillProgress} from "../lib/backfill-window.ts";

// Autorização condicionada de implantação (Sprint 02, item 3): "garantir que a recuperação
// histórica de compras não seja encerrada prematuramente por janelas vazias. Adicionar testes
// automatizados da progressão do cursor." Estes testes cobrem a mesma lógica usada tanto pelo
// backfill de compras (lib/purchase-history.ts) quanto pelo de vendas (lib/sales-backfill.ts).

test("computeBackfillWindow: cursor já abaixo do piso -> completo, sem janela",()=>{
 const w=computeBackfillWindow("2015-01-01","2016-01-01",180);
 assert.deepEqual(w,{complete:true});
});

test("computeBackfillWindow: janela normal (não toca o piso) calcula from/nextCursor corretos",()=>{
 const w=computeBackfillWindow("2026-06-30","2016-01-01",180);
 assert.equal(w.complete,false);
 if(w.complete)return;
 assert.equal(w.windowFrom,"2026-01-01"); // 2026-06-30 - 180 dias
 assert.equal(w.nextCursor,"2025-12-31"); // 1 dia antes do windowFrom
 assert.equal(w.reachedFloor,false);
});

test("computeBackfillWindow: janela que cruzaria o piso é cortada no piso e marca reachedFloor",()=>{
 const w=computeBackfillWindow("2016-02-01","2016-01-01",180); // janela de 180d passaria do piso
 assert.equal(w.complete,false);
 if(w.complete)return;
 assert.equal(w.windowFrom,"2016-01-01"); // clampado no piso, nunca antes dele
 assert.equal(w.reachedFloor,true);
});

// Regressão do bug real corrigido na revisão de pré-implantação: uma janela SEM NENHUM
// resultado (hiato real de compras/vendas, não erro) não deixa rastro nenhum na tabela de
// dados — sem avançar o cursor explicitamente aqui, a mesma janela vazia seria recalculada pra
// sempre em vez de seguir recuando no tempo.
test("decideBackfillProgress: janela vazia (não truncada, não alcançou o piso) AVANÇA o cursor",()=>{
 assert.equal(decideBackfillProgress(false,false),"advance");
});

test("decideBackfillProgress: janela vazia que alcançou o piso marca COMPLETO",()=>{
 assert.equal(decideBackfillProgress(false,true),"complete");
});

test("decideBackfillProgress: orçamento esgotado no meio da janela (truncated) sempre RETENTA, mesmo no piso",()=>{
 assert.equal(decideBackfillProgress(true,false),"retry");
 assert.equal(decideBackfillProgress(true,true),"retry");
});

test("decideBackfillProgress: janela processada por completo e não alcançou o piso AVANÇA",()=>{
 assert.equal(decideBackfillProgress(false,false),"advance");
});
