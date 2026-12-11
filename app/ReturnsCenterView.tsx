"use client";
// FG-CL-004, Missão 3 — Central de Devoluções. Consome os conectores somente-leitura de
// DEV-01 (/api/marketplaces/mercado-livre/returns e /api/marketplaces/shopee/returns) e
// renderiza integrado à intranet existente, reaproveitando os padrões visuais já usados em
// CmvReportView/ComercialView (.cmv-area, .panel, .market-badge, .status-badge).
//
// Visual V2.1 (09/12/2026) — ajuste de fidelidade (revisão ChatGPT Work sobre a entrega a5bc4e0):
// reproduz diretamente a estrutura, os ícones (lib/icons.tsx, mesmos traçados do protótipo
// FG-DESIGN-SYSTEM-V1) e o CSS do protótipo em vez de reinterpretar. Diferenças documentadas que
// permanecem, por razão funcional: (1) o painel de detalhe é inline lado a lado no desktop e vira
// sheet/tela cheia só abaixo de 1100/760px — igual ao protótipo, mas reaproveita os mesmos <span>
// do desktop via CSS, sem duplicar JSX; (2) a lista mostra as mesmas 5 colunas do protótipo —
// checkpoint logístico e demais fatos continuam no painel de detalhe, não removidos, só não
// repetidos na lista; (3) KPIs e a faixa de urgência refletem os filtros de marketplace/prazo/
// recebimento/financeiro mas NÃO mudam ao trocar de aba de status — só a lista abaixo muda; (4)
// Período e "status bruto do provedor" continuam exigindo o botão "Aplicar" (parâmetros de
// servidor, não filtros client-side); (5) o protótipo mostra um "Histórico da devolução" com
// eventos fictícios — aqui, por serem dados reais, substituído por "Prazos conhecidos" (dados
// reais já disponíveis) sem fabricar histórico que os conectores não entregam.
//
// Princípios obrigatórios desta tela: nunca mostrar "0 devoluções" quando a consulta estiver
// indisponível — isso é "—", não zero; um status encerrado no marketplace não é prova de
// recebimento físico nem de conciliação financeira; dados simulados só aparecem com rótulo
// visível de que são simulados; nunca presumir moeda (BRL) quando o provedor não informou.
import {useEffect,useMemo,useRef,useState} from "react";
import type {ReturnCase} from "../lib/returns-mapping";
import type {Coverage,ConnectorResult} from "../lib/returns-client";
import {MAX_PAGES_PER_PLATFORM,mergeMlPages,mergeShopeePages,nextMlPage,nextShopeePage,synthesizeUnavailableCoverage,isCaseOpen,isOverdueForSeller,isDueSoonForSeller,isUrgentForSeller as isUrgentForSellerLib,financialState,financialLabel,financialTone,financialBreakdown,primaryDeadline,statusDisplay,createRequestSequencer} from "../lib/returns-client";
import {Icon} from "../lib/icons";

const moneyFmt=(v:number,currency:string)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency}).format(v);
// CORREÇÃO (revisão ChatGPT Work, 09/12/2026, item 8) — nunca presumir BRL quando o provedor não
// informou a moeda do valor. Antes, `currency||"BRL"` escondia silenciosamente essa ausência.
const moneyDisplay=(amount:string|null,currency:string|null):string=>{
 const n=amount?Number(amount):0;
 if(!n)return "—";
 if(!currency)return `${n.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2})} (moeda não informada)`;
 return moneyFmt(n,currency);
};
const fmtDate=(iso:string|null)=>iso?new Date(iso).toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}):"—";
// CORREÇÃO (pós-homologação FG-PT-004, P1 "Financeiro") — formata os 3 buckets de
// financialBreakdown (total/active/confirmed) com a mesma regra de moeda já usada no KPI antigo.
const fmtTotals=(totals:Record<string,number>):string=>{
 const entries=Object.entries(totals);
 if(!entries.length)return moneyFmt(0,"BRL");
 return entries.map(([cur,v])=>cur==="__sem_moeda__"?`${v.toLocaleString("pt-BR",{minimumFractionDigits:2})} (sem moeda)`:moneyFmt(v,cur)).join(" + ");
};
const DAY=86400000;

