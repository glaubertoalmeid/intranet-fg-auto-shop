import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
function load(path){
 const source=readFileSync(new URL(path,import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const exports={};new Function('require','exports',js)(name=>{
  if(name.endsWith('/nuvemshop'))return {nuvemshopFetch:async()=>{throw new Error('not used in this test')}};
  if(name.endsWith('/runtime'))return {getRuntimeBucket:()=>{throw new Error('not used in this test')}};
  throw new Error('Unexpected dependency '+name);
 },exports);return exports;
}
const {apiProduct,productURL}=load('../lib/fg-search-index.ts');

test('mapeia produto publicado e visível, nunca vaza campos fora da whitelist',()=>{
 const p={id:1,name:{pt:'Tok Final'},published:true,visibility:'visible',canonical_url:'https://loja.fgauto.com.br/produtos/tok/',cost:'secret',variants:[{price:'20',stock:0,sku:'T1'}]};
 const row=apiProduct(p);
 assert.equal(row.price,20);
 assert.equal(row.available,false);
 assert.equal('cost' in row,false);
});

test('exclui produto não publicado e produto oculto (visibility!=visible)',()=>{
 const base={id:1,name:{pt:'X'},published:true,visibility:'visible',canonical_url:'https://loja.fgauto.com.br/produtos/x/',variants:[]};
 assert.equal(apiProduct({...base,published:false}),null);
 assert.equal(apiProduct({...base,visibility:'hidden'}),null);
});

test('disponibilidade: estoque gerenciado zerado é indisponível; sem gestão de estoque é disponível',()=>{
 const base={id:1,name:{pt:'X'},published:true,visibility:'visible',canonical_url:'https://loja.fgauto.com.br/produtos/x/'};
 assert.equal(apiProduct({...base,variants:[{stock:0}]}).available,false);
 assert.equal(apiProduct({...base,variants:[{stock_management:false,stock:0}]}).available,true);
 assert.equal(apiProduct({...base,variants:[]}).available,null);
});

test('preço é o menor entre promocional e normal, entre variantes',()=>{
 const base={id:1,name:{pt:'X'},published:true,visibility:'visible',canonical_url:'https://loja.fgauto.com.br/produtos/x/'};
 const row=apiProduct({...base,variants:[{price:'100',promotional_price:'80'},{price:'90'}]});
 assert.equal(row.price,80);
});

test('bloqueia URL fora de loja.fgauto.com.br e fora de /produtos/',()=>{
 assert.throws(()=>productURL('https://evil.example/produtos/a'));
 assert.throws(()=>productURL('https://loja.fgauto.com.br/paginas/a'));
 assert.doesNotThrow(()=>productURL('https://loja.fgauto.com.br/produtos/a/'));
});
