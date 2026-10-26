import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {calculatePrice} from '../lib/pricing-engine.ts';
import {listingMeasure} from '../lib/listing-measures.ts';
const c=JSON.parse(readFileSync(new URL('../lib/pricing-defaults.json',import.meta.url)));
const b={platform:'ml',modality:'Clássico',cost:100,packagingCost:1.5,weight:1,height:10,width:10,length:10};
test('positive cost and complete dimensions are mandatory',()=>{for(const change of [{cost:0},{cost:-1},{cost:Infinity},{weight:0},{height:0}])assert.throws(()=>calculatePrice({...b,...change},c))});
test('untrusted submitted price and margin do not set saved values',()=>{assert.deepEqual(calculatePrice({...b,salePrice:1,profit:999,margin:1},c),calculatePrice(b,c))});
test('each computed result meets target after rounding and band changes',()=>{for(let cost=0.5;cost<2000;cost+=7.17){const r=calculatePrice({...b,cost},c);assert.ok(r.margin>=c.margem-1e-10);assert.ok(Number.isFinite(r.salePrice))}});
test('invalid denominator never produces negative or infinite price',()=>{assert.throws(()=>calculatePrice(b,{...c,margem:.9}));assert.throws(()=>calculatePrice(b,{...c,divisor_cubico:0}))});
test('unsupported freight weight must not silently use last band',()=>assert.throws(()=>calculatePrice({...b,weight:1000},c)));
test('premium uses its configured rate',()=>assert.ok(calculatePrice({...b,modality:'Premium'},c).salePrice>calculatePrice(b,c).salePrice));
test('Shopee price respects fixed fee and margin',()=>{const r=calculatePrice({...b,platform:'shopee'},c);assert.ok(r.margin>=c.margem-1e-10)});
test('large legitimate dimensions and weights are not rescaled',()=>{assert.equal(listingMeasure('width',250),250);assert.equal(listingMeasure('weight',100),100)});
test('explicit units convert while preserving small weights',()=>{assert.equal(listingMeasure('weight',5,'g'),.005);assert.equal(listingMeasure('width',250,'mm'),25);assert.equal(listingMeasure('width','1,5','m'),150);assert.throws(()=>listingMeasure('weight',10,'cm'))});
import ts from 'typescript';
const source=readFileSync(new URL('../app/api/marketplaces/mercado-livre/publish/route.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/^import .*;\s*$/gm,'');
const prefix=`
const NextResponse={json:(body,init)=>Response.json(body,init)};
const requirePermission=async()=>({name:'test'}),initListings=async()=>{};
const getRuntimeDb=()=>({prepare:()=>({bind:()=>({first:async()=>({ml_item_id:'',ml_price:100,stock_quantity:5})})})});
const mercadoLivreFetch=()=>{throw new Error('Forbidden upstream call for invalid input')};
`;
const route=await import('data:text/javascript;base64,'+Buffer.from(prefix+js).toString('base64'));
test('actual publishing handler blocks explicit zero instead of falling back to stored five',async()=>{
 const response=await route.POST(new Request('https://example.test',{method:'POST',body:JSON.stringify({id:1,price:100,stockQuantity:0})}));
 assert.equal(response.status,400);assert.match((await response.json()).error,/Estoque/);
});
test('actual publishing handler rejects negative/fractional stock and negative price',async()=>{
 for(const payload of [{stockQuantity:-1},{stockQuantity:1.5},{stockQuantity:1,price:-5}]){
  const response=await route.POST(new Request('https://example.test',{method:'POST',body:JSON.stringify({id:1,price:100,...payload})}));assert.equal(response.status,400);
 }
});
