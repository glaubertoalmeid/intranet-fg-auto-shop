import {test} from "node:test";
import assert from "node:assert/strict";
import {
 costConfidence,marginStatusOf,marginConfidenceOf,costCoverageOf,
 isCritical,isNegative,isBelowFloor,isBelowIdeal,isCostUnknown,isCostAbsent,isFeesPending,needsAttention,
 consolidateBySkuChannel,coverageTag,classifySourceStatus,
} from "../lib/cmv-client.ts";
import {createRequestSequencer} from "../lib/request-sequencer.ts";

const cfg={margin_min:10,margin_ideal:15};

test("costConfidence: confirmado quando não estimado e custo > 0",()=>{
 assert.equal(costConfidence(50,false),"confirmado");
});
test("costConfidence: estimado quando estimado e custo > 0",()=>{
 assert.equal(costConfidence(50,true),"estimado");
});
test("costConfidence: ausente quando custo <= 0, mesmo não estimado",()=>{
 assert.equal(costConfidence(0,false),"ausente");
 assert.equal(costConfidence(-1,false),"ausente");
 assert.equal(costConfidence(0,true),"ausente");
});

test("marginStatusOf: 5 estados mutuamente exclusivos — negativa não é a mesma coisa que abaixo do piso",()=>{
 assert.equal(marginStatusOf(-5,cfg,"confirmado"),"negativa");
 assert.equal(marginStatusOf(5,cfg,"confirmado"),"abaixo_piso");
 assert.notEqual(marginStatusOf(-5,cfg,"confirmado"),marginStatusOf(5,cfg,"confirmado"));
});
test("marginStatusOf: piso exato (margem == margin_min) é abaixo_ideal, não abaixo_piso",()=>{
 assert.equal(marginStatusOf(10,cfg,"confirmado"),"abaixo_ideal");
});
test("marginStatusOf: entre piso e ideal é abaixo_ideal (não é 'abaixo do piso')",()=>{
 assert.equal(marginStatusOf(12,cfg,"confirmado"),"abaixo_ideal");
});
test("marginStatusOf: acima do alvo é bom",()=>{
 assert.equal(marginStatusOf(20,cfg,"confirmado"),"bom");
});
test("marginStatusOf: custo ausente é sempre desconhecida, mesmo com margem aparentemente boa ou negativa",()=>{
 assert.equal(marginStatusOf(999,cfg,"ausente"),"desconhecida");
 assert.equal(marginStatusOf(-999,cfg,"ausente"),"desconhecida");
});

test("marginConfidenceOf: confiável (nunca 'definitiva') só com custo confirmado e sem taxa pendente",()=>{
 assert.equal(marginConfidenceOf("confirmado",false),"confiavel");
});
test("marginConfidenceOf: provisória com custo estimado",()=>{
 assert.equal(marginConfidenceOf("estimado",false),"provisoria");
});
test("marginConfidenceOf: provisória com taxa pendente mesmo com custo confirmado",()=>{
 assert.equal(marginConfidenceOf("confirmado",true),"provisoria");
});

test("predicados de risco não se sobrepõem",()=>{
 assert.equal(isNegative({marginStatus:"negativa"}),true);
 assert.equal(isBelowFloor({marginStatus:"abaixo_piso"}),true);
 assert.equal(isBelowFloor({marginStatus:"negativa"}),false);
 assert.equal(isBelowIdeal({marginStatus:"abaixo_ideal"}),true);
 assert.equal(isCritical({marginStatus:"negativa"}),true);
 assert.equal(isCritical({marginStatus:"abaixo_piso"}),true);
 assert.equal(isCritical({marginStatus:"abaixo_ideal"}),false);
 assert.equal(isCritical({marginStatus:"desconhecida"}),false);
 assert.equal(isCostUnknown({costConfidence:"estimado"}),true);
 assert.equal(isCostUnknown({costConfidence:"confirmado"}),false);
 assert.equal(isCostAbsent({costConfidence:"ausente"}),true);
 assert.equal(isCostAbsent({costConfidence:"estimado"}),false);
 assert.equal(isFeesPending({feesPending:true}),true);
});
test("needsAttention: crítico ou custo desconhecido ou taxa pendente, mas nunca trata 'desconhecida' como prejuízo confirmado",()=>{
 assert.equal(needsAttention({marginStatus:"bom",costConfidence:"confirmado",feesPending:false}),false);
 assert.equal(needsAttention({marginStatus:"bom",costConfidence:"estimado",feesPending:false}),true);
 assert.equal(needsAttention({marginStatus:"negativa",costConfidence:"confirmado",feesPending:false}),true);
 // "desconhecida" soma como falta-de-dado (via isCostUnknown), não como isCritical:
 assert.equal(isCritical({marginStatus:"desconhecida"}),false);
 assert.equal(needsAttention({marginStatus:"desconhecida",costConfidence:"ausente",feesPending:false}),true);
});

