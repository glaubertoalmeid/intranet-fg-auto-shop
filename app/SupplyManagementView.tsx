"use client";
import {FormEvent,useEffect,useRef,useState} from "react";
import * as XLSX from "xlsx";
import ProductsView from "./ProductsView";
import PurchasingView from "./PurchasingView";
import {Icon} from "../lib/icons";
import {effectiveMarkup,projectedContributionMarginPct} from "../lib/pricing-policy";
import type {SourceState} from "../lib/cmv-client";

export type CostFocus={blingProductId:string;sku:string;productName:string;occurrenceDedupKey?:string|null;occurrenceId?:number|null};
export type SupplyTab="visao_geral"|"produtos"|"estoque"|"custos"|"compras"|"fornecedores";

const money=(v:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(v||0);
const TABS:[SupplyTab,string][]=[["visao_geral","Visão geral"],["produtos","Produtos"],["estoque","Estoque"],["custos","Gestão de custos"],["compras","Compras"],["fornecedores","Fornecedores"]];

/** Unifica Produtos + Estoque + Compras num só módulo (FG-GESTAO-SUPRIMENTOS Sprint 01) —
 *  reaproveita ProductsView/PurchasingView tal como estão (nenhuma funcionalidade removida),
 *  só reorganiza a navegação e acrescenta Estoque/Gestão de custos/Fornecedores, que antes não
 *  tinham tela própria. Padrão visual: mesmo escopo .suprim-area já usado em .rentab-area
 *  (Central de Devoluções como referência oficial — ver app/globals.css). */
export default function SupplyManagementView({openProductId,initialTab,costFocus,onReturnToOccurrence}:{openProductId?:number|null;initialTab?:SupplyTab|null;costFocus?:CostFocus|null;onReturnToOccurrence?:(occurrenceId:number)=>void}={}){
 const [tab,setTab]=useState<SupplyTab>(initialTab||"visao_geral");
 useEffect(()=>{if(initialTab)setTab(initialTab)},[initialTab]); // eslint-disable-line react-hooks/set-state-in-effect -- sincroniza aba com navegação externa (vindo de Alertas), não é estado derivável no render

 return <div className="cmv-area suprim-area">
  <header className="cmv-head"><div><p className="eyebrow">GESTÃO DE SUPRIMENTOS</p><h1>Produtos, estoque, custos e compras</h1><p>Catálogo, estoque, correção de custos, reposição e fornecedores num só lugar.</p></div></header>
  <nav className="purchasing-tabs suprim-subnav">{TABS.map(([key,label])=><button key={key} className={tab===key?"tab active":"tab"} onClick={()=>setTab(key)}>{label}</button>)}</nav>
  {tab==="visao_geral"&&<OverviewTab onNavigate={setTab}/>}
  {tab==="produtos"&&<ProductsTab openProductId={openProductId}/>}
  {tab==="estoque"&&<StockTab/>}
  {tab==="custos"&&<CostManagementTab costFocus={costFocus||null} onReturnToOccurrence={onReturnToOccurrence}/>}
  {tab==="compras"&&<PurchasingView/>}
  {tab==="fornecedores"&&<SuppliersTab/>}
 </div>;
}

/** Aba Produtos — ProductsView fica intocado (catálogo/estoque unitário, nenhuma auditoria
 *  nova nele); a Edição de preços em massa pelo Excel (OS seção 5) é uma funcionalidade
 *  independente, só de leitura/simulação, que entra aqui como uma segunda sub-aba. */
function ProductsTab({openProductId}:{openProductId?:number|null}){
 const [sub,setSub]=useState<"catalogo"|"precos_excel">("catalogo");
 return <div>
  <nav className="purchasing-tabs" style={{marginBottom:12}}>
   <button className={sub==="catalogo"?"tab active":"tab"} onClick={()=>setSub("catalogo")}>Catálogo</button>
   <button className={sub==="precos_excel"?"tab active":"tab"} onClick={()=>setSub("precos_excel")}>Preços em massa (Excel)</button>
  </nav>
  {sub==="catalogo"?<ProductsView openProductId={openProductId}/>:<BulkPriceExcelTab/>}
 </div>;
}

type ActionItem={id:number;title:string;problem:string;evidence:string;action:string;indicator:string;priority:"alta"|"média"|"baixa";status:string;responsible:string;sku:string;bling_product_id:string;stock_quantity:number|null;days_without_sale:number|null;capital_tied_up:number|null;history:{at:string;event:string;by:string;note:string}[];created_at:string};
type SourceStatus={state:SourceState;lastSuccessAt:string|null;lastAttemptAt:string|null;stale:boolean;note:string};
type StockOverviewResp={overview:{capitalImobilizadoTotal:number;capitalImobilizadoParado:number;contagem:Record<string,number>;excessoCount:number;rupturaCount:number;produtosConsiderados:number;produtosExcluidosPorSeremKit:number};semAnuncioCount:number;syncStatus?:{products:SourceStatus;purchaseHistory:SourceStatus;detection:SourceStatus}};

const syncStateLabel:Record<SourceState,string>={nunca_consultada:"Nunca executada",indisponivel:"Indisponível",falha:"Falha na última execução",sucesso:"Executada com sucesso"};
const syncStateTone:Record<SourceState,"neutral"|"critical"|"warning"|"good">={nunca_consultada:"neutral",indisponivel:"critical",falha:"critical",sucesso:"good"};
const syncDt=(v:string|null)=>v?new Date(v).toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):"—";

/** Status de sincronização/detecção (OS pré-implantação item 4: "identificação de dados
 *  desatualizados") — mesmo padrão visual/lógico já usado em CmvReportView.tsx pro Bling/
 *  Shopee/Mercado Livre (classifySourceStatus, lib/cmv-client.ts), reaproveitado aqui pras
 *  três rotinas que rodam de carona no PRODUCTS_SYNC_CRON. */
function SyncStatusPanel({syncStatus}:{syncStatus?:{products:SourceStatus;purchaseHistory:SourceStatus;detection:SourceStatus}}){
 if(!syncStatus)return null;
 const rows:[string,SourceStatus][]=[["Sincronização de produtos/estoque/preço",syncStatus.products],["Histórico de compras (NF-e)",syncStatus.purchaseHistory],["Detecção de alertas de estoque",syncStatus.detection]];
 return <section className="panel rentab-sync-panel" style={{marginTop:14}}>
  <div className="table-head"><strong>Última execução automática por rotina</strong></div>
  <div className="rentab-source-list">
   {rows.map(([label,s])=><div className={`rentab-source-row state-${s.state}`} key={label}>
    <span className={`rentab-source-dot tone-${syncStateTone[s.state]}`}/><strong>{label}</strong><span>{syncStateLabel[s.state]}</span>
    {s.stale&&<span className="rentab-coverage-pill tone-warning">dados desatualizados (+24h sem execução bem-sucedida)</span>}
    <small>última tentativa: {syncDt(s.lastAttemptAt)} · último sucesso: {syncDt(s.lastSuccessAt)}</small>
    {s.state==="falha"&&<small className="rentab-source-note">{s.note}</small>}
   </div>)}
  </div>
 </section>;
}

