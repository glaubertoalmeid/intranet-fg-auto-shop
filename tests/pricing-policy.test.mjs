import {test} from "node:test";
import assert from "node:assert/strict";
import {recommendedPrice,projectedContributionMarginPct,effectiveMarkup} from "../lib/pricing-policy.ts";

const noFees={commissionRate:0,freightRate:0,otherFeesRate:0,taxRate:0};

test("recommendedPrice: markup_cost usa custo × (1+markup), ignora despesas variáveis (fórmula literal da OS)",()=>{
 const price=recommendedPrice(120,100,{pricingMethod:"markup_cost",marginIdealPct:15,markupIdealPct:50},{commissionRate:0.2,freightRate:0.1,otherFeesRate:0,taxRate:0.06});
 assert.equal(price,150);
});
test("recommendedPrice: markup_cost usa o custo (precoCusto), nunca custo+embalagem+extra",()=>{
 const price=recommendedPrice(999,100,{pricingMethod:"markup_cost",marginIdealPct:15,markupIdealPct:50},noFees);
 assert.equal(price,150);
});
test("recommendedPrice: markup_cost sem markup configurado devolve null, nunca assume um valor",()=>{
 assert.equal(recommendedPrice(100,100,{pricingMethod:"markup_cost",marginIdealPct:15,markupIdealPct:null},noFees),null);
});
test("recommendedPrice: markup_cost sem custo (<=0) devolve null",()=>{
 assert.equal(recommendedPrice(0,0,{pricingMethod:"markup_cost",marginIdealPct:15,markupIdealPct:50},noFees),null);
});

test("recommendedPrice: contribution_margin reproduz a fórmula já existente (custo+despesas fixas)÷(1−taxas−margem)",()=>{
 const price=recommendedPrice(100,100,{pricingMethod:"contribution_margin",marginIdealPct:15,markupIdealPct:null},{commissionRate:0.12,freightRate:0.05,otherFeesRate:0,taxRate:0.06});
 // 100/(1-0.12-0.05-0.06-0.15) = 100/0.62
 assert.ok(Math.abs(price-(100/0.62))<1e-9);
});
test("recommendedPrice: contribution_margin com taxas somando >=100% devolve null",()=>{
 assert.equal(recommendedPrice(100,100,{pricingMethod:"contribution_margin",marginIdealPct:15,markupIdealPct:null},{commissionRate:0.5,freightRate:0.4,otherFeesRate:0,taxRate:0.06}),null);
});

test("projectedContributionMarginPct: contribution_margin — a margem prevista bate exatamente com marginIdealPct usado na fórmula (prova algébrica)",()=>{
 const rates={commissionRate:0.12,freightRate:0.05,otherFeesRate:0,taxRate:0.06};
 const price=recommendedPrice(100,100,{pricingMethod:"contribution_margin",marginIdealPct:15,markupIdealPct:null},rates);
 const projected=projectedContributionMarginPct(price,100,rates);
 assert.ok(Math.abs(projected-15)<1e-6);
});
test("projectedContributionMarginPct: markup_cost pode gerar margem prevista BEM diferente do markup (nunca confundir os dois números)",()=>{
 // custo 100, markup 50% -> preço 150; mas despesas variáveis de 40% do canal comem a margem.
 const price=recommendedPrice(100,100,{pricingMethod:"markup_cost",marginIdealPct:15,markupIdealPct:50},noFees);
 const rates={commissionRate:0.25,freightRate:0.15,otherFeesRate:0,taxRate:0.06};
 const projected=projectedContributionMarginPct(price,100,rates);
 // variableCosts = 150*0.46 = 69; (150-69-100)/150*100 = -12.67%
 assert.ok(projected<0,"margem prevista deveria ser negativa mesmo com markup positivo de 50%");
 assert.notEqual(Math.round(projected),50);
});
test("projectedContributionMarginPct: preço null devolve null, nunca 0 (não confundir ausência de preço com margem zero)",()=>{
 assert.equal(projectedContributionMarginPct(null,100,noFees),null);
});

test("effectiveMarkup: preço praticado ÷ custo",()=>{
 assert.equal(effectiveMarkup(150,100),1.5);
});
test("effectiveMarkup: sem preço praticado ou custo zerado devolve null",()=>{
 assert.equal(effectiveMarkup(null,100),null);
 assert.equal(effectiveMarkup(150,0),null);
});
