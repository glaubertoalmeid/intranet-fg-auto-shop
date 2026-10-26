import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {extractBlingCost} from '../lib/bling-cost.ts';
import {claimPublication,releaseRejectedPublication} from '../lib/publication-guard.ts';
import {calculatePrice,validatePriceConfig} from '../lib/pricing-engine.ts';
const cfg=JSON.parse(readFileSync(new URL('../lib/pricing-defaults.json',import.meta.url)));
const input={platform:'ml',cost:100,packagingCost:0,weight:1,height:10,width:10,length:10};
function database(){const sqlite=new DatabaseSync(':memory:');return {sqlite,prepare(sql){const statement=sqlite.prepare(sql);return {run:async()=>statement.run(),bind(...args){return {first:async()=>statement.get(...args)||null,run:async()=>statement.run(...args)}}}}}}
test('Bling cost requires matching identity and positive finite cost',()=>{
 assert.equal(extractBlingCost({id:7,codigo:'SKU',fornecedor:{precoCusto:12}},'7','SKU'),12);
 for(const product of [{id:8,codigo:'SKU',precoCusto:12},{id:7,codigo:'other',precoCusto:12},{id:7,codigo:'SKU',precoCusto:0},{id:7,codigo:'SKU',precoCusto:'invalid'}])assert.throws(()=>extractBlingCost(product,'7','SKU'));
});
test('SQLite publication claim permits only one concurrent attempt and remains blocked',async()=>{
 const db=database();try{const claims=await Promise.all([claimPublication(db,1),claimPublication(db,1)]);assert.equal(claims.filter(Boolean).length,1);assert.equal(await claimPublication(db,1),null);await releaseRejectedPublication(db,1,'wrong');assert.equal(await claimPublication(db,1),null);await releaseRejectedPublication(db,1,claims.find(Boolean));assert.ok(await claimPublication(db,1));}finally{db.sqlite.close()}
});
test('successful publication identity prevents releasing the claim',async()=>{
 const db=database();try{const claim=await claimPublication(db,1);db.sqlite.prepare('UPDATE ml_publication_attempts SET item_id=? WHERE listing_id=1').run('MLB1');await releaseRejectedPublication(db,1,claim);assert.equal(await claimPublication(db,1),null)}finally{db.sqlite.close()}
});
test('bad tariff configurations fail closed',()=>{
 for(const change of [{ml_frete:[]},{margem:NaN},{ml_frete:[{max:1,frete:[[100,-1]]}]},{shopee_faixas:[{min:0,max:100,comissao:.9,fixa:1}]}])assert.throws(()=>validatePriceConfig({...cfg,...change}));
});
const transpile=path=>ts.transpileModule(readFileSync(new URL(path,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/^import .*;\s*$/gm,'').replace(/export /g,'');
async function publisher(scenario){
 const db=database();db.sqlite.exec("CREATE TABLE listings(id INTEGER PRIMARY KEY,ml_item_id TEXT DEFAULT '',ml_price REAL,stock_quantity INTEGER,ml_catalog_product_id TEXT,ml_category_id TEXT,updated_by TEXT,updated_at TEXT,status TEXT,ml_permalink TEXT,listing_url TEXT,ml_publish_status TEXT,ml_error TEXT); INSERT INTO listings(id,ml_price,stock_quantity,ml_catalog_product_id,ml_category_id) VALUES(1,100,2,'CAT','CAT1')");
 let posts=0;
 const ctx={Response,Request,crypto,console,claimPublication,releaseRejectedPublication,NextResponse:{json:(v,o)=>Response.json(v,o)},requirePermission:async()=>({name:'tester'}),initListings:async()=>{},getRuntimeDb:()=>db,logAudit:async()=>{if(scenario==='audit')throw Error('audit unavailable')},mercadoLivreFetch:async(path)=>{if(path==='/items'){posts++;if(scenario==='timeout')throw Error('timeout');return Response.json(scenario==='reject'?{message:'invalid'}:{id:'MLB1',permalink:'https://example.test/1',status:'active'},{status:scenario==='reject'?400:200})}if(path==='/users/me')return Response.json({id:1});return Response.json({modes:['me2']})}};
 vm.createContext(ctx);vm.runInContext(transpile('../app/api/marketplaces/mercado-livre/publish/route.ts'),ctx);
 const send=()=>ctx.POST(new Request('https://test',{method:'POST',body:JSON.stringify({id:1})}));return {db,send,posts:()=>posts};
}
test('actual handler never retries an uncertain remote creation',async()=>{const p=await publisher('timeout');try{assert.equal((await p.send()).status,409);assert.equal((await p.send()).status,409);assert.equal(p.posts(),1)}finally{p.db.sqlite.close()}});
test('actual handler allows retry after explicit rejection',async()=>{const p=await publisher('reject');try{assert.equal((await p.send()).status,400);assert.equal((await p.send()).status,400);assert.equal(p.posts(),2)}finally{p.db.sqlite.close()}});
test('actual handler preserves created identity when audit fails',async()=>{const p=await publisher('audit');try{const result=await (await p.send()).json();assert.equal(result.ok,true);assert.equal(result.itemId,'MLB1');assert.ok(result.warning);assert.equal((await p.send()).status,409);assert.equal(p.posts(),1)}finally{p.db.sqlite.close()}});
test('built HTML calculator executes the shared engine without missing bundle symbols',()=>{
 const bundle=readFileSync(new URL('../dist/server/index.js',import.meta.url),'utf8');
 const region=name=>bundle.split('//#region '+name+'\n')[1].split('//#endregion')[0];
 const ctx={Response,requirePermission:async()=>{},__exportAll:x=>Object.fromEntries(Object.entries(x).map(([k,v])=>[k,v()]))};vm.createContext(ctx);
 vm.runInContext('var pricing_defaults_default='+JSON.stringify(cfg)+';'+region('lib/pricing-engine.ts')+region('lib/precificador.html?raw')+region('app/api/preco-ecommerce/route.ts'),ctx);
 const routeSymbol=region('app/api/preco-ecommerce/route.ts').match(/var (\w+\$?\d*) = .*__exportAll/)[1];
 return (async()=>{const response=await vm.runInContext(`${routeSymbol}.GET()`,ctx);const html=await response.text();const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 const sandbox={window:{addEventListener(){}},document:{getElementById:()=>({value:'',addEventListener(){},style:{},classList:{add(){},remove(){}}}),querySelectorAll:()=>[]},console};vm.createContext(sandbox);
 vm.runInContext(script.replace(/iniciar\(\);\s*$/,''),sandbox);
 const actual=vm.runInContext('calcPrecoML(100,0,1,CONFIG.ml_comissao_classico,0,{weight:1,height:10,width:10,length:10})',sandbox);assert.equal(actual.pv,calculatePrice(input,cfg).salePrice);
 })();
});
async function costRoute({fail=false,race=false}={}){
 const db=database();db.sqlite.exec("CREATE TABLE listings(id INTEGER PRIMARY KEY,sku TEXT,bling_product_id TEXT,cost REAL,cost_source TEXT,cost_synced_at TEXT,updated_by TEXT,updated_at TEXT); INSERT INTO listings(id,sku,bling_product_id,cost) VALUES(1,'SKU','7',10)");
 const ctx={Response,Request,NextResponse:{json:(v,o)=>Response.json(v,o)},requirePermission:async()=>({name:'tester'}),initListings:async()=>{},getRuntimeDb:()=>db,extractBlingCost,blingFetch:async()=>{if(race)db.sqlite.prepare('UPDATE listings SET cost=99 WHERE id=1').run();return Response.json({data:{id:7,codigo:'SKU',precoCusto:12}},{status:fail?503:200})}};
 vm.createContext(ctx);vm.runInContext(transpile('../app/api/listings/[id]/refresh-cost/route.ts'),ctx);
 return {db,send:()=>ctx.POST(new Request('https://test'),{params:Promise.resolve({id:'1'})})};
}
test('cost endpoint saves source and timestamp on verified response',async()=>{const p=await costRoute();try{assert.equal((await p.send()).status,200);const row=p.db.sqlite.prepare('SELECT * FROM listings').get();assert.equal(row.cost,12);assert.equal(row.cost_source,'bling');assert.ok(Date.parse(row.cost_synced_at))}finally{p.db.sqlite.close()}});
test('cost endpoint preserves cost on remote failure and concurrent edits',async()=>{for(const args of [{fail:true},{race:true}]){const p=await costRoute(args);try{assert.equal((await p.send()).status,args.fail?502:409);assert.equal(p.db.sqlite.prepare('SELECT cost FROM listings').get().cost,args.fail?10:99)}finally{p.db.sqlite.close()}}});
