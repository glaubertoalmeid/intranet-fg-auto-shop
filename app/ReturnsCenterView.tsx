"use client";
// FG-CL-004, Missão 3 — Central de Devoluções. Consome os conectores somente-leitura de
// DEV-01 (/api/marketplaces/mercado-livre/returns e /api/marketplaces/shopee/returns) e
// renderiza integrado à intranet existente, reaproveitando os padrões visuais já usados em
// CmvReportView/ComercialView (.cmv-area, .panel, .market-badge, .status-badge).
//
// Visual V2 (08/12/2026) — implementa o design aprovado em FG-DESIGN-SYSTEM-V1 (pacote entregue
// por Glauber/ChatGPT Work), reaproveitando ícones/badges/modal já existentes na intranet em vez
// da biblioteca de ícones SVG do protótipo de referência. Diferenças documentadas em relação ao
// protótipo literal: (1) o painel de detalhe é inline lado a lado no desktop e vira sheet/tela
// cheia só abaixo de 1100/760px — igual ao protótipo, mas aqui reaproveita os mesmos <span> do
// desktop via CSS, sem duplicar JSX; (2) a tabela mostra as mesmas 5 colunas do protótipo
// (pedido/devolução, status, prazo, valor, financeiro) — checkpoint logístico e última
// observação continuam disponíveis no painel de detalhe, não foram removidos, só não repetidos
// na lista; (3) KPIs e a faixa de urgência refletem os filtros de marketplace/prazo/recebimento/
// financeiro mas NÃO mudam ao trocar de aba de status — só a lista abaixo muda — pra não dar a
// falsa impressão de que o indicador muda de valor junto com a navegação de abas; (4) Período e
// "status bruto do provedor" continuam exigindo o botão "Aplicar" pra refazer a consulta real
// (são parâmetros de servidor, não filtros client-side).
//
// Princípios obrigatórios desta tela (vindos do próprio pedido da Missão 3): nunca mostrar
// "0 devoluções" quando a consulta estiver indisponível — isso é "—", não zero; um status
// encerrado no marketplace não é prova de recebimento físico nem de conciliação financeira
// (physical_receipt e financial.reconciled continuam o que os conectores já devolvem, nunca
// reinterpretados aqui); dados simulados só aparecem com rótulo visível de que são simulados.
import {useEffect,useMemo,useState} from "react";
import type {ReturnCase} from "../lib/returns-mapping";
import type {Coverage,ConnectorResult} from "../lib/returns-client";
import {MAX_PAGES_PER_PLATFORM,mergeMlPages,mergeShopeePages,nextMlPage,nextShopeePage,synthesizeUnavailableCoverage,isCaseOpen} from "../lib/returns-client";

const money=(v:number,currency="BRL")=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:currency||"BRL"}).format(v||0);
const fmtDate=(iso:string|null)=>iso?new Date(iso).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}):"—";
const DAY=86400000;

// Fixtures de desenvolvimento — NUNCA reais, ids claramente fictícios, só pra testar a
// interface sem depender de tokens de produção conectados. Ligadas só por ação explícita do
// usuário (botão "Carregar exemplo simulado"); nunca carregadas por padrão.
const SIMULATED_CASES:ReturnCase[]=[
 {case_key:"shopee:SIMULADO:RET-SIM-001",platform:"shopee",account_id:"SIMULADO",return_id:"RET-SIM-001",
  order_ids:["PED-SIM-9001"],parcel_ids:["RNSIM001"],provider_status:"PROCESSING",
  logistics_status:"needs_logistics",in_transit:null,
  deadlines:[{at:new Date(Date.now()+2*DAY).toISOString(),actor:"seller",kind:"return_seller_due_date",source_field:"return_seller_due_date"}],
  // physical_receipt sempre "unknown" — a FG Auto Shop não tem confirmação interna; o checkpoint
  // logístico do marketplace é um campo separado (ver logistics_checkpoint).
  physical_receipt:{status:"unknown",confirmed_at:null,evidence_ref:null},
  logistics_checkpoint:{status:"pending_inbound",source_field:"is_arrived_at_warehouse (simulado)"},
  financial:{currency:"BRL",refund_amount:"189.90",seller_compensation:"PENDING_REQUEST",reconciled:null},
  source:"simulado",observed_at:new Date().toISOString(),intervention:[],raw:{}},
 {case_key:"mercado_livre:SIMULADO:5900000001",platform:"mercado_livre",account_id:"SIMULADO",return_id:"5900000001",
  order_ids:["PED-SIM-9002"],parcel_ids:[],claim_ids:["5900000001"],provider_status:"opened",
  logistics_status:"shipped",in_transit:null,
  deadlines:[{at:new Date(Date.now()-1*DAY).toISOString(),actor:"seller",kind:"send_message_to_complainant",source_field:"players[].available_actions[].due_date"}],
  physical_receipt:{status:"unknown",confirmed_at:null,evidence_ref:null},
  logistics_checkpoint:{status:null,source_field:null},
  financial:{currency:null,refund_amount:null,seller_compensation:null,reconciled:null},
  source:"simulado",observed_at:new Date().toISOString(),intervention:[],raw:{}},
];
const SIMULATED_COVERAGE:Coverage[]=[
 {platform:"shopee",account_id:"SIMULADO",status:"complete",open_returns_total:1,source:"simulado",window:null,limitations:["DADOS SIMULADOS — não reflete a loja Shopee real."]},
 {platform:"mercado_livre",account_id:"SIMULADO",status:"complete",open_returns_total:1,source:"simulado",window:null,limitations:["DADOS SIMULADOS — não reflete a conta Mercado Livre real."]},
];

