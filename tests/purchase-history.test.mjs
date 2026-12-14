import {test} from "node:test";
import assert from "node:assert/strict";
import {summarizeProductPurchases} from "../lib/purchase-history-map.ts";

test("summarizeProductPurchases: sem linhas, hasData=false e nenhuma data inventada",()=>{
 const s=summarizeProductPurchases([]);
 assert.equal(s.hasData,false);
 assert.equal(s.firstPurchaseDate,null);
 assert.equal(s.lastPurchaseDate,null);
 assert.equal(s.lastPurchaseCost,null);
 assert.deepEqual(s.suppliers,[]);
});

test("summarizeProductPurchases: primeira/última compra e custo da mais recente",()=>{
 const rows=[
  {sku:"A",supplier_name:"Fornecedor X",nfe_date:"2026-01-10",unit_cost:10,quantity:5,nfe_numero:"100"},
  {sku:"A",supplier_name:"Fornecedor X",nfe_date:"2026-06-05",unit_cost:12,quantity:3,nfe_numero:"200"},
  {sku:"A",supplier_name:"Fornecedor Y",nfe_date:"2026-03-01",unit_cost:11,quantity:2,nfe_numero:"150"},
 ];
 const s=summarizeProductPurchases(rows);
 assert.equal(s.hasData,true);
 assert.equal(s.firstPurchaseDate,"2026-01-10");
 assert.equal(s.lastPurchaseDate,"2026-06-05");
 assert.equal(s.lastPurchaseCost,12);
 assert.deepEqual(s.suppliers.sort(),["Fornecedor X","Fornecedor Y"]);
 assert.equal(s.history.length,3);
 assert.equal(s.history[0].date,"2026-06-05"); // mais recente primeiro
});
