"use client";
import {ClipboardEvent,FormEvent,useEffect,useRef,useState} from "react";
import {createRequestSequencer} from "../lib/request-sequencer";
import {needsAttention,isConfirmedLoss,isProvisionalLoss} from "../lib/cmv-client";
import {Icon,type IconName} from "../lib/icons";

type Status={configured:boolean;connected:boolean;clientId:string;companyId:string;lastError:string;callbackUrl:string;webhookUrl:string};
type Product={product_id:string;sku:string;product_name:string;quantity:number;revenue:number;cmv:number;profit:number;margin:number;markup:number;costEstimated:boolean};
type ProductByChannel={product_id:string;sku:string;product_name:string;channel:string;quantity:number;revenue:number;cmv:number;grossProfit:number;grossMarginPct:number;contributionMargin:number;contributionMarginPct:number;markup:number;costEstimated:boolean;costAbsent:boolean};
type CostConfidence="confirmado"|"estimado"|"ausente";
type MarginStatus="negativa"|"abaixo_piso"|"abaixo_ideal"|"bom"|"desconhecida";
type MarginConfidence="confiavel"|"provisoria";
type Item={sale_id:string;item_id:string;channel_order_ref:string;sale_date:string;channel:string;product_name:string;sku:string;quantity:number;revenue:number;cost:number;commission:number;freight:number;discount:number;tax:number;netPayout:number;result:number;margin:number;marginStatus:MarginStatus;costConfidence:CostConfidence;marginConfidence:MarginConfidence;feesPending:boolean};
type OrdersTotals={revenue:number;commission:number;freight_cost:number;other_fees:number;tax:number;netPayout:number;result:number;orderCount:number;ticketMedio:number;margin:number};
type Filters={channels:string[];brands:string[];categories:string[];sellers:string[]};
type SourceState="nunca_consultada"|"indisponivel"|"falha"|"sucesso";
type CoverageState="completa"|"parcial"|"desconhecida";
type SourceStatus={state:SourceState;coverage:CoverageState|null;lastSuccessAt:string|null;lastAttemptAt:string|null;stale:boolean;syncedWindow:string|null;withinSyncedWindow:boolean|null;note:string};
type SyncStatus={bling:SourceStatus;shopee:SourceStatus;mercado_livre:SourceStatus};
type CostCoverage={confirmedShare:number;totalRevenue:number;applicable:boolean};
type Report={products:Product[];productsByChannel:ProductByChannel[];items:Item[];itemCount:number;skuCount:number;costCoverage:CostCoverage;totals:{revenue:number;cmv:number;profit:number;margin:number};ordersTotals:OrdersTotals;filters:Filters;syncStatus:SyncStatus;requestedWindow:{from:string;to:string}};
type OccurrenceEvidence={label:string;value:string};
type OccurrenceHistory={at:string;event:string;by:string;note:string};
type Occurrence={id:number;dedup_key:string;classification:string;severity:"alta"|"media"|"baixa";sku:string;product_name:string;channel:string;channel_order_ref:string;data_source:string;evidence:OccurrenceEvidence[];diagnosis:string;diagnosis_confidence:string;suggested_action:string;status:string;responsible:string;history:OccurrenceHistory[];occurrences_count:number;first_seen_at:string;last_seen_at:string;period_start:string|null;period_end:string|null;created_by:string;updated_at:string};
type SimAssumptions={costSource:string;dimsSource:string;packagingCostIsZeroAssumed:boolean;extraCostIsZeroAssumed:boolean;rateConfigUpdatedAt:string|null;rateConfigUpdatedBy:string|null;rateConfigIsDefault:boolean};
type SimResult={ok?:boolean;salePrice?:number;profit?:number;margin?:number;fee?:number;note?:string;error?:string;limitation?:boolean;productFound?:boolean;listPriceSuggested?:number|null;assumptions?:SimAssumptions};
type PricingMethod="contribution_margin"|"markup_cost";
type MarginConfig={channel:string;tax_rate:number;margin_min:number;margin_ideal:number;pricing_method:PricingMethod;markup_ideal:number|null;active:boolean};
const pricingMethodLabel:Record<PricingMethod,string>={contribution_margin:"Margem de contribuição",markup_cost:"Markup sobre custo"};
type Dre={receitaBruta:number;impostosVendas:number;receitaLiquida:number;cmv:number;lucroBruto:number;comissaoFrete:number;despesasOperacionais:number;resultadoOperacional:number;receitasFinanceiras:number;despesasFinanceiras:number;resultadoFinanceiro:number;resultadoAntesNaoOp:number;receitasNaoOperacionais:number;despesasNaoOperacionais:number;resultadoNaoOperacional:number;resultadoAntesImpostoLucro:number;impostosSobreLucro:number;lucroLiquido:number;margemLiquida:number;categorias:{linha:string;categoria:string;total:number}[];semCategoria:{count:number;total:number};foraDre:number;totalLancamentosDespesas:number};
type View="visao_geral"|"pedidos"|"produtos"|"alertas"|"dre"|"regras";
type QuickFilter="todos"|"negativa_confirmada"|"negativa_provisoria"|"abaixo_piso"|"abaixo_ideal"|"custo_ausente"|"custo_estimado"|"taxa_pendente";
const money=(v:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(v);
const pct=(v:number)=>`${(v||0).toFixed(1).replace(".",",")}%`;
const dt=(v:string|null)=>v?new Date(v).toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):"—";

// Ícone ilustrativo por canal — cor+sigla em vez da logo real de cada marketplace
// (mais simples de manter e sem depender de asset de terceiros).
function channelBadge(channel:string){
 const c=(channel||"").toLowerCase();
 if(c.includes("shopee"))return {bg:"#ee4d2d",fg:"#fff",icon:"🛍",label:"Shopee"};
 if(c.includes("mercado"))return {bg:"#fff159",fg:"#2d3277",icon:"Ⓜ",label:"Mercado Livre"};
 if(c.includes("loja")||c.includes("pdv"))return {bg:"#0d213b",fg:"#fff",icon:"🏬",label:channel||"Loja física"};
 return {bg:"#8290a3",fg:"#fff",icon:"•",label:channel||"—"};
}
function ChannelTag({channel}:{channel:string}){
 const b=channelBadge(channel);
 return <span className="channel-tag"><span className="channel-tag-icon" style={{background:b.bg,color:b.fg}}>{b.icon}</span>{b.label}</span>;
}

const sourceLabel:Record<string,string>={bling:"Bling",shopee:"Shopee",mercado_livre:"Mercado Livre"};
const stateLabel:Record<SourceState,string>={nunca_consultada:"Nunca consultada",indisponivel:"Indisponível",falha:"Falha na última tentativa",sucesso:"Sincronizada"};
const stateTone:Record<SourceState,"neutral"|"critical"|"warning"|"good">={nunca_consultada:"neutral",indisponivel:"critical",falha:"critical",sucesso:"good"};
const coverageLabel:Record<CoverageState,string>={completa:"Cobertura completa",parcial:"Cobertura parcial",desconhecida:"Cobertura desconhecida (log sem marcador)"};
const coverageTone:Record<CoverageState,"warning"|"good">={completa:"good",parcial:"warning",desconhecida:"warning"};
const marginStatusLabel:Record<MarginStatus,string>={negativa:"Margem negativa",abaixo_piso:"Abaixo do piso",abaixo_ideal:"Abaixo da meta ideal",bom:"Saudável",desconhecida:"Desconhecida"};
const occClassificationLabel:Record<string,string>={negativa_confirmada:"Prejuízo confirmado",negativa_provisoria:"Margem negativa provisória",abaixo_piso:"Abaixo do piso",abaixo_ideal:"Abaixo da meta ideal",custo_ausente:"Custo ausente",custo_estimado:"Custo estimado",taxa_pendente:"Taxa pendente",inconsistencia_financeira:"Inconsistência financeira",recorrencia_sku_canal:"Recorrência por SKU/canal",aumento_custo:"Aumento de custo"};
const occStatusLabel:Record<string,string>={aberta:"Aberta",em_investigacao:"Em investigação",aprovada:"Aprovada",rejeitada:"Rejeitada",resolvida:"Resolvida"};
const occSeverityLabel:Record<string,string>={alta:"Alta",media:"Média",baixa:"Baixa"};

// Ícones migrados pra lib/icons.tsx (sistema compartilhado da intranet) — mesmos traçados,
// agora via <Icon name=.../> em vez de um SVG local só deste módulo.
const kpiIconName:Record<string,IconName>={
 faturamento:"fin_revenue",repasse:"fin_payout",contribuicao:"fin_contribution",margem:"fin_margin",
 contagem:"fin_count",conciliacao:"fin_reconcile",negativa:"fin_loss",piso:"fin_floor",ideal:"fin_target",
 custo:"fin_cost",taxa:"fin_tax",repasse_div:"fin_divergence",
};
function KpiIcon({name}:{name:keyof typeof kpiIconName}){
 return <Icon name={kpiIconName[name]} size={18} strokeWidth={1.7} className="rentab-kpi-icon"/>;
}

/** Diagnóstico textual por item — só descreve o que já está calculado; não decide nada,
 *  não grava nada. A fila de investigação/aprovação com trilha auditável é Entrega 2. */
function diagnose(o:Item):string{
 const reasons:string[]=[];
 if(o.marginStatus==="desconhecida")reasons.push("margem não pode ser calculada com confiança (custo ausente)");
 else if(o.marginStatus==="negativa")reasons.push("margem negativa (prejuízo neste item)");
 else if(o.marginStatus==="abaixo_piso")reasons.push("margem positiva, mas abaixo do piso configurado");
 else if(o.marginStatus==="abaixo_ideal")reasons.push("margem acima do piso, mas abaixo da meta ideal");
 if(o.costConfidence==="ausente")reasons.push("custo do produto não encontrado (provavelmente nunca comprado no Bling)");
 else if(o.costConfidence==="estimado")reasons.push("custo estimado — não é o valor registrado na própria venda");
 if(o.feesPending)reasons.push("taxa do marketplace ainda não sincronizada");
 return reasons.join(" · ")||"—";
}

