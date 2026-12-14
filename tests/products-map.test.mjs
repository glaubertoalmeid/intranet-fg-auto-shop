import {test} from "node:test";
import assert from "node:assert/strict";
import {mapProduct} from "../lib/bling-product-mapper.ts";

/** FG-CL-005 Entrega 2.1-validação, item 3 — testes específicos da correção do mapeamento
 *  Bling → Supabase para peso/dimensões. Confirmado contra o schema real da API v3 do Bling
 *  (biblioteca TypeScript não-oficial AlexandreBellas/bling-erp-api-js,
 *  interfaces/find.interface.ts): largura/altura/profundidade vêm aninhadas sob `dimensoes`
 *  (com `unidadeMedida`: 0=metros, 1=centímetros, 2=milímetros); pesoLiquido/pesoBruto são
 *  campos soltos. lib/pricing-engine.ts assume dimensões em CENTÍMETROS (peso cúbico =
 *  altura*largura*comprimento/6000, divisor padrão de transportadora pra cm) — por isso a
 *  conversão de unidade é obrigatória, não cosmética. */

test("mapProduct: lê largura/altura/profundidade de dentro de dimensoes, não soltas no produto (bug corrigido)",()=>{
 const p={id:1,codigo:"123",nome:"Produto teste",largura:999,altura:999,profundidade:999,dimensoes:{largura:20,altura:10,profundidade:30,unidadeMedida:1}};
 const mapped=mapProduct(p);
 assert.equal(mapped.width,20);
 assert.equal(mapped.height,10);
 assert.equal(mapped.length,30);
});

test("mapProduct: unidade de venda ausente assume 'UN' (ajuste da revisão de pré-implantação Sprint 02, item 3)",()=>{
 const mapped=mapProduct({id:1,codigo:"1",nome:"x"});
 assert.equal(mapped.unit,"UN");
});

test("mapProduct: unidade de venda real do Bling (ex. 'CX', 'KG') é capturada sem alterar o cálculo de custo/estoque",()=>{
 const mapped=mapProduct({id:1,codigo:"1",nome:"x",unidade:"CX",precoCusto:50,estoque:{saldoFisicoTotal:3}});
 assert.equal(mapped.unit,"CX");
 assert.equal(mapped.cost,50);
 assert.equal(mapped.stock_physical,3);
});

test("mapProduct: unidadeMedida=1 (centímetros) não converte o valor",()=>{
 const mapped=mapProduct({id:1,codigo:"1",nome:"x",dimensoes:{largura:20,altura:10,profundidade:30,unidadeMedida:1}});
 assert.equal(mapped.width,20);assert.equal(mapped.height,10);assert.equal(mapped.length,30);
});

test("mapProduct: unidadeMedida=0 (metros) converte para centímetros multiplicando por 100",()=>{
 const mapped=mapProduct({id:1,codigo:"1",nome:"x",dimensoes:{largura:0.2,altura:0.1,profundidade:0.3,unidadeMedida:0}});
 assert.equal(mapped.width,20);assert.equal(mapped.height,10);assert.equal(mapped.length,30);
});

test("mapProduct: unidadeMedida=2 (milímetros) converte para centímetros dividindo por 10",()=>{
 const mapped=mapProduct({id:1,codigo:"1",nome:"x",dimensoes:{largura:200,altura:100,profundidade:300,unidadeMedida:2}});
 assert.equal(mapped.width,20);assert.equal(mapped.height,10);assert.equal(mapped.length,30);
});

test("mapProduct: unidadeMedida ausente assume centímetros (não rejeita o valor, não inventa dado)",()=>{
 const mapped=mapProduct({id:1,codigo:"1",nome:"x",dimensoes:{largura:20,altura:10,profundidade:30}});
 assert.equal(mapped.width,20);assert.equal(mapped.height,10);assert.equal(mapped.length,30);
});

test("mapProduct: produto sem dimensoes nenhuma (undefined) não quebra e não inventa valor — fica 0",()=>{
 const mapped=mapProduct({id:1,codigo:"1",nome:"x"});
 assert.equal(mapped.width,0);assert.equal(mapped.height,0);assert.equal(mapped.length,0);
});

test("mapProduct: peso continua lendo pesoBruto/pesoLiquido soltos no produto (mapeamento já estava correto)",()=>{
 const comBruto=mapProduct({id:1,codigo:"1",nome:"x",pesoBruto:1.5,pesoLiquido:1.2});
 assert.equal(comBruto.weight,1.5);
 const soLiquido=mapProduct({id:1,codigo:"1",nome:"x",pesoLiquido:1.2});
 assert.equal(soLiquido.weight,1.2);
});

test("mapProduct: preserva zeros à esquerda do SKU (codigo tratado como texto, nunca convertido pra número)",()=>{
 const mapped=mapProduct({id:1,codigo:"0000000425",nome:"ESCOVA PARA LIMPEZA DE PNEUS NITRO"});
 assert.equal(mapped.sku,"0000000425");
});

test("mapProduct: amostra real do piloto Nitro (SKUs 0000000425/264/281) — dimensões aninhadas aplicadas corretamente, peso sem alteração de comportamento",()=>{
 const produtos=[
  {id:16710817480,codigo:"0000000425",nome:"ESCOVA PARA LIMPEZA DE PNEUS NITRO",pesoBruto:0.08,dimensoes:{largura:5,altura:3,profundidade:20,unidadeMedida:1}},
  {id:16659969551,codigo:"264",nome:"LAVA AUTOS - SPEEL CAR 500ML NITRO",pesoBruto:0.6,dimensoes:{largura:8,altura:8,profundidade:22,unidadeMedida:1}},
  {id:16710817477,codigo:"281",nome:"CERA LIQUIDA SPRAY - HYDRO BLEND 500 ML NITRO",pesoBruto:0.65,dimensoes:{largura:0.08,altura:0.08,profundidade:0.22,unidadeMedida:0}},
 ];
 const mapped=produtos.map(mapProduct);
 assert.equal(mapped[0].sku,"0000000425");
 assert.equal(mapped[0].length,20);
 assert.equal(mapped[1].sku,"264");
 assert.equal(mapped[1].length,22);
 // terceiro produto cadastrado em METROS no Bling (caso real possível) — sem a conversão de
 // unidade, gravaria 0.22cm de comprimento em vez de 22cm, distorcendo o peso cúbico em ~100x.
 assert.equal(mapped[2].length,22);
 assert.equal(mapped[2].width,8);
});
