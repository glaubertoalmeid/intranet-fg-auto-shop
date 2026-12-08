// DEV-01 (FG-CL-004, Missão 3) — teste da função pura de particionamento de janelas de tempo da
// paginação Shopee, extraída pra lib/shopee-returns-pagination.ts especificamente pra poder
// provar deterministicamente, sem rede, que devoluções antigas que permanecem abertas são
// alcançáveis (revisão ChatGPT Work, 08/12/2026, item 2).
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTimeWindows} from '../lib/shopee-returns-pagination.ts';

const DAY = 86400;
const WINDOW = 15 * DAY;

test('buildTimeWindows cobre um intervalo menor que 15 dias numa única janela', () => {
 const to = 1000000, from = to - 5 * DAY;
 const windows = buildTimeWindows(from, to, WINDOW);
 assert.equal(windows.length, 1);
 assert.deepEqual(windows[0], {from, to});
});

test('buildTimeWindows particiona um intervalo grande em janelas de no máximo 15 dias, da mais recente pra mais antiga, sem lacunas nem sobreposição', () => {
 const to = 1000000, from = to - 400 * DAY; // bem mais que 15 dias — devolução antiga ainda aberta
 const windows = buildTimeWindows(from, to, WINDOW);
 assert.ok(windows.length > 1);
 // mais recente primeiro
 assert.equal(windows[0].to, to);
 // cada janela tem no máximo WINDOW segundos
 for (const w of windows) assert.ok(w.to - w.from + 1 <= WINDOW);
 // sem lacunas nem sobreposição: o início de uma janela é exatamente o fim da próxima + 1
 for (let i = 0; i < windows.length - 1; i++) assert.equal(windows[i].from - 1, windows[i + 1].to);
 // a janela mais antiga alcança exatamente o 'from' pedido — devolução antiga de 400 dias atrás é alcançável
 assert.equal(windows[windows.length - 1].from, from);
});

test('buildTimeWindows respeita o teto de maxWindows mesmo para um intervalo enorme (orçamento de sub-requisições é finito)', () => {
 const to = 100000000, from = 0; // intervalo absurdamente grande
 const windows = buildTimeWindows(from, to, WINDOW, 5);
 assert.equal(windows.length, 5);
});

test('buildTimeWindows não produz janela quando from>=to', () => {
 assert.deepEqual(buildTimeWindows(1000, 1000, WINDOW), []);
 assert.deepEqual(buildTimeWindows(1000, 900, WINDOW), []);
});
