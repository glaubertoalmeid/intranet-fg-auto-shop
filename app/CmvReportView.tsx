"use client";
import {ClipboardEvent,FormEvent,useEffect,useRef,useState} from "react";
import {createRequestSequencer} from "../lib/request-sequencer";
import {needsAttention} from "../lib/cmv-client";

type Status={configured:boolean;connected:boolean;clientId:string;companyId:string;lastError:string;callbackUrl:string;webhookUrl:string};
type Product={product_id:string;sku:string;product_name:string;quantity:number;revenue:number;cmv:number;profit:number;margin:number;markup:number;costEstimated:boolean};
type ProductByChannel={product_id:string;sku:string;product_name:string;channel:string;quantity:number;revenue:number;cmv:number;profit:number;margin:number;markup:number;costEstimated:boolean;costAbsent:boolean};
type CostConfidence="confirmado"|"estimado"|"ausente";
type MarginStatus="critical"|"warning"|"good"|"desconhecida";
type MarginConfidence="definitiva"|"provisoria";
type Item={sale_id:string;item_id:string;channel_order_ref:string;sale_date:string;channel:string;product_name:string;sku:string;quantity:number;revenue:number;cost:number;commission:number;freight:number;discount:number;tax:number;netPayout:number;result:number;margin:number;marginStatus:MarginStatus;costConfidence:CostConfidence;marginConfidence:MarginConfidence;feesPending:boolean};
type OrdersTotals={revenue:number;commission:number;freight_cost:number;other_fees:number;tax:number;netPayout:number;result:number;orderCount:number;ticketMedio:number;margin:number};
type Filters={channels:string[];brands:string[];categories:string[];sellers:string[]};
type SourceState="nunca_consultada"|"indisponivel"|"falha"|"parcial"|"integral";
type SourceStatus={state:SourceState;lastSuccessAt:string|null;lastAttemptAt:string|null;note:string};
type SyncStatus={bling:SourceStatus;shopee:SourceStatus;mercado_livre:SourceStatus};
type Report={products:Product[];productsByChannel:ProductByChannel[];items:Item[];itemCount:number;skuCount:number;totals:{revenue:number;cmv:number;profit:number;margin:number};ordersTotals:OrdersTotals;filters:Filters;syncStatus:SyncStatus};
type MarginConfig={channel:string;tax_rate:number;margin_min:number;margin_ideal:number;active:boolean};
type Dre={receitaBruta:number;impostosVendas:number;receitaLiquida:number;cmv:number;lucroBruto:number;comissaoFrete:number;despesasOperacionais:number;resultadoOperacional:number;receitasFinanceiras:number;despesasFinanceiras:number;resultadoFinanceiro:number;resultadoAntesNaoOp:number;receitasNaoOperacionais:number;despesasNaoOperacionais:number;resultadoNaoOperacional:number;resultadoAntesImpostoLucro:number;impostosSobreLucro:number;lucroLiquido:number;margemLiquida:number;categorias:{linha:string;categoria:string;total:number}[];semCategoria:{count:number;total:number};foraDre:number;totalLancamentosDespesas:number};
type View="visao_geral"|"pedidos"|"produtos"|"alertas"|"dre"|"regras";
type QuickFilter="todos"|"negativa"|"critico"|"atencao"|"custo_desconhecido"|"taxa_pendente";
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
const stateLabel:Record<SourceState,string>={nunca_consultada:"Nunca consultada",indisponivel:"Indisponível",falha:"Falha na última tentativa",parcial:"Cobertura parcial",integral:"Atualizado"};
const stateTone:Record<SourceState,"neutral"|"critical"|"warning"|"good">={nunca_consultada:"neutral",indisponivel:"critical",falha:"critical",parcial:"warning",integral:"good"};

function HeroIcon(){
 return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19V5"/><path d="M4 19h16"/><path d="M8 15l3.5-4 3 2.5L19 8"/></svg>;
}

/** Diagnóstico textual por item — só descreve o que já está calculado; não decide nada,
 *  não grava nada. A fila de investigação/aprovação com trilha auditável é Entrega 2. */