test("costCoverageOf: pondera por receita, não por contagem de itens",()=>{
 const items=[
  {revenue:900,costConfidence:"confirmado"},
  {revenue:100,costConfidence:"ausente"},
 ];
 // 9 em 10 reais de receita tem custo confirmado — mesmo sendo só metade dos itens
 const {confirmedShare}=costCoverageOf(items);
 assert.equal(confirmedShare,0.9);
});
test("costCoverageOf: 0% quando nenhum item tem custo confirmado",()=>{
 const items=[{revenue:100,costConfidence:"estimado"},{revenue:50,costConfidence:"ausente"}];
 assert.equal(costCoverageOf(items).confirmedShare,0);
});

test("consolidateBySkuChannel: separa lucro bruto de margem de contribuição (não são a mesma coisa)",()=>{
 // revenue 1000, custo 500 (lucro bruto 500/50%), mas com comissão+frete+imposto de 200
 // a margem de contribuição real é só 300 (30%) — não pode aparecer como 50%.
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:1000,cost:500,costConfidence:"confirmado",commission:100,freight:50,discount:0,tax:50,result:300},
 ];
 const [agg]=consolidateBySkuChannel(rows);
 assert.equal(agg.grossProfit,500);
 assert.equal(agg.grossMarginPct,50);
 assert.equal(agg.contributionMargin,300);
 assert.equal(agg.contributionMarginPct,30);
 assert.notEqual(agg.grossMarginPct,agg.contributionMarginPct);
});
test("consolidateBySkuChannel: margem de contribuição soma o 'result' já líquido por item, sem recalcular/duplicar taxas",()=>{
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,costConfidence:"confirmado",commission:10,freight:5,discount:0,tax:3,result:32},
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:900,cost:800,costConfidence:"confirmado",commission:20,freight:10,discount:0,tax:27,result:43},
 ];
 const [agg]=consolidateBySkuChannel(rows);
 assert.equal(agg.contributionMargin,75); // 32+43, soma direta, nenhuma taxa descontada de novo
 assert.equal(agg.revenue,1000);
});
test("consolidateBySkuChannel: pondera por receita (soma de resultado / soma de receita), não média simples",()=>{
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,costConfidence:"confirmado",commission:0,freight:0,discount:0,tax:0,result:50},
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:900,cost:800,costConfidence:"confirmado",commission:0,freight:0,discount:0,tax:0,result:100},
 ];
 const [agg]=consolidateBySkuChannel(rows);
 // média simples das margens seria (50%+11.1%)/2 ≈ 30.5% — ponderada é 150/1000 = 15%
 assert.equal(agg.revenue,1000);
 assert.equal(Math.round(agg.contributionMarginPct*10)/10,15);
});
test("consolidateBySkuChannel: separa por canal (mesmo SKU, canais diferentes não se misturam)",()=>{
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,costConfidence:"confirmado",commission:0,freight:0,discount:0,tax:0,result:50},
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"mercado_livre",quantity:1,revenue:200,cost:100,costConfidence:"confirmado",commission:0,freight:0,discount:0,tax:0,result:100},
 ];
 const result=consolidateBySkuChannel(rows);
 assert.equal(result.length,2);
 assert.ok(result.some(r=>r.channel==="shopee"&&r.revenue===100));
 assert.ok(result.some(r=>r.channel==="mercado_livre"&&r.revenue===200));
});
test("consolidateBySkuChannel: marca custo ausente quando qualquer linha tem costConfidence ausente",()=>{
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:0,costConfidence:"ausente",commission:0,freight:0,discount:0,tax:0,result:100},
 ];
 const [agg]=consolidateBySkuChannel(rows);
 assert.equal(agg.costAbsent,true);
});