type Tab="todos"|"vencido"|"proximo"|"acompanhamento"|"concluidos";
const TABS:[Tab,string][]=[["todos","Todos"],["vencido","Vencidos"],["proximo","Próx. 3 dias"],["acompanhamento","Em acompanhamento"],["concluidos","Concluídos"]];

export default function ReturnsCenterView(){
 const [periodDays,setPeriodDays]=useState(30);
 const [platformFilter,setPlatformFilter]=useState<"todos"|"shopee"|"mercado_livre">("todos");
 const [status,setStatus]=useState("");
 const [search,setSearch]=useState("");
 const [tab,setTab]=useState<Tab>("todos");
 const [moreFilters,setMoreFilters]=useState(false);
 const [physicalFilter,setPhysicalFilter]=useState<"todos"|ReturnCase["physical_receipt"]["status"]>("todos");
 const [financialFilter,setFinancialFilter]=useState<"todos"|"com_valor"|"sem_valor">("todos");

 const [loading,setLoading]=useState(true);
 const [coverage,setCoverage]=useState<Coverage[]>([]);
 const [cases,setCases]=useState<ReturnCase[]>([]);
 const [requestErrors,setRequestErrors]=useState<string[]>([]);
 // CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 8) — horário da TENTATIVA (toda chamada,
 // tenha ela sucesso ou não) separado do horário da última ATUALIZAÇÃO bem-sucedida (só quando a
 // tela de fato trocou os dados exibidos). Antes um único `lastLoadedAt` era sempre atualizado,
 // mesmo numa tentativa que falhou e manteve dados antigos em tela sob "Dados desatualizados".
 const [lastAttemptAt,setLastAttemptAt]=useState<string|null>(null);
 const [lastSuccessAt,setLastSuccessAt]=useState<string|null>(null);
 const [staleAfterError,setStaleAfterError]=useState(false);
 const [simulated,setSimulated]=useState(false);
 const [detail,setDetail]=useState<ReturnCase|null>(null);
 // Reclamações do Mercado Livre consultadas que não eram devolução efetiva (outro tipo de
 // reclamação) — diferenciação explícita de "reclamações" vs. "devoluções encontradas" (revisão
 // ChatGPT Work, 08/12/2026, item 5).
 const [claimsWithoutReturnSkipped,setClaimsWithoutReturnSkipped]=useState(0);

 async function fetchAllMlPages(dateFrom:string,dateTo:string,statusParam:string){
  const limit=100;
  let offset=0;
  const pages:ConnectorResult[]=[];
  for(let i=0;i<MAX_PAGES_PER_PLATFORM;i++){
   const res=await fetch(`/api/marketplaces/mercado-livre/returns?dateFrom=${encodeURIComponent(dateFrom)}&dateTo=${encodeURIComponent(dateTo)}&offset=${offset}&limit=${limit}${statusParam?`&status=${encodeURIComponent(statusParam)}`:""}`)
   .then(r=>r.json() as Promise<ConnectorResult>)
   .catch(():ConnectorResult=>({ok:false,error:"Falha de rede ao consultar o Mercado Livre."}));
   pages.push(res);
   const next=nextMlPage(res,offset,limit);
   if(next===null)break;
   offset=next;
  }
  return mergeMlPages(pages);
 }

 async function fetchAllShopeePages(from:number,to:number,statusParam:string){
  let curTo=to,curPage=0;
  const pages:ConnectorResult[]=[];
  for(let i=0;i<MAX_PAGES_PER_PLATFORM;i++){
   const res=await fetch(`/api/marketplaces/shopee/returns?from=${from}&to=${curTo}&page=${curPage}${statusParam?`&status=${encodeURIComponent(statusParam)}`:""}`)
   .then(r=>r.json() as Promise<ConnectorResult>)
   .catch(():ConnectorResult=>({ok:false,error:"Falha de rede ao consultar a Shopee."}));
   pages.push(res);
   const next=nextShopeePage(res);
   if(next===null)break;
   curTo=next.to;curPage=next.page;
  }
  return mergeShopeePages(pages);
 }

 async function load(){
  if(simulated)return;
  setLoading(true);
  setLastAttemptAt(new Date().toISOString());
  const to=new Date(),from=new Date(Date.now()-periodDays*DAY);
  const toIsoOffset=(d:Date)=>d.toISOString().replace("Z","+00:00");
  const [mlResult,shopeeResult]=await Promise.all([
   fetchAllMlPages(toIsoOffset(from),toIsoOffset(to),status),
   fetchAllShopeePages(Math.floor(from.getTime()/1000),Math.floor(to.getTime()/1000),status),
  ]);
  const errors:string[]=[];
  const nextCoverage:Coverage[]=[];
  const nextCases:ReturnCase[]=[];
  let claimsSkippedTotal=0;
  // CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 2) — antes, uma plataforma cuja consulta
  // falhasse por completo simplesmente não entrava em `coverage`, deixando os cálculos de
  // cobertura consolidada (allComplete/anyIncomplete/allUnavailable, mais abaixo) raciocinarem só
  // sobre a plataforma que sobrou. Agora toda plataforma sempre tem uma entrada — real ou
  // sintetizada como "unavailable" — nunca é omitida.
  if(mlResult){nextCoverage.push(mlResult.coverage);nextCases.push(...mlResult.cases);claimsSkippedTotal+=mlResult.claimsSkipped}
  else{errors.push("Falha ao consultar o Mercado Livre.");nextCoverage.push(synthesizeUnavailableCoverage("mercado_livre","mercado_livre.post-purchase"))}
  if(shopeeResult){nextCoverage.push(shopeeResult.coverage);nextCases.push(...shopeeResult.cases)}
  else{errors.push("Falha ao consultar a Shopee.");nextCoverage.push(synthesizeUnavailableCoverage("shopee","shopee.get_return_list"))}

  // Erro total com dados antigos em tela: mantém o que já estava mostrado e avisa, em vez de
  // apagar silenciosamente (regra "não presumir ausência de devolução por falha de consulta").
  if(errors.length&&cases.length){setStaleAfterError(true)}else{
   setStaleAfterError(false);
   setCoverage(nextCoverage);
   setCases(nextCases);
   setClaimsWithoutReturnSkipped(claimsSkippedTotal);
  }
  // "Atualização bem-sucedida" (item 8) exige que PELO MENOS UMA plataforma tenha de fato
  // respondido com cobertura — uma tentativa em que as duas falharam por completo (ambas
  // sintetizadas como "unavailable") atualiza a tela pra refletir esse estado real, mas não é em
  // si uma atualização "bem-sucedida"; só a tentativa (lastAttemptAt) avança nesse caso.
  if(mlResult||shopeeResult)setLastSuccessAt(new Date().toISOString());
  setRequestErrors(errors);
  setLoading(false);
 }
 useEffect(()=>{load()},[periodDays,simulated]); // eslint-disable-line react-hooks/exhaustive-deps

 function toggleSimulated(){
  setSimulated(v=>{
   const next=!v;
   if(next){
    setCoverage(SIMULATED_COVERAGE);setCases(SIMULATED_CASES);setRequestErrors([]);setStaleAfterError(false);
    setClaimsWithoutReturnSkipped(0);
    const now=new Date().toISOString();
    setLastAttemptAt(now);setLastSuccessAt(now);setLoading(false);
   }else{
    // CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 1) — ao SAIR do modo simulado, limpa tudo
    // que vinha dele. Antes, este ramo não fazia nada: se o load() real seguinte falhasse,
    // staleAfterError exibiria os CASOS SIMULADOS sob "Dados desatualizados" sem nenhuma
    // identificação de que eram simulados (o rótulo "DADOS SIMULADOS" depende de `simulated`,
    // que já teria virado false).
    setCoverage([]);setCases([]);setRequestErrors([]);setStaleAfterError(false);
    setClaimsWithoutReturnSkipped(0);setLastAttemptAt(null);setLastSuccessAt(null);setLoading(true);
   }
   return next;
  });
 }

 useEffect(()=>{
  function onKeyDown(e:KeyboardEvent){if(e.key==="Escape")setDetail(null)}
  document.addEventListener("keydown",onKeyDown);
  return ()=>document.removeEventListener("keydown",onKeyDown);
 },[]);

 const now=Date.now();
 const isOverdue=(c:ReturnCase)=>c.deadlines.some(d=>new Date(d.at).getTime()<now);
 const isDueSoon=(c:ReturnCase)=>c.deadlines.some(d=>{const t=new Date(d.at).getTime();return t>=now&&t<=now+3*DAY});
 const matchTab=(c:ReturnCase,t:Tab)=>t==="todos"
  ||(t==="vencido"&&isOverdue(c))
  ||(t==="proximo"&&isDueSoon(c))
  ||(t==="acompanhamento"&&isCaseOpen(c)&&!isOverdue(c)&&!isDueSoon(c))
  ||(t==="concluidos"&&!isCaseOpen(c));

 // `baseFiltered` aplica marketplace/pesquisa/recebimento/financeiro — tudo MENOS a aba de
 // status. KPIs e a faixa de urgência usam este conjunto (não mudam ao trocar de aba); a aba
 // filtra só a lista abaixo, igual ao protótipo de referência.
 const baseFiltered=useMemo(()=>cases.filter(c=>{
  if(platformFilter!=="todos"&&c.platform!==platformFilter)return false;
  if(search.trim()){
   const needle=search.trim().toLowerCase();
   const haystack=[...c.order_ids,...(c.claim_ids||[]),c.return_id].join(" ").toLowerCase();
   if(!haystack.includes(needle))return false;
  }
  if(physicalFilter!=="todos"&&c.physical_receipt.status!==physicalFilter)return false;
  if(financialFilter==="com_valor"&&!c.financial.refund_amount&&!c.financial.seller_compensation)return false;
  if(financialFilter==="sem_valor"&&(c.financial.refund_amount||c.financial.seller_compensation))return false;
  return true;
 }),[cases,platformFilter,search,physicalFilter,financialFilter]);

 const filtered=useMemo(()=>baseFiltered.filter(c=>matchTab(c,tab)),[baseFiltered,tab,now]); // eslint-disable-line react-hooks/exhaustive-deps

 // CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 3) — a versão anterior declarava "ausência
 // de devolução confirmada" bastando QUALQUER plataforma ter cobertura (.some), mesmo que a
 // plataforma selecionada no filtro estivesse indisponível/parcial, e considerava TODA a
 // `coverage`, não só a(s) plataforma(s) que o usuário de fato está vendo. Agora a avaliação é
 // restrita à(s) plataforma(s) selecionada(s) (relevantCoverage) e exige cobertura "complete" em
 // TODAS elas antes de declarar ausência consolidada — "parcial" ou "indisponível" em qualquer
 // plataforma relevante nunca permite afirmar "zero devoluções", só "cobertura incompleta".
 const relevantCoverage=platformFilter==="todos"?coverage:coverage.filter(c=>c.platform===platformFilter);
 const allComplete=relevantCoverage.length>0&&relevantCoverage.every(c=>c.status==="complete");
 const anyIncomplete=relevantCoverage.some(c=>c.status==="partial"||c.status==="unavailable");
 const allUnavailable=relevantCoverage.length>0&&relevantCoverage.every(c=>c.status==="unavailable");
 const hasAnyData=relevantCoverage.some(c=>c.status==="complete"||c.status==="partial");
 const dash=(n:number)=>hasAnyData?String(n):"—";

 const kpis=useMemo(()=>{
  const withLogistics=baseFiltered.filter(c=>c.logistics_status).length;
  const physicalUnconfirmed=baseFiltered.filter(c=>c.physical_receipt.status!=="confirmed").length;
  const overdue=baseFiltered.filter(isOverdue).length;
  const dueSoon=baseFiltered.filter(isDueSoon).length;
  const urgent=baseFiltered.filter(c=>isOverdue(c)||isDueSoon(c)).length;
  // Indicadores "desconhecido" (revisão ChatGPT Work, 08/12/2026, item 9) — nunca presumir
  // logística/prazo resolvido quando o provedor simplesmente não informou nada.
  const deadlineUnknown=baseFiltered.filter(c=>c.deadlines.length===0).length;
  const logisticsUnknown=baseFiltered.length-withLogistics;
  // Devoluções abertas vs. total encontrado no recorte (item 5) — ver isCaseOpen em
  // lib/returns-client.ts para a regra por plataforma (ML binário opened/closed; Shopee
  // heurística conservadora sobre o enum documentado).
  const open=baseFiltered.filter(isCaseOpen).length;
  const withMoney=baseFiltered.filter(c=>c.financial.refund_amount||c.financial.seller_compensation).length;
  const byCurrency=new Map<string,number>();
  for(const c of baseFiltered){
   const amount=Number(c.financial.refund_amount);
   if(!amount)continue;
   const currency=c.financial.currency||"BRL";
   byCurrency.set(currency,(byCurrency.get(currency)||0)+amount);
  }
  return {total:baseFiltered.length,open,withLogistics,logisticsUnknown,physicalUnconfirmed,overdue,dueSoon,urgent,deadlineUnknown,withMoney,byCurrency};
 },[baseFiltered,now]); // eslint-disable-line react-hooks/exhaustive-deps

 return <div className="cmv-area returns-area">
  <header className="returns-v2-head">
   <div><p className="eyebrow">CENTRAL DE DEVOLUÇÕES</p><h1>Central de Devoluções</h1><p>Mercado Livre e Shopee · leitura somente — nenhuma operação de escrita nos marketplaces.</p></div>
   <div className="returns-v2-connections">
    {coverage.map(c=><span className="returns-v2-connection" key={c.platform}><i className={`dot ${c.status}`}/>{c.platform==="shopee"?"Shopee":"Mercado Livre"} — {c.status==="complete"?"completo":c.status==="partial"?"parcial":"indisponível"}</span>)}
    <span className="returns-v2-sync">{lastSuccessAt?<>Atualizado em {fmtDate(lastSuccessAt)}</>:<>Nenhuma atualização bem-sucedida ainda</>}{lastAttemptAt&&lastAttemptAt!==lastSuccessAt&&<> · última tentativa {fmtDate(lastAttemptAt)}{staleAfterError?" (falhou)":""}</>}</span>
    <button className="primary" onClick={load} disabled={simulated||loading}>{loading?"Atualizando…":"Atualizar agora"}</button>
   </div>
  </header>

  {import.meta.env.DEV&&<section className="returns-dev-toggle">
   <button className={simulated?"secondary active":"secondary"} onClick={toggleSimulated}>{simulated?"Sair do modo simulado":"Carregar exemplo simulado (desenvolvimento)"}</button>
   {simulated&&<span className="returns-sim-flag">DADOS SIMULADOS — não reflete lojas reais, só para testar a interface</span>}
  </section>}

  <section className="returns-v2-hero">
   <div className="returns-v2-hero-icon" aria-hidden="true">⦿</div>
   <div className="returns-v2-hero-num">{dash(kpis.urgent)}</div>
   <div><h2>caso(s) pedem ação agora</h2><p>Vencidos ou vencendo em até 3 dias · casos observados</p></div>
  </section>

  <section className="returns-v2-kpis" aria-label="Indicadores">
   <article className="returns-v2-kpi"><strong>{dash(kpis.total)}</strong><small>devoluções no recorte</small></article>
   <article className="returns-v2-kpi"><strong>{dash(kpis.open)}</strong><small>abertas</small></article>
   <article className="returns-v2-kpi danger"><strong>{dash(kpis.overdue)}</strong><small>prazos vencidos</small></article>
   <article className="returns-v2-kpi warn"><strong>{dash(kpis.dueSoon)}</strong><small>prazos próximos (3 dias)</small></article>
   <article className="returns-v2-kpi"><strong>{dash(kpis.physicalUnconfirmed)}</strong><small>recebimento físico não confirmado</small></article>
   <article className="returns-v2-kpi"><strong>{dash(kpis.withMoney)}</strong><small>a conciliar financeiramente</small></article>
   <article className="returns-v2-kpi"><strong>{dash(kpis.deadlineUnknown)}</strong><small>prazo desconhecido</small></article>
   <article className="returns-v2-kpi"><strong>{dash(kpis.logisticsUnknown)}</strong><small>logística desconhecida</small></article>
   <article className="returns-v2-kpi money"><strong>{hasAnyData?(Array.from(kpis.byCurrency.entries()).map(([cur,v])=>money(v,cur)).join(" + ")||money(0)):"—"}</strong><small>valor envolvido</small></article>
  </section>

  <section className="returns-v2-filters">
   <select value={platformFilter} onChange={e=>setPlatformFilter(e.target.value as typeof platformFilter)} aria-label="Marketplace"><option value="todos">Todos os marketplaces</option><option value="mercado_livre">Mercado Livre</option><option value="shopee">Shopee</option></select>
   <select value={physicalFilter} onChange={e=>setPhysicalFilter(e.target.value as typeof physicalFilter)} aria-label="Recebimento físico"><option value="todos">Qualquer recebimento</option><option value="unknown">Desconhecido</option><option value="pending_confirmation">Pendente</option><option value="confirmed">Confirmado</option><option value="disputed">Em disputa</option></select>
   <label className="returns-v2-search"><span aria-hidden="true">⌕</span><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Buscar pedido, devolução ou claim" aria-label="Buscar pedido, devolução ou claim"/></label>
   <button className="secondary" onClick={()=>setMoreFilters(v=>!v)} aria-expanded={moreFilters}>Mais filtros</button>
  </section>

  {moreFilters&&<section className="returns-v2-filters-more">
   <label>Período<select value={periodDays} onChange={e=>setPeriodDays(Number(e.target.value))}><option value={15}>Últimos 15 dias</option><option value={30}>Últimos 30 dias</option><option value={60}>Últimos 60 dias</option></select></label>
   <label>Status bruto do provedor<input value={status} onChange={e=>setStatus(e.target.value)} placeholder="ex.: opened, CANCELLED"/></label>
   <label>Situação financeira<select value={financialFilter} onChange={e=>setFinancialFilter(e.target.value as typeof financialFilter)}><option value="todos">Todas</option><option value="com_valor">Com valor/compensação</option><option value="sem_valor">Sem valor informado</option></select></label>
   <button className="secondary" onClick={load} disabled={simulated||loading}>Aplicar</button>
   <span className="returns-v2-apply-note">Período e status bruto são parâmetros da consulta real — exigem clique em &ldquo;Aplicar&rdquo; para refazer a busca aos marketplaces.</span>
  </section>}

  <section className="returns-coverage">
   {coverage.map(c=><div className={`returns-coverage-row status-${c.status}`} key={c.platform}>
    <span className={`market-badge ${c.platform==="shopee"?"shopee":"ml"}`}>{c.platform==="shopee"?"S":"ML"}</span>
    <div><strong>{c.platform==="shopee"?"Shopee":"Mercado Livre"}</strong>
     <span>{c.status==="complete"?"Cobertura completa no recorte":c.status==="partial"?"Cobertura parcial":"Integração indisponível"} · {c.open_returns_total!==null?`${c.open_returns_total} no total informado pelo provedor`:"total desconhecido"}</span>
     {c.platform==="mercado_livre"&&claimsWithoutReturnSkipped>0&&<p className="returns-claims-note">{claimsWithoutReturnSkipped} reclamação(ões) consultada(s) no total não eram devolução efetiva (outro tipo de reclamação) — excluídas desta lista e da contagem acima.</p>}
     {c.limitations.length>0&&<ul>{c.limitations.map((l,i)=><li key={i}>{l}</li>)}</ul>}
    </div>
   </div>)}
   {requestErrors.length>0&&<div className="returns-coverage-row status-unavailable"><span className="market-badge">!</span><div><strong>{staleAfterError?"Dados desatualizados":"Erro de consulta"}</strong><ul>{requestErrors.map((e,i)=><li key={i}>{e}</li>)}</ul></div></div>}
  </section>

  <nav className="returns-v2-tabs" role="tablist" aria-label="Filtrar por status">
   {TABS.map(([t,label])=><button key={t} type="button" role="tab" className={t===tab?"returns-v2-tab active":"returns-v2-tab"} aria-pressed={t===tab} aria-selected={t===tab} onClick={()=>setTab(t)}>{label} <b>{baseFiltered.filter(c=>matchTab(c,t)).length}</b></button>)}
  </nav>

  <section className={detail?"returns-v2-operation":"returns-v2-operation no-detail"}>
   <div className="returns-v2-list panel">
    <div className="returns-v2-columns"><span>Pedido / devolução</span><span>Status</span><span>Prazo</span><span>Valor</span><span>Situação financeira</span><span/></div>
    {loading?<div className="loading">Carregando…</div>
     :filtered.length?filtered.map(c=>{
      const nextDeadlineObj=c.deadlines.slice().sort((a,b)=>a.at.localeCompare(b.at))[0]||null;
      const overdue=nextDeadlineObj&&new Date(nextDeadlineObj.at).getTime()<now;
      const soon=!overdue&&nextDeadlineObj&&isDueSoon(c);
      const primaryId=c.order_ids[0]||c.return_id;
      const secondaryId=c.order_ids[0]?c.return_id:null;
      return <button className={overdue?"returns-v2-row overdue":"returns-v2-row"} key={c.case_key} onClick={()=>setDetail(c)} aria-pressed={detail?.case_key===c.case_key}>
       <span className="returns-v2-order"><span className={`market-badge ${c.platform==="shopee"?"shopee":"ml"}`}>{c.platform==="shopee"?"S":"ML"}</span><span><strong>{primaryId}</strong>{secondaryId&&<small>{secondaryId}</small>}</span></span>
       <span className="returns-v2-status"><span className="status-badge">{c.provider_status||"—"}</span></span>
       <span className={overdue?"returns-v2-date overdue":soon?"returns-v2-date soon":"returns-v2-date"}>{nextDeadlineObj?fmtDate(nextDeadlineObj.at):"Prazo desconhecido"}{nextDeadlineObj&&<small>{overdue?"Vencido":soon?"Vence em até 3 dias":""} · ação do {actorLabel[nextDeadlineObj.actor]}</small>}</span>
       <span className="returns-v2-value">{c.financial.refund_amount?money(Number(c.financial.refund_amount),c.financial.currency||"BRL"):"—"}</span>
       <span className="returns-v2-financial"><span className={`returns-v2-pill ${financialTone(c)}`}>{c.financial.seller_compensation||(c.financial.reconciled?"Conferido":"Desconhecido")}</span></span>
       <span className="returns-v2-arrow" aria-hidden="true">›</span>
      </button>;
     })
     :allComplete?<div className="cmv-empty"><span>↩</span><strong>Nenhuma devolução encontrada com cobertura confirmada</strong><p>A consulta foi concluída no recorte atual, para {platformFilter==="todos"?"todas as plataformas selecionadas":"a plataforma selecionada"}, e não retornou casos — isto é diferente de "consulta indisponível" ou "cobertura incompleta".</p></div>
     :allUnavailable?<div className="cmv-empty"><span>⚠</span><strong>Integração indisponível</strong><p>Nenhum dos conectores relevantes retornou cobertura confirmada. Conecte as contas em Comercial → marketplaces antes de confiar neste painel.</p></div>
     :anyIncomplete?<div className="cmv-empty"><span>⚠</span><strong>Cobertura incompleta — não é possível confirmar ausência de devoluções</strong><p>Pelo menos uma plataforma selecionada está com cobertura parcial ou indisponível (ver painel de cobertura acima). Zero casos aqui NÃO significa zero devoluções reais — só que a consulta não terminou ou falhou parcialmente.</p></div>
     :<div className="cmv-empty"><span>⚠</span><strong>Erro de consulta</strong><p>Não foi possível confirmar se há devoluções — ver mensagens de erro acima.</p></div>}
    <div className="returns-v2-listfoot">{filtered.length} de {baseFiltered.length} casos observados · {simulated?"Dados simulados":"Dados reais"} · {allComplete?"Cobertura completa":allUnavailable?"Cobertura indisponível":anyIncomplete?"Cobertura parcial":"Cobertura desconhecida"}</div>
   </div>

   {detail&&<aside className="returns-v2-detail panel" aria-label="Detalhes da devolução">
    <div className="returns-v2-detail-head"><span>Detalhes da devolução</span><button onClick={()=>setDetail(null)} aria-label="Fechar detalhes">×</button></div>
    <div className="returns-v2-detail-body">
     <div className="returns-v2-detail-order"><span className={`market-badge ${detail.platform==="shopee"?"shopee":"ml"}`}>{detail.platform==="shopee"?"S":"ML"}</span><div><h2>{detail.order_ids[0]||detail.return_id}</h2><small>{detail.return_id}</small></div><span className="status-badge">{detail.provider_status||"—"}</span></div>
     <dl className="returns-v2-facts">
      <div><dt>Marketplace</dt><dd>{detail.platform==="shopee"?"Shopee":"Mercado Livre"}</dd></div>
      <div><dt>Pacote/rastreio</dt><dd>{detail.parcel_ids.join(", ")||"—"}</dd></div>
      <div><dt>Prazo</dt><dd>{detail.deadlines.length?detail.deadlines.slice().sort((a,b)=>a.at.localeCompare(b.at)).map((d,i)=><span key={i}>{fmtDate(d.at)} — {d.kind} ({actorLabel[d.actor]})<br/></span>):"Nenhum prazo informado pelo provedor"}</dd></div>
      <div><dt>Valor</dt><dd>{detail.financial.refund_amount?money(Number(detail.financial.refund_amount),detail.financial.currency||"BRL"):"—"}</dd></div>
      <div><dt>Recebimento físico (FG Auto Shop)</dt><dd>{physicalLabel[detail.physical_receipt.status]}{detail.physical_receipt.evidence_ref?` (${detail.physical_receipt.evidence_ref})`:""}</dd></div>
      <div><dt>Responsável pela próxima ação</dt><dd>{detail.deadlines[0]?actorLabel[detail.deadlines[0].actor]:"—"}</dd></div>
      <div><dt>Checkpoint logístico (marketplace)</dt><dd>{logisticsCheckpointLabel[detail.logistics_checkpoint.status||""]||"—"}{detail.logistics_checkpoint.source_field?` (${detail.logistics_checkpoint.source_field})`:""}</dd></div>
      <div><dt>Compensação ao vendedor</dt><dd>{detail.financial.seller_compensation||"—"}</dd></div>
      <div><dt>Conciliação financeira interna</dt><dd>{detail.financial.reconciled===null?"ainda não conferida":detail.financial.reconciled?"conciliado":"pendente"}</dd></div>
      <div><dt>Observado em</dt><dd>{fmtDate(detail.observed_at)}</dd></div>
     </dl>
     <div className="note">Fechamento no marketplace não confirma recebimento físico nem conciliação financeira.</div>
     <h3 className="returns-v2-timeline-title">Prazos conhecidos</h3>
     {detail.deadlines.length?<ul className="returns-v2-deadline-list">{detail.deadlines.map((d,i)=><li key={i}>{fmtDate(d.at)} — {d.kind} ({actorLabel[d.actor]})</li>)}</ul>:<p>Nenhum prazo informado pelo provedor.</p>}
     <details className="returns-detail-raw"><summary>Dados brutos da API (debug)</summary><pre>{JSON.stringify(detail.raw,null,2)}</pre></details>
     <p className="returns-detail-note">Histórico completo de ações (actions-history/status-history no Mercado Livre) ainda não é buscado automaticamente nesta tela — fica como limitação conhecida desta primeira versão da Central, não uma omissão silenciosa.</p>
    </div>
   </aside>}
  </section>
 </div>;
}

