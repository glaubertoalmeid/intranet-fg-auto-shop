import {test} from "node:test";
import assert from "node:assert/strict";
import {classifyProductStock,computeStockOverview,buildStockAlertCandidates,DEFAULT_STOCK_INTEL_CONFIG,FIRST_SEEN_UNKNOWN_SENTINEL} from "../lib/stock-intelligence.ts";

const NOW=Date.parse("2026-12-14T12:00:00Z");
const baseProduct=(overrides={})=>({
 blingProductId:"1",sku:"SKU1",name:"Produto teste",brand:"",category:"",
 cost:10,stockPhysical:5,format:"S",status:"ativo",kitComponents:[],
 firstSeenAt:FIRST_SEEN_UNKNOWN_SENTINEL,lastSaleAt:"",
 ...overrides,
});

test("classifyProductStock: produto recém-chegado (sem venda, dentro da carência) não é 'nunca vendeu'",()=>{
 const product=baseProduct({firstSeenAt:new Date(NOW-5*86400000).toISOString()});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.status,"recem_chegado");
});

test("classifyProductStock: produto com first_seen desconhecido (sentinela) e sem venda é 'histórico insuficiente', nunca 'nunca vendeu' (ajuste da revisão de pré-implantação, item 2 — não há evidência suficiente pra afirmar que nunca vendeu)",()=>{
 const product=baseProduct({firstSeenAt:FIRST_SEEN_UNKNOWN_SENTINEL});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.status,"historico_insuficiente");
});

test("classifyProductStock: sentinela reserializada pelo Postgres/PostgREST (formato diferente do literal, mesmo instante) ainda é reconhecida como sentinela (bug real de homologação, não um palpite — ver lib/stock-intelligence.ts)",()=>{
 const product=baseProduct({firstSeenAt:"2000-01-01T00:00:00+00:00"}); // mesmo instante da sentinela, string diferente
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.status,"historico_insuficiente");
});

test("classifyProductStock: produto com first_seen REAL (conhecido, fora da carência) e sem venda é 'nunca vendeu' de fato — aqui sim há evidência suficiente",()=>{
 const product=baseProduct({firstSeenAt:new Date(NOW-400*86400000).toISOString()});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.status,"nunca_vendeu");
});

test("classifyProductStock: régua de dias sem vender — 95 dias cai em parado_90, não parado_60",()=>{
 const product=baseProduct({lastSaleAt:new Date(NOW-95*86400000).toISOString()});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.status,"parado_90");
});

test("classifyProductStock: 200 dias sem vender cai em parado_180 (abandono), o patamar mais alto",()=>{
 const product=baseProduct({lastSaleAt:new Date(NOW-200*86400000).toISOString()});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.status,"parado_180");
});

test("classifyProductStock: venda há 10 dias é 'normal' (abaixo do limiar leve de 30 dias)",()=>{
 const product=baseProduct({lastSaleAt:new Date(NOW-10*86400000).toISOString()});
 const c=classifyProductStock(product,{qty30:3,monthlyAverage:9},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.status,"normal");
});

test("classifyProductStock: kit nunca entra no capital imobilizado, mesmo com custo e estoque próprios",()=>{
 const kit=baseProduct({format:"E",cost:50,stockPhysical:3});
 const c=classifyProductStock(kit,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.isKit,true);
 assert.equal(c.capitalTiedUp,0);
});

test("classifyProductStock: capital imobilizado = estoque x custo pra produto simples",()=>{
 const product=baseProduct({cost:12.5,stockPhysical:4});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.capitalTiedUp,50);
});

test("classifyProductStock: excesso de estoque exige histórico de venda real (não dispara com média mensal zero)",()=>{
 const product=baseProduct({stockPhysical:1000});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.excessoEstoque,false);
});