function useStockAlerts(){
 const [alerts,setAlerts]=useState<ActionItem[]>([]);
 const [loading,setLoading]=useState(true);
 async function load(){const r=await fetch("/api/intelligence/action-plan?domain=estoque");if(r.ok)setAlerts((await r.json()).items||[]);setLoading(false)}
 useEffect(()=>{load()},[]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial via fetch, mesmo padrão já usado nas outras abas do módulo
 return {alerts,loadingAlerts:loading,reloadAlerts:load};
}

/** "Central de atenção" (OS Sprint 02, item 5) — alertas de estoque abertos, ordenados por
 *  capital imobilizado (maior primeiro), igual ao critério de priorização já usado no
 *  addendum do contrato OpenClaw (ver docs/CONTRATO-OPENCLAW.md). */
function AttentionCenter({alerts,loading,onNavigate}:{alerts:ActionItem[];loading:boolean;onNavigate:()=>void}){
 const open=alerts.filter(a=>a.status!=="concluido").sort((a,b)=>(b.capital_tied_up||0)-(a.capital_tied_up||0));
 // Um mesmo produto pode ter mais de um alerta simultâneo (ex.: "excesso" e "parado_30" ao
 // mesmo tempo) — cada um carrega o capital_tied_up CHEIO do mesmo estoque físico (achado real
 // da validação da Sprint 02: 83 produtos, R$ 22.636,42 somados em dobro em produção). A soma
 // do indicador precisa contar o capital de cada produto UMA vez só; os cartões continuam
 // listando cada alerta separadamente (são problemas distintos, mesmo que do mesmo produto).
 const capitalByProduct=new Map<string,number>();
 for(const a of open)if(a.bling_product_id){const v=a.capital_tied_up||0;if(v>(capitalByProduct.get(a.bling_product_id)||0))capitalByProduct.set(a.bling_product_id,v)}
 const capitalTotal=[...capitalByProduct.values()].reduce((s,v)=>s+v,0);
 if(loading)return <section className="panel"><p className="loading">Carregando central de atenção…</p></section>;
 return <section className="panel">
  <div className="table-head" style={{border:0,padding:"4px 0 14px"}}><strong>Central de atenção — estoque</strong><span> · {open.length} alerta(s) aberto(s) · {money(capitalTotal)} em capital imobilizado</span>{open.length>0&&<button className="secondary" style={{marginLeft:"auto"}} onClick={onNavigate}>Ver todos na aba Estoque →</button>}</div>
  {open.length?<div className="intel-body">{open.slice(0,5).map(a=><div className="intel-action-card" key={a.id}>
   <div><strong>{a.title}</strong><small>{a.priority} · {a.sku||"sem SKU"}{a.capital_tied_up?` · ${money(a.capital_tied_up)} imobilizado(s)`:""}</small></div>
   <p>{a.problem}</p>
  </div>)}</div>:<div className="cmv-empty small"><span>✓</span><p>Nenhum alerta de estoque aberto no momento.</p></div>}
 </section>;
}

function OverviewTab({onNavigate}:{onNavigate:(t:SupplyTab)=>void}){
 const [summary,setSummary]=useState({total:0,zerado:0,abaixoMinimo:0,parado90:0,estoqueValorCusto:0});
 const [purchasing,setPurchasing]=useState({valorARepor:0,itensAbaixoDaRegua:0,zeradosQueVendem:0});
 const [supplierCount,setSupplierCount]=useState(0);
 const [loading,setLoading]=useState(true);
 const {alerts,loadingAlerts}=useStockAlerts();

 useEffect(()=>{
  (async()=>{
   const [productsRes,suggestionsRes,suppliersRes]=await Promise.all([
    fetch("/api/products").then(r=>r.ok?r.json():null).catch(()=>null),
    fetch("/api/purchasing/suggestions").then(r=>r.ok?r.json():null).catch(()=>null),
    fetch("/api/suppliers").then(r=>r.ok?r.json():null).catch(()=>null),
   ]);
   if(productsRes?.summary)setSummary(productsRes.summary);
   if(suggestionsRes){
    const suggestions=suggestionsRes.suggestions||[],zerados=suggestionsRes.zerados||[];
    setPurchasing({valorARepor:suggestions.reduce((s:number,x:{estimatedCost:number})=>s+x.estimatedCost,0),itensAbaixoDaRegua:suggestions.length,zeradosQueVendem:zerados.length});
   }
   if(Array.isArray(suppliersRes))setSupplierCount(suppliersRes.length);
   setLoading(false);
  })();
 },[]);

 if(loading)return <div className="loading">Carregando visão geral…</div>;
 return <>
  <section className="suprim-hero"><div className="suprim-hero-icon" aria-hidden="true"><Icon name="box" size={22} strokeWidth={1.8}/></div><div className="suprim-hero-num">{summary.zerado}</div><div className="suprim-hero-text"><h2>produto(s) com estoque zerado</h2><p>{summary.total} produto(s) cadastrados · {supplierCount} fornecedor(es) · {money(summary.estoqueValorCusto)} em estoque a custo</p></div></section>
  <section className="cmv-kpis">
   <article className="panel" style={{cursor:"pointer"}} onClick={()=>onNavigate("produtos")}><span>Produtos cadastrados</span><strong>{summary.total}</strong></article>
   <article className="panel alert-warning-card" style={{cursor:"pointer"}} onClick={()=>onNavigate("estoque")}><span>Abaixo do mínimo</span><strong>{summary.abaixoMinimo}</strong></article>
   <article className="panel alert-muted-card" style={{cursor:"pointer"}} onClick={()=>onNavigate("estoque")}><span>90+ dias sem venda</span><strong>{summary.parado90}</strong></article>
   <article className="panel" style={{cursor:"pointer"}} onClick={()=>onNavigate("compras")}><span>Valor sugerido a repor</span><strong>{money(purchasing.valorARepor)}</strong><small>{purchasing.itensAbaixoDaRegua} item(ns) abaixo da régua</small></article>
   <article className="panel" style={{cursor:"pointer"}} onClick={()=>onNavigate("fornecedores")}><span>Fornecedores cadastrados</span><strong>{supplierCount}</strong></article>
  </section>
  <p className="rentab-diagnosis">Clique em qualquer indicador pra abrir a aba correspondente. Pra corrigir um custo ausente, estimado ou inconsistente, use a aba &quot;Gestão de custos&quot;.</p>
  <AttentionCenter alerts={alerts} loading={loadingAlerts} onNavigate={()=>onNavigate("estoque")}/>
 </>;
}

type StockAlert="zerado"|"abaixo_minimo"|"excesso"|"parado_30"|"parado_60"|"parado_90";
type StockProduct={id:number;sku:string;name:string;brand:string;stock_physical:number;min_stock:number;max_stock:number;location:string;alerts:StockAlert[]};
const stockAlertLabels:Record<StockAlert,string>={zerado:"Estoque zerado",abaixo_minimo:"Abaixo do mínimo",excesso:"Excesso de estoque",parado_30:"30 dias sem venda",parado_60:"60 dias sem venda",parado_90:"90 dias sem venda"};
const stockAlertClass:Record<StockAlert,string>={zerado:"alert-critical",abaixo_minimo:"alert-warning",excesso:"alert-info",parado_30:"alert-muted",parado_60:"alert-muted",parado_90:"alert-critical"};
const stockSeverity:Record<StockAlert,number>={zerado:4,abaixo_minimo:3,parado_90:2,parado_60:2,parado_30:1,excesso:1};

const stockOverviewLabels:Record<string,string>={recem_chegado:"Recém-chegado (em carência)",nunca_vendeu:"Nunca vendeu",historico_insuficiente:"Histórico insuficiente (confirmar manualmente)",parado_30:"30-59 dias sem vender",parado_60:"60-89 dias sem vender",parado_90:"90-119 dias sem vender",parado_120:"120-179 dias sem vender",parado_180:"180+ dias sem vender (abandono)",normal:"Giro normal"};

type StockIntelConfigResp={diasLeve:number;diasModerado:number;diasSevero:number;diasCritico:number;diasAbandono:number;diasCarenciaRecemChegado:number;multiplicadorExcesso:number;coberturaRupturaDias:number};

/** Painel de limiares configuráveis (OS item 4: "os períodos e limites deverão ser
 *  configuráveis"). Fica fechado por padrão pra não poluir a aba — a régua padrão da OS
 *  (30/60/90/120/180) já vem pronta sem precisar abrir isso. */
function StockConfigPanel({config,onSaved}:{config:StockIntelConfigResp;onSaved:(c:StockIntelConfigResp)=>void}){
 const [open,setOpen]=useState(false);
 const [form,setForm]=useState(config);
 const [saving,setSaving]=useState(false);
 const [error,setError]=useState("");
 useEffect(()=>setForm(config),[config]); // eslint-disable-line react-hooks/set-state-in-effect -- sincroniza o formulário com a configuração recém-carregada do servidor, não é estado derivável no render
 async function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault();setSaving(true);setError("");
  const r=await fetch("/api/stock-intelligence/config",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify(form)});
  const d=await r.json();
  setSaving(false);
  if(!r.ok){setError(d.error||"Não foi possível salvar.");return}
  onSaved(d.config);setOpen(false);
 }
 return <section className="panel" style={{marginBottom:14}}>
  <div className="table-head" style={{border:0,padding:"4px 0"}}><strong>Limiares de estoque parado</strong><button className="secondary" style={{marginLeft:"auto"}} onClick={()=>setOpen(o=>!o)}>{open?"Fechar":"Configurar"}</button></div>
  {open&&<form onSubmit={save} className="product-edit-form" style={{marginTop:10}}>
   {error&&<div className="form-error cmv-error">{error}</div>}
   <label>Leve (dias)<input type="number" min={1} value={form.diasLeve} onChange={e=>setForm({...form,diasLeve:Number(e.target.value)})} required/></label>
   <label>Moderado (dias)<input type="number" min={1} value={form.diasModerado} onChange={e=>setForm({...form,diasModerado:Number(e.target.value)})} required/></label>
   <label>Severo (dias)<input type="number" min={1} value={form.diasSevero} onChange={e=>setForm({...form,diasSevero:Number(e.target.value)})} required/></label>
   <label>Crítico (dias)<input type="number" min={1} value={form.diasCritico} onChange={e=>setForm({...form,diasCritico:Number(e.target.value)})} required/></label>
   <label>Abandono (dias)<input type="number" min={1} value={form.diasAbandono} onChange={e=>setForm({...form,diasAbandono:Number(e.target.value)})} required/></label>
   <label>Carência de produto recém-chegado (dias)<input type="number" min={0} value={form.diasCarenciaRecemChegado} onChange={e=>setForm({...form,diasCarenciaRecemChegado:Number(e.target.value)})} required/></label>
   <label>Multiplicador de excesso (× média mensal)<input type="number" min={1.1} step={0.1} value={form.multiplicadorExcesso} onChange={e=>setForm({...form,multiplicadorExcesso:Number(e.target.value)})} required/></label>
   <label>Cobertura mínima — risco de ruptura (dias)<input type="number" min={1} value={form.coberturaRupturaDias} onChange={e=>setForm({...form,coberturaRupturaDias:Number(e.target.value)})} required/></label>
   <button className="primary" disabled={saving}>{saving?"Salvando…":"Salvar limiares"}</button>
  </form>}
 </section>;
}