function financialTone(c:ReturnCase):string{
 if(c.financial.reconciled)return "good";
 if(c.financial.seller_compensation==="PENDING_REQUEST")return "pending";
 if(!c.financial.refund_amount&&!c.financial.seller_compensation)return "";
 return "pending";
}

const physicalLabel:Record<ReturnCase["physical_receipt"]["status"],string>={
 unknown:"Desconhecido",pending_confirmation:"Pendente",confirmed:"Confirmado",disputed:"Em disputa",
};
// Responsável pelo próximo prazo (revisão ChatGPT Work, 08/12/2026, item 9) — surge tanto na
// tabela quanto no painel de detalhe, nunca só neste último.
const actorLabel:Record<ReturnCase["deadlines"][number]["actor"],string>={
 buyer:"comprador",seller:"vendedor",carrier:"transportadora",platform:"marketplace",unknown:"desconhecido",
};
// Rótulos do checkpoint logístico informado pelo marketplace/operador — nunca confundir com
// physicalLabel acima (recebimento físico é interno, este é externo/logístico).
const logisticsCheckpointLabel:Record<string,string>={
 pending_inbound:"Pendente de entrada no CD",inbound:"Chegou no CD do marketplace",rejected:"Rejeitado no CD",cancelled:"Cancelado",
};