// Fixtures de desenvolvimento — NUNCA reais, ids claramente fictícios, só pra testar a
// interface sem depender de tokens de produção conectados. Ligadas só por ação explícita do
// usuário (botão "Carregar exemplo simulado"); nunca carregadas por padrão.
const SIMULATED_CASES:ReturnCase[]=[
 {case_key:"shopee:SIMULADO:RET-SIM-001",platform:"shopee",account_id:"SIMULADO",return_id:"RET-SIM-001",
  order_ids:["PED-SIM-9001"],parcel_ids:["RNSIM001"],provider_status:"PROCESSING",
  logistics_status:"needs_logistics",in_transit:null,
  deadlines:[{at:new Date(Date.now()+2*DAY).toISOString(),actor:"seller",kind:"return_seller_due_date",source_field:"return_seller_due_date"}],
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
 const [coverageOpen,setCoverageOpen]=useState(false);
 const [physicalFilter,setPhysicalFilter]=useState<"todos"|ReturnCase["physical_receipt"]["status"]>("todos");
 const [financialFilter,setFinancialFilter]=useState<"todos"|"com_valor"|"sem_valor">("todos");

 const [loading,setLoading]=useState(true);
 const [coverage,setCoverage]=useState<Coverage[]>([]);
 const [cases,setCases]=useState<ReturnCase[]>([]);
 const [requestErrors,setRequestErrors]=useState<string[]>([]);
 const [lastAttemptAt,setLastAttemptAt]=useState<string|null>(null);
 const [lastSuccessAt,setLastSuccessAt]=useState<string|null>(null);
 // CORREÇÃO (revisão ChatGPT Work, V2.2 item técnico 3) — "última atualização bem-sucedida"
 // registrada por marketplace (não só um timestamp global), distinguindo sucesso integral
 // (coverage "complete") de parcial ("partial"). Uma tentativa com uma plataforma indisponível
 // não apaga o último sucesso conhecido da outra.
 const [lastSuccessByPlatform,setLastSuccessByPlatform]=useState<Record<"shopee"|"mercado_livre",{at:string;status:"complete"|"partial"}|null>>({shopee:null,mercado_livre:null});
 const [staleAfterError,setStaleAfterError]=useState(false);
 const [simulated,setSimulated]=useState(false);
 const [detail,setDetail]=useState<ReturnCase|null>(null);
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

 // CORREÇÃO (revisão ChatGPT Work, V2.2 item técnico 4) — "Atualizar agora", "Aplicar" (período/
 // status) e o toggle do modo simulado podem todos disparar/invalidar uma busca. Sem isso, uma
 // resposta antiga que termina DEPOIS de uma mais nova (ou depois do modo simulado ser alternado)
 // sobrescrevia dados já atuais. createRequestSequencer (lib/returns-client.ts, testado em
 // tests/returns-client.test.mjs) só deixa aplicar a resposta cujo token ainda é o mais recente.
 const requestSeqRef=useRef(createRequestSequencer());

 async function load(){
  if(simulated)return;
  const mySeq=requestSeqRef.current.next();
  setLoading(true);
  setLastAttemptAt(new Date().toISOString());
  const to=new Date(),from=new Date(Date.now()-periodDays*DAY);
  const toIsoOffset=(d:Date)=>d.toISOString().replace("Z","+00:00");
  const [mlResult,shopeeResult]=await Promise.all([
   fetchAllMlPages(toIsoOffset(from),toIsoOffset(to),status),
   fetchAllShopeePages(Math.floor(from.getTime()/1000),Math.floor(to.getTime()/1000),status),
  ]);
  if(!requestSeqRef.current.isCurrent(mySeq))return; // superada por uma busca mais nova ou pelo modo simulado — descarta
  const errors:string[]=[];
  const nextCoverage:Coverage[]=[];
  const nextCases:ReturnCase[]=[];
  let claimsSkippedTotal=0;
  if(mlResult){nextCoverage.push(mlResult.coverage);nextCases.push(...mlResult.cases);claimsSkippedTotal+=mlResult.claimsSkipped}
  else{errors.push("Falha ao consultar o Mercado Livre.");nextCoverage.push(synthesizeUnavailableCoverage("mercado_livre","mercado_livre.post-purchase"))}
  if(shopeeResult){nextCoverage.push(shopeeResult.coverage);nextCases.push(...shopeeResult.cases)}
  else{errors.push("Falha ao consultar a Shopee.");nextCoverage.push(synthesizeUnavailableCoverage("shopee","shopee.get_return_list"))}

  if(errors.length&&cases.length){setStaleAfterError(true)}else{
   setStaleAfterError(false);
   setCoverage(nextCoverage);
   setCases(nextCases);
   setClaimsWithoutReturnSkipped(claimsSkippedTotal);
   // CORREÇÃO (revisão ChatGPT Work, 09/12/2026, item 8) — re-sincroniza o painel de detalhe
   // aberto com o conjunto novo de casos: fecha se o caso selecionado sumiu, atualiza se ainda
   // existe. Feito aqui (onde `cases` de fato muda), não num useEffect à parte observando
   // `cases` — evitaria o anti-padrão de setState síncrono dentro de efeito.
   setDetail(prev=>prev?nextCases.find(c=>c.case_key===prev.case_key)||null:null);
  }
  // CORREÇÃO (revisão ChatGPT Work, 09/12/2026, item 8; detalhado por plataforma no item técnico 3
  // da V2.2) — a rota pode responder `ok:true` com `coverage.status:"unavailable"` (ex.: tentativa
  // sem erro de rede, mas que não confirmou nenhuma página — ver
  // app/api/marketplaces/*/returns/route.ts). Só conta como sucesso quando a própria plataforma
  // respondeu "complete" ou "partial" — nunca "unavailable" — e o registro é por plataforma, não
  // um timestamp global: uma falha no Mercado Livre não apaga o último sucesso da Shopee.
  const mlCoverage=mlResult?.coverage??null;
  const shopeeCoverage=shopeeResult?.coverage??null;
  const nowIso=new Date().toISOString();
  const successByPlatform:Partial<Record<"shopee"|"mercado_livre",{at:string;status:"complete"|"partial"}>>={};
  if(mlCoverage&&mlCoverage.status!=="unavailable")successByPlatform.mercado_livre={at:nowIso,status:mlCoverage.status};
  if(shopeeCoverage&&shopeeCoverage.status!=="unavailable")successByPlatform.shopee={at:nowIso,status:shopeeCoverage.status};
  if(Object.keys(successByPlatform).length){
   setLastSuccessAt(nowIso);
   setLastSuccessByPlatform(prev=>({...prev,...successByPlatform}));
  }
  setRequestErrors(errors);
  setLoading(false);
 }
 useEffect(()=>{load()},[periodDays,simulated]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect

 function toggleSimulated(){
  requestSeqRef.current.invalidate(); // invalida qualquer busca real ainda em andamento desta troca em diante
  setSimulated(v=>{
   const next=!v;
   if(next){
    setCoverage(SIMULATED_COVERAGE);setCases(SIMULATED_CASES);setRequestErrors([]);setStaleAfterError(false);
    setClaimsWithoutReturnSkipped(0);
    const now=new Date().toISOString();
    setLastAttemptAt(now);setLastSuccessAt(now);setLoading(false);
    setLastSuccessByPlatform({shopee:{at:now,status:"complete"},mercado_livre:{at:now,status:"complete"}});
    setDetail(prev=>prev?SIMULATED_CASES.find(c=>c.case_key===prev.case_key)||null:null);
   }else{
    setCoverage([]);setCases([]);setRequestErrors([]);setStaleAfterError(false);
    setClaimsWithoutReturnSkipped(0);setLastAttemptAt(null);setLastSuccessAt(null);setLoading(true);
    setLastSuccessByPlatform({shopee:null,mercado_livre:null});
    setDetail(null);
   }
   return next;
  });
 }

 useEffect(()=>{
  function onKeyDown(e:KeyboardEvent){if(e.key==="Escape")setDetail(null)}
  document.addEventListener("keydown",onKeyDown);
  return ()=>document.removeEventListener("keydown",onKeyDown);
 },[]);

 const now=Date.now(); // eslint-disable-line react-hooks/purity -- precisa ser o relógio real a cada render, pra vencido/próximo não congelar se a aba ficar aberta
 // Regras de prazo/urgência e os 4 estados de conciliação financeira moram em
 // lib/returns-client.ts (testadas em tests/returns-client.test.mjs) — ver o comentário lá sobre
 // por que um prazo vencido de caso encerrado, ou cuja ação é de terceiros, não conta como
 // pendência, e por que "sem valor registrado" não é a mesma coisa que "pendente de conciliação".
 const isOverdue=(c:ReturnCase)=>isOverdueForSeller(c,now);
 const isDueSoon=(c:ReturnCase)=>isDueSoonForSeller(c,now);
 const isUrgentForSeller=(c:ReturnCase)=>isUrgentForSellerLib(c,now);
 const matchTab=(c:ReturnCase,t:Tab)=>t==="todos"
  ||(t==="vencido"&&isOverdue(c))
  ||(t==="proximo"&&isDueSoon(c))
  ||(t==="acompanhamento"&&isCaseOpen(c)&&!isOverdue(c)&&!isDueSoon(c))
  ||(t==="concluidos"&&!isCaseOpen(c));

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

 const relevantCoverage=platformFilter==="todos"?coverage:coverage.filter(c=>c.platform===platformFilter);
 const allComplete=relevantCoverage.length>0&&relevantCoverage.every(c=>c.status==="complete");
 const anyIncomplete=relevantCoverage.some(c=>c.status==="partial"||c.status==="unavailable");
 const allUnavailable=relevantCoverage.length>0&&relevantCoverage.every(c=>c.status==="unavailable");
 const hasAnyData=relevantCoverage.some(c=>c.status==="complete"||c.status==="partial");
 const dash=(n:number)=>hasAnyData?String(n):"—";

 const kpis=useMemo(()=>{
  const physicalUnconfirmed=baseFiltered.filter(c=>c.physical_receipt.status!=="confirmed").length;
  // CORREÇÃO (pós-homologação FG-PT-004, P1 "Regras operacionais") — "recebimento físico não
  // confirmado" misturava "desconhecido" (nenhum sinal, a FG Auto Shop não tem hoje mecanismo de
  // confirmação — ver lib/returns-mapping.ts) com "pendente de confirmação"/"em disputa" (que
  // pressupõem algum sinal já observado) num único número. Separados abaixo para a legenda.
  const physicalUnknown=baseFiltered.filter(c=>c.physical_receipt.status==="unknown").length;
  const physicalPendingOrDisputed=baseFiltered.filter(c=>c.physical_receipt.status==="pending_confirmation"||c.physical_receipt.status==="disputed").length;
  const overdue=baseFiltered.filter(isOverdue).length;
  const dueSoon=baseFiltered.filter(isDueSoon).length;
  const urgent=baseFiltered.filter(isUrgentForSeller).length;
  const deadlineUnknown=baseFiltered.filter(c=>c.deadlines.length===0).length;
  const logisticsUnknown=baseFiltered.filter(c=>!c.logistics_status).length;
  const open=baseFiltered.filter(isCaseOpen).length;
  // CORREÇÃO (pós-homologação FG-PT-004, P1 "Regras operacionais") — "a conciliar" combinava
  // "pendente" (reconciled===false, confirmado como ainda não conciliado) com "desconhecido"
  // (reconciled===null, não sabemos o status) num único número. Mantido como soma pra manter o
  // indicador de atenção, mas agora com os dois componentes também expostos separadamente.
  const toReconcilePendente=baseFiltered.filter(c=>financialState(c)==="pendente").length;
  const toReconcileDesconhecido=baseFiltered.filter(c=>financialState(c)==="desconhecido").length;
  const toReconcile=toReconcilePendente+toReconcileDesconhecido;
  // CORREÇÃO (pós-homologação FG-PT-004, P1 "Financeiro") — ver financialBreakdown: separa soma
  // nominal total (inclui encerrados/cancelados), nominal de casos ativos e confirmado/conciliado,
  // em vez do único "valor envolvido" anterior que misturava os três.
  const financials=financialBreakdown(baseFiltered);
  return {total:baseFiltered.length,open,physicalUnconfirmed,physicalUnknown,physicalPendingOrDisputed,overdue,dueSoon,urgent,deadlineUnknown,logisticsUnknown,toReconcile,toReconcilePendente,toReconcileDesconhecido,financials};
 },[baseFiltered,now]); // eslint-disable-line react-hooks/exhaustive-deps

 const coverageTone=allComplete?"good":allUnavailable?"bad":anyIncomplete?"warn":"";
 const coverageSummary=allComplete
  ?"Cobertura completa no recorte selecionado."
  :allUnavailable
  ?"Integração indisponível — indicadores não podem ser confirmados."
  :anyIncomplete
  ?`Cobertura parcial${(()=>{const names=relevantCoverage.filter(c=>c.status!=="complete").map(c=>c.platform==="shopee"?"Shopee":"Mercado Livre");return names.length?` (${names.join(", ")})`:""})()}. Indicadores representam somente os casos observados, não o total da operação.`
  :"Cobertura desconhecida.";

 return <div className="cmv-area returns-area">
  <header className="returns-v2-head">
   <div><p className="eyebrow">CENTRAL DE DEVOLUÇÕES</p><h1>Central de Devoluções</h1><p>Mercado Livre e Shopee · leitura somente — nenhuma operação de escrita nos marketplaces.</p></div>
   <div className="returns-v2-connections">
    {coverage.map(c=><span className="returns-v2-connection" key={c.platform}><i className={`dot ${c.status}`}/>{c.platform==="shopee"?"Shopee":"Mercado Livre"} — {c.status==="complete"?"completo":c.status==="partial"?"parcial":"indisponível"}</span>)}
    <span className="returns-v2-sync">{lastSuccessAt?<>Atualizado em {fmtDate(lastSuccessAt)}</>:<>Nenhuma atualização bem-sucedida ainda</>}{lastAttemptAt&&lastAttemptAt!==lastSuccessAt&&<> · última tentativa {fmtDate(lastAttemptAt)}{staleAfterError?" (falhou)":""}</>}</span>
    <button className="primary" onClick={load} disabled={simulated||loading}><Icon name="return"/>{loading?"Atualizando…":"Atualizar agora"}</button>
   </div>
  </header>

  {import.meta.env.DEV&&<section className="returns-dev-toggle">
   <button className={simulated?"secondary active":"secondary"} onClick={toggleSimulated}>{simulated?"Sair do modo simulado":"Carregar exemplo simulado (desenvolvimento)"}</button>
   {simulated&&<span className="returns-sim-flag">DADOS SIMULADOS — não reflete lojas reais, só para testar a interface</span>}
  </section>}

  <section className="returns-v2-hero">
   <div className="returns-v2-hero-icon" aria-hidden="true"><Icon name="target" size={29}/></div>
   <div className="returns-v2-hero-num">{dash(kpis.urgent)}</div>
   <div><h2>caso(s) pedem ação agora</h2><p>Vencidos ou vencendo em até 3 dias · ação do vendedor · casos observados</p></div>
  </section>

  <section className="returns-v2-kpis" aria-label="Indicadores">
   <article className="returns-v2-kpi"><Icon name="layers"/><div><strong>{dash(kpis.total)}</strong><small>no recorte</small></div></article>
   <article className="returns-v2-kpi"><Icon name="folder"/><div><strong>{dash(kpis.open)}</strong><small>abertas</small></div></article>
   <article className="returns-v2-kpi danger"><Icon name="alert"/><div><strong>{dash(kpis.overdue)}</strong><small>vencidas</small></div></article>
   <article className="returns-v2-kpi warn"><Icon name="clock"/><div><strong>{dash(kpis.dueSoon)}</strong><small>próx. 3 dias</small></div></article>
   <article className="returns-v2-kpi"><Icon name="box"/><div><strong>{dash(kpis.physicalUnconfirmed)}</strong><small>físico não confirmado</small></div></article>
   <article className="returns-v2-kpi"><Icon name="return"/><div><strong>{dash(kpis.toReconcile)}</strong><small>a conciliar</small></div></article>
   <article className="returns-v2-kpi money"><Icon name="money"/><div><strong>{hasAnyData?fmtTotals(kpis.financials.active):"—"}</strong><small>valor nominal — casos ativos</small></div></article>
  </section>
  <p className="returns-v2-kpi-footnote">Prazo desconhecido: <strong>{dash(kpis.deadlineUnknown)}</strong> · Logística desconhecida: <strong>{dash(kpis.logisticsUnknown)}</strong></p>
  {/* CORREÇÃO (pós-homologação FG-PT-004) — nenhum destes três números deve ser lido como
      prejuízo, débito ou crédito confirmado: são leituras distintas (nominal total inclui casos
      já encerrados/cancelados; conciliado é o único efetivamente comprovado). */}
  <p className="returns-v2-kpi-footnote">Valor nominal total (incl. encerrados/cancelados): <strong>{hasAnyData?fmtTotals(kpis.financials.total):"—"}</strong> · Confirmado (conciliado): <strong>{hasAnyData?fmtTotals(kpis.financials.confirmed):"—"}</strong></p>
  <p className="returns-v2-kpi-footnote">A conciliar — pendente: <strong>{dash(kpis.toReconcilePendente)}</strong> · desconhecido: <strong>{dash(kpis.toReconcileDesconhecido)}</strong></p>
  <p className="returns-v2-kpi-footnote">Recebimento físico — desconhecido: <strong>{dash(kpis.physicalUnknown)}</strong> · pendente/disputa: <strong>{dash(kpis.physicalPendingOrDisputed)}</strong></p>

  <section className="returns-v2-filters">
   <select value={platformFilter} onChange={e=>setPlatformFilter(e.target.value as typeof platformFilter)} aria-label="Marketplace"><option value="todos">Todos os marketplaces</option><option value="mercado_livre">Mercado Livre</option><option value="shopee">Shopee</option></select>
   <select value={physicalFilter} onChange={e=>setPhysicalFilter(e.target.value as typeof physicalFilter)} aria-label="Recebimento físico"><option value="todos">Qualquer recebimento</option><option value="unknown">Desconhecido</option><option value="pending_confirmation">Pendente</option><option value="confirmed">Confirmado</option><option value="disputed">Em disputa</option></select>
   <label className="returns-v2-search"><Icon name="search" size={16}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Buscar pedido, devolução ou claim" aria-label="Buscar pedido, devolução ou claim"/></label>
   <button className="secondary" onClick={()=>setMoreFilters(v=>!v)} aria-expanded={moreFilters}><Icon name="filter" size={16}/>Mais filtros</button>
  </section>

  {moreFilters&&<section className="returns-v2-filters-more">
   <label>Período<select value={periodDays} onChange={e=>setPeriodDays(Number(e.target.value))}><option value={15}>Últimos 15 dias</option><option value={30}>Últimos 30 dias</option><option value={60}>Últimos 60 dias</option></select></label>
   <label>Status bruto do provedor<input value={status} onChange={e=>setStatus(e.target.value)} placeholder="ex.: opened, CANCELLED"/></label>
   <label>Situação financeira<select value={financialFilter} onChange={e=>setFinancialFilter(e.target.value as typeof financialFilter)}><option value="todos">Todas</option><option value="com_valor">Com valor/compensação</option><option value="sem_valor">Sem valor informado</option></select></label>
   <button className="secondary" onClick={load} disabled={simulated||loading}>Aplicar</button>
   <span className="returns-v2-apply-note">Período e status bruto são parâmetros da consulta real — exigem clique em &ldquo;Aplicar&rdquo; para refazer a busca aos marketplaces.</span>
  </section>}

  {/* Conectividade (revisão ChatGPT Work, 09/12/2026, item 5): indicadores compactos ficam nos
      pills do cabeçalho; aqui, uma linha-resumo + detalhes expansíveis sob demanda. Alertas de
      falha (requestErrors) permanecem sempre visíveis, independente do estado de expansão. */}
  <section className="returns-v2-coverage">
   <div className="returns-v2-coverage-line">
    <span className={`returns-v2-coverage-dot ${coverageTone}`} aria-hidden="true"/>
    <span>{coverageSummary}</span>
    <button type="button" className="returns-v2-coverage-toggle" onClick={()=>setCoverageOpen(v=>!v)} aria-expanded={coverageOpen}>{coverageOpen?"Ocultar detalhes":"Ver detalhes da cobertura"}</button>
   </div>
   {requestErrors.length>0&&<div className="returns-v2-coverage-alert"><Icon name="alert" size={16}/><div><strong>{staleAfterError?"Dados desatualizados":"Erro de consulta"}</strong><ul>{requestErrors.map((e,i)=><li key={i}>{e}</li>)}</ul></div></div>}
   {coverageOpen&&<div className="returns-v2-coverage-detail">
    {coverage.map(c=><div className={`returns-coverage-row status-${c.status}`} key={c.platform}>
     <span className={`market-badge ${c.platform==="shopee"?"shopee":"ml"}`}>{c.platform==="shopee"?"S":"ML"}</span>
     <div><strong>{c.platform==="shopee"?"Shopee":"Mercado Livre"}</strong>
      <span>{c.status==="complete"?"Cobertura completa no recorte":c.status==="partial"?"Cobertura parcial":"Integração indisponível"} · {c.open_returns_total!==null?`${c.open_returns_total} no total informado pelo provedor`:"total desconhecido"}</span>
      <span className="returns-v2-platform-success">{(()=>{const s=lastSuccessByPlatform[c.platform];return s?`Última atualização bem-sucedida: ${fmtDate(s.at)} (${s.status==="complete"?"integral":"parcial"})`:"Nenhuma atualização bem-sucedida registrada ainda nesta sessão"})()}</span>
      {c.platform==="mercado_livre"&&claimsWithoutReturnSkipped>0&&<p className="returns-claims-note">{claimsWithoutReturnSkipped} reclamação(ões) consultada(s) no total não eram devolução efetiva (outro tipo de reclamação) — excluídas desta lista e da contagem acima.</p>}
      {c.limitations.length>0&&<ul>{c.limitations.map((l,i)=><li key={i}>{l}</li>)}</ul>}
     </div>
    </div>)}
   </div>}
  </section>

  <nav className="returns-v2-tabs" role="tablist" aria-label="Filtrar por status">
   {TABS.map(([t,label])=><button key={t} type="button" role="tab" className={t===tab?"returns-v2-tab active":"returns-v2-tab"} aria-selected={t===tab} onClick={()=>setTab(t)}>{label} <b>{baseFiltered.filter(c=>matchTab(c,t)).length}</b></button>)}
  </nav>

  <section className={detail?"returns-v2-operation":"returns-v2-operation no-detail"}>
   <div className="returns-v2-list panel">
    <div className="returns-v2-columns"><span>Pedido / devolução</span><span>Status</span><span>Prazo</span><span>Valor</span><span>Situação financeira</span><span/></div>
    {loading?<div className="loading">Carregando…</div>
     :filtered.length?filtered.map(c=>{
      // CORREÇÃO (pós-homologação FG-PT-004, P1 "Regras operacionais") — antes, "vencido"/"vence
      // em breve" aqui era calculado localmente a partir só da data mais próxima entre QUALQUER
      // prazo (qualquer ator, caso aberto ou encerrado), divergindo da regra usada pelo
      // painel/abas (isOverdueForSeller/isDueSoonForSeller, que exigem caso ABERTO e ator=
      // vendedor). Isso fazia casos CANCELLED com um prazo histórico vencido aparecerem "Vencido"
      // na lista mesmo não contando no KPI. Agora usa exatamente a mesma regra do painel, e
      // primaryDeadline() prioriza a obrigação do vendedor sobre a de terceiros ao escolher qual
      // prazo mostrar (ver lib/returns-client.ts).
      const nextDeadlineObj=primaryDeadline(c);
      const overdue=isOverdue(c);
      const soon=!overdue&&isDueSoon(c);
      const primaryId=c.order_ids[0]||c.return_id;
      const secondaryId=c.order_ids[0]?c.return_id:null;
      return <button className={overdue?"returns-v2-row overdue":"returns-v2-row"} key={c.case_key} onClick={()=>setDetail(c)} aria-pressed={detail?.case_key===c.case_key}>
       <span className="returns-v2-order"><span className={`market-badge ${c.platform==="shopee"?"shopee":"ml"}`}>{c.platform==="shopee"?"S":"ML"}</span><span><strong>{primaryId}</strong>{secondaryId&&<small>{secondaryId}</small>}</span></span>
       <span className="returns-v2-status"><span className="status-badge">{statusDisplay(c)}</span></span>
       <span className={overdue?"returns-v2-date overdue":soon?"returns-v2-date soon":"returns-v2-date"}>{nextDeadlineObj?fmtDate(nextDeadlineObj.at):"Prazo desconhecido"}{nextDeadlineObj&&<small>{overdue?"Vencido":soon?"Vence em até 3 dias":""} · ação do {actorLabel[nextDeadlineObj.actor]}</small>}</span>
       <span className="returns-v2-value">{moneyDisplay(c.financial.refund_amount,c.financial.currency)}</span>
       <span className="returns-v2-financial"><span className={`returns-v2-pill ${financialTone(c)}`}>{financialLabel(c)}</span></span>
       <span className="returns-v2-arrow" aria-hidden="true"><Icon name="chevron" size={16}/></span>
      </button>;
     })
     :allComplete?<div className="cmv-empty"><span><Icon name="return" size={28}/></span><strong>Nenhuma devolução encontrada com cobertura confirmada</strong><p>A consulta foi concluída no recorte atual, para {platformFilter==="todos"?"todas as plataformas selecionadas":"a plataforma selecionada"}, e não retornou casos — isto é diferente de &quot;consulta indisponível&quot; ou &quot;cobertura incompleta&quot;.</p></div>
     :allUnavailable?<div className="cmv-empty"><span><Icon name="alert" size={28}/></span><strong>Integração indisponível</strong><p>Nenhum dos conectores relevantes retornou cobertura confirmada. Conecte as contas em Comercial → marketplaces antes de confiar neste painel.</p></div>
     :anyIncomplete?<div className="cmv-empty"><span><Icon name="alert" size={28}/></span><strong>Cobertura incompleta — não é possível confirmar ausência de devoluções</strong><p>Pelo menos uma plataforma selecionada está com cobertura parcial ou indisponível (ver detalhes de cobertura acima). Zero casos aqui NÃO significa zero devoluções reais — só que a consulta não terminou ou falhou parcialmente.</p></div>
     :<div className="cmv-empty"><span><Icon name="alert" size={28}/></span><strong>Erro de consulta</strong><p>Não foi possível confirmar se há devoluções — ver mensagens de erro acima.</p></div>}
    <div className="returns-v2-listfoot">{filtered.length} de {baseFiltered.length} casos observados · {simulated?"Dados simulados":"Dados reais"} · {allComplete?"Cobertura completa":allUnavailable?"Cobertura indisponível":anyIncomplete?"Cobertura parcial":"Cobertura desconhecida"}</div>
   </div>

   {detail&&<aside className="returns-v2-detail panel" aria-label="Detalhes da devolução">
    <div className="returns-v2-detail-head"><span><Icon name="box"/>Detalhes da devolução</span><button onClick={()=>setDetail(null)} aria-label="Fechar detalhes"><Icon name="close" size={16}/></button></div>
    <div className="returns-v2-detail-body">
     <div className="returns-v2-detail-order"><span className={`market-badge ${detail.platform==="shopee"?"shopee":"ml"}`}>{detail.platform==="shopee"?"S":"ML"}</span><div><h2>{detail.order_ids[0]||detail.return_id}</h2><small>{detail.return_id}</small></div><span className="status-badge">{statusDisplay(detail)}</span></div>
     <dl className="returns-v2-facts">
      <div><dt>Marketplace</dt><dd>{detail.platform==="shopee"?"Shopee":"Mercado Livre"}</dd></div>
      <div><dt>Pacote/rastreio</dt><dd>{detail.parcel_ids.join(", ")||"—"}</dd></div>
      <div><dt>Prazo</dt><dd>{detail.deadlines.length?detail.deadlines.slice().sort((a,b)=>a.at.localeCompare(b.at)).map((d,i)=><span key={i}>{fmtDate(d.at)} — {d.kind} ({actorLabel[d.actor]})<br/></span>):"Nenhum prazo informado pelo provedor"}</dd></div>
      <div><dt>Valor</dt><dd>{moneyDisplay(detail.financial.refund_amount,detail.financial.currency)}</dd></div>
      <div><dt>Recebimento físico (FG Auto Shop)</dt><dd>{physicalLabel[detail.physical_receipt.status]}{detail.physical_receipt.evidence_ref?` (${detail.physical_receipt.evidence_ref})`:""}</dd></div>
      <div><dt>Responsável pela próxima ação</dt><dd>{detail.deadlines[0]?actorLabel[detail.deadlines[0].actor]:"—"}</dd></div>
      <div><dt>Checkpoint logístico (marketplace)</dt><dd>{logisticsCheckpointLabel[detail.logistics_checkpoint.status||""]||"—"}{detail.logistics_checkpoint.source_field?` (${detail.logistics_checkpoint.source_field})`:""}</dd></div>
      <div><dt>Compensação ao vendedor</dt><dd>{detail.financial.seller_compensation||"—"}</dd></div>
      <div><dt>Conciliação financeira interna</dt><dd>{(()=>{const s=financialState(detail);return s==="sem_valor"?"sem valor a conciliar":s==="conciliado"?"conciliado":s==="pendente"?"pendente":"desconhecida (sem confirmação)"})()}</dd></div>
      <div><dt>Observado em</dt><dd>{fmtDate(detail.observed_at)}</dd></div>
     </dl>
     <div className="note"><Icon name="alert" size={16}/><span>Fechamento no marketplace não confirma recebimento físico nem conciliação financeira.</span></div>
     {/* Histórico cronológico só com dados reais (revisão ChatGPT Work, 09/12/2026, item 6) — o
         protótipo mostra uma "linha do tempo" com eventos fictícios; aqui, só os prazos que o
         provedor de fato informou, nunca um histórico fabricado. */}
     <h3 className="returns-v2-timeline-title"><Icon name="clock" size={16}/>Prazos conhecidos</h3>
     {detail.deadlines.length?<ul className="returns-v2-deadline-list">{detail.deadlines.map((d,i)=><li key={i}>{fmtDate(d.at)} — {d.kind} ({actorLabel[d.actor]})</li>)}</ul>:<p>Nenhum prazo informado pelo provedor.</p>}
     <details className="returns-detail-raw"><summary>Dados brutos da API (debug)</summary><pre>{JSON.stringify(detail.raw,null,2)}</pre></details>
     <p className="returns-detail-note">Histórico completo de ações (actions-history/status-history no Mercado Livre) ainda não é buscado automaticamente nesta tela — fica como limitação conhecida desta primeira versão da Central, não uma omissão silenciosa.</p>
    </div>
   </aside>}
  </section>
 </div>;
}

const physicalLabel:Record<ReturnCase["physical_receipt"]["status"],string>={
 unknown:"Desconhecido",pending_confirmation:"Pendente",confirmed:"Confirmado",disputed:"Em disputa",
};
const actorLabel:Record<ReturnCase["deadlines"][number]["actor"],string>={
 buyer:"comprador",seller:"vendedor",carrier:"transportadora",platform:"marketplace",unknown:"desconhecido",
};
const logisticsCheckpointLabel:Record<string,string>={
 pending_inbound:"Pendente de entrada no CD",inbound:"Chegou no CD do marketplace",rejected:"Rejeitado no CD",cancelled:"Cancelado",
};
