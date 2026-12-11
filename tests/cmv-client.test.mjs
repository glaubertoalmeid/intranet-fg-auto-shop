import {test} from "node:test";
import assert from "node:assert/strict";
import {
 costConfidence,marginStatusOf,marginConfidenceOf,costCoverageOf,
 isCritical,isNegative,isBelowFloor,isBelowIdeal,isCostUnknown,isCostAbsent,isFeesPending,needsAttention,
 isConfirmedLoss,isProvisionalLoss,requestedWithinSyncedWindow,
 consolidateBySkuChannel,coverageTag,classifySourceStatus,
} from "../lib/cmv-client.ts";
import {detectOccurrences} from "../lib/cmv-intelligence.ts";
import {createRequestSequencer} from "../lib/request-sequencer.ts";
import {isDuplicateOpenClawNote} from "../lib/openclaw.ts";
import {suggestedListPrice} from "../lib/pricing-engine.ts";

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

// --- FG-CL-005 Entrega 2: ajustes residuais da Entrega 1.1 ---

test("isConfirmedLoss: só é prejuízo confirmado com custo confirmado e sem taxa pendente",()=>{
 assert.equal(isConfirmedLoss({marginStatus:"negativa",costConfidence:"confirmado",feesPending:false}),true);
});
test("isConfirmedLoss: margem negativa com custo estimado NÃO é prejuízo confirmado",()=>{
 assert.equal(isConfirmedLoss({marginStatus:"negativa",costConfidence:"estimado",feesPending:false}),false);
});
test("isConfirmedLoss: margem negativa com taxa pendente NÃO é prejuízo confirmado, mesmo com custo confirmado",()=>{
 assert.equal(isConfirmedLoss({marginStatus:"negativa",costConfidence:"confirmado",feesPending:true}),false);
});
test("isProvisionalLoss: complementa isConfirmedLoss — nunca os dois true ao mesmo tempo",()=>{
 const casos=[
  {marginStatus:"negativa",costConfidence:"confirmado",feesPending:false},
  {marginStatus:"negativa",costConfidence:"estimado",feesPending:false},
  {marginStatus:"negativa",costConfidence:"confirmado",feesPending:true},
  {marginStatus:"negativa",costConfidence:"ausente",feesPending:false},
 ];
 for(const item of casos)assert.notEqual(isConfirmedLoss(item),isProvisionalLoss(item));
});
test("isProvisionalLoss: margem não-negativa nunca é prejuízo provisório",()=>{
 assert.equal(isProvisionalLoss({marginStatus:"abaixo_piso",costConfidence:"estimado",feesPending:false}),false);
});

test("costCoverageOf: applicable=false quando não há receita no recorte (não confundir com 0% medido)",()=>{
 const result=costCoverageOf([]);
 assert.equal(result.applicable,false);
 assert.equal(result.totalRevenue,0);
});
test("costCoverageOf: applicable=true quando há receita, mesmo com cobertura 0%",()=>{
 const result=costCoverageOf([{revenue:100,costConfidence:"ausente"}]);
 assert.equal(result.applicable,true);
 assert.equal(result.confirmedShare,0);
});

test("consolidateBySkuChannel: propaga taxa pendente do item pro agregado do grupo",()=>{
 const rows=[
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,costConfidence:"confirmado",commission:0,freight:0,discount:0,tax:0,result:50,feesPending:true},
 ];
 const [agg]=consolidateBySkuChannel(rows);
 assert.equal(agg.feesPending,true);
});
test("consolidateBySkuChannel: marginConfidence só é confiável quando TODO o grupo tem custo confirmado e nenhuma taxa pendente",()=>{
 const confiavel=consolidateBySkuChannel([
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,costConfidence:"confirmado",commission:0,freight:0,discount:0,tax:0,result:50,feesPending:false},
 ])[0];
 assert.equal(confiavel.marginConfidence,"confiavel");
 const provisoria=consolidateBySkuChannel([
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,costConfidence:"confirmado",commission:0,freight:0,discount:0,tax:0,result:50,feesPending:false},
  {product_id:"1",sku:"A",product_name:"Produto A",channel:"shopee",quantity:1,revenue:100,cost:50,costConfidence:"estimado",commission:0,freight:0,discount:0,tax:0,result:50,feesPending:false},
 ])[0];
 assert.equal(provisoria.marginConfidence,"provisoria");
});

test("requestedWithinSyncedWindow: null quando não há janela sincronizada pra comparar",()=>{
 assert.equal(requestedWithinSyncedWindow({from:"2026-12-01",to:"2026-12-09"},null),null);
});
test("requestedWithinSyncedWindow: true quando o período pedido está contido na janela sincronizada",()=>{
 assert.equal(requestedWithinSyncedWindow({from:"2026-11-15",to:"2026-12-01"},"2026-11-01..2026-12-09"),true);
});
test("requestedWithinSyncedWindow: false quando o período pedido extrapola a janela sincronizada",()=>{
 assert.equal(requestedWithinSyncedWindow({from:"2026-11-15",to:"2026-12-15"},"2026-11-01..2026-12-09"),false);
});

