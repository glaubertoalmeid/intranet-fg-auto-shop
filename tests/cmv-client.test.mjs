import {test} from "node:test";
import assert from "node:assert/strict";
import {
 costConfidence,marginStatusOf,marginConfidenceOf,
 isCritical,isBelowFloor,isCostUnknown,isCostAbsent,isFeesPending,needsAttention,
 consolidateBySkuChannel,classifySourceStatus,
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

test("marginStatusOf: piso exato (margem == margin_min) não é crítico",()=>{
 assert.equal(marginStatusOf(10,cfg,"confirmado"),"warning");
});
test("marginStatusOf: abaixo do piso é crítico",()=>{
 assert.equal(marginStatusOf(9.99,cfg,"confirmado"),"critical");
});
test("marginStatusOf: margem negativa é crítica",()=>{
 assert.equal(marginStatusOf(-5,cfg,"confirmado"),"critical");
});
test("marginStatusOf: acima do alvo é good",()=>{
 assert.equal(marginStatusOf(20,cfg,"confirmado"),"good");
});
test("marginStatusOf: custo ausente é sempre desconhecida, mesmo com margem aparentemente boa",()=>{
 assert.equal(marginStatusOf(999,cfg,"ausente"),"desconhecida");
});

test("marginConfidenceOf: definitiva só com custo confirmado e sem taxa pendente",()=>{
 assert.equal(marginConfidenceOf("confirmado",false),"definitiva");
});
test("marginConfidenceOf: provisória com custo estimado",()=>{
 assert.equal(marginConfidenceOf("estimado",false),"provisoria");
});
test("marginConfidenceOf: provisória com taxa pendente mesmo com custo confirmado",()=>{
 assert.equal(marginConfidenceOf("confirmado",true),"provisoria");
});

test("predicados de risco",()=>{
 assert.equal(isCritical({marginStatus:"critical"}),true);
 assert.equal(isBelowFloor({marginStatus:"warning"}),true);
 assert.equal(isCostUnknown({costConfidence:"estimado"}),true);
 assert.equal(isCostUnknown({costConfidence:"confirmado"}),false);
 assert.equal(isCostAbsent({costConfidence:"ausente"}),true);
 assert.equal(isCostAbsent({costConfidence:"estimado"}),false);
 assert.equal(isFeesPending({feesPending:true}),true);
});
test("needsAttention combina os critérios de risco",()=>{
 assert.equal(needsAttention({marginStatus:"good",costConfidence:"confirmado",feesPending:false}),false);
 assert.equal(needsAttention({marginStatus:"good",costConfidence:"estimado",feesPending:false}),true);
 assert.equal(needsAttention({marginStatus:"critical",costConfidence:"confirmado",feesPending:false}),true);
});

test("consolidateBySkuChannel: pondera por receita (soma contribuição / soma receita), não média simples",()=>{
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,cost_estimated:false},
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:900,cost:800,cost_estimated:false},
 ];
 const [agg]=consolidateBySkuChannel(rows);
 // margem simples média seria (50%+11.1%)/2 ≈ 30.5% — ponderada é (1000-850)/1000 = 15%
 assert.equal(agg.revenue,1000);
 assert.equal(agg.cmv,850);
 assert.equal(Math.round(agg.margin*10)/10,15);
});
test("consolidateBySkuChannel: separa por canal (mesmo SKU, canais diferentes não se misturam)",()=>{
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,cost_estimated:false},
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"mercado_livre",quantity:1,revenue:200,cost:100,cost_estimated:false},
 ];
 const result=consolidateBySkuChannel(rows);
 assert.equal(result.length,2);
 assert.ok(result.some(r=>r.channel==="shopee"&&r.revenue===100));
 assert.ok(result.some(r=>r.channel==="mercado_livre"&&r.revenue===200));
});
test("consolidateBySkuChannel: marca custo ausente quando qualquer linha tem custo <= 0",()=>{
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:0,cost_estimated:false},
 ];
 const [agg]=consolidateBySkuChannel(rows);
 assert.equal(agg.costAbsent,true);
});

test("classifySourceStatus: nunca consultada quando conectado mas sem nenhum registro",()=>{
 const status=classifySourceStatus({connected:true,lastSuccess:null,lastFailure:null});
 assert.equal(status.state,"nunca_consultada");
});
test("classifySourceStatus: indisponível quando não conectado, mesmo com histórico de sucesso",()=>{
 const status=classifySourceStatus({connected:false,lastSuccess:{created_at:"2026-12-09T10:00:00Z",detail:"ok [cobertura:completa]"},lastFailure:null});
 assert.equal(status.state,"indisponivel");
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
test("classifySourceStatus: sucesso mais recente que a falha antiga é integral",()=>{
 const status=classifySourceStatus({
  connected:true,
  lastSuccess:{created_at:"2026-12-09T10:00:00Z",detail:"ok [cobertura:completa]"},
  lastFailure:{created_at:"2026-12-09T08:00:00Z",detail:"token expirado"},
 });
 assert.equal(status.state,"integral");
});
test("classifySourceStatus: nunca classifica cobertura parcial como sucesso integral",()=>{
 const status=classifySourceStatus({
  connected:true,
  lastSuccess:{created_at:"2026-12-09T10:00:00Z",detail:"12 vendas · 30 restando [cobertura:parcial]"},
  lastFailure:null,
 });
 assert.equal(status.state,"parcial");
 assert.notEqual(status.state,"integral");
});

test("createRequestSequencer: descarta resposta de token obsoleto",()=>{
 const seq=createRequestSequencer();
 const t1=seq.next();
 const t2=seq.next();
 assert.equal(seq.isCurrent(t1),false);
 assert.equal(seq.isCurrent(t2),true);
});