test("coverageTag: execução com falhas nunca é 'completa', mesmo sem truncamento",()=>{
 assert.equal(coverageTag({truncated:false,failedCount:3}),"[cobertura:parcial]");
});
test("coverageTag: truncada é parcial mesmo sem falha",()=>{
 assert.equal(coverageTag({truncated:true,failedCount:0}),"[cobertura:parcial]");
});
test("coverageTag: sem falha e sem truncamento é completa",()=>{
 assert.equal(coverageTag({truncated:false,failedCount:0}),"[cobertura:completa]");
});

test("classifySourceStatus: nunca consultada quando conectado mas sem nenhum registro",()=>{
 const status=classifySourceStatus({connected:true,lastSuccess:null,lastFailure:null});
 assert.equal(status.state,"nunca_consultada");
});
test("classifySourceStatus: indisponível quando não conectado, mesmo com histórico de sucesso (nunca confundida com 'nunca consultada')",()=>{
 const status=classifySourceStatus({connected:false,lastSuccess:{created_at:"2026-12-09T10:00:00Z",detail:"ok [cobertura:completa]"},lastFailure:null});
 assert.equal(status.state,"indisponivel");
 assert.notEqual(status.state,"nunca_consultada");
});
test("classifySourceStatus: falha quando a tentativa mais recente foi uma falha",()=>{
 const status=classifySourceStatus({
  connected:true,
  lastSuccess:{created_at:"2026-12-09T08:00:00Z",detail:"ok [cobertura:completa]"},
  lastFailure:{created_at:"2026-12-09T10:00:00Z",detail:"token expirado"},
 });
 assert.equal(status.state,"falha");
 assert.equal(status.note,"token expirado");
});
test("classifySourceStatus: sucesso mais recente que a falha antiga tem coverage completa",()=>{
 const status=classifySourceStatus({
  connected:true,
  lastSuccess:{created_at:"2026-12-09T10:00:00Z",detail:"ok [cobertura:completa]"},
  lastFailure:{created_at:"2026-12-09T08:00:00Z",detail:"token expirado"},
 });
 assert.equal(status.state,"sucesso");
 assert.equal(status.coverage,"completa");
});
test("classifySourceStatus: nunca classifica cobertura parcial como completa",()=>{
 const status=classifySourceStatus({
  connected:true,
  lastSuccess:{created_at:"2026-12-09T10:00:00Z",detail:"12 vendas · 30 restando [cobertura:parcial]"},
  lastFailure:null,
 });
 assert.equal(status.coverage,"parcial");
 assert.notEqual(status.coverage,"completa");
});
test("classifySourceStatus: log de sucesso sem NENHUM marcador de cobertura é 'desconhecida', nunca 'completa' por omissão",()=>{
 const status=classifySourceStatus({
  connected:true,
  lastSuccess:{created_at:"2026-12-09T10:00:00Z",detail:"12 vendas sincronizadas"},
  lastFailure:null,
 });
 assert.equal(status.state,"sucesso");
 assert.equal(status.coverage,"desconhecida");
 assert.notEqual(status.coverage,"completa");
});
test("classifySourceStatus: stale quando a última sincronização bem-sucedida passou de 24h",()=>{
 const old=new Date(Date.now()-25*60*60*1000).toISOString();
 const status=classifySourceStatus({connected:true,lastSuccess:{created_at:old,detail:"ok [cobertura:completa]"},lastFailure:null});
 assert.equal(status.stale,true);
});
test("classifySourceStatus: não é stale dentro de 24h",()=>{
 const recent=new Date(Date.now()-1*60*60*1000).toISOString();
 const status=classifySourceStatus({connected:true,lastSuccess:{created_at:recent,detail:"ok [cobertura:completa]"},lastFailure:null});
 assert.equal(status.stale,false);
});
test("classifySourceStatus: expõe a janela sincronizada a partir do target do log",()=>{
 const status=classifySourceStatus({connected:true,lastSuccess:{created_at:"2026-12-09T10:00:00Z",detail:"ok [cobertura:completa]"},lastFailure:null,syncedWindowTarget:"2026-11-01..2026-12-09"});
 assert.equal(status.syncedWindow,"2026-11-01..2026-12-09");
});

test("createRequestSequencer: descarta resposta de token obsoleto",()=>{
 const seq=createRequestSequencer();
 const t1=seq.next();
 const t2=seq.next();
 assert.equal(seq.isCurrent(t1),false);
 assert.equal(seq.isCurrent(t2),true);
});