// --- FG-CL-005 Entrega 2: inteligência financeira (lib/cmv-intelligence.ts) ---

const baseIntelItem=(overrides)=>({sale_id:"s1",item_id:"i1",sku:"SKU1",product_name:"Produto 1",channel:"Shopee",channel_order_ref:"P1",revenue:100,cost:50,commission:10,freight:5,discount:0,tax:3,netPayout:85,result:32,margin:32,marginStatus:"bom",costConfidence:"confirmado",feesPending:false,...overrides});
const opts={periodStart:"2026-11-01",periodEnd:"2026-12-09",dataSource:"bling_cmv_sync"};

test("detectOccurrences: margem negativa com custo confirmado e sem taxa pendente gera 'negativa_confirmada', nunca 'negativa_provisoria'",()=>{
 const item=baseIntelItem({marginStatus:"negativa",result:-20,margin:-20,costConfidence:"confirmado",feesPending:false});
 const out=detectOccurrences([item],opts);
 const classes=out.map(o=>o.classification);
 assert.ok(classes.includes("negativa_confirmada"));
 assert.ok(!classes.includes("negativa_provisoria"));
});
test("detectOccurrences: margem negativa com custo estimado gera 'negativa_provisoria', nunca 'negativa_confirmada'",()=>{
 const item=baseIntelItem({marginStatus:"negativa",result:-20,margin:-20,costConfidence:"estimado"});
 const out=detectOccurrences([item],opts);
 const classes=out.map(o=>o.classification);
 assert.ok(classes.includes("negativa_provisoria"));
 assert.ok(!classes.includes("negativa_confirmada"));
});
test("detectOccurrences: toda ocorrência nasce com diagnóstico em texto, nunca classificada como confirmada no diagnosis_confidence (campo é responsabilidade do persistidor, nunca 'confirmado' aqui)",()=>{
 const item=baseIntelItem({marginStatus:"negativa",result:-20,margin:-20,costConfidence:"confirmado"});
 const out=detectOccurrences([item],opts);
 assert.ok(out.length>0);
 for(const o of out)assert.ok(typeof o.diagnosis==="string"&&o.diagnosis.length>0);
});
test("detectOccurrences: custo ausente gera ocorrência própria, independente do estado de margem (que vira 'desconhecida')",()=>{
 const item=baseIntelItem({marginStatus:"desconhecida",costConfidence:"ausente"});
 const out=detectOccurrences([item],opts);
 assert.ok(out.some(o=>o.classification==="custo_ausente"));
 assert.ok(!out.some(o=>o.classification==="negativa_confirmada"||o.classification==="negativa_provisoria"));
});
test("detectOccurrences: taxa pendente gera ocorrência própria, mesmo com margem saudável",()=>{
 const item=baseIntelItem({marginStatus:"bom",feesPending:true});
 const out=detectOccurrences([item],opts);
 assert.ok(out.some(o=>o.classification==="taxa_pendente"));
});
test("detectOccurrences: repasse negativo é sinalizado como inconsistência financeira comprovável",()=>{
 const item=baseIntelItem({netPayout:-5});
 const out=detectOccurrences([item],opts);
 assert.ok(out.some(o=>o.classification==="inconsistencia_financeira"));
});
test("detectOccurrences: abaixo do piso e abaixo da meta ideal nunca se misturam (mutuamente exclusivos)",()=>{
 const piso=detectOccurrences([baseIntelItem({marginStatus:"abaixo_piso"})],opts);
 const ideal=detectOccurrences([baseIntelItem({marginStatus:"abaixo_ideal"})],opts);
 assert.ok(piso.some(o=>o.classification==="abaixo_piso"));
 assert.ok(!piso.some(o=>o.classification==="abaixo_ideal"));
 assert.ok(ideal.some(o=>o.classification==="abaixo_ideal"));
 assert.ok(!ideal.some(o=>o.classification==="abaixo_piso"));
});
test("detectOccurrences: recorrência por SKU/canal só aparece com 3+ PEDIDOS DISTINTOS de risco no período, nunca com 1 ou 2",()=>{
 const two=[
  baseIntelItem({sale_id:"s1",item_id:"i1",marginStatus:"abaixo_piso"}),
  baseIntelItem({sale_id:"s2",item_id:"i1",marginStatus:"abaixo_piso"}),
 ];
 assert.ok(!detectOccurrences(two,opts).some(o=>o.classification==="recorrencia_sku_canal"));
 const three=[...two,baseIntelItem({sale_id:"s3",item_id:"i1",marginStatus:"abaixo_piso"})];
 assert.ok(detectOccurrences(three,opts).some(o=>o.classification==="recorrencia_sku_canal"));
});
test("detectOccurrences: recorrência conta PEDIDOS distintos, nunca linhas de item — múltiplas linhas do mesmo pedido (ex.: kit expandido) não inflam o contador",()=>{
 // 3 linhas de item, mas todas do MESMO pedido (sale_id "s1") — é 1 pedido, não 3.
 const sameSaleThreeLines=[
  baseIntelItem({sale_id:"s1",item_id:"i1",marginStatus:"abaixo_piso"}),
  baseIntelItem({sale_id:"s1",item_id:"i2",marginStatus:"abaixo_piso"}),
  baseIntelItem({sale_id:"s1",item_id:"i3",marginStatus:"abaixo_piso"}),
 ];
 assert.ok(!detectOccurrences(sameSaleThreeLines,opts).some(o=>o.classification==="recorrencia_sku_canal"));
 const [occ]=detectOccurrences(sameSaleThreeLines,opts).filter(o=>o.classification==="recorrencia_sku_canal");
 assert.equal(occ,undefined);
});
test("detectOccurrences: recorrência — diagnóstico e evidência reportam o número de PEDIDOS distintos",()=>{
 const items=[
  baseIntelItem({sale_id:"s1",item_id:"i1",marginStatus:"abaixo_piso"}),
  baseIntelItem({sale_id:"s2",item_id:"i1",marginStatus:"abaixo_piso"}),
  baseIntelItem({sale_id:"s3",item_id:"i1",marginStatus:"abaixo_piso"}),
  baseIntelItem({sale_id:"s3",item_id:"i2",marginStatus:"abaixo_piso"}), // 2ª linha do pedido s3 — não deve virar um 4º pedido
 ];
 const [occ]=detectOccurrences(items,opts).filter(o=>o.classification==="recorrencia_sku_canal");
 assert.ok(occ);
 assert.ok(occ.diagnosis.includes("3 pedidos distintos"));
 assert.equal(occ.evidence.find(e=>e.label==="Pedidos distintos afetados no período")?.value,"3");
});
test("detectOccurrences: recorrência — dedupKey NÃO inclui o período, pra janelas sobrepostas/diferentes se fundirem na mesma ocorrência",()=>{
 const items=[
  baseIntelItem({sale_id:"s1",item_id:"i1",marginStatus:"abaixo_piso"}),
  baseIntelItem({sale_id:"s2",item_id:"i1",marginStatus:"abaixo_piso"}),
  baseIntelItem({sale_id:"s3",item_id:"i1",marginStatus:"abaixo_piso"}),
 ];
 const [janela1]=detectOccurrences(items,{periodStart:"2026-11-01",periodEnd:"2026-12-09",dataSource:"bling_cmv_sync"}).filter(o=>o.classification==="recorrencia_sku_canal");
 const [janela2]=detectOccurrences(items,{periodStart:"2026-11-15",periodEnd:"2026-12-20",dataSource:"bling_cmv_sync"}).filter(o=>o.classification==="recorrencia_sku_canal");
 assert.ok(janela1&&janela2);
 assert.equal(janela1.dedupKey,janela2.dedupKey);
});
test("detectOccurrences: dedupKey por pedido é estável (mesmo sale_id+item_id+classificação gera a mesma chave)",()=>{
 const item=baseIntelItem({marginStatus:"negativa",costConfidence:"confirmado"});
 const [first]=detectOccurrences([item],opts).filter(o=>o.classification==="negativa_confirmada");
 const [second]=detectOccurrences([item],opts).filter(o=>o.classification==="negativa_confirmada");
 assert.equal(first.dedupKey,second.dedupKey);
});