const priorityPill:Record<string,string>={alta:"negativa",média:"abaixo_piso",baixa:"bom"};

/** Lista completa da central de atenção de estoque — status/responsável editáveis, mesmo
 *  padrão já usado em "Plano de ação" da Inteligência Comercial (reaproveitado, não
 *  duplicado — ver app/IntelligenceView.tsx PlanoAcao). */
function StockAttentionList({alerts,loading,onReload}:{alerts:ActionItem[];loading:boolean;onReload:()=>void}){
 const [statusFilter,setStatusFilter]=useState("");
 const [detecting,setDetecting]=useState(false);
 const [notice,setNotice]=useState("");
 async function update(id:number,patch:Record<string,unknown>){await fetch("/api/intelligence/action-plan",{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({id,...patch})});await onReload()}
 async function detect(){
  setDetecting(true);setNotice("");
  try{const r=await fetch("/api/stock-intelligence/detect",{method:"POST"});const d=await r.json();if(r.ok)setNotice(`${d.created} novo(s) · ${d.updated} atualizado(s) · ${d.reopened||0} reaberto(s) · ${d.resolved} resolvido(s) automaticamente.`);await onReload()}
  finally{setDetecting(false)}
 }
 const filtered=(statusFilter?alerts.filter(a=>a.status===statusFilter):alerts).slice().sort((a,b)=>(b.capital_tied_up||0)-(a.capital_tied_up||0));
 return <section className="panel" style={{marginTop:14}}>
  <div className="table-head" style={{border:0,padding:"4px 0 14px",flexWrap:"wrap",gap:8}}>
   <strong>Central de atenção — todos os alertas</strong><span> · {filtered.length} item(ns)</span>
   <select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)} style={{marginLeft:"auto"}}><option value="">Todos os status</option><option value="pendente">Pendente</option><option value="em_andamento">Em andamento</option><option value="concluido">Concluído</option></select>
   <button className="secondary" disabled={detecting} onClick={detect}>{detecting?"Detectando…":"↻ Detectar agora"}</button>
  </div>
  {notice&&<div className="connection-success cmv-error" style={{marginBottom:10}}><strong>{notice}</strong></div>}
  {loading?<div className="loading">Carregando…</div>:
  <div className="intel-body">{filtered.length?filtered.map(a=><div className="intel-action-card" key={a.id}>
   <div><strong>{a.title}</strong><small className={`margin-pill ${priorityPill[a.priority]||""}`}>{a.priority}</small></div>
   <p>{a.problem}</p>
   {a.evidence&&<p className="rentab-diagnosis">{a.evidence}</p>}
   <p className="rentab-diagnosis"><em>Ação recomendada:</em> {a.action}</p>
   {a.history?.length>0&&<details><summary>Histórico ({a.history.length})</summary>{a.history.map((h,i)=><div className="line" key={i}><span>{new Date(h.at).toLocaleString("pt-BR")} · {h.by}</span><span>{h.note}</span></div>)}</details>}
   <div className="intel-action-footer">
    <select value={a.status} onChange={e=>update(a.id,{status:e.target.value})}><option value="pendente">Pendente</option><option value="em_andamento">Em andamento</option><option value="concluido">Concluído</option></select>
    <input defaultValue={a.responsible} placeholder="Responsável" onBlur={e=>{if(e.target.value!==a.responsible)update(a.id,{responsible:e.target.value})}}/>
   </div>
  </div>):<div className="cmv-empty small"><span>✓</span><p>Nenhum alerta de estoque nesse filtro.</p></div>}</div>}
 </section>;
}

/** Lente dedicada de estoque sobre os mesmos dados de /api/products, agora acrescida dos
 *  indicadores inteligentes da Sprint 02 (OS item 4: capital imobilizado, régua estendida
 *  de parado, excesso, risco de ruptura, sem anúncio digital) e da central de atenção
 *  (item 5). A tabela original de alertas simples (zerado/abaixo do mínimo/90 dias/excesso)
 *  é preservada tal como estava — nenhuma funcionalidade da Sprint 01 foi removida. */
