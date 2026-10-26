import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {listingMeasure} from '../lib/listing-measures.ts';
function load(path,deps){
 const source=readFileSync(new URL(path,import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};new Function('require','exports',js)(name=>{
  if(name==='next/server')return {NextResponse:{json:(body,init)=>Response.json(body,init)}};
  if(name.endsWith('/runtime'))return {getRuntimeDb:()=>deps.db};
  if(name.endsWith('/auth'))return {requirePermission:async()=>({name:'integration-test'})};
  if(name.endsWith('/listing-measures'))return {listingMeasure};
  if(name==='../route')return {initListings:deps.init};
  throw new Error('Unexpected dependency '+name);
 },exports);return exports;
}
test('merged listing schema and PATCH preserve Shopee fields, zero stock and cost provenance',async()=>{
 const sqlite=new DatabaseSync(':memory:');
 const db={prepare(sql){return {run:async()=>sqlite.prepare(sql).run(),bind(...args){return {run:async()=>sqlite.prepare(sql).run(...args)}}}}};
 try{
  const routes=load('../app/api/listings/route.ts',{db});await routes.initListings();await routes.initListings();
  sqlite.exec("INSERT INTO listings(id,product_name,platform,cost,cost_source,cost_synced_at,bling_product_id,shopee_item_id,shopee_bling_link_status) VALUES(1,'Test','ambos',10,'bling','2026-10-26','7','REMOTE-ID','linked')");
  const route=load('../app/api/listings/[id]/route.ts',{db,init:routes.initListings});
  const send=cost=>route.PATCH(new Request('https://example.test',{method:'PATCH',body:JSON.stringify({sku:'SKU',productName:'Test',platform:'ambos',status:'preparacao',cost,packagingCost:2,stockQuantity:0,shopeeCategoryId:'CAT',shopeeLogisticId:'LOG'})}),{params:Promise.resolve({id:'1'})});
  assert.equal((await send(10)).status,200);
  let row=sqlite.prepare('SELECT * FROM listings WHERE id=1').get();
  assert.equal(row.stock_quantity,0);assert.equal(row.packaging_cost,2);assert.equal(row.cost_source,'bling');assert.equal(row.cost_synced_at,'2026-10-26');
  assert.equal(row.shopee_category_id,'CAT');assert.equal(row.shopee_logistic_id,'LOG');assert.equal(row.shopee_item_id,'REMOTE-ID');assert.equal(row.bling_product_id,'7');assert.equal(row.shopee_bling_link_status,'linked');
  assert.equal((await send(12)).status,200);row=sqlite.prepare('SELECT * FROM listings WHERE id=1').get();assert.equal(row.cost_source,'manual');assert.equal(row.cost_synced_at,null);assert.equal(row.cost,12);
 }finally{sqlite.close()}
});