// --- FIN-01 Gestão de Rentabilidade Rev01: "aumento de custo" (lib/cmv-intelligence.ts) ---
test("detectOccurrences: custo atual >10% acima do custo médio das vendas do período gera 'aumento_custo'",()=>{
 const item=baseIntelItem({product_id:"P1",cost:50,costConfidence:"confirmado"});
 const out=detectOccurrences([item],opts,new Map([["P1",60]])); // 60 vs 50 = +20%
 assert.ok(out.some(o=>o.classification==="aumento_custo"));
});
test("detectOccurrences: aumento de custo dentro do limiar de 10% NÃO gera ocorrência",()=>{
 const item=baseIntelItem({product_id:"P1",cost:50,costConfidence:"confirmado"});
 const out=detectOccurrences([item],opts,new Map([["P1",54]])); // +8%
 assert.ok(!out.some(o=>o.classification==="aumento_custo"));
});
test("detectOccurrences: QUEDA de custo nunca gera 'aumento_custo' (nunca invertida a comparação)",()=>{
 const item=baseIntelItem({product_id:"P1",cost:50,costConfidence:"confirmado"});
 const out=detectOccurrences([item],opts,new Map([["P1",30]]));
 assert.ok(!out.some(o=>o.classification==="aumento_custo"));
});
test("detectOccurrences: sem custo atual conhecido pro produto, nunca gera 'aumento_custo' (nunca assume base de comparação)",()=>{
 const item=baseIntelItem({product_id:"P1",cost:50,costConfidence:"confirmado"});
 const out=detectOccurrences([item],opts,new Map());
 assert.ok(!out.some(o=>o.classification==="aumento_custo"));
});
test("detectOccurrences: custo ESTIMADO/AUSENTE no período nunca entra na base de comparação de 'aumento_custo' (já tem ocorrência própria, instável pra comparar)",()=>{
 const item=baseIntelItem({product_id:"P1",cost:50,costConfidence:"estimado"});
 const out=detectOccurrences([item],opts,new Map([["P1",1000]]));
 assert.ok(!out.some(o=>o.classification==="aumento_custo"));
});