function diagnose(o:Item):string{
 const reasons:string[]=[];
 if(o.marginStatus==="desconhecida")reasons.push("margem não pode ser calculada com confiança (custo ausente)");
 else if(o.marginStatus==="critical")reasons.push(o.result<0?"margem negativa":"margem abaixo do piso configurado");
 else if(o.marginStatus==="warning")reasons.push("margem abaixo do ideal configurado");
 if(o.costConfidence==="ausente")reasons.push("custo do produto não encontrado (provavelmente nunca comprado no Bling)");
 else if(o.costConfidence==="estimado")reasons.push("custo estimado — não é o valor registrado na própria venda");
 if(o.feesPending)reasons.push("taxa do marketplace ainda não sincronizada");
 return reasons.join(" · ")||"—";
}

export default function CmvReportView({isMaster}:{isMaster:boolean}){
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
  const r=await fetch("/api/marketplaces/bling/cmv-margin-config",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({channel:f.get("channel"),taxRate:Number(f.get("taxRate")),marginMin:Number(f.get("marginMin")),marginIdeal:Number(f.get("marginIdeal")),active:true})});
  const d=await r.json();setMarginBusy(false);
  if(!r.ok){setMarginError(d.error||"Não foi possível salvar.");return}
  form.reset();await loadMargins();await loadReport();
 }
 async function deleteMargin(ch:string){
  if(!confirm(`Remover a configuração de margem do canal "${ch}"?`))return;
  await fetch(`/api/marketplaces/bling/cmv-margin-config?channel=${encodeURIComponent(ch)}`,{method:"DELETE"});
  await loadMargins();await loadReport();
 }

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
   case "negativa":return o.result<0;
   case "critico":return o.marginStatus==="critical";
   case "atencao":return o.marginStatus==="warning";
   case "custo_desconhecido":return o.costConfidence!=="confirmado";
   case "taxa_pendente":return o.feesPending;
   default:return true;
  }
 }
 function goToRisk(f:QuickFilter){setQuickFilter(f);setView("pedidos")}

 const totals=report?.totals||{revenue:0,cmv:0,profit:0,margin:0},products=report?.products||[],productsByChannel=report?.productsByChannel||[],filters=report?.filters||{channels:[],brands:[],categories:[],sellers:[]};
 const items=report?.items||[],ordersTotals=report?.ordersTotals||{revenue:0,commission:0,freight_cost:0,other_fees:0,tax:0,netPayout:0,result:0,orderCount:0,ticketMedio:0,margin:0};
 const itemCount=report?.itemCount||0,skuCount=report?.skuCount||0;
 const syncStatus=report?.syncStatus;
 const pendingShopee=items.some(o=>o.feesPending);
 const riskItems=items.filter(needsAttention);
 const riskCounts={
  negativa:items.filter(o=>o.result<0).length,
  critico:items.filter(o=>o.marginStatus==="critical").length,
  custoDesconhecido:items.filter(o=>o.costConfidence!=="confirmado").length,
  taxaPendente:items.filter(o=>o.feesPending).length,
 };
 const filteredItems=sortRows(items.filter(o=>matchesQuickFilter(o,quickFilter)),itemSort as {key:string;dir:number});
 const productRows=byChannel?productsByChannel:products;
 const sortedProducts=sortRows(productRows,productSort);

 return <div className="cmv-area rentab-area"><header className="cmv-head"><div><p className="eyebrow">GESTÃO DE RENTABILIDADE</p><h1>Central de Rentabilidade e Repasse</h1><p>Vendas, custos, comissão, frete e resultado líquido por item, integrados ao Bling e às APIs de marketplace.</p></div><div className="head-actions">{isMaster&&<button className="secondary" onClick={()=>setSettings(true)}>⚙ Configurar Bling</button>}<button className="secondary" disabled={busy} onClick={backfillCost} title="Recalcula o custo de kits e produtos que ficaram zerados (soma dos componentes)">{busy?"…":"↻ Custos de kits"}</button><button className="secondary" disabled={busy} onClick={backfillFees} title="Completa comissão/frete dos pedidos que foram sincronizados antes dessas colunas existirem">{busy?"…":"↻ Taxas antigas"}</button><button className="secondary" disabled={busy} onClick={syncShopeeFees} title="Completa comissão/frete dos pedidos Shopee direto na API deles (o Bling não forma esse dado pra Shopee) e detecta cancelamento">{busy?"…":"↻ Taxas Shopee"}</button><button className="secondary" disabled={busy} onClick={checkMlStatus} title="Confere status real no Mercado Livre — o Bling não reflete cancelamento feito do lado do ML">{busy?"…":"↻ Status Mercado Livre"}</button><button className="secondary" disabled={busy} onClick={syncDreExpenses} title="Sincroniza as despesas (contas a pagar) do Bling, com categoria já resolvida, pra montar o DRE">{busy?"…":"↻ Despesas (DRE)"}</button><button className="primary" disabled={!status?.configured||busy} onClick={status?.connected?sync:connect}>{status?.connected?(busy?"Sincronizando…":"↻ Sincronizar vendas"):"Conectar ao Bling"}</button></div></header>
 <section className={status?.connected?"bling-banner connected":"bling-banner"}><span>{status?.connected?"✓":"B"}</span><div><strong>{status?.connected?"Bling conectado":"Conecte o Bling para gerar o relatório"}</strong><p>{status?.connected?"A integração está autorizada. A próxima sincronização importará vendas, produtos e custos.":"Use o aplicativo Bling com acesso de leitura a Produtos e Pedidos de venda."}</p></div>{status?.connected&&<small>Conexão ativa</small>}</section>
 {error&&<div className="form-error cmv-error">{error}</div>}{notice&&<div className="connection-success cmv-error"><strong>{busy?"↻ ":"✓ "}{notice}</strong></div>}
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
  <section className="rentab-hero"><div className="rentab-hero-icon"><HeroIcon/></div><div className="rentab-hero-text"><h2>Central de Rentabilidade e Repasse</h2><p>{ordersTotals.orderCount} pedido(s) · {itemCount} item(ns) · {skuCount} SKU(s) distintos no período</p></div>{riskItems.length>0&&<button className="rentab-hero-flag" onClick={()=>setView("alertas")}>{riskItems.length} registro(s) pedem atenção</button>}</section>
  <section className="rentab-kpi-group"><h3>Indicadores gerenciais</h3><div className="cmv-kpis">
   <article className="panel"><span>FATURAMENTO</span><strong>{money(ordersTotals.revenue)}</strong></article>
   <article className="panel"><span>REPASSE ESPERADO</span><strong>{money(ordersTotals.netPayout)}</strong><small>estimado (Bling + taxas de marketplace)</small></article>
   <article className="panel"><span>MARGEM DE CONTRIBUIÇÃO</span><strong>{money(ordersTotals.result)}</strong></article>
   <article className="panel"><span>MARGEM % PONDERADA</span><strong>{pct(ordersTotals.margin)}</strong></article>
   <article className="panel"><span>PEDIDOS · ITENS · SKUS</span><strong>{ordersTotals.orderCount} / {itemCount} / {skuCount}</strong></article>
   <article className="panel"><span>CONCILIAÇÃO FINANCEIRA</span><strong className="rentab-qualitative">Repasse estimado</strong><small>conciliação bancária ainda não implementada nesta etapa</small></article>
  </div></section>
  <section className="rentab-kpi-group"><h3>Indicadores de risco <small>clique para investigar</small></h3><div className="cmv-kpis rentab-risk-grid">
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("negativa")}><span>MARGEM NEGATIVA</span><strong>{riskCounts.negativa}</strong></button>
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("critico")}><span>ABAIXO DO PISO</span><strong>{riskCounts.critico}</strong></button>
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("custo_desconhecido")}><span>CUSTOS AUSENTES/DESCONHECIDOS</span><strong>{riskCounts.custoDesconhecido}</strong></button>
   <button className="panel rentab-kpi-tile risk" onClick={()=>goToRisk("taxa_pendente")}><span>TAXAS PENDENTES</span><strong>{riskCounts.taxaPendente}</strong></button>
   <article className="panel rentab-kpi-tile risk disabled"><span>REPASSES DIVERGENTES</span><strong>—</strong><small>requer conciliação bancária (Entrega 3)</small></article>
  </div></section>
  <section className="panel rentab-sync-panel"><div className="table-head"><strong>Cobertura e última sincronização por fonte</strong></div><div className="rentab-source-list">
   {(["bling","shopee","mercado_livre"] as const).map(key=>{const s=syncStatus?.[key];return <div className={`rentab-source-row state-${s?.state||"nunca_consultada"}`} key={key}><span className={`rentab-source-dot tone-${stateTone[s?.state||"nunca_consultada"]}`}/><strong>{sourceLabel[key]}</strong><span>{stateLabel[s?.state||"nunca_consultada"]}</span><small>última sincronização bem-sucedida: {dt(s?.lastSuccessAt||null)}</small>{s?.state==="falha"&&<small className="rentab-source-note">{s.note}</small>}</div>;})}
  </div></section>
 </>:view==="pedidos"?<>
  <section className="cmv-kpis">{[["FATURAMENTO TOTAL",ordersTotals.revenue,"money"],["TOTAL DE PEDIDOS",ordersTotals.orderCount,"int"],["TICKET MÉDIO",ordersTotals.ticketMedio,"money"],["REPASSE LÍQUIDO",ordersTotals.netPayout,"money"],["RESULTADO",ordersTotals.result,"money"],["MARGEM",ordersTotals.margin,"pct"]].map(([label,value,kind])=><article className="panel" key={String(label)}><span>{label}</span><strong>{kind==="pct"?pct(Number(value)):kind==="int"?Number(value):money(Number(value))}</strong></article>)}</section>
  {pendingShopee&&<div className="form-error cmv-error">Há itens Shopee sem comissão/frete ainda — clique em "↻ Taxas Shopee" para completar (o Bling não traz esse dado pra Shopee, só pro Mercado Livre).</div>}
  <div className="rentab-chip-row">
   {([["todos","Todos"],["negativa","Margem negativa"],["critico","Crítico"],["atencao","Atenção"],["custo_desconhecido","Custo desconhecido"],["taxa_pendente","Taxa pendente"]] as [QuickFilter,string][]).map(([key,label])=><button key={key} className={quickFilter===key?"rentab-chip active":"rentab-chip"} onClick={()=>setQuickFilter(key)}>{label}</button>)}
  </div>
  <section className="panel cmv-table"><div className="table-head"><strong>Comissão, frete, imposto e repasse por item vendido</strong><span> · Shopee, Mercado Livre e Loja física</span></div><div className="cmv-columns items-columns rentab-sortable-head">{([["product_name","Produto / SKU"],["channel_order_ref","Pedido"],["channel","Canal"],["quantity","Qtd."],["revenue","Total"],["cost","Custo"],["commission","Comissão"],["freight","Frete"],["discount","Desconto"],["tax","Imposto"],["netPayout","Repasse"],["result","Resultado"]] as [keyof Item,string][]).map(([key,label])=><span key={key} onClick={()=>toggleItemSort(key)}>{label}{itemSort.key===key?(itemSort.dir===1?" ▲":" ▼"):""}</span>)}</div>{filteredItems.length?<div>{filteredItems.map(o=><div className="cmv-columns items-columns dark-cells" key={`${o.sale_id}-${o.item_id}`}><span><strong>{o.product_name}</strong><small>{o.sku||"Sem SKU"}</small></span><span><strong>{o.channel_order_ref&&o.channel_order_ref!=="-"?o.channel_order_ref:o.sale_id}</strong><small>{o.sale_date}</small></span><span><ChannelTag channel={o.channel}/>{o.feesPending&&<small className="cmv-pending"> · taxa pendente</small>}</span><span>{o.quantity}</span><span>{money(o.revenue)}</span><span>{money(o.cost)}</span><span>{money(o.commission)}</span><span>{money(o.freight)}</span><span>{money(o.discount)}</span><span>{money(o.tax)}</span><span>{money(o.netPayout)}</span><span><strong>{money(o.result)}</strong><small className={`margin-pill ${o.marginStatus}`}>{o.marginStatus==="desconhecida"?"desconhecida":pct(o.margin)}</small>{o.marginConfidence==="provisoria"&&<small className="rentab-provisional">provisória</small>}</span></div>)}</div>:<div className="cmv-empty"><span>▥</span><strong>{items.length?"Nenhum item corresponde a este filtro":status?.connected?"Pronto para a primeira sincronização":"Nenhuma venda carregada"}</strong><p>{items.length?"Clique em \"Todos\" para limpar o filtro rápido acima.":status?.connected?"Clique em Sincronizar vendas para importar os dados do Bling.":"Configure e autorize o Bling para calcular CMV e margem."}</p></div>}</section>
 </>:view==="produtos"?<>
  <section className="cmv-kpis">{[["FATURAMENTO LÍQUIDO",totals.revenue],["CMV",totals.cmv],["LUCRO BRUTO",totals.profit],["MARGEM",totals.margin]].map(([label,value],i)=><article className="panel" key={String(label)}><span>{label}</span><strong>{i===3?pct(Number(value)):money(Number(value))}</strong><small>{i===0?"vendas − descontos − devoluções":i===1?"quantidade × custo histórico":i===2?"faturamento líquido − CMV":"lucro bruto ÷ faturamento líquido"}</small></article>)}</section>
  <section className="panel cmv-table"><div className="table-head"><div><strong>Rentabilidade por produto</strong><span> · custo histórico priorizado</span></div><div className="rentab-head-actions"><label className="rentab-toggle"><input type="checkbox" checked={byChannel} onChange={e=>setByChannel(e.target.checked)}/> Consolidar por canal</label><button className="secondary" disabled={!sortedProducts.length} onClick={exportExcel}>⇩ Exportar Excel</button></div></div><div className={byChannel?"cmv-columns rentab-by-channel-head":"cmv-columns"}>{(byChannel?[["product_name","Produto / SKU"],["channel","Canal"],["quantity","Qtd."],["revenue","Faturamento"],["cmv","CMV"],["profit","Lucro bruto"],["margin","Margem"],["markup","Markup"]]:[["product_name","Produto / SKU"],["quantity","Qtd."],["revenue","Faturamento"],["cmv","CMV"],["profit","Lucro bruto"],["margin","Margem"],["markup","Markup"]]).map(([key,label])=><span key={key} onClick={()=>toggleProductSort(key)}>{label}{productSort.key===key?(productSort.dir===1?" ▲":" ▼"):""}</span>)}</div>{sortedProducts.length?<div>{sortedProducts.map(p=><div className={byChannel?"cmv-columns rentab-by-channel-head dark-cells":"cmv-columns dark-cells"} key={`${p.product_id}-${p.sku}-${byChannel?(p as ProductByChannel).channel:""}`}><span><strong>{p.product_name}</strong><small>{p.sku||"Sem SKU"}{p.costEstimated?" · custo atual/estimado":""}</small></span>{byChannel&&<span><ChannelTag channel={(p as ProductByChannel).channel}/></span>}<span>{p.quantity}</span><span>{money(p.revenue)}</span><span>{money(p.cmv)}</span><span>{money(p.profit)}</span><span>{(byChannel?(p as ProductByChannel).costAbsent:p.cmv<=0)?<small className="rentab-diagnosis">dado insuficiente</small>:`${p.margin.toFixed(1).replace(".",",")}%`}</span><span>{p.markup?p.markup.toFixed(2).replace(".",","):"—"}</span></div>)}</div>:<div className="cmv-empty"><span>▥</span><strong>{status?.connected?"Pronto para a primeira sincronização":"Nenhuma venda carregada"}</strong><p>{status?.connected?"Clique em Sincronizar vendas para importar os dados do Bling.":"Configure e autorize o Bling para calcular CMV e margem."}</p></div>}</section>
 </>:view==="alertas"?<>
  <div className="cost-note"><strong>Alertas e ações — leitura</strong><p>Lista derivada do relatório carregado, sem gravar nada. A fila operacional (investigar, aprovar, trilha auditável, integração com o OpenClaw) é a Entrega 2.</p></div>
  <section className="panel cmv-table"><div className="table-head"><strong>Itens que pedem atenção</strong><span> · {riskItems.length} de {items.length} no período</span></div><div className="cmv-columns items-columns"><span>Produto / SKU</span><span>Pedido</span><span>Canal</span><span>Resultado</span><span>Diagnóstico</span></div>{riskItems.length?<div>{riskItems.map(o=><div className="cmv-columns items-columns dark-cells" key={`${o.sale_id}-${o.item_id}`}><span><strong>{o.product_name}</strong><small>{o.sku||"Sem SKU"}</small></span><span><strong>{o.channel_order_ref&&o.channel_order_ref!=="-"?o.channel_order_ref:o.sale_id}</strong><small>{o.sale_date}</small></span><span><ChannelTag channel={o.channel}/></span><span><strong>{money(o.result)}</strong><small className={`margin-pill ${o.marginStatus}`}>{o.marginStatus==="desconhecida"?"desconhecida":pct(o.margin)}</small></span><span className="rentab-diagnosis">{diagnose(o)}</span></div>)}</div>:<div className="cmv-empty"><span>✓</span><strong>Nenhum item pedindo atenção no período</strong><p>Margem, custo e taxas aparentam estar em ordem para os filtros atuais.</p></div>}</section>
 </>:view==="dre"?<>
  {!dre?<div className="cmv-empty"><span>▥</span><strong>Carregando DRE…</strong><p>Se for a primeira vez, clique em "↻ Despesas (DRE)" pra sincronizar as contas a pagar do Bling.</p></div>:<>
  <section className="cmv-kpis">{[["RECEITA BRUTA",dre.receitaBruta,"money"],["LUCRO BRUTO",dre.lucroBruto,"money"],["LUCRO LÍQUIDO",dre.lucroLiquido,"money"],["MARGEM LÍQUIDA",dre.margemLiquida,"pct"]].map(([label,value,kind])=><article className="panel" key={String(label)}><span>{label}</span><strong>{kind==="pct"?pct(Number(value)):money(Number(value))}</strong></article>)}</section>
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
  <div className="import-note"><strong>Por que configurar o imposto aqui</strong><p>Nem o Bling nem as APIs da Shopee/Mercado Livre trazem a alíquota de imposto da venda — defina abaixo o % que sai do faturamento em cada canal, além da margem mínima (alerta vermelho) e ideal (verde) usadas para colorir o resultado por item. A referência de piso 10%/alvo 15% proposta na OS é apenas sugestão — nenhum valor é gravado automaticamente.</p></div>
  <section className="panel" style={{padding:20}}>
   <form onSubmit={saveMargin} className="margin-form">
    <label>Canal<select name="channel" required><option value="">Selecione…</option><option value="geral">Regra geral (todos)</option>{filters.channels.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
    <label>Imposto %<input name="taxRate" type="number" step="0.01" min="0" placeholder="ex: 6"/></label>
    <label>Margem mínima %<input name="marginMin" type="number" step="0.01" placeholder="ex: 10"/></label>
    <label>Margem ideal %<input name="marginIdeal" type="number" step="0.01" placeholder="ex: 20"/></label>
    {marginError&&<div className="form-error">{marginError}</div>}
    <button className="primary" disabled={marginBusy}>{marginBusy?"Salvando…":"Salvar"}</button>
   </form>
   <div className="margin-list">{margins.length?margins.map(m=><div className="margin-row" key={m.channel}><span><strong>{m.channel==="geral"?"Regra geral":m.channel}</strong></span><span>Imposto {m.tax_rate}%</span><span>Mínima {m.margin_min}%</span><span>Ideal {m.margin_ideal}%</span><button className="secondary" onClick={()=>deleteMargin(m.channel)}>Remover</button></div>):<p className="import-note">Nenhum canal configurado ainda — o imposto ficará 0% até você adicionar.</p>}</div>
  </section>
  <div className="cost-note"><strong>Em preparação (Entrega 2)</strong><p>Diagnóstico automático, simulação de cenário, fila de investigação/aprovação com trilha auditável e integração com o OpenClaw. Nenhuma dessas automações grava ou decide nada nesta etapa.</p></div>
 </>}
 <div className="cost-note"><strong>Como o custo será tratado</strong><p>O relatório usará primeiro o custo registrado na época da venda. Quando ele não existir, usará o custo atual do produto (ou, pra kits, a soma dos componentes) como estimativa. Se o produto nunca teve custo cadastrado no Bling, "Recalcular custos" também busca o preço da última compra no histórico de notas de entrada. Continua zerado só quem nunca foi comprado no Bling — nesse caso a margem aparece como "desconhecida", nunca como saudável.</p></div>
 {settings&&<div className="modal-wrap"><div className="modal"><div className="modal-head"><h2>Configurar aplicativo Bling</h2><button onClick={()=>setSettings(false)}>×</button></div><div className="import-note"><strong>URL de redirecionamento</strong><code>{status?.callbackUrl||`${location.origin}/api/marketplaces/bling/callback`}</code><p>Cadastre esta URL exatamente igual no aplicativo criado no Bling.</p></div><form onSubmit={save}><label>Client ID<input name="clientId" required autoComplete="off" defaultValue={status?.clientId||""}/></label><label>Client Secret<input name="clientSecret" type="password" required autoComplete="new-password"/></label>{error&&<div className="form-error">{error}</div>}<div className="modal-actions"><button type="button" className="secondary" onClick={()=>setSettings(false)}>Cancelar</button><button className="primary" disabled={busy}>{busy?"Salvando…":"Salvar com segurança"}</button></div></form></div></div>}
 </div>
}
