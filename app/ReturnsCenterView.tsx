"use client";
// FG-CL-004, Missão 3 — Central de Devoluções. Consome os conectores somente-leitura de
// DEV-01 (/api/marketplaces/mercado-livre/returns e /api/marketplaces/shopee/returns) e
// renderiza integrado à intranet existente, reaproveitando os padrões visuais já usados em
// CmvReportView/ComercialView (.cmv-area, .cmv-filters, .cmv-kpis, .cmv-table, .cmv-columns).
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

export default function ReturnsCenterView(){
 const [periodDays,setPeriodDays]=useState(30);
 const [platformFilter,setPlatformFilter]=useState<"todos"|"shopee"|"mercado_livre">("todos");
 const [status,setStatus]=useState("");
 const [search,setSearch]=useState("");
 const [deadlineFilter,setDeadlineFilter]=useState<"todos"|"vencido"|"proximo">("todos");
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

 const filtered=useMemo(()=>{
  const now=Date.now();
  return cases.filter(c=>{
   if(platformFilter!=="todos"&&c.platform!==platformFilter)return false;
   if(search.trim()){
    const needle=search.trim().toLowerCase();
    const haystack=[...c.order_ids,...(c.claim_ids||[]),c.return_id].join(" ").toLowerCase();
    if(!haystack.includes(needle))return false;
   }
   if(physicalFilter!=="todos"&&c.physical_receipt.status!==physicalFilter)return false;
   if(financialFilter==="com_valor"&&!c.financial.refund_amount&&!c.financial.seller_compensation)return false;
   if(financialFilter==="sem_valor"&&(c.financial.refund_amount||c.financial.seller_compensation))return false;
   if(deadlineFilter!=="todos"){
    const times=c.deadlines.map(d=>new Date(d.at).getTime());
    if(deadlineFilter==="vencido"&&!times.some(t=>t<now))return false;
    if(deadlineFilter==="proximo"&&!times.some(t=>t>=now&&t<=now+3*DAY))return false;
   }
   return true;
  });
 },[cases,platformFilter,search,physicalFilter,financialFilter,deadlineFilter]);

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

 const now=Date.now();
 const kpis=useMemo(()=>{
  const withLogistics=filtered.filter(c=>c.logistics_status).length;
  const physicalUnconfirmed=filtered.filter(c=>c.physical_receipt.status!=="confirmed").length;
  const overdue=filtered.filter(c=>c.deadlines.some(d=>new Date(d.at).getTime()<now)).length;
  const dueSoon=filtered.filter(c=>c.deadlines.some(d=>{const t=new Date(d.at).getTime();return t>=now&&t<=now+3*DAY})).length;
  // Indicadores "desconhecido" (revisão ChatGPT Work, 08/12/2026, item 9) — nunca presumir
  // logística/prazo resolvido quando o provedor simplesmente não informou nada.
  const deadlineUnknown=filtered.filter(c=>c.deadlines.length===0).length;
  const logisticsUnknown=filtered.length-withLogistics;
  // Devoluções abertas vs. total encontrado no recorte (item 5) — ver isCaseOpen em
  // lib/returns-client.ts para a regra por plataforma (ML binário opened/closed; Shopee
  // heurística conservadora sobre o enum documentado).
  const open=filtered.filter(isCaseOpen).length;
  const withMoney=filtered.filter(c=>c.financial.refund_amount||c.financial.seller_compensation).length;
  const byCurrency=new Map<string,number>();
  for(const c of filtered){
   const amount=Number(c.financial.refund_amount);
   if(!amount)continue;
   const currency=c.financial.currency||"BRL";
   byCurrency.set(currency,(byCurrency.get(currency)||0)+amount);
  }
  return {total:filtered.length,open,withLogistics,logisticsUnknown,physicalUnconfirmed,overdue,dueSoon,deadlineUnknown,withMoney,byCurrency};
 },[filtered,now]);

 return <div className="cmv-area returns-area">
  <header className="cmv-head"><div><p className="eyebrow">CENTRAL DE DEVOLUÇÕES</p><h1>Mercado Livre e Shopee</h1><p>Leitura somente — nenhuma operação de escrita nos marketplaces. Dados ausentes aparecem como "—", nunca como zero.</p></div>
   <div className="head-actions">
    {(lastSuccessAt||lastAttemptAt)&&<span className="returns-last-sync">
     {lastSuccessAt?<>Atualizado em {fmtDate(lastSuccessAt)}</>:<>Nenhuma atualização bem-sucedida ainda</>}
     {lastAttemptAt&&lastAttemptAt!==lastSuccessAt&&<> · última tentativa {fmtDate(lastAttemptAt)}{staleAfterError?" (falhou — dados abaixo são da última atualização bem-sucedida)":""}</>}
    </span>}
    <button className="secondary" onClick={load} disabled={simulated||loading}>{loading?"Atualizando…":"Atualizar agora"}</button>
   </div>
  </header>

  {import.meta.env.DEV&&<section className="returns-dev-toggle">
   <button className={simulated?"secondary active":"secondary"} onClick={toggleSimulated}>{simulated?"Sair do modo simulado":"Carregar exemplo simulado (desenvolvimento)"}</button>
   {simulated&&<span className="returns-sim-flag">DADOS SIMULADOS — não reflete lojas reais, só para testar a interface</span>}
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

  <section className="cmv-filters returns-filters panel">
   <label>Marketplace<select value={platformFilter} onChange={e=>setPlatformFilter(e.target.value as typeof platformFilter)}><option value="todos">Todos</option><option value="mercado_livre">Mercado Livre</option><option value="shopee">Shopee</option></select></label>
   <label>Período<select value={periodDays} onChange={e=>setPeriodDays(Number(e.target.value))}><option value={15}>Últimos 15 dias</option><option value={30}>Últimos 30 dias</option><option value={60}>Últimos 60 dias</option></select></label>
   <label>Status (bruto do provedor)<input value={status} onChange={e=>setStatus(e.target.value)} placeholder="ex.: opened, CANCELLED"/></label>
   <label>Prazo<select value={deadlineFilter} onChange={e=>setDeadlineFilter(e.target.value as typeof deadlineFilter)}><option value="todos">Todos</option><option value="vencido">Vencidos</option><option value="proximo">Próximos 3 dias</option></select></label>
   <label>Recebimento físico<select value={physicalFilter} onChange={e=>setPhysicalFilter(e.target.value as typeof physicalFilter)}><option value="todos">Todos</option><option value="unknown">Desconhecido</option><option value="pending_confirmation">Pendente</option><option value="confirmed">Confirmado</option><option value="disputed">Em disputa</option></select></label>
   <label>Situação financeira<select value={financialFilter} onChange={e=>setFinancialFilter(e.target.value as typeof financialFilter)}><option value="todos">Todas</option><option value="com_valor">Com valor/compensação</option><option value="sem_valor">Sem valor informado</option></select></label>
   <label>Pesquisar pedido/claim<input value={search} onChange={e=>setSearch(e.target.value)} placeholder="número do pedido ou claim"/></label>
   <button className="secondary" onClick={load} disabled={simulated||loading}>Aplicar</button>
  </section>

  <section className="cmv-kpis returns-kpis">
   <article className="panel"><span>DEVOLUÇÕES NO RECORTE</span><strong>{dash(kpis.total)}</strong><small>após os filtros aplicados (inclui abertas e encerradas)</small></article>
   <article className="panel"><span>DEVOLUÇÕES ABERTAS</span><strong>{dash(kpis.open)}</strong><small>status do provedor ainda não encerrado</small></article>
   <article className="panel"><span>COM LOGÍSTICA EM ANDAMENTO</span><strong>{dash(kpis.withLogistics)}</strong><small>envio/retorno sinalizado pelo provedor</small></article>
   <article className="panel"><span>LOGÍSTICA DESCONHECIDA</span><strong>{dash(kpis.logisticsUnknown)}</strong><small>provedor não informou status logístico</small></article>
   <article className="panel"><span>RECEBIMENTO FÍSICO NÃO CONFIRMADO</span><strong>{dash(kpis.physicalUnconfirmed)}</strong><small>status do marketplace não comprova recebimento</small></article>
   <article className="panel"><span>PRAZOS VENCIDOS</span><strong>{dash(kpis.overdue)}</strong><small>pelo menos um prazo no passado</small></article>
   <article className="panel"><span>PRAZOS PRÓXIMOS</span><strong>{dash(kpis.dueSoon)}</strong><small>vencem em até 3 dias</small></article>
   <article className="panel"><span>PRAZO DESCONHECIDO</span><strong>{dash(kpis.deadlineUnknown)}</strong><small>provedor não informou nenhum prazo</small></article>
   <article className="panel"><span>A CONCILIAR FINANCEIRAMENTE</span><strong>{dash(kpis.withMoney)}</strong><small>tem valor/compensação, sem conferência interna ainda</small></article>
   <article className="panel returns-kpi-money"><span>VALOR ENVOLVIDO</span><strong>{hasAnyData?Array.from(kpis.byCurrency.entries()).map(([cur,v])=>money(v,cur)).join(" + ")||money(0):"—"}</strong><small>soma do refund_amount informado pelo provedor</small></article>
  </section>

  <section className="panel cmv-table returns-table">
   <div className="table-head"><strong>{filtered.length} caso(s)</strong><span>clique numa linha para ver detalhes</span></div>
   <div className="cmv-columns returns-columns"><span>Marketplace</span><span>Pedido</span><span>Devolução</span><span>Status</span><span>Prazo mais próximo</span><span>Recebimento físico (FG Auto Shop)</span><span>Checkpoint logístico (marketplace)</span><span>Valor</span><span>Situação financeira</span><span>Última observação</span></div>
   {loading?<div className="loading">Carregando…</div>
    :filtered.length?filtered.map(c=>{
     const nextDeadlineObj=c.deadlines.slice().sort((a,b)=>a.at.localeCompare(b.at))[0]||null;
     const overdue=nextDeadlineObj&&new Date(nextDeadlineObj.at).getTime()<now;
     return <button className="returns-row cmv-columns returns-columns" key={c.case_key} onClick={()=>setDetail(c)}>
      <span><span className={`market-badge ${c.platform==="shopee"?"shopee":"ml"}`}>{c.platform==="shopee"?"S":"ML"}</span></span>
      <span>{c.order_ids.join(", ")||"—"}</span>
      <span>{c.return_id}</span>
      <span className="status-badge">{c.provider_status||"—"}</span>
      {/* CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 9) — "Prazo desconhecido" explícito em
          vez de "—" quando o provedor não informou nenhum prazo, e responsável (actor) sempre
          visível na própria tabela, não só no modal de detalhe. */}
      <span className={overdue?"returns-deadline overdue":"returns-deadline"}>{nextDeadlineObj?`${fmtDate(nextDeadlineObj.at)} (${actorLabel[nextDeadlineObj.actor]})`:"Prazo desconhecido"}</span>
      <span className={`returns-physical physical-${c.physical_receipt.status}`}>{physicalLabel[c.physical_receipt.status]}</span>
      <span>{logisticsCheckpointLabel[c.logistics_checkpoint.status||""]||"—"}</span>
      <span>{c.financial.refund_amount?money(Number(c.financial.refund_amount),c.financial.currency||"BRL"):"—"}</span>
      <span>{c.financial.seller_compensation||"—"}</span>
      <span>{fmtDate(c.observed_at)}</span>
     </button>;
    })
    :allComplete?<div className="cmv-empty"><span>↩</span><strong>Nenhuma devolução encontrada com cobertura confirmada</strong><p>A consulta foi concluída no recorte atual, para {platformFilter==="todos"?"todas as plataformas selecionadas":"a plataforma selecionada"}, e não retornou casos — isto é diferente de "consulta indisponível" ou "cobertura incompleta".</p></div>
    :allUnavailable?<div className="cmv-empty"><span>⚠</span><strong>Integração indisponível</strong><p>Nenhum dos conectores relevantes retornou cobertura confirmada. Conecte as contas em Comercial → marketplaces antes de confiar neste painel.</p></div>
    :anyIncomplete?<div className="cmv-empty"><span>⚠</span><strong>Cobertura incompleta — não é possível confirmar ausência de devoluções</strong><p>Pelo menos uma plataforma selecionada está com cobertura parcial ou indisponível (ver painel de cobertura acima). Zero casos aqui NÃO significa zero devoluções reais — só que a consulta não terminou ou falhou parcialmente.</p></div>
    :<div className="cmv-empty"><span>⚠</span><strong>Erro de consulta</strong><p>Não foi possível confirmar se há devoluções — ver mensagens de erro acima.</p></div>}
  </section>

  {detail&&<div className="modal-wrap" onClick={()=>setDetail(null)}>
   <div className="modal modal-wide returns-detail" onClick={e=>e.stopPropagation()}>
    <div className="modal-head"><h2>{detail.platform==="shopee"?"Shopee":"Mercado Livre"} · {detail.return_id}</h2><button onClick={()=>setDetail(null)}>×</button></div>
    <div className="returns-detail-grid">
     <div><span>Pedido(s)</span><strong>{detail.order_ids.join(", ")||"—"}</strong></div>
     <div><span>Pacote/rastreio</span><strong>{detail.parcel_ids.join(", ")||"—"}</strong></div>
     <div><span>Status bruto do provedor</span><strong>{detail.provider_status||"—"}</strong></div>
     <div><span>Status logístico</span><strong>{detail.logistics_status||"—"}</strong></div>
     <div><span>Recebimento físico (FG Auto Shop)</span><strong>{physicalLabel[detail.physical_receipt.status]}{detail.physical_receipt.evidence_ref?` (${detail.physical_receipt.evidence_ref})`:""}</strong></div>
     <div><span>Checkpoint logístico (marketplace)</span><strong>{logisticsCheckpointLabel[detail.logistics_checkpoint.status||""]||"—"}{detail.logistics_checkpoint.source_field?` (${detail.logistics_checkpoint.source_field})`:""}</strong></div>
     <div><span>Conciliação financeira interna</span><strong>{detail.financial.reconciled===null?"ainda não conferida":detail.financial.reconciled?"conciliado":"pendente"}</strong></div>
     <div><span>Valor do reembolso</span><strong>{detail.financial.refund_amount?money(Number(detail.financial.refund_amount),detail.financial.currency||"BRL"):"—"}</strong></div>
     <div><span>Compensação ao vendedor</span><strong>{detail.financial.seller_compensation||"—"}</strong></div>
     <div><span>Observado em</span><strong>{fmtDate(detail.observed_at)}</strong></div>
    </div>
    <div className="returns-detail-deadlines"><strong>Prazos conhecidos</strong>{detail.deadlines.length?<ul>{detail.deadlines.map((d,i)=><li key={i}>{fmtDate(d.at)} — {d.kind} ({actorLabel[d.actor]})</li>)}</ul>:<p>Nenhum prazo informado pelo provedor.</p>}</div>
    <details className="returns-detail-raw"><summary>Dados brutos da API (debug)</summary><pre>{JSON.stringify(detail.raw,null,2)}</pre></details>
    <p className="returns-detail-note">Histórico completo de ações (actions-history/status-history no Mercado Livre) ainda não é buscado automaticamente nesta tela — fica como limitação conhecida desta primeira versão da Central, não uma omissão silenciosa.</p>
   </div>
  </div>}
 </div>;
}

const physicalLabel:Record<ReturnCase["physical_receipt"]["status"],string>={
 unknown:"Desconhecido",pending_confirmation:"Pendente",confirmed:"Confirmado",disputed:"Em disputa",
};
// Responsável pelo próximo prazo (revisão ChatGPT Work, 08/12/2026, item 9) — surge tanto na
// tabela quanto no modal de detalhe, nunca só neste último.
const actorLabel:Record<ReturnCase["deadlines"][number]["actor"],string>={
 buyer:"comprador",seller:"vendedor",carrier:"transportadora",platform:"marketplace",unknown:"desconhecido",
};
// Rótulos do checkpoint logístico informado pelo marketplace/operador — nunca confundir com
// physicalLabel acima (recebimento físico é interno, este é externo/logístico).
const logisticsCheckpointLabel:Record<string,string>={
 pending_inbound:"Pendente de entrada no CD",inbound:"Chegou no CD do marketplace",rejected:"Rejeitado no CD",cancelled:"Cancelado",
};