test("classifyProductStock: excesso de estoque dispara quando estoque > multiplicador x média mensal",()=>{
 const product=baseProduct({stockPhysical:40});
 const c=classifyProductStock(product,{qty30:1,monthlyAverage:10},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.excessoEstoque,true); // 40 > 10*3
});

test("classifyProductStock: risco de ruptura quando cobertura fica abaixo do limite configurado",()=>{
 const product=baseProduct({stockPhysical:2});
 const c=classifyProductStock(product,{qty30:30,monthlyAverage:30},DEFAULT_STOCK_INTEL_CONFIG,NOW); // 1 un./dia, cobertura=2 dias
 assert.equal(c.riscoRuptura,true);
 assert.equal(c.coverageDays,2);
});

test("classifyProductStock: risco de ruptura nunca dispara pra kit",()=>{
 const kit=baseProduct({format:"E",stockPhysical:1});
 const c=classifyProductStock(kit,{qty30:30,monthlyAverage:30},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(c.riscoRuptura,false);
});

test("computeStockOverview: exclui kit do capital total e da contagem, mas conta no total de excluídos",()=>{
 const products=[
  baseProduct({blingProductId:"1",stockPhysical:10,cost:5}),
  baseProduct({blingProductId:"2",format:"E",stockPhysical:3,cost:999}),
 ];
 const sales=new Map([["1",{qty30:0,monthlyAverage:0}],["2",{qty30:0,monthlyAverage:0}]]);
 const {overview}=computeStockOverview(products,sales,DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(overview.capitalImobilizadoTotal,50);
 assert.equal(overview.produtosConsiderados,1);
 assert.equal(overview.produtosExcluidosPorSeremKit,1);
});

test("computeStockOverview: ignora produto inativo",()=>{
 const products=[baseProduct({status:"inativo",stockPhysical:100,cost:100})];
 const sales=new Map();
 const {overview}=computeStockOverview(products,sales,DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.equal(overview.produtosConsiderados,0);
 assert.equal(overview.capitalImobilizadoTotal,0);
});

test("buildStockAlertCandidates: produto normal ou recém-chegado não gera nenhum candidato",()=>{
 const product=baseProduct({lastSaleAt:new Date(NOW-5*86400000).toISOString()});
 const c=classifyProductStock(product,{qty30:3,monthlyAverage:9},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 assert.deepEqual(buildStockAlertCandidates(product,c),[]);
});

test("buildStockAlertCandidates: dedup_key é determinística por produto e classificação (não duplica)",()=>{
 const product=baseProduct({lastSaleAt:new Date(NOW-95*86400000).toISOString()});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 const candidates=buildStockAlertCandidates(product,c);
 assert.equal(candidates.length,1);
 assert.equal(candidates[0].dedupKey,"estoque:parado_90:1");
});

test("buildStockAlertCandidates: um produto pode gerar mais de um alerta (ex.: parado + excesso) com dedup_keys distintas",()=>{
 const product=baseProduct({lastSaleAt:new Date(NOW-95*86400000).toISOString(),stockPhysical:40});
 const c=classifyProductStock(product,{qty30:1,monthlyAverage:10},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 const candidates=buildStockAlertCandidates(product,c);
 const keys=candidates.map(x=>x.dedupKey).sort();
 assert.deepEqual(keys,["estoque:excesso:1","estoque:parado_90:1"]);
});

test("buildStockAlertCandidates: histórico insuficiente gera alerta de confirmação manual, nunca o alerta de 'nunca vendeu'",()=>{
 const product=baseProduct({firstSeenAt:FIRST_SEEN_UNKNOWN_SENTINEL});
 const c=classifyProductStock(product,{qty30:0,monthlyAverage:0},DEFAULT_STOCK_INTEL_CONFIG,NOW);
 const candidates=buildStockAlertCandidates(product,c);
 assert.equal(candidates.length,1);
 assert.equal(candidates[0].dedupKey,"estoque:historico_insuficiente:1");
 assert.equal(candidates[0].priority,"baixa");
});