test("isDuplicateOpenClawNote: mesma nota, mesmo agente, repetida logo em seguida é duplicada",()=>{
 const history=[{at:"2026-12-09T10:00:00.000Z",event:"nota_openclaw",by:"openclaw:pantera",note:"custo ausente confirmado"}];
 assert.equal(isDuplicateOpenClawNote(history,"pantera","custo ausente confirmado"),true);
});
test("isDuplicateOpenClawNote: mesma nota mas agente diferente NÃO é duplicada",()=>{
 const history=[{at:"2026-12-09T10:00:00.000Z",event:"nota_openclaw",by:"openclaw:pantera",note:"custo ausente confirmado"}];
 assert.equal(isDuplicateOpenClawNote(history,"senhor_barriga","custo ausente confirmado"),false);
});
test("isDuplicateOpenClawNote: nota diferente do mesmo agente NÃO é duplicada",()=>{
 const history=[{at:"2026-12-09T10:00:00.000Z",event:"nota_openclaw",by:"openclaw:pantera",note:"custo ausente confirmado"}];
 assert.equal(isDuplicateOpenClawNote(history,"pantera","nova verificação feita hoje"),false);
});
test("isDuplicateOpenClawNote: histórico vazio NUNCA é duplicado (primeira nota sempre entra)",()=>{
 assert.equal(isDuplicateOpenClawNote([],"pantera","primeira nota"),false);
 assert.equal(isDuplicateOpenClawNote(undefined,"pantera","primeira nota"),false);
});
test("isDuplicateOpenClawNote: só compara com a ÚLTIMA entrada — nota igual a uma entrada antiga (não a mais recente) NÃO é bloqueada",()=>{
 const history=[
  {at:"2026-12-01T10:00:00.000Z",event:"nota_openclaw",by:"openclaw:pantera",note:"recorrência antiga"},
  {at:"2026-12-05T10:00:00.000Z",event:"nota_openclaw",by:"openclaw:pantera",note:"nota intermediária"},
 ];
 assert.equal(isDuplicateOpenClawNote(history,"pantera","recorrência antiga"),false);
});

test("suggestedListPrice: preço de tabela sobe o líquido pelo fator do desconto (nunca soma sobre o custo)",()=>{
 // líquido 150, desconto médio 10% -> tabela = 150/0.9 = 166,67 (arredondado pra cima)
 assert.equal(suggestedListPrice(150,0.10),166.67);
});
test("suggestedListPrice: desconto zero devolve o próprio líquido (sem distorção)",()=>{
 assert.equal(suggestedListPrice(100,0),100);
});
test("suggestedListPrice: desconto maior gera preço de tabela proporcionalmente maior, não aditivo sobre custo",()=>{
 // Confirma a correção do bug: 20% de desconto sobre um líquido de 200 exige tabela de 250,
 // nunca 200 + (custo*0.2) — o preço de tabela nunca depende do custo, só do líquido-alvo.
 assert.equal(suggestedListPrice(200,0.20),250);
});
test("suggestedListPrice: rejeita taxa de desconto inválida (negativa ou >=100%)",()=>{
 assert.throws(()=>suggestedListPrice(100,-0.1));
 assert.throws(()=>suggestedListPrice(100,1));
});
test("suggestedListPrice: rejeita preço líquido inválido",()=>{
 assert.throws(()=>suggestedListPrice(0,0.1));
 assert.throws(()=>suggestedListPrice(-10,0.1));
});

test("createRequestSequencer: descarta resposta de token obsoleto",()=>{
 const seq=createRequestSequencer();
 const t1=seq.next();
 const t2=seq.next();
 assert.equal(seq.isCurrent(t1),false);
 assert.equal(seq.isCurrent(t2),true);
});