export default function CmvReportView({isMaster,openOccurrenceId,onInvestigateCost}:{isMaster:boolean;openOccurrenceId?:number|null;onInvestigateCost?:(focus:{blingProductId:string;sku:string;productName:string;occurrenceDedupKey:string;occurrenceId:number})=>void}){
 // toISOString() sempre converte pra UTC — de madrugada (horário de Brasília/Fortaleza)
 // isso já emplaca o dia seguinte lá, enquanto aqui (UTC-3) ainda é o dia anterior.
 // en-CA formata como AAAA-MM-DD, igual o <input type="date"> espera.
 const today=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Fortaleza"}).format(new Date());
 const [status,setStatus]=useState<Status|null>(null),[settings,setSettings]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(""),[notice,setNotice]=useState(""),[report,setReport]=useState<Report|null>(null);
 const [from,setFrom]=useState(today),[to,setTo]=useState(today),[channel,setChannel]=useState(""),[brand,setBrand]=useState(""),[category,setCategory]=useState(""),[seller,setSeller]=useState(""),[product,setProduct]=useState(""),[orderRef,setOrderRef]=useState("");
 const [view,setView]=useState<View>("visao_geral");
 const [quickFilter,setQuickFilter]=useState<QuickFilter>("todos");
 const [byChannel,setByChannel]=useState(false);
 const [margins,setMargins]=useState<MarginConfig[]>([]),[marginBusy,setMarginBusy]=useState(false),[marginError,setMarginError]=useState("");
 const [dre,setDre]=useState<Dre|null>(null);
 const [itemSort,setItemSort]=useState<{key:keyof Item;dir:1|-1}>({key:"sale_date",dir:-1});
 const [productSort,setProductSort]=useState<{key:string;dir:1|-1}>({key:"revenue",dir:-1});
 const [selectedItemKey,setSelectedItemKey]=useState<string|null>(null);
 const [selectedProductKey,setSelectedProductKey]=useState<string|null>(null);
 const [occurrences,setOccurrences]=useState<Occurrence[]>([]),[occBusy,setOccBusy]=useState(false),[occPatchBusy,setOccPatchBusy]=useState(false),[occError,setOccError]=useState(""),[occNotice,setOccNotice]=useState("");
 const [occStatusFilter,setOccStatusFilter]=useState<string>("todos");
 const [selectedOccId,setSelectedOccId]=useState<number|null>(null);
 const [occResponsibleDraft,setOccResponsibleDraft]=useState(""),[occStatusDraft,setOccStatusDraft]=useState(""),[occNoteDraft,setOccNoteDraft]=useState("");
 const [simResult,setSimResult]=useState<SimResult|null>(null),[simBusy,setSimBusy]=useState(false);
 const [syncMenuOpen,setSyncMenuOpen]=useState(false);
 const [stockAlertsBySku,setStockAlertsBySku]=useState<Record<string,{title:string;action:string;capital_tied_up:number;priority:string}>>({});

 // Descarta resposta de uma chamada antiga quando um filtro novo já disparou outra —
 // sem isso, uma rede lenta podia sobrescrever o relatório atual com um período/filtro
 // que o usuário já tinha abandonado (mesmo risco de corrida já corrigido na Central de
 // Devoluções).
 const reportSeq=useRef(createRequestSequencer()).current;
 const dreSeq=useRef(createRequestSequencer()).current;

 async function loadStatus(){const s=await fetch("/api/marketplaces/bling/settings");if(s.ok)setStatus(await s.json())}
 async function loadReport(overrides:Partial<{channel:string;brand:string;category:string;seller:string;product:string;orderRef:string}>={}){
  const token=reportSeq.next();
  const merged={channel,brand,category,seller,product,orderRef,...overrides};
  const params=new URLSearchParams({from,to});
  if(merged.channel)params.set("channel",merged.channel);
  if(merged.brand)params.set("brand",merged.brand);
  if(merged.category)params.set("category",merged.category);
  if(merged.seller)params.set("seller",merged.seller);
  if(merged.product)params.set("product",merged.product);
  if(merged.orderRef)params.set("orderRef",merged.orderRef);
  const r=await fetch(`/api/marketplaces/bling/cmv?${params}`);
  if(!r.ok)return;
  const data=await r.json();
  if(reportSeq.isCurrent(token))setReport(data);
 }
 async function loadMargins(){const r=await fetch("/api/marketplaces/bling/cmv-margin-config");if(r.ok)setMargins((await r.json()).configs||[])}
 async function loadDre(){
  const token=dreSeq.next();
  const r=await fetch(`/api/marketplaces/bling/dre?from=${from}&to=${to}`);
  if(!r.ok)return;
  const data=await r.json();
  if(dreSeq.isCurrent(token))setDre(data);
 }
 useEffect(()=>{loadStatus();loadReport();loadMargins()},[]); // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{loadReport()},[channel,brand,category,seller]); // eslint-disable-line react-hooks/exhaustive-deps
 // DRE de um dia só não serve de muito — na primeira vez que a aba abre (período ainda no
 // padrão "hoje" das outras abas, sem o usuário ter mexido), troca pro mês vigente até hoje.
 // Se o usuário já tiver ajustado o período, não mexe mais.
 useEffect(()=>{
  if(view!=="dre")return;
  if(from===today&&to===today){setFrom(`${today.slice(0,7)}-01`);return}
  loadDre();
 },[view]); // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(view==="dre")loadDre()},[from]); // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(view==="alertas")loadOccurrences()},[view,occStatusFilter]); // eslint-disable-line react-hooks/exhaustive-deps
 /** Item 6 da Sprint 02 (FG-GESTAO-SUPRIMENTOS): traz as recomendações do Estoque Inteligente
  *  (Gestão de Suprimentos) pra dentro do diagnóstico por produto da Rentabilidade — só leitura,
  *  nunca altera preço/anúncio/estoque a partir daqui. Carrega uma vez ao entrar na aba Produtos. */
 useEffect(()=>{if(view==="produtos"&&!Object.keys(stockAlertsBySku).length)fetch("/api/intelligence/action-plan?domain=estoque").then(r=>r.ok?r.json():null).then(d=>{
  // A rota não filtra por status na query (só por domain) — filtra aqui, e com mais de um
  // alerta aberto pro mesmo SKU fica com o de maior capital imobilizado (o mais relevante).
  const map:Record<string,{title:string;action:string;capital_tied_up:number;priority:string}>={};
  for(const it of (d?.items||[]))if(it.sku&&it.status!=="concluido"&&(!map[it.sku]||(it.capital_tied_up||0)>map[it.sku].capital_tied_up))map[it.sku]={title:it.title,action:it.action,capital_tied_up:it.capital_tied_up||0,priority:it.priority};
  setStockAlertsBySku(map);
 })},[view]); // eslint-disable-line react-hooks/exhaustive-deps

 // "Colar rápido": cola um número de pedido ou SKU no campo e a busca já dispara,
 // sem precisar sair do campo (Tab/blur) pra aplicar o filtro.
 function pasteOrderRef(e:ClipboardEvent<HTMLInputElement>){const v=e.clipboardData.getData("text").trim();e.preventDefault();setOrderRef(v);loadReport({orderRef:v})}
 function pasteProduct(e:ClipboardEvent<HTMLInputElement>){const v=e.clipboardData.getData("text").trim();e.preventDefault();setProduct(v);loadReport({product:v})}

 async function save(e:FormEvent<HTMLFormElement>){e.preventDefault();setBusy(true);setError("");const f=new FormData(e.currentTarget),r=await fetch("/api/marketplaces/bling/settings",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({clientId:f.get("clientId"),clientSecret:f.get("clientSecret")})}),d=await r.json();setBusy(false);if(!r.ok){setError(d.error||"Não foi possível salvar.");return}setSettings(false);await loadStatus()}
 function connect(){location.href="/api/marketplaces/bling/authorize"}
 /** Cada chamada só processa até um teto de sub-requisições (limite do Cloudflare
  *  Workers) — pra sincronizar um período histórico longo sem exigir dezenas de
  *  cliques manuais, repete a chamada sozinho enquanto vier truncated:true. */
 async function sync(){
  setBusy(true);setError("");setNotice("Consultando vendas, itens e custos no Bling…");
  try{
   let totalNewSales=0,totalItems=0,truncated=true,rounds=0;
   const failed:{saleId:string;error:string}[]=[];
   while(truncated&&rounds<25){
    rounds++;
    const r=await fetch("/api/marketplaces/bling/cmv",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({from,to})});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||"Não foi possível sincronizar.");
    totalNewSales+=d.newSales;totalItems+=d.items;if(d.failed?.length)failed.push(...d.failed);
    truncated=Boolean(d.truncated);
    setNotice(`Sincronizando… ${totalNewSales} venda(s) importadas até agora${truncated?" · continuando…":""}`);
   }
   await loadReport();
   setNotice(`${totalNewSales} venda(s) e ${totalItems} item(ns) sincronizados.${failed.length?` ${failed.length} pedido(s) não puderam ser importados (veja o log de auditoria).`:""}`);
  }catch(e){setNotice("");setError(e instanceof Error?e.message:"Não foi possível sincronizar as vendas.")}
  finally{setBusy(false)}
 }
 /** O Bling não forma comissão/frete pra pedidos Shopee (confirmado com dado real —
  *  vem zerado); essa sincronização complementa direto na API da Shopee, casando pelo
  *  número do pedido. Roda depois do sync principal, que é quem grava o channel_order_ref. */
 async function syncShopeeFees(){
  setBusy(true);setError("");setNotice("Buscando comissão e frete dos pedidos Shopee…");
  try{
   let updated=0,truncated=true,rounds=0;
   const failed:{orderSn:string;error:string}[]=[];
   while(truncated&&rounds<25){
    rounds++;
    const r=await fetch("/api/marketplaces/shopee/cmv-fees",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({from,to})});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||"Não foi possível sincronizar as taxas da Shopee.");
    updated+=d.updated;if(d.failed?.length)failed.push(...d.failed);
    truncated=Boolean(d.truncated);
    if(!d.pending){truncated=false;break}
    setNotice(`Atualizando pedidos Shopee… ${updated} concluído(s) até agora${truncated?" · continuando…":""}`);
   }
   await loadReport();
   setNotice(`${updated} pedido(s) Shopee atualizados com taxa e frete.${failed.length?` ${failed.length} não puderam ser atualizados.`:""}`);
  }catch(e){setNotice("");setError(e instanceof Error?e.message:"Não foi possível sincronizar as taxas da Shopee.")}
  finally{setBusy(false)}
 }
 /** O Bling não reflete cancelamento feito do lado do Mercado Livre (mesmo problema já
  *  confirmado com a Shopee) — verifica o status real direto na API do ML. Roda sozinho
  *  a cada 15 min via cron, mas também dá pra forçar aqui. */
 async function checkMlStatus(){
  setBusy(true);setError("");setNotice("Verificando status dos pedidos no Mercado Livre…");
  try{
   let checked=0,cancelled=0,truncated=true,rounds=0;
   const failed:{orderId:string;error:string}[]=[];
   while(truncated&&rounds<25){
    rounds++;
    const r=await fetch("/api/marketplaces/mercado-livre/status-check",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({from,to})});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||"Não foi possível verificar os pedidos do Mercado Livre.");
    checked+=d.checked;cancelled+=d.cancelled;if(d.failed?.length)failed.push(...d.failed);
    truncated=Boolean(d.truncated);
    if(!d.pending){truncated=false;break}
    setNotice(`Verificando pedidos do Mercado Livre… ${checked} concluído(s) até agora${truncated?" · continuando…":""}`);
   }
   await loadReport();
   setNotice(`${checked} pedido(s) verificados.${cancelled?` ${cancelled} estavam cancelados no Mercado Livre e foram excluídos do relatório.`:""}${failed.length?` ${failed.length} não puderam ser verificados.`:""}`);
  }catch(e){setNotice("");setError(e instanceof Error?e.message:"Não foi possível verificar os pedidos do Mercado Livre.")}
  finally{setBusy(false)}
 }
 /** Vendas sincronizadas antes de existirem as colunas de comissão/frete ficaram com esses
  *  campos zerados pra sempre (o sync normal só processa venda nova, nunca revisita quem já
  *  está no banco) — esta rotina varre e completa quem ainda está com channel_order_ref vazio. */
 async function backfillFees(){
  setBusy(true);setError("");setNotice("Completando comissão e frete de pedidos antigos…");
  try{
   let updated=0,truncated=true,rounds=0;
   const failed:{saleId:string;error:string}[]=[];
   while(truncated&&rounds<25){
    rounds++;
    const r=await fetch("/api/marketplaces/bling/cmv-fees-backfill",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({from,to})});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||"Não foi possível completar as taxas antigas.");
    updated+=d.updated;if(d.failed?.length)failed.push(...d.failed);
    truncated=Boolean(d.truncated);
    if(!d.pending){truncated=false;break}
    setNotice(`Completando pedidos antigos… ${updated} concluído(s) até agora${truncated?" · continuando…":""}`);
   }
   await loadReport();
   setNotice(`${updated} pedido(s) antigos completados com comissão/frete.${failed.length?` ${failed.length} não puderam ser completados.`:""}`);
  }catch(e){setNotice("");setError(e instanceof Error?e.message:"Não foi possível completar as taxas antigas.")}
  finally{setBusy(false)}
 }
 /** Kits (formato "E" no Bling) não guardam custo no próprio registro — é a soma dos
  *  componentes da estrutura (confirmado com dado real: KIT440736 tem precoCusto 0 e 5
  *  componentes). Vendas já sincronizadas antes desse ajuste ficaram com custo 0 pra
  *  sempre; esta rotina recalcula por produto e atualiza todas as vendas daquele item. */
 async function backfillCost(){
  setBusy(true);setError("");setNotice("Recalculando custo de kits e produtos zerados…");
  try{
   let updated=0,fromPurchaseHistory=0,truncated=true,rounds=0;
   const failed:{productId:string;error:string}[]=[];
   while(truncated&&rounds<25){
    rounds++;
    const r=await fetch("/api/marketplaces/bling/cmv-cost-backfill",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({from,to})});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||"Não foi possível recalcular os custos.");
    updated+=d.updated;fromPurchaseHistory+=d.fromPurchaseHistory||0;if(d.failed?.length)failed.push(...d.failed);
    truncated=Boolean(d.truncated);
    if(!d.pending){truncated=false;break}
    setNotice(`Recalculando custos… ${updated} produto(s) concluído(s) até agora${truncated?" · continuando…":""}`);
   }
   await loadReport();
   setNotice(`${updated} produto(s) com custo recalculado${fromPurchaseHistory?` (${fromPurchaseHistory} pelo histórico de compras)`:""}.${failed.length?` ${failed.length} não puderam ser recalculados — provavelmente nunca foram comprados no Bling.`:""}`);
  }catch(e){setNotice("");setError(e instanceof Error?e.message:"Não foi possível recalcular os custos.")}
  finally{setBusy(false)}
 }
 /** Sincroniza as despesas (contas a pagar) do Bling pra montar o DRE — categoria/grupo DRE
  *  só vêm no detalhe de cada lançamento, não na listagem, por isso fica num botão/tabela
  *  própria (bling_expenses) em vez de buscar ao vivo toda vez que a aba DRE abre. */
 async function syncDreExpenses(){
  setBusy(true);setError("");setNotice("Sincronizando despesas (contas a pagar) do Bling…");
  try{
   let updated=0,truncated=true,rounds=0;
   const failed:{id:string;error:string}[]=[];
   while(truncated&&rounds<25){
    rounds++;
    const r=await fetch("/api/marketplaces/bling/dre-sync",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({from,to})});
    const d=await r.json();
    if(!r.ok)throw new Error(d.error||"Não foi possível sincronizar as despesas.");
    updated+=d.updated;if(d.failed?.length)failed.push(...d.failed);
    truncated=Boolean(d.truncated);
    if(!d.pending){truncated=false;break}
    setNotice(`Sincronizando despesas… ${updated} concluída(s) até agora${truncated?" · continuando…":""}`);
   }
   if(view==="dre")await loadDre();
   setNotice(`${updated} despesa(s) sincronizada(s).${failed.length?` ${failed.length} não puderam ser sincronizadas.`:""}`);
  }catch(e){setNotice("");setError(e instanceof Error?e.message:"Não foi possível sincronizar as despesas.")}
  finally{setBusy(false)}
 }
 async function applyPeriod(){await loadReport();if(view==="dre")await loadDre()}
 async function exportExcel(){
  const XLSX=await import("xlsx");
  const source=byChannel?productsByChannel:products;
  const rows=source.map(p=>({"Produto":p.product_name,"SKU":p.sku,...(byChannel?{"Canal":(p as ProductByChannel).channel}:{}),"Quantidade":p.quantity,"Faturamento":p.revenue,"CMV":p.cmv,"Lucro bruto":p.profit,"Margem %":Number(p.margin.toFixed(1)),"Markup":p.markup?Number(p.markup.toFixed(2)):"",'Custo estimado':p.costEstimated?"Sim":"Não"}));
  const sheet=XLSX.utils.json_to_sheet(rows),book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,sheet,"CMV");
  XLSX.writeFile(book,`cmv-${from}_a_${to}.xlsx`);
 }
 async function saveMargin(e:FormEvent<HTMLFormElement>){
  e.preventDefault();
  // Captura o form ANTES do primeiro await — o SyntheticEvent do React pode zerar
  // e.currentTarget assim que o handler devolve o controle, então usá-lo depois de um
  // await (pra dar .reset()) lança "Cannot read properties of null" e aborta a função
  // no meio, antes de chegar no loadMargins() — foi por isso que a lista parecia não
  // atualizar após salvar (o dado ia pro banco certinho, só a tela não recarregava).
  const form=e.currentTarget;
  setMarginBusy(true);setMarginError("");
  const f=new FormData(form);
  const pricingMethod=String(f.get("pricingMethod")||"contribution_margin");
  const markupIdealRaw=f.get("markupIdeal");
  const r=await fetch("/api/marketplaces/bling/cmv-margin-config",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({channel:f.get("channel"),taxRate:Number(f.get("taxRate")),marginMin:Number(f.get("marginMin")),marginIdeal:Number(f.get("marginIdeal")),pricingMethod,markupIdeal:pricingMethod==="markup_cost"&&markupIdealRaw?Number(markupIdealRaw):null,active:true})});
  const d=await r.json();setMarginBusy(false);
  if(!r.ok){setMarginError(d.error||"Não foi possível salvar.");return}
  form.reset();await loadMargins();await loadReport();
 }
 async function deleteMargin(ch:string){
  if(!confirm(`Remover a configuração de margem do canal "${ch}"?`))return;
  await fetch(`/api/marketplaces/bling/cmv-margin-config?channel=${encodeURIComponent(ch)}`,{method:"DELETE"});
  await loadMargins();await loadReport();
 }

 /** Lista a fila operacional persistida (Supabase cmv_occurrences) — só leitura, não detecta
  *  nada novo. A detecção/gravação é ação explícita do usuário (syncOccurrences). */
 async function loadOccurrences(){
  const params=new URLSearchParams();
  if(occStatusFilter!=="todos")params.set("status",occStatusFilter);
  const r=await fetch(`/api/marketplaces/bling/cmv/occurrences?${params}`);
  if(r.ok)setOccurrences((await r.json()).items||[]);
 }
 /** Roda a detecção (lib/cmv-intelligence.ts) sobre o período/filtro atual e grava na fila —
  *  nunca decide nada, só identifica hipóteses a investigar (diagnosis_confidence sempre
  *  "hipotese"). Preserva status/responsável/histórico já definidos por humano. */
 async function syncOccurrences(){
  setOccBusy(true);setOccError("");setOccNotice("Detectando situações que exigem investigação…");
  try{
   const r=await fetch("/api/marketplaces/bling/cmv/occurrences",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({from,to,channel,brand,category,seller,product,orderRef})});
   const d=await r.json();
   if(!r.ok)throw new Error(d.error||"Não foi possível detectar ocorrências.");
   setOccNotice(`${d.created||0} nova(s), ${d.updated||0} atualizada(s) na fila operacional.`);
   await loadOccurrences();
  }catch(e){setOccNotice("");setOccError(e instanceof Error?e.message:"Não foi possível detectar ocorrências.")}
  finally{setOccBusy(false)}
 }
 async function patchOccurrence(id:number,updates:Partial<{status:string;responsible:string;note:string}>){
  setOccPatchBusy(true);setOccError("");
  try{
   const r=await fetch("/api/marketplaces/bling/cmv/occurrences",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({id,...updates})});
   const d=await r.json();
   if(!r.ok)throw new Error(d.error||"Não foi possível salvar a ocorrência.");
   await loadOccurrences();setOccNoteDraft("");
  }catch(e){setOccError(e instanceof Error?e.message:"Não foi possível salvar a ocorrência.")}
  finally{setOccPatchBusy(false)}
 }
 /** Simulação de reajuste (Entrega 2, item 4) — reaproveita o motor de precificação existente
  *  (lib/pricing-server.ts) via a rota nova, nunca grava preço real. */
 async function simulatePrice(o:Occurrence){
  setSimBusy(true);setSimResult(null);
  try{
   const r=await fetch("/api/marketplaces/bling/cmv/simulate-price",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sku:o.sku,channel:o.channel})});
   setSimResult(await r.json());
  }catch{setSimResult({error:"Não foi possível simular o preço.",limitation:true})}
  finally{setSimBusy(false)}
 }
 function selectOcc(o:Occurrence){setSelectedOccId(o.id);setOccResponsibleDraft(o.responsible||"");setOccStatusDraft(o.status);setOccNoteDraft("");setSimResult(null)}
 // Voltando da Gestão de Suprimentos ("← Voltar para a ocorrência em Alertas", depois de
 // investigar/corrigir o custo) — reabre a mesma ocorrência na aba Alertas.
 useEffect(()=>{if(openOccurrenceId!=null){setView("alertas");setSelectedOccId(openOccurrenceId)}},[openOccurrenceId]); // eslint-disable-line react-hooks/set-state-in-effect -- sincroniza aba/seleção com navegação externa (vindo de Gestão de Suprimentos), não é estado derivável no render

 function toggleItemSort(key:keyof Item){setItemSort(s=>s.key===key?{key,dir:s.dir===1?-1:1}:{key,dir:1})}
 function toggleProductSort(key:string){setProductSort(s=>s.key===key?{key,dir:s.dir===1?-1:1}:{key,dir:1})}
 function sortRows<T extends Record<string,unknown>>(rows:T[],sort:{key:string;dir:number}):T[]{
  return [...rows].sort((a,b)=>{
   const av=a[sort.key],bv=b[sort.key];
   if(typeof av==="string"&&typeof bv==="string")return av.localeCompare(bv)*sort.dir;
   return (Number(av)-Number(bv))*sort.dir;
  });
 }
 function matchesQuickFilter(o:Item,f:QuickFilter):boolean{
  switch(f){
   // 5 estados mutuamente exclusivos (lib/cmv-client.ts) — nenhum pedido conta em mais
   // de um chip ao mesmo tempo, diferente do bug anterior (negativa dentro de "crítico").
   // Negativa confirmada/provisória (Entrega 2, lib/cmv-client.ts) também são mutuamente
   // exclusivas entre si — nunca conta dobrado no mesmo pedido.
   case "negativa_confirmada":return isConfirmedLoss(o);
   case "negativa_provisoria":return isProvisionalLoss(o);
   case "abaixo_piso":return o.marginStatus==="abaixo_piso";
   case "abaixo_ideal":return o.marginStatus==="abaixo_ideal";
   // Correção (bug reportado em produção): "custo_desconhecido" misturava custo ausente
   // (sem NENHUM valor confiável, cost<=0) com custo estimado (valor preenchido, só não é o
   // registrado na própria venda) sob um único filtro — por isso itens com custo preenchido
   // apareciam ao filtrar "custo desconhecido". Agora são dois filtros estritos, no mesmo
   // critério já usado por lib/cmv-intelligence.ts (custo_ausente/custo_estimado).
   case "custo_ausente":return o.costConfidence==="ausente";
   case "custo_estimado":return o.costConfidence==="estimado";
   case "taxa_pendente":return o.feesPending;
   default:return true;
  }
 }
 function goToRisk(f:QuickFilter){setQuickFilter(f);setView("pedidos")}

 const totals=report?.totals||{revenue:0,cmv:0,profit:0,margin:0},products=report?.products||[],productsByChannel=report?.productsByChannel||[],filters=report?.filters||{channels:[],brands:[],categories:[],sellers:[]};
 const items=report?.items||[],ordersTotals=report?.ordersTotals||{revenue:0,commission:0,freight_cost:0,other_fees:0,tax:0,netPayout:0,result:0,orderCount:0,ticketMedio:0,margin:0};
 const itemCount=report?.itemCount||0,skuCount=report?.skuCount||0;
 const costCoverage=report?.costCoverage||{confirmedShare:0,totalRevenue:0,applicable:false};
 const syncStatus=report?.syncStatus;
 const pendingShopee=items.some(o=>o.feesPending);
 const riskItems=items.filter(needsAttention);
 // Indicadores agregados (Faturamento, Repasse, Margem de contribuição, Margem %) são
 // "provisórios" sempre que nem toda a receita do recorte tem custo confirmado, ou existe
 // taxa pendente — nunca escondidos, só sinalizados (revisão ChatGPT Work, item 2).
 const aggregatesProvisional=costCoverage.confirmedShare<1||pendingShopee;
 const riskCounts={
  negativaConfirmada:items.filter(isConfirmedLoss).length,
  negativaProvisoria:items.filter(isProvisionalLoss).length,
  abaixoPiso:items.filter(o=>o.marginStatus==="abaixo_piso").length,
  abaixoIdeal:items.filter(o=>o.marginStatus==="abaixo_ideal").length,
  custoAusente:items.filter(o=>o.costConfidence==="ausente").length,
  custoEstimado:items.filter(o=>o.costConfidence==="estimado").length,
  taxaPendente:items.filter(o=>o.feesPending).length,
 };
 const filteredItems=sortRows(items.filter(o=>matchesQuickFilter(o,quickFilter)),itemSort as {key:string;dir:number});
 const productRows=byChannel?productsByChannel:products;
 const sortedProducts=sortRows(productRows,productSort);
 const itemKey=(o:Item)=>`${o.sale_id}-${o.item_id}`;
 const productKey=(p:Product|ProductByChannel)=>`${p.product_id}-${p.sku}-${byChannel?(p as ProductByChannel).channel:""}`;
 const selectedItem=filteredItems.find(o=>itemKey(o)===selectedItemKey)||filteredItems[0]||null;
 const selectedProduct=sortedProducts.find(p=>productKey(p)===selectedProductKey)||sortedProducts[0]||null;

 return <div className="cmv-area rentab-area"><header className="cmv-head rentab-head-compact"><div><p className="eyebrow">CMV, PREÇOS E REPASSE POR CANAL</p><h1>Gestão de Rentabilidade</h1></div><div className="head-actions"><div className="rentab-sync-menu-wrap">
   <button className="secondary" onClick={()=>setSyncMenuOpen(v=>!v)}>⚙ Sincronização {syncMenuOpen?"▴":"▾"}</button>
   {syncMenuOpen&&<><div className="rentab-sync-menu-backdrop" onClick={()=>setSyncMenuOpen(false)}/><div className="rentab-sync-menu">
    {isMaster&&<button onClick={()=>{setSettings(true);setSyncMenuOpen(false)}}>⚙ Configurar Bling</button>}
    <button disabled={busy} onClick={()=>{backfillCost();setSyncMenuOpen(false)}} title="Recalcula o custo de kits e produtos que ficaram zerados (soma dos componentes)">↻ Custos de kits</button>
    <button disabled={busy} onClick={()=>{backfillFees();setSyncMenuOpen(false)}} title="Completa comissão/frete dos pedidos que foram sincronizados antes dessas colunas existirem">↻ Taxas antigas</button>
    <button disabled={busy} onClick={()=>{syncShopeeFees();setSyncMenuOpen(false)}} title="Completa comissão/frete dos pedidos Shopee direto na API deles (o Bling não forma esse dado pra Shopee) e detecta cancelamento">↻ Taxas Shopee</button>
    <button disabled={busy} onClick={()=>{checkMlStatus();setSyncMenuOpen(false)}} title="Confere status real no Mercado Livre — o Bling não reflete cancelamento feito do lado do ML">↻ Status Mercado Livre</button>
    <button disabled={busy} onClick={()=>{syncDreExpenses();setSyncMenuOpen(false)}} title="Sincroniza as despesas (contas a pagar) do Bling, com categoria já resolvida, pra montar o DRE">↻ Despesas (DRE)</button>
   </div></>}
  </div><button className="primary" disabled={!status?.configured||busy} onClick={status?.connected?sync:connect}>{status?.connected?(busy?"Sincronizando…":"↻ Sincronizar vendas"):"Conectar ao Bling"}</button></div></header>
 {error&&<div className="form-error cmv-error">{error}</div>}{notice&&<div className="connection-success cmv-error"><strong>{busy?"↻ ":"✓ "}{notice}</strong></div>}
 {!status?.connected&&<section className="bling-banner"><span>B</span><div><strong>Conecte o Bling para gerar o relatório</strong><p>Use o aplicativo Bling com acesso de leitura a Produtos e Pedidos de venda.</p></div></section>}
 <section className="cmv-filters panel">
  <label>Período<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
  <label>até<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
  <label>Canal<select value={channel} onChange={e=>setChannel(e.target.value)}><option value="">Todos os canais</option>{filters.channels.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
  <label>Produto ou SKU<input placeholder="Cole ou digite" value={product} onChange={e=>setProduct(e.target.value)} onPaste={pasteProduct} onBlur={()=>loadReport()}/></label>
  <label>Pedido (cole o número)<input placeholder="Cole o nº do pedido" value={orderRef} onChange={e=>setOrderRef(e.target.value)} onPaste={pasteOrderRef} onBlur={()=>loadReport()}/></label>
  <label>Marca<select value={brand} onChange={e=>setBrand(e.target.value)}><option value="">Todas as marcas</option>{filters.brands.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
  <label>Categoria<select value={category} onChange={e=>setCategory(e.target.value)}><option value="">Todas as categorias</option>{filters.categories.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
  <label>Vendedor<select value={seller} onChange={e=>setSeller(e.target.value)}><option value="">Todos os vendedores</option>{filters.sellers.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
  <button className="secondary" onClick={applyPeriod}>Aplicar período</button>
 </section>
 <div className="purchasing-tabs">
  <button className={view==="visao_geral"?"tab active":"tab"} onClick={()=>setView("visao_geral")}>Visão geral</button>
  <button className={view==="pedidos"?"tab active":"tab"} onClick={()=>setView("pedidos")}>Pedidos</button>
  <button className={view==="produtos"?"tab active":"tab"} onClick={()=>setView("produtos")}>Produtos</button>
  <button className={view==="alertas"?"tab active":"tab"} onClick={()=>setView("alertas")}>Alertas e ações{riskItems.length>0?` (${riskItems.length})`:""}</button>
  <button className={view==="dre"?"tab active":"tab"} onClick={()=>setView("dre")}>DRE gerencial</button>
  <button className={view==="regras"?"tab active":"tab"} onClick={()=>setView("regras")}>Regras e automações</button>
 </div>

 {view==="visao_geral"?<>
  <section className="rentab-hero"><div className="rentab-hero-icon" aria-hidden="true"><Icon name="fin_trend" size={22} strokeWidth={1.8}/></div><div className="rentab-hero-num">{riskItems.length}</div><div className="rentab-hero-text"><h2>registro(s) pedem atenção</h2><p>{ordersTotals.orderCount} pedido(s) · {itemCount} item(ns) · {skuCount} SKU(s) distintos no período</p></div>{riskItems.length>0&&<button className="rentab-hero-flag" onClick={()=>setView("alertas")}>Ver alertas</button>}</section>
  <section className="rentab-kpi-group"><h3>Indicadores gerenciais{aggregatesProvisional&&<span className="rentab-provisional-badge">provisórios — cobertura de custo abaixo de 100% ou taxa pendente no recorte</span>}</h3><div className="cmv-kpis">
   <article className="panel rentab-kpi-tile"><KpiIcon name="faturamento"/><span>Faturamento</span><strong>{money(ordersTotals.revenue)}</strong></article>
   <article className="panel rentab-kpi-tile"><KpiIcon name="repasse"/><span>Repasse esperado</span><strong>{money(ordersTotals.netPayout)}</strong><small>estimado (Bling + taxas de marketplace)</small></article>
   <article className="panel rentab-kpi-tile"><KpiIcon name="contribuicao"/><span>Margem de contribuição</span><strong>{money(ordersTotals.result)}</strong></article>
   <article className="panel rentab-kpi-tile"><KpiIcon name="margem"/><span>Margem % ponderada (calculada)</span><strong>{pct(ordersTotals.margin)}</strong><small>{aggregatesProvisional?"provisória — nem toda receita tem custo confirmado":"confiável — toda a receita do recorte tem custo confirmado"}</small></article>
   <article className="panel rentab-kpi-tile"><KpiIcon name="custo"/><span>Cobertura de custos confirmados</span><strong>{costCoverage.applicable?pct(costCoverage.confirmedShare*100):"Não aplicável"}</strong><small>{costCoverage.applicable?"da receita do período com custo confirmado (não estimado/ausente)":"nenhuma receita no recorte atual — sem base para calcular cobertura"}</small></article>
   <article className="panel rentab-kpi-tile"><KpiIcon name="contagem"/><span>Pedidos · itens · SKUs</span><strong>{ordersTotals.orderCount} / {itemCount} / {skuCount}</strong></article>
   <article className="panel rentab-kpi-tile"><KpiIcon name="conciliacao"/><span>Conciliação financeira</span><strong className="rentab-qualitative">Repasse estimado</strong><small>conciliação bancária ainda não implementada nesta etapa</small></article>
  </div></section>
  <section className="rentab-kpi-group"><h3>Indicadores de risco <small>clique para investigar</small></h3><div className="cmv-kpis rentab-risk-grid">
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("negativa_confirmada")}><KpiIcon name="negativa"/><span>Prejuízo confirmado</span><strong>{riskCounts.negativaConfirmada}</strong><small>margem negativa, custo confirmado, sem taxa pendente</small></button>
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("negativa_provisoria")}><KpiIcon name="negativa"/><span>Margem negativa provisória</span><strong>{riskCounts.negativaProvisoria}</strong><small>pode deixar de ser negativa quando o dado pendente chegar</small></button>
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("abaixo_piso")}><KpiIcon name="piso"/><span>Abaixo do piso</span><strong>{riskCounts.abaixoPiso}</strong></button>
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("abaixo_ideal")}><KpiIcon name="ideal"/><span>Abaixo da meta ideal</span><strong>{riskCounts.abaixoIdeal}</strong></button>
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("custo_ausente")}><KpiIcon name="custo"/><span>Custos ausentes</span><strong>{riskCounts.custoAusente}</strong><small>sem nenhum custo confiável — margem calculada não é válida</small></button>
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("taxa_pendente")}><KpiIcon name="taxa"/><span>Taxas pendentes</span><strong>{riskCounts.taxaPendente}</strong></button>
   <article className="panel rentab-kpi-tile risk disabled"><KpiIcon name="repasse_div"/><span>Repasses divergentes</span><strong>—</strong><small>requer conciliação bancária (Entrega 3)</small></article>
  </div></section>
  <section className="panel rentab-sync-panel"><div className="table-head"><strong>Cobertura e última sincronização por fonte</strong><span> · período pedido: {report?.requestedWindow?.from||from} a {report?.requestedWindow?.to||to}</span></div><div className="rentab-source-list">
   {(["bling","shopee","mercado_livre"] as const).map(key=>{const s=syncStatus?.[key];const state=s?.state||"nunca_consultada";return <div className={`rentab-source-row state-${state}`} key={key}>
    <span className={`rentab-source-dot tone-${stateTone[state]}`}/><strong>{sourceLabel[key]}</strong><span>{stateLabel[state]}</span>
    {s?.coverage&&<span className={`rentab-coverage-pill tone-${coverageTone[s.coverage]}`}>{coverageLabel[s.coverage]}</span>}
    {s?.stale&&<span className="rentab-coverage-pill tone-warning">dados desatualizados (+24h)</span>}
    <small>última tentativa: {dt(s?.lastAttemptAt||null)} · último sucesso: {dt(s?.lastSuccessAt||null)}</small>
    {s?.syncedWindow&&<small>janela sincronizada: {s.syncedWindow}{s.withinSyncedWindow===true?" · cobre todo o período pedido":s.withinSyncedWindow===false?" · NÃO cobre todo o período pedido":""}</small>}
    {state==="falha"&&<small className="rentab-source-note">{s?.note}</small>}
   </div>;})}
  </div></section>
 </>:view==="pedidos"?<>
  <section className="cmv-kpis">{[["Faturamento total",ordersTotals.revenue,"money",false],["Total de pedidos",ordersTotals.orderCount,"int",false],["Ticket médio",ordersTotals.ticketMedio,"money",false],["Repasse líquido",ordersTotals.netPayout,"money",false],["Resultado",ordersTotals.result,"money",true],["Margem",ordersTotals.margin,"pct",true]].map(([label,value,kind,sensitive])=><article className="panel" key={String(label)}><span>{label}</span><strong>{kind==="pct"?pct(Number(value)):kind==="int"?Number(value):money(Number(value))}</strong>{sensitive&&aggregatesProvisional&&<small className="rentab-diagnosis">inclui item(ns) com custo/taxa não confirmados — incompleto, não é lucro confirmado</small>}</article>)}</section>
  {pendingShopee&&<div className="form-error cmv-error">Há itens Shopee sem comissão/frete ainda — clique em "⚙ Sincronização → ↻ Taxas Shopee" para completar (o Bling não traz esse dado pra Shopee, só pro Mercado Livre).</div>}
  <div className="rentab-chip-row">
   {([["todos","Todos"],["negativa_confirmada","Prejuízo confirmado"],["negativa_provisoria","Negativa provisória"],["abaixo_piso","Abaixo do piso"],["abaixo_ideal","Abaixo da meta ideal"],["custo_ausente","Custo ausente"],["custo_estimado","Custo estimado"],["taxa_pendente","Taxa pendente"]] as [QuickFilter,string][]).map(([key,label])=><button key={key} className={quickFilter===key?"rentab-chip active":"rentab-chip"} onClick={()=>setQuickFilter(key)}>{label}</button>)}
  </div>
  <div className="rentab-grid">
  <section className="panel cmv-table"><div className="table-head"><strong>Comissão, frete, imposto e repasse por item vendido</strong><span> · {filteredItems.length} registro(s)</span></div><div className="cmv-columns items-columns rentab-sortable-head">{([["product_name","Produto / SKU"],["channel_order_ref","Pedido"],["channel","Canal"],["quantity","Qtd."],["revenue","Total"],["cost","Custo"],["commission","Comissão"],["freight","Frete"],["discount","Desconto"],["tax","Imposto"],["netPayout","Repasse"],["result","Resultado"]] as [keyof Item,string][]).map(([key,label])=><span key={key} onClick={()=>toggleItemSort(key)}>{label}{itemSort.key===key?(itemSort.dir===1?" ▲":" ▼"):""}</span>)}</div>{filteredItems.length?<div className="rentab-card-rows">{filteredItems.map(o=><div className={itemKey(o)===selectedItemKey||(!selectedItemKey&&o===filteredItems[0])?"cmv-columns items-columns dark-cells rentab-row-sel":"cmv-columns items-columns dark-cells"} key={itemKey(o)} onClick={()=>setSelectedItemKey(itemKey(o))}><span data-label="Produto/SKU"><strong>{o.product_name}</strong><small>{o.sku||"Sem SKU"}</small></span><span data-label="Pedido"><strong>{o.channel_order_ref&&o.channel_order_ref!=="-"?o.channel_order_ref:o.sale_id}</strong><small>{o.sale_date}</small></span><span data-label="Canal"><ChannelTag channel={o.channel}/>{o.feesPending&&<small className="cmv-pending"> · taxa pendente</small>}</span><span data-label="Qtd.">{o.quantity}</span><span data-label="Total">{money(o.revenue)}</span><span data-label="Custo">{money(o.cost)}</span><span data-label="Comissão">{money(o.commission)}</span><span data-label="Frete">{money(o.freight)}</span><span data-label="Desconto">{money(o.discount)}</span><span data-label="Imposto">{money(o.tax)}</span><span data-label="Repasse">{money(o.netPayout)}</span><span data-label="Resultado"><strong>{money(o.result)}</strong><small className={`margin-pill ${o.marginStatus}`}>{o.marginStatus==="desconhecida"?"desconhecida":pct(o.margin)}</small>{o.marginConfidence==="provisoria"&&<small className="rentab-provisional">provisória</small>}</span></div>)}</div>:<div className="cmv-empty"><span>▥</span><strong>{items.length?"Nenhum item corresponde a este filtro":status?.connected?"Pronto para a primeira sincronização":"Nenhuma venda carregada"}</strong><p>{items.length?"Clique em \"Todos\" para limpar o filtro rápido acima.":status?.connected?"Clique em Sincronizar vendas para importar os dados do Bling.":"Configure e autorize o Bling para calcular CMV e margem."}</p></div>}</section>
  <section className="panel"><h3>Diagnóstico e decomposição</h3><div className="detail">{selectedItem?<>
   <h2>{selectedItem.product_name}</h2><p>{selectedItem.sku||"Sem SKU"} · <ChannelTag channel={selectedItem.channel}/> · {selectedItem.channel_order_ref&&selectedItem.channel_order_ref!=="-"?selectedItem.channel_order_ref:selectedItem.sale_id}</p>
   <div className="metrics"><div><small>Margem calculada</small><strong className={`margin-pill ${selectedItem.marginStatus}`}>{selectedItem.marginStatus==="desconhecida"?"desconhecida":pct(selectedItem.margin)}</strong></div><div><small>Repasse estimado</small><strong>{money(selectedItem.netPayout)}</strong></div></div>
   {[["Receita",selectedItem.revenue],["Custo",selectedItem.cost],["Comissão",selectedItem.commission],["Frete",selectedItem.freight],["Desconto",selectedItem.discount],["Imposto",selectedItem.tax],["Resultado",selectedItem.result]].map(([k,v])=><div className="line" key={String(k)}><span>{k}</span><b>{money(Number(v))}</b></div>)}
   <div className="note"><b>{marginStatusLabel[selectedItem.marginStatus]}{selectedItem.marginConfidence==="provisoria"?" · provisória":""}</b><br/>{diagnose(selectedItem)}</div>
   <p className="muted">Repasse é estimado (Bling + taxas de marketplace) — conciliação bancária real é Entrega 3. Diagnóstico só descreve o já calculado; não grava nada.</p>
  </>:<p>Nenhum registro no filtro selecionado.</p>}</div></section>
  </div>
 </>:view==="produtos"?<>
  <section className="cmv-kpis">{[["Faturamento líquido",totals.revenue],["CMV",totals.cmv],["Lucro bruto",totals.profit],["Margem bruta",totals.margin]].map(([label,value],i)=><article className="panel" key={String(label)}><span>{label}</span><strong>{i===3?pct(Number(value)):money(Number(value))}</strong><small>{i===0?"vendas − descontos − devoluções":i===1?"quantidade × custo histórico":i===2?"faturamento líquido − CMV":"lucro bruto ÷ faturamento líquido — ainda sem comissão/frete/imposto"}</small></article>)}</section>
  <div className="rentab-grid">
  <section className="panel cmv-table"><div className="table-head"><div><strong>Rentabilidade por produto</strong><span> · custo histórico priorizado</span></div><div className="rentab-head-actions"><label className="rentab-toggle"><input type="checkbox" checked={byChannel} onChange={e=>setByChannel(e.target.checked)}/> Consolidar por canal (mostra margem de contribuição)</label><button className="secondary" disabled={!sortedProducts.length} onClick={exportExcel}>⇩ Exportar Excel</button></div></div><div className={byChannel?"cmv-columns rentab-by-channel-head rentab-sortable-head":"cmv-columns rentab-sortable-head"}>{(byChannel?[["product_name","Produto / SKU"],["channel","Canal"],["quantity","Qtd."],["revenue","Faturamento"],["cmv","CMV"],["contributionMargin","Margem contrib."],["contributionMarginPct","Margem %"],["markup","Markup"]]:[["product_name","Produto / SKU"],["quantity","Qtd."],["revenue","Faturamento"],["cmv","CMV"],["profit","Lucro bruto"],["margin","Margem bruta"],["markup","Markup"]]).map(([key,label])=><span key={key} onClick={()=>toggleProductSort(key)}>{label}{productSort.key===key?(productSort.dir===1?" ▲":" ▼"):""}</span>)}</div>{sortedProducts.length?<div className="rentab-card-rows">{sortedProducts.map(p=>{const pc=p as ProductByChannel;const absent=byChannel?pc.costAbsent:p.cmv<=0;return <div className={productKey(p)===selectedProductKey||(!selectedProductKey&&p===sortedProducts[0])?"cmv-columns dark-cells rentab-row-sel":"cmv-columns dark-cells"} key={productKey(p)} onClick={()=>setSelectedProductKey(productKey(p))}><span data-label="Produto/SKU"><strong>{p.product_name}</strong><small>{p.sku||"Sem SKU"}{p.costEstimated?" · custo atual/estimado":""}</small></span>{byChannel&&<span data-label="Canal"><ChannelTag channel={pc.channel}/></span>}<span data-label="Qtd.">{p.quantity}</span><span data-label="Faturamento">{money(p.revenue)}</span><span data-label="CMV">{money(p.cmv)}</span><span data-label={byChannel?"Margem contrib.":"Lucro bruto"}>{absent?<small className="rentab-diagnosis">dado insuficiente</small>:money(byChannel?pc.contributionMargin:p.profit)}</span><span data-label={byChannel?"Margem %":"Margem bruta"}>{absent?<small className="rentab-diagnosis">dado insuficiente</small>:`${(byChannel?pc.contributionMarginPct:p.margin).toFixed(1).replace(".",",")}%`}</span><span data-label="Markup">{p.markup?p.markup.toFixed(2).replace(".",","):"—"}</span></div>;})}</div>:<div className="cmv-empty"><span>▥</span><strong>{status?.connected?"Pronto para a primeira sincronização":"Nenhuma venda carregada"}</strong><p>{status?.connected?"Clique em Sincronizar vendas para importar os dados do Bling.":"Configure e autorize o Bling para calcular CMV e margem."}</p></div>}</section>
  <section className="panel"><h3>Diagnóstico por produto</h3><div className="detail">{selectedProduct?(()=>{const pc=selectedProduct as ProductByChannel;const absent=byChannel?pc.costAbsent:selectedProduct.cmv<=0;return <>
   <h2>{selectedProduct.product_name}</h2><p>{selectedProduct.sku||"Sem SKU"}{byChannel?<> · <ChannelTag channel={pc.channel}/></>:null}</p>
   <div className="metrics"><div><small>Faturamento</small><strong>{money(selectedProduct.revenue)}</strong></div><div><small>{byChannel?"Margem de contribuição":"Margem bruta"}</small><strong>{absent?"dado insuficiente":pct(byChannel?pc.contributionMarginPct:selectedProduct.margin)}</strong></div></div>
   {byChannel?<>
    <div className="line"><span>Lucro bruto (receita − CMV)</span><b>{money(pc.grossProfit)}</b></div>
    <div className="line"><span>Margem bruta %</span><b>{pct(pc.grossMarginPct)}</b></div>
    <div className="line"><span>Margem de contribuição (líquida de comissão/frete/desconto/imposto)</span><b>{money(pc.contributionMargin)}</b></div>
    <div className="line"><span>Margem de contribuição %</span><b>{pct(pc.contributionMarginPct)}</b></div>
   </>:<div className="line"><span>Lucro bruto (receita − CMV, sem taxas)</span><b>{money(selectedProduct.profit)}</b></div>}
   <div className="note"><b>{absent?"Custo ausente":"Limitação do cálculo"}</b><br/>{absent?"Não é possível determinar a margem com confiança — custo nunca registrado para este produto.":"Imposto usa alíquota configurada por canal, não o valor real do DAS/Simples; frete/comissão refletem o que o Bling sincronizou até agora."}</div>
   {selectedProduct.sku&&stockAlertsBySku[selectedProduct.sku]&&<div className="note"><b>Recomendação do Estoque Inteligente — {stockAlertsBySku[selectedProduct.sku].title}</b><br/>{stockAlertsBySku[selectedProduct.sku].action}<br/><small className="rentab-diagnosis">Capital imobilizado estimado: {money(stockAlertsBySku[selectedProduct.sku].capital_tied_up)} · prioridade {stockAlertsBySku[selectedProduct.sku].priority} · ver detalhes e histórico em Gestão de Suprimentos → Estoque.</small></div>}
  </>})():<p>Nenhum registro no filtro selecionado.</p>}</div></section>
  </div>
 </>:view==="alertas"?<>
  <div className="cost-note"><strong>Fila operacional — hipóteses, nunca diagnóstico confirmado</strong><p>Toda ocorrência nasce com confiança &ldquo;hipótese&rdquo;, mesmo quando a classificação é prejuízo confirmado (isso só confirma o número da margem, não a causa raiz). Nada aqui decide ou aplica nada automaticamente — status e responsável só mudam por ação explícita de uma pessoa. Integração de leitura/anotação com o OpenClaw (Pantera/Senhor Barriga) segue o contrato em <code>docs/CONTRATO-OPENCLAW.md</code>.</p></div>
  {occError&&<div className="form-error cmv-error">{occError}</div>}{occNotice&&<div className="connection-success cmv-error"><strong>{occBusy?"↻ ":"✓ "}{occNotice}</strong></div>}
  <div className="table-head" style={{border:0,padding:"4px 0"}}><strong>Fila de investigação (persistida)</strong><span> · {occurrences.length} ocorrência(s)</span><button className="secondary" disabled={occBusy} onClick={syncOccurrences} style={{marginLeft:"auto"}}>{occBusy?"Detectando…":"↻ Detectar/atualizar fila"}</button></div>
  <div className="rentab-chip-row">
   {([["todos","Todas"],["aberta","Aberta"],["em_investigacao","Em investigação"],["aprovada","Aprovada"],["rejeitada","Rejeitada"],["resolvida","Resolvida"]]).map(([key,label])=><button key={key} className={occStatusFilter===key?"rentab-chip active":"rentab-chip"} onClick={()=>setOccStatusFilter(key)}>{label}</button>)}
  </div>
  <div className="rentab-grid">
  <section className="panel cmv-table"><div className="table-head"><strong>Ocorrências</strong></div><div className="cmv-columns" style={{gridTemplateColumns:"1.4fr 1fr 0.8fr 0.8fr 0.8fr",minWidth:"auto"}}><span>Classificação / SKU</span><span>Canal</span><span>Severidade</span><span>Status</span><span>Responsável</span></div>{occurrences.length?<div className="rentab-card-rows">{occurrences.map(o=><div className={o.id===selectedOccId||(!selectedOccId&&o===occurrences[0])?"cmv-columns dark-cells rentab-row-sel":"cmv-columns dark-cells"} style={{gridTemplateColumns:"1.4fr 1fr 0.8fr 0.8fr 0.8fr",minWidth:"auto"}} key={o.id} onClick={()=>selectOcc(o)}><span data-label="Classificação"><strong>{occClassificationLabel[o.classification]||o.classification}</strong><small>{o.product_name} · {o.sku||"Sem SKU"}</small></span><span data-label="Canal"><ChannelTag channel={o.channel}/></span><span data-label="Severidade"><small className={`margin-pill ${o.severity==="alta"?"negativa":o.severity==="media"?"abaixo_piso":"bom"}`}>{occSeverityLabel[o.severity]}</small></span><span data-label="Status">{occStatusLabel[o.status]||o.status}</span><span data-label="Responsável">{o.responsible||"—"}</span></div>)}</div>:<div className="cmv-empty"><span>▥</span><strong>Nenhuma ocorrência na fila para este filtro</strong><p>Clique em &ldquo;↻ Detectar/atualizar fila&rdquo; para rodar a inteligência financeira sobre o período atual.</p></div>}</section>
  <section className="panel"><h3>Diagnóstico e ação</h3><div className="detail">{(()=>{const o=occurrences.find(x=>x.id===selectedOccId)||occurrences[0];if(!o)return <p>Nenhuma ocorrência selecionada.</p>;return <>
   <h2>{occClassificationLabel[o.classification]||o.classification}</h2><p>{o.product_name} · {o.sku||"Sem SKU"} · <ChannelTag channel={o.channel}/>{o.channel_order_ref?<> · {o.channel_order_ref}</>:null}</p>
   <div className="metrics"><div><small>Severidade</small><strong>{occSeverityLabel[o.severity]}</strong></div><div><small>Ocorrências detectadas</small><strong>{o.occurrences_count}</strong></div></div>
   <div className="note"><b>Diagnóstico (hipótese — confiança: {o.diagnosis_confidence})</b><br/>{o.diagnosis}</div>
   <div className="note"><b>Ação sugerida</b><br/>{o.suggested_action}</div>
   {o.evidence?.length>0&&<div className="line" style={{display:"block"}}><b>Evidências</b>{o.evidence.map((e,i)=><div className="line" key={i}><span>{e.label}</span><b>{e.value}</b></div>)}</div>}
   <div className="margin-form rentab-occ-form" style={{marginTop:12}}>
    <label>Status<select value={occStatusDraft} onChange={e=>setOccStatusDraft(e.target.value)}>{Object.entries(occStatusLabel).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
    <label>Responsável<input value={occResponsibleDraft} onChange={e=>setOccResponsibleDraft(e.target.value)} placeholder="nome de quem está investigando"/></label>
    <label>Nota (opcional, vai pro histórico)<input value={occNoteDraft} onChange={e=>setOccNoteDraft(e.target.value)} placeholder="o que foi verificado/decidido"/></label>
    <button className="primary" disabled={occPatchBusy} onClick={()=>patchOccurrence(o.id,{status:occStatusDraft,responsible:occResponsibleDraft,...(occNoteDraft.trim()?{note:occNoteDraft.trim()}:{})})}>{occPatchBusy?"Salvando…":"Salvar status/responsável"}</button>
   </div>
   {onInvestigateCost&&<button className="secondary" style={{marginTop:4}} onClick={()=>onInvestigateCost({blingProductId:"",sku:o.sku,productName:o.product_name,occurrenceDedupKey:o.dedup_key,occurrenceId:o.id})}>Investigar e corrigir custo →</button>}
   {(o.channel.toLowerCase().includes("shopee")||o.channel.toLowerCase().includes("mercado"))&&<div style={{marginTop:14}}>
    <button className="secondary" disabled={simBusy} onClick={()=>simulatePrice(o)}>{simBusy?"Simulando…":"Simular reajuste de preço"}</button>
    {simResult&&(simResult.limitation||simResult.error?<p className="rentab-diagnosis">{simResult.error}</p>:<div className="line"><span>Preço líquido simulado (estimativa, não garantia)</span><b>{money(simResult.salePrice||0)}</b></div>)}
    {simResult&&!simResult.limitation&&!simResult.error&&<>
     <div className="line"><span>Lucro estimado</span><b>{money(simResult.profit||0)}</b></div>
     <div className="line"><span>Margem estimada</span><b>{pct((simResult.margin||0)*100)}</b></div>
     {simResult.listPriceSuggested!=null&&<div className="line"><span>Preço de tabela sugerido (absorve o desconto médio)</span><b>{money(simResult.listPriceSuggested)}</b></div>}
     {simResult.assumptions&&<p className="muted">
      Custo: {simResult.assumptions.costSource==="informado_manualmente"?"informado manualmente":simResult.assumptions.costSource==="catalogo_sincronizado_bling"?"catálogo sincronizado do Bling":"indisponível"}
      {" · "}Peso/dimensões: {simResult.assumptions.dimsSource==="informado_manualmente"?"informados manualmente":simResult.assumptions.dimsSource==="catalogo_sincronizado_bling_parcial_ou_completo"?"catálogo sincronizado do Bling":"indisponíveis"}
      {simResult.assumptions.packagingCostIsZeroAssumed?" · custo de embalagem NÃO confirmado (assumido R$ 0,00)":""}
      {simResult.assumptions.extraCostIsZeroAssumed?" · custo extra NÃO confirmado (assumido R$ 0,00)":""}
      {" · "}Taxas: {simResult.assumptions.rateConfigIsDefault?"valores padrão de fábrica (nunca configurados em Configuração de preços)":simResult.assumptions.rateConfigUpdatedAt?`configuradas por ${simResult.assumptions.rateConfigUpdatedBy||"—"} em ${new Date(simResult.assumptions.rateConfigUpdatedAt).toLocaleString("pt-BR")}`:"—"}
     </p>}
     <p className="muted">{simResult.note}</p>
    </>}
   </div>}
   {o.history?.length>0&&<div style={{marginTop:14}}><b>Histórico</b>{o.history.slice().reverse().map((h,i)=><div className="line" key={i}><span>{dt(h.at)} · {h.by}</span><b>{h.event}{h.note?` — ${h.note}`:""}</b></div>)}</div>}
  </>})()}</div></section>
  </div>
  <section className="panel cmv-table"><div className="table-head"><strong>Itens que pedem atenção no período (leitura, não persistido)</strong><span> · {riskItems.length} de {items.length} no período</span></div><div className="cmv-columns items-columns"><span>Produto / SKU</span><span>Pedido</span><span>Canal</span><span>Resultado</span><span>Diagnóstico</span></div>{riskItems.length?<div>{riskItems.map(o=><div className="cmv-columns items-columns dark-cells" key={`${o.sale_id}-${o.item_id}`}><span><strong>{o.product_name}</strong><small>{o.sku||"Sem SKU"}</small></span><span><strong>{o.channel_order_ref&&o.channel_order_ref!=="-"?o.channel_order_ref:o.sale_id}</strong><small>{o.sale_date}</small></span><span><ChannelTag channel={o.channel}/></span><span><strong>{money(o.result)}</strong><small className={`margin-pill ${o.marginStatus}`}>{o.marginStatus==="desconhecida"?"desconhecida":pct(o.margin)}</small></span><span className="rentab-diagnosis">{diagnose(o)}</span></div>)}</div>:<div className="cmv-empty"><span>✓</span><strong>Nenhum item pedindo atenção no período</strong><p>Margem, custo e taxas aparentam estar em ordem para os filtros atuais.</p></div>}</section>
 </>:view==="dre"?<>
  {!dre?<div className="cmv-empty"><span>▥</span><strong>Carregando DRE…</strong><p>Se for a primeira vez, clique em "↻ Despesas (DRE)" pra sincronizar as contas a pagar do Bling.</p></div>:<>
  <section className="cmv-kpis">{[["Receita bruta",dre.receitaBruta,"money"],["Lucro bruto",dre.lucroBruto,"money"],["Lucro líquido",dre.lucroLiquido,"money"],["Margem líquida",dre.margemLiquida,"pct"]].map(([label,value,kind])=><article className="panel" key={String(label)}><span>{label}</span><strong>{kind==="pct"?pct(Number(value)):money(Number(value))}</strong></article>)}</section>
  <div className="cost-note"><strong>Metodologia atual</strong><p>Apuração por vencimento (data de pagamento), não por competência. Migração para competência é Entrega 3. Pendências conhecidas (FIN-01A/B/C/D, FIN-02, FIN-03, FIN-04, FIN-05) permanecem registradas e não foram resolvidas nesta entrega.</p></div>
  <section className="panel" style={{padding:20}}>
   <div className="table-head" style={{padding:"0 0 14px",minHeight:"auto",border:0}}><div><strong>Demonstração do Resultado do Exercício</strong><span> · {from} a {to} · receita/CMV do relatório de CMV, despesas das contas a pagar do Bling</span></div></div>
   <div className="wizard-summary-lines">
    <div><span>Receita Bruta de Vendas</span><b>{money(dre.receitaBruta)}</b></div>
    <div><span>(−) Impostos sobre vendas (estimado, % configurado por canal)</span><b>{money(dre.impostosVendas)}</b></div>
    <div className="base"><span>= Receita Líquida</span><b>{money(dre.receitaLiquida)}</b></div>
    <div><span>(−) CMV — Custo das Mercadorias Vendidas</span><b>{money(dre.cmv)}</b></div>
    <div className="base"><span>= Lucro Bruto</span><b>{money(dre.lucroBruto)}</b></div>
    <div><span>(−) Comissões e fretes de marketplace</span><b>{money(dre.comissaoFrete)}</b></div>
    <div><span>(−) Despesas operacionais (comercial + administrativa + pessoal, Bling)</span><b>{money(dre.despesasOperacionais)}</b></div>
    <div className="base"><span>= Resultado Operacional</span><b>{money(dre.resultadoOperacional)}</b></div>
    <div><span>(+) Receitas financeiras</span><b>{money(dre.receitasFinanceiras)}</b></div>
    <div><span>(−) Despesas financeiras</span><b>{money(dre.despesasFinanceiras)}</b></div>
    <div className="base"><span>= Resultado antes de itens não operacionais</span><b>{money(dre.resultadoAntesNaoOp)}</b></div>
    <div><span>(+) Receitas não operacionais</span><b>{money(dre.receitasNaoOperacionais)}</b></div>
    <div><span>(−) Despesas não operacionais</span><b>{money(dre.despesasNaoOperacionais)}</b></div>
    <div className="base"><span>= Resultado antes do IR/CSLL</span><b>{money(dre.resultadoAntesImpostoLucro)}</b></div>
    <div><span>(−) Impostos sobre o lucro (IR/CSLL)</span><b>{money(dre.impostosSobreLucro)}</b></div>
    <div className="base"><span>= LUCRO LÍQUIDO</span><b>{money(dre.lucroLiquido)}</b></div>
   </div>
  </section>
  {(dre.semCategoria.count>0||dre.foraDre>0)&&<div className="cost-note"><strong>Avisos de qualidade do dado</strong><p>{dre.semCategoria.count>0&&`${dre.semCategoria.count} lançamento(s) sem categoria no Bling, somando ${money(dre.semCategoria.total)}, não entraram em nenhuma linha acima — categorize-os no Bling e clique em "↻ Despesas (DRE)" de novo. `}{dre.foraDre>0&&`${money(dre.foraDre)} em lançamentos de compra de mercadoria/empréstimo/transferência ficaram de fora de propósito — são movimentação de caixa, não despesa.`}</p></div>}
  {dre.categorias.length>0&&<section className="panel cmv-table"><div className="table-head"><strong>Despesas por categoria</strong><span> · {dre.totalLancamentosDespesas} lançamento(s) sincronizados no período</span></div><div className="cmv-columns" style={{gridTemplateColumns:"2fr 1fr",minWidth:"auto"}}><span>Categoria</span><span>Total</span></div><div>{dre.categorias.map(c=><div className="cmv-columns dark-cells" style={{gridTemplateColumns:"2fr 1fr",minWidth:"auto"}} key={c.linha+c.categoria}><span>{c.categoria}</span><span>{money(c.total)}</span></div>)}</div></section>}
  </>}
 </>:<>
  <div className="import-note"><strong>Por que configurar o imposto aqui</strong><p>Nem o Bling nem as APIs da Shopee/Mercado Livre trazem a alíquota de imposto da venda — defina abaixo o % que sai do faturamento em cada canal, além da margem mínima (alerta vermelho) e ideal (verde) usadas para colorir o resultado por item. A margem mínima/ideal aqui é um PARÂMETRO ANTERIOR, ainda sem aprovação definitiva — nenhum valor é alterado automaticamente por esta entrega.</p></div>
  <div className="cost-note"><strong>Política comercial (FIN-01 Gestão de Rentabilidade Rev01)</strong><p>Mercado Livre e Shopee: margem de contribuição ideal 15%. Loja física e Nuvemshop: markup 50% sobre o custo. Markup e margem de contribuição são conceitos diferentes — um markup de 50% NÃO equivale a 50% de margem de contribuição; por isso ficam em campos separados abaixo. O preço recomendado por este método aparece em Inteligência Comercial → Preços e margens, ao lado do preço estimado por taxas históricas e do preço praticado.</p></div>
  <section className="panel" style={{padding:20}}>
   <form onSubmit={saveMargin} className="margin-form">
    <label>Canal<select name="channel" required><option value="">Selecione…</option><option value="geral">Regra geral (todos)</option>{filters.channels.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
    <label>Método de precificação<select name="pricingMethod" defaultValue="contribution_margin"><option value="contribution_margin">Margem de contribuição (ML/Shopee)</option><option value="markup_cost">Markup sobre custo (Loja física/Nuvemshop)</option></select></label>
    <label>Imposto %<input name="taxRate" type="number" step="0.01" min="0" placeholder="ex: 6"/></label>
    <label>Margem mínima % <small>(parâmetro anterior)</small><input name="marginMin" type="number" step="0.01" placeholder="ex: 10"/></label>
    <label>Margem ideal % <small>(parâmetro anterior, só para método margem de contribuição)</small><input name="marginIdeal" type="number" step="0.01" placeholder="ex: 15"/></label>
    <label>Markup ideal % <small>(só para método markup sobre custo, ex: 50)</small><input name="markupIdeal" type="number" step="0.01" placeholder="ex: 50"/></label>
    {marginError&&<div className="form-error">{marginError}</div>}
    <button className="primary" disabled={marginBusy}>{marginBusy?"Salvando…":"Salvar"}</button>
   </form>
   <div className="margin-list">{margins.length?margins.map(m=>{const semPoliticaAnterior=m.pricing_method==="markup_cost"&&m.margin_min===0&&m.margin_ideal===0;return <div className="margin-row" key={m.channel}><span><strong>{m.channel==="geral"?"Regra geral":m.channel}</strong></span><span>{pricingMethodLabel[m.pricing_method]||m.pricing_method}</span><span>Imposto {m.tax_rate}%</span><span>{semPoliticaAnterior?"Mínima/ideal (contribuição): não configurado anteriormente":`Mínima ${m.margin_min}%`}</span><span>{m.pricing_method==="markup_cost"?`Markup ideal ${m.markup_ideal??"—"}%`:`Ideal ${m.margin_ideal}%`}</span><button className="secondary" onClick={()=>deleteMargin(m.channel)}>Remover</button></div>}):<p className="import-note">Nenhum canal configurado ainda — o imposto ficará 0% até você adicionar.</p>}</div>
  </section>
  <div className="cost-note"><strong>Entrega 2 — inteligência e automação financeira</strong><p>Diagnóstico automático, simulação de reajuste e fila de investigação com trilha auditável estão na aba &ldquo;Alertas e ações&rdquo;. Integração de leitura/anotação com o OpenClaw está preparada (contrato em docs/CONTRATO-OPENCLAW.md); nenhuma automação decide ou aplica reajuste comercial nesta etapa.</p></div>
 </>}
 <div className="cost-note"><strong>Como o custo será tratado</strong><p>O relatório usará primeiro o custo registrado na época da venda. Quando ele não existir, usará o custo atual do produto (ou, pra kits, a soma dos componentes) como estimativa. Se o produto nunca teve custo cadastrado no Bling, "Recalcular custos" também busca o preço da última compra no histórico de notas de entrada. Continua zerado só quem nunca foi comprado no Bling — nesse caso a margem aparece como "desconhecida", nunca como saudável.</p></div>
 {settings&&<div className="modal-wrap"><div className="modal"><div className="modal-head"><h2>Configurar aplicativo Bling</h2><button onClick={()=>setSettings(false)}>×</button></div><div className="import-note"><strong>URL de redirecionamento</strong><code>{status?.callbackUrl||`${location.origin}/api/marketplaces/bling/callback`}</code><p>Cadastre esta URL exatamente igual no aplicativo criado no Bling.</p></div><form onSubmit={save}><label>Client ID<input name="clientId" required autoComplete="off" defaultValue={status?.clientId||""}/></label><label>Client Secret<input name="clientSecret" type="password" required autoComplete="new-password"/></label>{error&&<div className="form-error">{error}</div>}<div className="modal-actions"><button type="button" className="secondary" onClick={()=>setSettings(false)}>Cancelar</button><button className="primary" disabled={busy}>{busy?"Salvando…":"Salvar com segurança"}</button></div></form></div></div>}
 </div>
}
