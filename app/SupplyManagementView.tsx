"use client";
import {FormEvent,useEffect,useState} from "react";
import ProductsView from "./ProductsView";
import PurchasingView from "./PurchasingView";
import {Icon} from "../lib/icons";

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
 useEffect(()=>{if(initialTab)setTab(initialTab)},[initialTab]);

 return <div className="cmv-area suprim-area">
  <header className="cmv-head"><div><p className="eyebrow">GESTÃO DE SUPRIMENTOS</p><h1>Produtos, estoque, custos e compras</h1><p>Catálogo, estoque, correção de custos, reposição e fornecedores num só lugar.</p></div></header>
  <nav className="purchasing-tabs suprim-subnav">{TABS.map(([key,label])=><button key={key} className={tab===key?"tab active":"tab"} onClick={()=>setTab(key)}>{label}</button>)}</nav>
  {tab==="visao_geral"&&<OverviewTab onNavigate={setTab}/>}
  {tab==="produtos"&&<ProductsView openProductId={openProductId}/>}
  {tab==="estoque"&&<StockTab/>}
  {tab==="custos"&&<CostManagementTab costFocus={costFocus||null} onReturnToOccurrence={onReturnToOccurrence}/>}
  {tab==="compras"&&<PurchasingView/>}
  {tab==="fornecedores"&&<SuppliersTab/>}
 </div>;
}

function OverviewTab({onNavigate}:{onNavigate:(t:SupplyTab)=>void}){
 const [summary,setSummary]=useState({total:0,zerado:0,abaixoMinimo:0,parado90:0,estoqueValorCusto:0});
 const [purchasing,setPurchasing]=useState({valorARepor:0,itensAbaixoDaRegua:0,zeradosQueVendem:0});
 const [supplierCount,setSupplierCount]=useState(0);
 const [loading,setLoading]=useState(true);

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
 </>;
}

type StockAlert="zerado"|"abaixo_minimo"|"excesso"|"parado_30"|"parado_60"|"parado_90";
type StockProduct={id:number;sku:string;name:string;brand:string;stock_physical:number;min_stock:number;max_stock:number;location:string;alerts:StockAlert[]};
const stockAlertLabels:Record<StockAlert,string>={zerado:"Estoque zerado",abaixo_minimo:"Abaixo do mínimo",excesso:"Excesso de estoque",parado_30:"30 dias sem venda",parado_60:"60 dias sem venda",parado_90:"90 dias sem venda"};
const stockAlertClass:Record<StockAlert,string>={zerado:"alert-critical",abaixo_minimo:"alert-warning",excesso:"alert-info",parado_30:"alert-muted",parado_60:"alert-muted",parado_90:"alert-critical"};
const stockSeverity:Record<StockAlert,number>={zerado:4,abaixo_minimo:3,parado_90:2,parado_60:2,parado_30:1,excesso:1};

/** Lente dedicada de estoque sobre os mesmos dados de /api/products (nenhuma lógica nova de
 *  estoque — a OS pede explicitamente deixar aprimoramentos de estoque pra etapas
 *  posteriores). Só reorganiza/prioriza por criticidade o que já existe na aba Produtos. */
function StockTab(){
 const [products,setProducts]=useState<StockProduct[]>([]);
 const [loading,setLoading]=useState(true);
 const [alertFilter,setAlertFilter]=useState<StockAlert|"">("");

 useEffect(()=>{fetch("/api/products").then(r=>r.ok?r.json():null).then(d=>{if(d)setProducts(d.products||[])}).finally(()=>setLoading(false))},[]);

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
  <section className="cmv-filters panel">
   <label>Alerta<select value={alertFilter} onChange={e=>setAlertFilter(e.target.value as StockAlert|"")}><option value="">Todos (ordenado por criticidade)</option>{Object.entries(stockAlertLabels).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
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
 useEffect(()=>{load()},[]);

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
 const [nfeNotes,setNfeNotes]=useState<NfeNote[]>([]);
 const [nfeLoading,setNfeLoading]=useState(false);
 const [nfeError,setNfeError]=useState("");

 async function search(query:string,focus?:{blingProductId:string;sku:string}){
  if(query.trim().length<2){setResults([]);return}
  setLoading(true);
  try{
   const r=await fetch(`/api/cost-corrections?q=${encodeURIComponent(query.trim())}`);
   if(r.ok){
    const d=await r.json(),products=d.products||[];
    setResults(products);
    if(focus){const match=products.find((p:CostProduct)=>(focus.blingProductId&&p.blingProductId===focus.blingProductId)||(focus.sku&&p.sku===focus.sku));if(match)selectProduct(match)}
   }
  }finally{setLoading(false)}
 }
 useEffect(()=>{const t=setTimeout(()=>search(q),300);return()=>clearTimeout(t)},[q]); // eslint-disable-line react-hooks/exhaustive-deps
 // Chegando da aba Alertas ("Investigar e corrigir custo") — busca e seleciona direto o produto da ocorrência (pode não ter bling_product_id, só sku/nome).
 useEffect(()=>{if(costFocus)search(costFocus.sku||costFocus.blingProductId,costFocus)},[costFocus?.blingProductId,costFocus?.sku]); // eslint-disable-line react-hooks/exhaustive-deps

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
   !results.length?<div className="cmv-empty"><span>▥</span><strong>{q.trim().length<2?"Digite ao menos 2 caracteres":"Nenhum produto encontrado"}</strong><p>Busque por SKU, código do produto no Bling ou parte do nome.</p></div>:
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