function StockTab(){
 const [products,setProducts]=useState<StockProduct[]>([]);
 const [loading,setLoading]=useState(true);
 const [alertFilter,setAlertFilter]=useState<StockAlert|"">("");
 const [overview,setOverview]=useState<StockOverviewResp|null>(null);
 const [config,setConfig]=useState<StockIntelConfigResp|null>(null);
 const {alerts,loadingAlerts,reloadAlerts}=useStockAlerts();

 async function loadOverview(){
  const r=await fetch("/api/stock-intelligence/overview");
  if(r.ok){const d=await r.json();setOverview(d);setConfig(d.config)}
 }
 useEffect(()=>{fetch("/api/products").then(r=>r.ok?r.json():null).then(d=>{if(d)setProducts(d.products||[])}).finally(()=>setLoading(false));loadOverview()},[]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial via fetch, mesmo padrão já usado nas outras abas do módulo

 const severityOf=(p:StockProduct)=>p.alerts.reduce((max,a)=>Math.max(max,stockSeverity[a]||0),0);
 const filtered=(alertFilter?products.filter(p=>p.alerts.includes(alertFilter)):products).slice().sort((a,b)=>severityOf(b)-severityOf(a));
 const summary={zerado:products.filter(p=>p.alerts.includes("zerado")).length,abaixoMinimo:products.filter(p=>p.alerts.includes("abaixo_minimo")).length,parado90:products.filter(p=>p.alerts.includes("parado_90")).length,excesso:products.filter(p=>p.alerts.includes("excesso")).length};

 if(loading)return <div className="loading">Carregando estoque…</div>;
 return <div>
  <section className="cmv-kpis">
   <article className="panel alert-critical-card"><span>Estoque zerado</span><strong>{summary.zerado}</strong></article>
   <article className="panel alert-warning-card"><span>Abaixo do mínimo</span><strong>{summary.abaixoMinimo}</strong></article>
   <article className="panel alert-muted-card"><span>90+ dias sem venda</span><strong>{summary.parado90}</strong></article>
   <article className="panel"><span>Excesso de estoque</span><strong>{summary.excesso}</strong></article>
  </section>

  {overview&&<>
   <section className="cmv-kpis" style={{marginTop:14}}>
    <article className="panel"><span>Capital imobilizado (sem kit)</span><strong>{money(overview.overview.capitalImobilizadoTotal)}</strong><small>{overview.overview.produtosConsiderados} produto(s) considerados · {overview.overview.produtosExcluidosPorSeremKit} kit(s) excluído(s) do cálculo</small></article>
    <article className="panel alert-muted-card"><span>Capital parado (30+ dias sem vender)</span><strong>{money(overview.overview.capitalImobilizadoParado)}</strong></article>
    <article className="panel alert-warning-card"><span>Risco de ruptura</span><strong>{overview.overview.rupturaCount}</strong><small>cobertura abaixo do limite configurado</small></article>
    <article className="panel"><span>Excesso de estoque (régua inteligente)</span><strong>{overview.overview.excessoCount}</strong></article>
    <article className="panel"><span>Disponíveis sem anúncio digital</span><strong>{overview.semAnuncioCount}</strong><small>estoque &gt; 0, sem nenhum anúncio cadastrado</small></article>
   </section>
   <p className="rentab-diagnosis">Este capital imobilizado exclui kits do cálculo (o estoque de um kit é virtual, derivado dos componentes — contar os dois duplicaria o mesmo capital físico). Por isso pode ser diferente do &quot;estoque a custo&quot; mostrado em Produtos/Visão geral, que soma todos os produtos sem essa distinção — ver docs/FG-GESTAO-SUPRIMENTOS-SPRINT02.md para a comparação dos dois números com dado real.</p>
   <section className="cmv-kpis" style={{marginTop:4}}>
    {Object.entries(overview.overview.contagem).filter(([k])=>k!=="normal").map(([k,v])=><article className="panel" key={k}><span>{stockOverviewLabels[k]||k}</span><strong>{v}</strong></article>)}
   </section>
   {config&&<div style={{marginTop:14}}><StockConfigPanel config={config} onSaved={c=>setConfig(c)}/></div>}
   <SyncStatusPanel syncStatus={overview.syncStatus}/>
  </>}

  <section className="cmv-filters panel" style={{marginTop:14}}>
   <label>Alerta (régua simples)<select value={alertFilter} onChange={e=>setAlertFilter(e.target.value as StockAlert|"")}><option value="">Todos (ordenado por criticidade)</option>{Object.entries(stockAlertLabels).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
  </section>
  <section className="panel cmv-table">
   <div className="cmv-columns" style={{gridTemplateColumns:"1.6fr .7fr .7fr .7fr 1fr 1.3fr"}}><span>Produto</span><span>Estoque</span><span>Mínimo</span><span>Máximo</span><span>Localização</span><span>Alertas</span></div>
   {filtered.length?filtered.map(p=>
    <div key={p.id} className="cmv-columns dark-cells" style={{gridTemplateColumns:"1.6fr .7fr .7fr .7fr 1fr 1.3fr"}}>
     <span data-label="Produto"><strong>{p.name}</strong><small>{p.sku||"Sem SKU"} · {p.brand||"—"}</small></span>
     <span data-label="Estoque">{p.stock_physical}</span>
     <span data-label="Mínimo">{p.min_stock}</span>
     <span data-label="Máximo">{p.max_stock}</span>
     <span data-label="Localização">{p.location||"—"}</span>
     <span data-label="Alertas" className="alert-badges">{p.alerts.length?p.alerts.map(a=><i className={stockAlertClass[a]} key={a}>{stockAlertLabels[a]}</i>):<i className="alert-ok">Sem alertas</i>}</span>
    </div>):<div className="cmv-empty"><span>✓</span><strong>Nenhum produto com esse filtro</strong><p>Ajuste o filtro de alerta.</p></div>}
  </section>

  <StockAttentionList alerts={alerts} loading={loadingAlerts} onReload={reloadAlerts}/>
 </div>;
}

type Supplier={id:number;name:string;contact:string;phone:string;whatsapp:string;email:string;brands:string;lead_time_days:number;payment_terms:string;min_order_value:number;freight:string;notes:string;orderCount:number;productCount:number};

/** Fornecedores — a API (/api/suppliers, /api/suppliers/[id]) já existia, completa e
 *  testada, mas sem nenhuma tela que a usasse. Só a interface é nova aqui. */
function SuppliersTab(){
 const [suppliers,setSuppliers]=useState<Supplier[]>([]);
 const [loading,setLoading]=useState(true);
 const [editing,setEditing]=useState<Supplier|null>(null);
 const [modalOpen,setModalOpen]=useState(false);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState("");

 async function load(){setLoading(true);const r=await fetch("/api/suppliers");if(r.ok)setSuppliers(await r.json());setLoading(false)}
 useEffect(()=>{load()},[]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial via fetch, mesmo padrão já usado nas outras abas do módulo

 function openNew(){setEditing(null);setModalOpen(true);setError("")}
 function openEdit(s:Supplier){setEditing(s);setModalOpen(true);setError("")}

 async function save(e:FormEvent<HTMLFormElement>){
  e.preventDefault();setBusy(true);setError("");
  const f=new FormData(e.currentTarget);
  const body={name:f.get("name"),contact:f.get("contact"),phone:f.get("phone"),whatsapp:f.get("whatsapp"),email:f.get("email"),brands:f.get("brands"),leadTimeDays:Number(f.get("leadTimeDays")),paymentTerms:f.get("paymentTerms"),minOrderValue:Number(f.get("minOrderValue")),freight:f.get("freight"),notes:f.get("notes")};
  const r=await fetch(editing?`/api/suppliers/${editing.id}`:"/api/suppliers",{method:editing?"PATCH":"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const d=await r.json();
  setBusy(false);
  if(!r.ok){setError(d.error||"Não foi possível salvar.");return}
  setModalOpen(false);await load();
 }
 async function remove(s:Supplier){
  if(!confirm(`Excluir o fornecedor "${s.name}"?`))return;
  const r=await fetch(`/api/suppliers/${s.id}`,{method:"DELETE"});
  const d=await r.json();
  if(!r.ok){alert(d.error||"Não foi possível excluir.");return}
  await load();
 }

 return <div>
  <div className="table-head" style={{border:0,padding:"4px 0 14px"}}><strong>{suppliers.length} fornecedor(es)</strong><button className="primary" onClick={openNew} style={{marginLeft:"auto"}}>+ Novo fornecedor</button></div>
  {loading?<div className="loading">Carregando…</div>:
  <section className="panel cmv-table">
   <div className="cmv-columns" style={{gridTemplateColumns:"1.4fr 1.3fr 1fr .7fr 1fr .7fr"}}><span>Fornecedor</span><span>Contato</span><span>Marcas</span><span>Prazo</span><span>Pedidos/produtos</span><span/></div>
   {suppliers.length?suppliers.map(s=>
    <div key={s.id} className="cmv-columns dark-cells" style={{gridTemplateColumns:"1.4fr 1.3fr 1fr .7fr 1fr .7fr"}}>
     <span data-label="Fornecedor"><strong>{s.name}</strong>{s.notes&&<small>{s.notes}</small>}</span>
     <span data-label="Contato">{s.contact||"—"}{s.phone?` · ${s.phone}`:""}{s.whatsapp?` · WhatsApp ${s.whatsapp}`:""}</span>
     <span data-label="Marcas">{s.brands||"—"}</span>
     <span data-label="Prazo">{s.lead_time_days?`${s.lead_time_days}d`:"—"}</span>
     <span data-label="Pedidos/produtos">{s.orderCount} pedido(s) · {s.productCount} produto(s)</span>
     <span data-label="Ações"><button type="button" className="secondary" onClick={()=>openEdit(s)}>Editar</button> <button type="button" className="secondary" onClick={()=>remove(s)}>Excluir</button></span>
    </div>):<div className="cmv-empty"><span>▥</span><strong>Nenhum fornecedor cadastrado</strong><p>Clique em &quot;Novo fornecedor&quot; pra começar.</p></div>}
  </section>}

  {modalOpen&&<div className="modal-wrap" onClick={()=>setModalOpen(false)}><div className="modal" onClick={e=>e.stopPropagation()}>
   <div className="modal-head"><h2>{editing?"Editar fornecedor":"Novo fornecedor"}</h2><button onClick={()=>setModalOpen(false)}>×</button></div>
   {error&&<div className="form-error cmv-error">{error}</div>}
   <form onSubmit={save}>
    <label>Nome<input name="name" defaultValue={editing?.name} required/></label>
    <div className="form-grid">
     <label>Contato<input name="contact" defaultValue={editing?.contact}/></label>
     <label>Telefone<input name="phone" defaultValue={editing?.phone}/></label>
     <label>WhatsApp<input name="whatsapp" defaultValue={editing?.whatsapp}/></label>
     <label>E-mail<input name="email" type="email" defaultValue={editing?.email}/></label>
     <label>Marcas<input name="brands" defaultValue={editing?.brands}/></label>
     <label>Prazo de entrega (dias)<input name="leadTimeDays" type="number" min="0" defaultValue={editing?.lead_time_days}/></label>
     <label>Condições de pagamento<input name="paymentTerms" defaultValue={editing?.payment_terms}/></label>
     <label>Pedido mínimo<input name="minOrderValue" type="number" step="0.01" min="0" defaultValue={editing?.min_order_value}/></label>
    </div>
    <label>Frete<input name="freight" defaultValue={editing?.freight}/></label>
    <label>Observações<textarea name="notes" defaultValue={editing?.notes}/></label>
    <div className="modal-actions"><button type="button" className="secondary" onClick={()=>setModalOpen(false)}>Cancelar</button><button className="primary" disabled={busy}>{busy?"Salvando…":"Salvar"}</button></div>
   </form>
  </div></div>}
 </div>;
}

type KitComponent={blingProductId:string;quantity:number;sku:string;name:string};
type CorrectionRow={id:number;blingProductId:string;sku:string;productName:string;classification:string;previousCost:number|null;correctedCost:number;evidence:string;validFrom:string;validTo:string|null;sourceOccurrenceDedupKey:string|null;superseded:boolean;createdBy:string;createdAt:string};
type CostProduct={id:number;blingProductId:string;sku:string;name:string;brand:string;supplier:string;blingCost:number;isKit:boolean;kitComponents:KitComponent[];history:CorrectionRow[];current:CorrectionRow|null};
type NfeNote={id:string;numero:string;data:string;valor:number;itens:{codigo:string;descricao:string;quantidade:number;valor:number}[]};

const classificationLabels:Record<string,string>={ausente:"Custo ausente",estimado:"Custo estimado",inconsistente:"Custo inconsistente",aumento_custo:"Aumento de custo",divergencia_kit:"Divergência de kit/unidade"};
const todayIso=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Fortaleza"}).format(new Date());

/** Gestão de Custos (OS seção 3) — ferramenta operacional pra tratar custo ausente/estimado/
 *  inconsistente, aumento de custo e divergência de kit. Toda correção é gravada SÓ na
 *  tabela interna cost_corrections (app/api/cost-corrections) — nunca escreve no Bling, preço
 *  de venda, marketplace, Nuvemshop, estoque ou documento fiscal. */
function CostManagementTab({costFocus,onReturnToOccurrence}:{costFocus:CostFocus|null;onReturnToOccurrence?:(occurrenceId:number)=>void}){
 const [q,setQ]=useState(costFocus?.sku||costFocus?.blingProductId||"");
 const [results,setResults]=useState<CostProduct[]>([]);
 const [loading,setLoading]=useState(false);
 const [selected,setSelected]=useState<CostProduct|null>(null);
 const [form,setForm]=useState({classification:"ausente",correctedCost:"",evidence:"",validFrom:todayIso(),validTo:""});
 const [saving,setSaving]=useState(false);
 const [notice,setNotice]=useState(""),[error,setError]=useState("");
 const [searchError,setSearchError]=useState("");
 const [nfeNotes,setNfeNotes]=useState<NfeNote[]>([]);
 const [nfeLoading,setNfeLoading]=useState(false);
 const [nfeError,setNfeError]=useState("");

 async function search(query:string,focus?:{blingProductId:string;sku:string}){
  if(query.trim().length<2){setResults([]);setSearchError("");return}
  setLoading(true);setSearchError("");
  try{
   const r=await fetch(`/api/cost-corrections?q=${encodeURIComponent(query.trim())}`);
   const d=await r.json().catch(()=>({}));
   if(!r.ok){setResults([]);setSearchError(d.error||"Não foi possível buscar. Tente novamente.");return}
   const products=d.products||[];
   setResults(products);
   if(focus){const match=products.find((p:CostProduct)=>(focus.blingProductId&&p.blingProductId===focus.blingProductId)||(focus.sku&&p.sku===focus.sku));if(match)selectProduct(match)}
  }finally{setLoading(false)}
 }
 useEffect(()=>{const t=setTimeout(()=>search(q),300);return()=>clearTimeout(t)},[q]); // eslint-disable-line react-hooks/exhaustive-deps
 // Chegando da aba Alertas ("Investigar e corrigir custo") — busca e seleciona direto o produto da ocorrência (pode não ter bling_product_id, só sku/nome).
 useEffect(()=>{if(costFocus)search(costFocus.sku||costFocus.blingProductId,costFocus)},[costFocus?.blingProductId,costFocus?.sku]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect

 function selectProduct(p:CostProduct){
  setSelected(p);setNotice("");setError("");setNfeNotes([]);setNfeError("");
  setForm({classification:"ausente",correctedCost:"",evidence:"",validFrom:todayIso(),validTo:""});
 }

 async function submitCorrection(e:FormEvent<HTMLFormElement>){
  e.preventDefault();
  if(!selected)return;
  setSaving(true);setError("");setNotice("");
  try{
   const r=await fetch("/api/cost-corrections",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
    blingProductId:selected.blingProductId,sku:selected.sku,productName:selected.name,
    classification:form.classification,previousCost:selected.current?selected.current.correctedCost:selected.blingCost,
    correctedCost:Number(form.correctedCost),evidence:form.evidence,validFrom:form.validFrom,validTo:form.validTo||null,
    sourceOccurrenceDedupKey:costFocus?.occurrenceDedupKey||null,
   })});
   const d=await r.json();
   if(!r.ok)throw new Error(d.error||"Não foi possível salvar a correção.");
   setNotice("Correção registrada. O relatório de Gestão de Rentabilidade recalcula CMV/margem com esse custo a partir da próxima consulta, só dentro da janela de validade informada.");
   await search(q);
  }catch(err){setError(err instanceof Error?err.message:"Não foi possível salvar a correção.")}
  finally{setSaving(false)}
 }

 async function lookupNfe(){
  if(!selected?.supplier){setNfeError("Este produto não tem fornecedor cadastrado — cadastre em Fornecedores ou vincule em Produtos.");return}
  setNfeLoading(true);setNfeError("");setNfeNotes([]);
  try{
   const r=await fetch(`/api/cost-corrections/nfe-lookup?supplier=${encodeURIComponent(selected.supplier)}`);
   const d=await r.json();
   if(!r.ok){setNfeError(d.error||"Não foi possível consultar as notas fiscais.");return}
   setNfeNotes(d.notes||[]);
   if(d.errors?.length)setNfeError(d.errors.join(" · "));
  }finally{setNfeLoading(false)}
 }

 return <div className="suprim-grid">
  <section className="panel cmv-table">
   <div className="cmv-filters" style={{padding:14,borderBottom:"1px solid var(--border)"}}>
    <label>Buscar por SKU, código Bling ou nome<input value={q} onChange={e=>setQ(e.target.value)} placeholder="Ex.: 123456 ou nome do produto"/></label>
   </div>
   {loading?<div className="loading">Buscando…</div>:
   !results.length?<div className="cmv-empty"><span>{searchError?"✕":"▥"}</span><strong>{searchError?"Não foi possível buscar":q.trim().length<2?"Digite ao menos 2 caracteres":"Nenhum produto encontrado"}</strong><p>{searchError||"Busque por SKU, código do produto no Bling ou parte do nome."}</p></div>:
   <div className="cmv-columns" style={{gridTemplateColumns:"1.6fr .8fr .8fr 1fr"}}><span>Produto</span><span>Custo Bling</span><span>Custo corrigido</span><span>Classificação</span></div>}
   {results.length>0&&<div className="rentab-card-rows">{results.map(p=>
    <div key={p.id} className={selected?.id===p.id?"cmv-columns dark-cells rentab-row-sel":"cmv-columns dark-cells"} style={{gridTemplateColumns:"1.6fr .8fr .8fr 1fr",cursor:"pointer"}} onClick={()=>selectProduct(p)}>
     <span data-label="Produto"><strong>{p.name}</strong><small>{p.sku||"Sem SKU"} · {p.brand||"Sem marca"}</small></span>
     <span data-label="Custo Bling">{money(p.blingCost)}</span>
     <span data-label="Custo corrigido">{p.current?money(p.current.correctedCost):"—"}</span>
     <span data-label="Classificação">{p.current?classificationLabels[p.current.classification]:p.isKit?"Kit":"—"}</span>
    </div>)}
   </div>}
  </section>
  <section className="panel">
   <h3>Diagnóstico e correção</h3>
   <div className="detail">
   {!selected?<p>Selecione um produto na lista pra ver referência do Bling, kit, notas fiscais e registrar uma correção.</p>:<>
    {costFocus?.occurrenceId!=null&&onReturnToOccurrence&&<button type="button" className="suprim-back-link" onClick={()=>onReturnToOccurrence(costFocus.occurrenceId!)}>← Voltar para a ocorrência em Alertas</button>}
    <h2>{selected.name}</h2>
    <p>{selected.sku||"Sem SKU"} · {selected.brand||"Sem marca"} · Fornecedor: {selected.supplier||"não cadastrado"}</p>
    <div className="metrics">
     <div><small>Custo no Bling</small><strong>{money(selected.blingCost)}</strong></div>
     <div><small>Custo corrigido vigente</small><strong>{selected.current?money(selected.current.correctedCost):"—"}</strong></div>
    </div>

    {selected.isKit&&<div className="note"><b>Composição do kit</b><br/>{selected.kitComponents.length?selected.kitComponents.map(c=><div key={c.blingProductId} className="line"><span>{c.name} ({c.sku||c.blingProductId})</span><b>{c.quantity}x</b></div>):"Sem componentes cadastrados no Bling."}</div>}

    <div className="note">
     <b>Notas fiscais de compra do fornecedor</b><br/>
     <button type="button" className="secondary" disabled={nfeLoading} onClick={lookupNfe} style={{marginTop:8}}>{nfeLoading?"Consultando…":"Consultar notas fiscais"}</button>
     {nfeError&&<p className="rentab-diagnosis" style={{marginTop:8}}>{nfeError}</p>}
     {nfeNotes.map(n=><div key={n.id} style={{marginTop:8}}><small>NF {n.numero} · {n.data} · {money(n.valor)}</small>
      {n.itens.filter(i=>i.codigo===selected.sku).map((i,idx)=><div className="line" key={idx}><span>{i.descricao} ({i.quantidade}x)</span><b>{money(i.valor)}</b></div>)}
      {!n.itens.some(i=>i.codigo===selected.sku)&&<p className="rentab-diagnosis">Esta nota não tem item com o SKU deste produto.</p>}
     </div>)}
    </div>

    {selected.history.length>0&&<div className="note"><b>Histórico de correções</b><br/>{selected.history.map(h=><div key={h.id} className="line"><span>{classificationLabels[h.classification]} · {h.validFrom}{h.validTo?` a ${h.validTo}`:" (indefinida)"}{h.superseded?" · substituída":""}</span><b>{money(h.correctedCost)}</b></div>)}</div>}

    <form onSubmit={submitCorrection} className="product-edit-form" style={{marginTop:14}}>
     <label>Classificação<select value={form.classification} onChange={e=>setForm({...form,classification:e.target.value})}>{Object.entries(classificationLabels).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
     <label>Custo corrigido<input type="number" step="0.01" min="0.01" value={form.correctedCost} onChange={e=>setForm({...form,correctedCost:e.target.value})} required/></label>
     <label>Evidência (NF-e, cálculo ou referência usada)<input value={form.evidence} onChange={e=>setForm({...form,evidence:e.target.value})} placeholder="Ex.: NF-e 12345 do fornecedor X" required/></label>
     <label>Válido a partir de<input type="date" value={form.validFrom} onChange={e=>setForm({...form,validFrom:e.target.value})} required/></label>
     <label>Válido até (opcional — vazio = indefinido)<input type="date" value={form.validTo} onChange={e=>setForm({...form,validTo:e.target.value})}/></label>
     <button className="primary" disabled={saving}>{saving?"Salvando…":"Registrar correção"}</button>
    </form>
    {notice&&<div className="connection-success cmv-error" style={{marginTop:10}}><strong>{notice}</strong></div>}
    {error&&<div className="form-error cmv-error" style={{marginTop:10}}>{error}</div>}
   </>}
   </div>
  </section>
 </div>;
}

type ChannelPolicy={channel:string;pricingMethod:string;marginMin:number;marginIdeal:number;markupIdeal:number|null;taxRate:number};
type PriceSheetRow={blingProductId:string;sku:string;name:string;brand:string;cost:number;currentPrice:number|null;saleCount30d:number;newPrice:number|null};
type ImportHistory={id:number;channel:string;sku_count:number;divergence_count:number;notes:string;created_by:string;created_at:string};
type RowSimulation={status:"sem_preco_novo"|"ok"|"abaixo_ideal"|"abaixo_minimo"|"indefinido";metricLabel:string;metricValue:number|null};

function simulateRow(row:PriceSheetRow,policy:ChannelPolicy,observedFeeRate:number|null):RowSimulation{
 if(row.newPrice==null||row.newPrice<=0)return {status:"sem_preco_novo",metricLabel:"—",metricValue:null};
 if(!(row.cost>0))return {status:"indefinido",metricLabel:"custo ausente",metricValue:null};
 if(policy.pricingMethod==="markup_cost"){
  const markup=effectiveMarkup(row.newPrice,row.cost);
  if(markup==null)return {status:"indefinido",metricLabel:"—",metricValue:null};
  const requiredMarkup=1+(policy.markupIdeal||0)/100;
  return {status:markup+1e-6<requiredMarkup?"abaixo_ideal":"ok",metricLabel:`markup ${markup.toFixed(2)}x`,metricValue:markup};
 }
 const rates={commissionRate:observedFeeRate??0,freightRate:0,otherFeesRate:0,taxRate:policy.taxRate/100};
 const marginPct=projectedContributionMarginPct(row.newPrice,row.cost,rates);
 if(marginPct==null)return {status:"indefinido",metricLabel:"—",metricValue:null};
 const status=marginPct+1e-6<policy.marginMin?"abaixo_minimo":marginPct+1e-6<policy.marginIdeal?"abaixo_ideal":"ok";
 return {status,metricLabel:`margem contrib. ${marginPct.toFixed(1)}%`,metricValue:marginPct};
}

const simStatusLabel:Record<RowSimulation["status"],string>={sem_preco_novo:"sem preço novo",ok:"dentro da política",abaixo_ideal:"abaixo do ideal",abaixo_minimo:"abaixo do mínimo",indefinido:"não calculável"};

/** Edição de preços em massa pelo Excel (OS Sprint 01, seção 5) — exporta a planilha,
 *  recebe de volta com a coluna "Preço novo" preenchida, valida SKU a SKU, compara com o
 *  preço médio praticado (30d) e simula a política comercial vigente (seção 6, só leitura,
 *  nunca reconfigurada aqui). Nada é enviado a nenhum sistema externo nesta entrega — é
 *  comparação/simulação dentro da intranet; aplicação comercial depende de autorização futura. */
function BulkPriceExcelTab(){
 const [channels,setChannels]=useState<ChannelPolicy[]>([]);
 const [channel,setChannel]=useState("");
 const [policy,setPolicy]=useState<ChannelPolicy|null>(null);
 const [observedFeeRate,setObservedFeeRate]=useState<number|null>(null);
 const [rows,setRows]=useState<PriceSheetRow[]>([]);
 const [history,setHistory]=useState<ImportHistory[]>([]);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState(""),[notice,setNotice]=useState("");
 const [importWarnings,setImportWarnings]=useState<string[]>([]);
 const [saving,setSaving]=useState(false);
 const fileInputRef=useRef<HTMLInputElement>(null);

 useEffect(()=>{(async()=>{
  const r=await fetch("/api/products/price-sheet");
  if(r.ok){const d=await r.json();setChannels(d.channels||[])}
  setLoading(false);
 })()},[]);

 async function loadChannel(ch:string){
  setChannel(ch);setError("");setNotice("");setImportWarnings([]);
  if(!ch){setRows([]);setPolicy(null);setHistory([]);return}
  setLoading(true);
  try{
   const [sheetRes,productsRes]=await Promise.all([
    fetch(`/api/products/price-sheet?channel=${encodeURIComponent(ch)}`).then(r=>r.json()),
    fetch("/api/products").then(r=>r.ok?r.json():null),
   ]);
   if(sheetRes.error)throw new Error(sheetRes.error);
   setPolicy(sheetRes.policy);setObservedFeeRate(sheetRes.observedVariableFeeRate??null);setHistory(sheetRes.history||[]);
   const practiced=(sheetRes.practicedPrices||{}) as Record<string,{currentPrice:number|null;saleCount30d:number}>;
   type ProductRow={bling_product_id:string;sku:string;name:string;brand:string;cost:number};
   const products=(productsRes?.products||[]) as ProductRow[];
   setRows(products.map(p=>{const pr=practiced[p.bling_product_id];return{blingProductId:p.bling_product_id,sku:p.sku||"",name:p.name,brand:p.brand||"",cost:Number(p.cost)||0,currentPrice:pr?.currentPrice??null,saleCount30d:pr?.saleCount30d??0,newPrice:null}}));
  }catch(err){setError(err instanceof Error?err.message:"Não foi possível carregar a planilha.");setRows([])}
  finally{setLoading(false)}
 }

 function exportExcel(){
  const data=rows.map(r=>({"SKU":r.sku,"Produto":r.name,"Marca":r.brand,"Custo (Bling)":Number(r.cost.toFixed(2)),[`Preço médio praticado (30d) — ${channel}`]:r.currentPrice!=null?Number(r.currentPrice.toFixed(2)):"","Vendas (30d)":r.saleCount30d,"Preço novo":""}));
  const ws=XLSX.utils.json_to_sheet(data);
  const wb=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb,ws,"Preços");
  XLSX.writeFile(wb,`precos-${channel.replace(/[^a-z0-9]+/gi,"_")}-${new Date().toISOString().slice(0,10)}.xlsx`);
 }

 async function importExcel(e:React.ChangeEvent<HTMLInputElement>){
  const file=e.target.files?.[0];
  if(fileInputRef.current)fileInputRef.current.value="";
  if(!file)return;
  setError("");setNotice("");
  const warnings:string[]=[];
  try{
   const buffer=await file.arrayBuffer();
   const wb=XLSX.read(buffer,{type:"array"});
   const ws=wb.Sheets[wb.SheetNames[0]];
   const parsed=XLSX.utils.sheet_to_json<Record<string,unknown>>(ws,{defval:""});
   const bySku=new Map(rows.map(r=>[r.sku.trim().toLowerCase(),r]));
   let matched=0;
   const updated=rows.map(r=>({...r}));
   const updatedBySku=new Map(updated.map(r=>[r.sku.trim().toLowerCase(),r]));
   for(const line of parsed){
    const sku=String(line["SKU"]??"").trim();
    if(!sku)continue;
    const row=updatedBySku.get(sku.toLowerCase())||bySku.get(sku.toLowerCase());
    if(!row){warnings.push(`SKU "${sku}" não encontrado no catálogo deste canal — ignorado.`);continue}
    const raw=line["Preço novo"];
    const value=typeof raw==="number"?raw:Number(String(raw).replace(",","."));
    if(raw===""||raw==null)continue;
    if(!Number.isFinite(value)||value<=0){warnings.push(`SKU "${sku}": preço novo inválido ("${raw}") — ignorado.`);continue}
    row.newPrice=value;matched++;
   }
   setRows(updated);
   setImportWarnings(warnings);
   setNotice(`${matched} SKU(s) com preço novo importado${warnings.length?` · ${warnings.length} alerta(s)`:""}.`);
  }catch{
   setError("Não foi possível ler a planilha. Confirme que é um .xlsx exportado por esta tela.");
  }
 }

 async function saveHistory(){
  const withNewPrice=rows.filter(r=>r.newPrice!=null);
  if(!policy||!withNewPrice.length)return;
  const divergenceCount=withNewPrice.filter(r=>{const s=simulateRow(r,policy,observedFeeRate);return s.status==="abaixo_ideal"||s.status==="abaixo_minimo"}).length;
  setSaving(true);
  try{
   const r=await fetch("/api/products/price-sheet",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({channel,skuCount:withNewPrice.length,divergenceCount,notes:`Importação simulada — ${withNewPrice.length} SKU(s), ${divergenceCount} divergência(s) de política comercial.`})});
   const d=await r.json();
   if(!r.ok)throw new Error(d.error||"Não foi possível registrar o histórico.");
   setHistory(d.history||[]);
   setNotice("Simulação registrada no histórico. Nenhum preço foi alterado em nenhum sistema — essa comparação é só interna.");
  }catch(err){setError(err instanceof Error?err.message:"Não foi possível registrar o histórico.")}
  finally{setSaving(false)}
 }

 const withNewPriceCount=rows.filter(r=>r.newPrice!=null).length;
 const divergenceCount=policy?rows.filter(r=>{const s=simulateRow(r,policy,observedFeeRate);return s.status==="abaixo_ideal"||s.status==="abaixo_minimo"}).length:0;

 return <div>
  <section className="cmv-filters panel">
   <label>Canal<select value={channel} onChange={e=>loadChannel(e.target.value)}><option value="">Selecione um canal configurado em Gestão de Rentabilidade</option>{channels.map(c=><option key={c.channel} value={c.channel}>{c.channel}</option>)}</select></label>
   {policy&&<small style={{display:"block",marginTop:6}}>Política vigente: {policy.pricingMethod==="markup_cost"?`markup ideal ${policy.markupIdeal}% sobre o custo`:`margem de contribuição ideal ${policy.marginIdeal}% (mínima ${policy.marginMin}%)`}{policy.pricingMethod==="contribution_margin"&&observedFeeRate!=null&&<> · taxa variável média observada (30d): {(observedFeeRate*100).toFixed(1)}% — estimativa, não garantia</>}</small>}
  </section>

  {error&&<div className="form-error cmv-error">{error}</div>}
  {notice&&<div className="connection-success cmv-error">{notice}</div>}
  {importWarnings.length>0&&<div className="note" style={{margin:"0 0 14px"}}><b>Alertas da importação</b><br/>{importWarnings.slice(0,20).map((w,i)=><div key={i} className="rentab-diagnosis">{w}</div>)}{importWarnings.length>20&&<div className="rentab-diagnosis">+ {importWarnings.length-20} outro(s) alerta(s)…</div>}</div>}

  {channel&&!loading&&<>
   <div className="table-head" style={{border:0,padding:"0 0 14px",flexWrap:"wrap",gap:8}}>
    <strong>{rows.length} produto(s)</strong><span> · {withNewPriceCount} com preço novo · {divergenceCount} divergência(s) de política</span>
    <div style={{marginLeft:"auto",display:"flex",gap:8}}>
     <button className="secondary" onClick={exportExcel} disabled={!rows.length}>⇩ Exportar Excel</button>
     <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" style={{display:"none"}} onChange={importExcel}/>
     <button className="secondary" onClick={()=>fileInputRef.current?.click()}>⇧ Importar planilha</button>
     <button className="primary" disabled={!withNewPriceCount||saving} onClick={saveHistory}>{saving?"Registrando…":"Registrar no histórico"}</button>
    </div>
   </div>
   <section className="panel cmv-table">
    <div className="cmv-columns" style={{gridTemplateColumns:"1.6fr .8fr .8fr .8fr 1.2fr"}}><span>Produto</span><span>Custo</span><span>Preço atual (30d)</span><span>Preço novo</span><span>Simulação</span></div>
    {rows.length?<div className="rentab-card-rows">{rows.map(r=>{const sim=policy?simulateRow(r,policy,observedFeeRate):null;return <div className="cmv-columns dark-cells" key={r.blingProductId} style={{gridTemplateColumns:"1.6fr .8fr .8fr .8fr 1.2fr"}}>
     <span data-label="Produto"><strong>{r.name}</strong><small>{r.sku||"Sem SKU"} · {r.brand||"Sem marca"}</small></span>
     <span data-label="Custo">{money(r.cost)}</span>
     <span data-label="Preço atual">{r.currentPrice!=null?money(r.currentPrice):"—"}{r.saleCount30d>0&&<small> · {r.saleCount30d} venda(s)</small>}</span>
     <span data-label="Preço novo">{r.newPrice!=null?money(r.newPrice):"—"}</span>
     <span data-label="Simulação">{sim?<small className={`margin-pill ${sim.status==="ok"?"bom":sim.status==="abaixo_minimo"?"negativa":sim.status==="abaixo_ideal"?"abaixo_piso":"desconhecida"}`}>{simStatusLabel[sim.status]}</small>:"—"}{sim?.metricValue!=null&&<small> · {sim.metricLabel}</small>}</span>
    </div>})}</div>:<div className="cmv-empty"><span>▥</span><strong>Nenhum produto</strong></div>}
   </section>

   {history.length>0&&<section className="panel" style={{marginTop:14}}><h3>Histórico de importações/simulações — {channel}</h3><div className="detail">{history.map(h=><div key={h.id} className="line"><span>{new Date(h.created_at).toLocaleString("pt-BR")} · {h.created_by||"—"}</span><b>{h.sku_count} SKU(s) · {h.divergence_count} divergência(s)</b></div>)}</div></section>}
  </>}
  {!channel&&!loading&&<div className="cmv-empty"><span>▥</span><strong>Selecione um canal pra começar</strong><p>A planilha usa a política comercial já configurada em Gestão de Rentabilidade (margem/markup ideal) — nada é alterado lá.</p></div>}
  {loading&&<div className="loading">Carregando…</div>}
 </div>;
}
