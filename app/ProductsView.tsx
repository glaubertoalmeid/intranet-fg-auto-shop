"use client";
import {FormEvent,useEffect,useState} from "react";

type Alert="zerado"|"abaixo_minimo"|"excesso"|"parado_30"|"parado_60"|"parado_90";
type Product={id:number;bling_product_id:string;sku:string;name:string;brand:string;category:string;supplier:string;cost:number;sale_price:number;stock_physical:number;unit:string;min_stock:number;max_stock:number;location:string;status:string;last_sale_at:string;qty30:number;qty60:number;qty90:number;revenue90:number;abcClass:"A"|"B"|"C";alerts:Alert[]};
type Summary={total:number;zerado:number;abaixoMinimo:number;parado90:number;estoqueValorCusto:number;reconciliacaoCapitalImobilizado?:{excluidoPorKit:number;excluidoPorInativo:number;corrigidoPorEstoqueNegativo:number}};
type ListResponse={products:Product[];filters:{brands:string[];categories:string[]};summary:Summary};
type SalesByChannel={channel:string;quantity:number;revenue:number;grossProfit:number;grossMarginPct:number|null;firstSaleDate:string|null;lastSaleDate:string|null};
type PurchaseHistoryEntry={date:string;supplier:string;unitCost:number;quantity:number;nfeNumero:string};
type Purchases={firstPurchaseDate:string|null;lastPurchaseDate:string|null;lastPurchaseCost:number|null;suppliers:string[];history:PurchaseHistoryEntry[];hasData:boolean};
type StockAlertRef={id:number;title:string;priority:string;status:string;created_at:string};
type Detail={product:Record<string,unknown>;sales:{qty30:number;qty60:number;qty90:number;revenue30:number};salesByChannel:SalesByChannel[];firstSaleDate:string|null;lastSaleDate:string|null;listings:{id:number;platform:string;status:string;sale_price:number;ml_permalink:string;ml_publish_status:string;shopee_item_id:string;shopee_publish_status:string}[];alerts:Alert[];daysOfCoverage:number|null;needsPurchase:boolean;capitalInvested:number;isKit:boolean;firstSeenAt:string|null;purchases:Purchases;stockAlerts:StockAlertRef[]};
const dateBr=(v:string|null)=>{if(!v)return "—";const raw=/^\d{4}-\d{2}-\d{2}/.test(v)?new Date(`${v.slice(0,10)}T12:00:00`):new Date(v);return Number.isNaN(raw.getTime())?"—":raw.toLocaleDateString("pt-BR")};

const money=(v:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(v||0);
const alertLabels:Record<Alert,string>={zerado:"Estoque zerado",abaixo_minimo:"Abaixo do mínimo",excesso:"Excesso de estoque",parado_30:"30 dias sem venda",parado_60:"60 dias sem venda",parado_90:"90 dias sem venda"};
const alertClass:Record<Alert,string>={zerado:"alert-critical",abaixo_minimo:"alert-warning",excesso:"alert-info",parado_30:"alert-muted",parado_60:"alert-muted",parado_90:"alert-critical"};

export default function ProductsView({openProductId}:{openProductId?:number|null}={}){
 const [data,setData]=useState<ListResponse|null>(null),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[error,setError]=useState("");
 const [q,setQ]=useState(""),[brand,setBrand]=useState(""),[category,setCategory]=useState(""),[alert,setAlertFilter]=useState("");
 const [detailId,setDetailId]=useState<number|null>(null),[detail,setDetail]=useState<Detail|null>(null);
 const [costBusy,setCostBusy]=useState(false),[costNotice,setCostNotice]=useState("");

 async function load(){
  setLoading(true);
  const params=new URLSearchParams();if(q)params.set("q",q);if(brand)params.set("brand",brand);if(category)params.set("category",category);if(alert)params.set("alert",alert);
  const r=await fetch(`/api/products?${params}`);if(r.ok)setData(await r.json());
  setLoading(false);
 }
 useEffect(()=>{load()},[]); // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{const t=setTimeout(load,300);return()=>clearTimeout(t)},[q,brand,category,alert]); // eslint-disable-line react-hooks/exhaustive-deps
 // Vindo da busca global (Ctrl+K): abre direto o produto clicado.
 useEffect(()=>{if(openProductId)openDetail(openProductId)},[openProductId]); // eslint-disable-line react-hooks/exhaustive-deps

 async function sync(){
  setBusy(true);setError("");setNotice("Consultando catálogo e estoque no Bling…");
  try{const r=await fetch("/api/products",{method:"POST"}),d=await r.json();if(!r.ok)throw new Error(d.error||"Não foi possível sincronizar.");await load();setNotice(`${d.imported} produto(s) sincronizados.`)}
  catch(e){setNotice("");setError(e instanceof Error?e.message:"Não foi possível sincronizar os produtos.")}
  finally{setBusy(false)}
 }

 async function openDetail(id:number){setDetailId(id);setDetail(null);setCostNotice("");const r=await fetch(`/api/products/${id}`);if(r.ok)setDetail(await r.json())}
 // Grava o custo direto no Bling (fonte de verdade) — a própria ficha local só reflete isso
 // na próxima sincronização ("Sincronizar com o Bling"), por isso o aviso depois de salvar.
 async function saveCost(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!detail)return;
  const blingProductId=String(detail.product.bling_product_id||"");
  const cost=Number(new FormData(e.currentTarget).get("cost"));
  if(!blingProductId||!(cost>0))return;
  setCostBusy(true);setCostNotice("");
  try{
   const r=await fetch("/api/admin/update-bling-product-cost",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({items:[{blingProductId,cost}]})});
   const d=await r.json();
   if(!r.ok||d.failed?.length)throw new Error(d.error||d.failed?.[0]?.error||"Não foi possível salvar o custo.");
   setCostNotice("Custo gravado no Bling. Clique em \"↻ Sincronizar com o Bling\" (e, no relatório de CMV, em \"Recalcular custos\") pra atualizar aqui e nas vendas já registradas.");
  }catch(err){setCostNotice(err instanceof Error?err.message:"Não foi possível salvar o custo.")}
  finally{setCostBusy(false)}
 }
 async function saveDetail(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(!detailId)return;
  const f=new FormData(e.currentTarget);
  const r=await fetch(`/api/products/${detailId}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({minStock:Number(f.get("minStock")),maxStock:Number(f.get("maxStock")),location:f.get("location"),subcategory:f.get("subcategory")})});
  if(r.ok){await openDetail(detailId);await load()}
 }

 const products=data?.products||[],filters=data?.filters||{brands:[],categories:[]},summary=data?.summary||{total:0,zerado:0,abaixoMinimo:0,parado90:0,estoqueValorCusto:0};

 return <div className="cmv-area products-area">
  <header className="cmv-head"><div><p className="eyebrow">PRODUTOS E ESTOQUE</p><h1>Cadastro mestre e alertas</h1><p>Visão 360º de cada produto, sincronizada do Bling.</p></div><div className="head-actions"><button className="primary" disabled={busy} onClick={sync}>{busy?"Sincronizando…":"↻ Sincronizar com o Bling"}</button></div></header>
  {error&&<div className="form-error cmv-error">{error}</div>}{notice&&<div className="connection-success cmv-error"><strong>{busy?"↻ ":"✓ "}{notice}</strong></div>}

  <section className="cmv-kpis products-kpis">
   <article className="panel"><span>PRODUTOS CADASTRADOS</span><strong>{summary.total}</strong></article>
   <article className="panel alert-critical-card"><span>ESTOQUE ZERADO</span><strong>{summary.zerado}</strong></article>
   <article className="panel alert-warning-card"><span>ABAIXO DO MÍNIMO</span><strong>{summary.abaixoMinimo}</strong></article>
   <article className="panel alert-muted-card"><span>90+ DIAS SEM VENDA</span><strong>{summary.parado90}</strong></article>
   <article className="panel"><span>ESTOQUE A CUSTO</span><strong>{money(summary.estoqueValorCusto)}</strong>{summary.reconciliacaoCapitalImobilizado&&(summary.reconciliacaoCapitalImobilizado.excluidoPorKit||summary.reconciliacaoCapitalImobilizado.excluidoPorInativo||summary.reconciliacaoCapitalImobilizado.corrigidoPorEstoqueNegativo)?<small title="Diferença explicada em relação ao Capital Imobilizado (Estoque Inteligente): exclui kit e produto inativo, não reduz por estoque negativo.">Difere do Capital Imobilizado (ver Estoque) — kit/inativo/estoque negativo</small>:null}</article>
  </section>

  <section className="cmv-filters panel products-filters">
   <label>Buscar<input placeholder="Nome, SKU ou GTIN" value={q} onChange={e=>setQ(e.target.value)}/></label>
   <label>Marca<select value={brand} onChange={e=>setBrand(e.target.value)}><option value="">Todas as marcas</option>{filters.brands.map(b=><option key={b} value={b}>{b}</option>)}</select></label>
   <label>Categoria<select value={category} onChange={e=>setCategory(e.target.value)}><option value="">Todas as categorias</option>{filters.categories.map(c=><option key={c} value={c}>{c}</option>)}</select></label>
   <label>Alerta<select value={alert} onChange={e=>setAlertFilter(e.target.value)}><option value="">Todos</option>{Object.entries(alertLabels).map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
  </section>

  <section className="panel cmv-table products-table">
   <div className="cmv-columns products-columns"><span>Produto / SKU</span><span>Marca</span><span>Estoque</span><span>Vendas 30d</span><span>Curva</span><span>Alertas</span></div>
   {loading?<div className="loading">Carregando…</div>:products.length?<div>{products.map(p=>
    <button className="cmv-columns products-columns product-row" key={p.id} onClick={()=>openDetail(p.id)}>
     <span><strong>{p.name}</strong><small>{p.sku||"Sem SKU"}</small></span>
     <span>{p.brand||"—"}</span>
     <span>{p.stock_physical}{p.unit&&p.unit!=="UN"?` ${p.unit}`:""}</span>
     <span>{p.qty30}</span>
     <span><em className={`abc-badge abc-${p.abcClass}`}>{p.abcClass}</em></span>
     <span className="alert-badges">{p.alerts.length?p.alerts.slice(0,2).map(a=><i className={alertClass[a]} key={a}>{alertLabels[a]}</i>):<i className="alert-ok">Sem alertas</i>}</span>
    </button>)}
   </div>:<div className="cmv-empty"><span>▥</span><strong>Nenhum produto cadastrado</strong><p>Clique em Sincronizar com o Bling para importar o catálogo.</p></div>}
  </section>

  {detailId&&<div className="modal-wrap" onClick={()=>setDetailId(null)}><div className="modal modal-wide" onClick={e=>e.stopPropagation()}>
   <div className="modal-head"><h2>Visão 360º do produto</h2><button onClick={()=>setDetailId(null)}>×</button></div>
   {!detail?<div className="loading">Carregando…</div>:<>
    <div className="product-detail-head">
     <div><strong>{String(detail.product.name)}</strong><span>{String(detail.product.sku||"Sem SKU")} · {String(detail.product.brand||"Sem marca")}</span></div>
     {detail.needsPurchase&&<span className="alert-critical">Necessidade de compra: SIM</span>}
    </div>
    <div className="product-detail-grid">
     <div><span>Estoque atual</span><strong>{String(detail.product.stock_physical)}{detail.product.unit&&detail.product.unit!=="UN"?` ${String(detail.product.unit)}`:""}</strong></div>
     <div><span>Custo</span><form onSubmit={saveCost} className="cost-edit-form"><input name="cost" type="number" step="0.01" min="0" defaultValue={Number(detail.product.cost)||""} placeholder="0,00"/><button className="secondary" disabled={costBusy}>{costBusy?"Salvando…":"Salvar"}</button></form></div>
     <div><span>Preço de venda</span><strong>{money(Number(detail.product.sale_price))}</strong></div>
     <div><span>Vendas 30 dias</span><strong>{detail.sales.qty30} un.</strong></div>
     <div><span>Vendas 90 dias</span><strong>{detail.sales.qty90} un.</strong></div>
     <div><span>Cobertura</span><strong>{detail.daysOfCoverage!=null?`${detail.daysOfCoverage.toFixed(0)} dias`:"—"}</strong></div>
     <div><span>Capital investido em estoque</span><strong>{detail.isKit?"—":money(detail.capitalInvested)}</strong>{detail.isKit&&<small>Kit — estoque virtual, capital já contado nos componentes</small>}</div>
     <div><span>Primeira venda registrada</span><strong>{dateBr(detail.firstSaleDate)}</strong></div>
     <div><span>Última venda registrada</span><strong>{dateBr(detail.lastSaleDate)}</strong></div>
    </div>
    {costNotice&&<div className="connection-success cmv-error" style={{marginBottom:14}}><strong>{costNotice}</strong></div>}
    {detail.alerts.length>0&&<div className="detail-alerts">{detail.alerts.map(a=><i className={alertClass[a]} key={a}>{alertLabels[a]}</i>)}</div>}
    {detail.listings.length>0&&<div className="detail-listings"><strong>Anúncios</strong>{detail.listings.map(l=><span key={l.id}>{l.platform==="ml"||l.platform==="ambos"?`Mercado Livre: ${l.ml_publish_status||"—"}`:""} {l.shopee_item_id?`· Shopee: ${l.shopee_publish_status||"—"}`:""}</span>)}</div>}
    {detail.listings.length===0&&Number(detail.product.stock_physical)>0&&<p className="rentab-diagnosis">Nenhum anúncio cadastrado nesta intranet pra este produto, apesar de haver estoque disponível (hipótese de lacuna de anúncio — não confirmada).</p>}

    <div className="note">
     <b>Histórico de vendas por canal</b><br/>
     {detail.salesByChannel.length?detail.salesByChannel.map(c=><div key={c.channel} className="line"><span>{c.channel} · {c.quantity} un. · 1ª venda {dateBr(c.firstSaleDate)} · última {dateBr(c.lastSaleDate)}</span><b>{money(c.revenue)}<small> · lucro bruto {money(c.grossProfit)}{c.grossMarginPct!=null?` (${c.grossMarginPct.toFixed(1).replace(".",",")}%)`:""}</small></b></div>):<span className="rentab-diagnosis">Nenhuma venda registrada por esta aplicação ainda.</span>}
     {detail.salesByChannel.length>0&&<small className="rentab-diagnosis">Lucro bruto = receita − custo histórico (sem comissão/frete/imposto do canal) — margem de contribuição completa por canal está na Gestão de Rentabilidade.</small>}
    </div>

    <div className="note">
     <b>Histórico de compras {detail.purchases.suppliers.length?`· fornecedor(es): ${detail.purchases.suppliers.join(", ")}`:""}</b><br/>
     {detail.purchases.hasData?<>
      <span className="rentab-diagnosis">1ª compra sincronizada: {dateBr(detail.purchases.firstPurchaseDate)} · última: {dateBr(detail.purchases.lastPurchaseDate)}{detail.purchases.lastPurchaseCost!=null?` (${money(detail.purchases.lastPurchaseCost)}/un.)`:""}</span>
      {detail.purchases.history.slice(0,10).map((h,i)=><div key={i} className="line"><span>NF {h.nfeNumero} · {dateBr(h.date)} · {h.supplier||"fornecedor não identificado"}</span><b>{h.quantity}x {money(h.unitCost)}</b></div>)}
     </>:<span className="rentab-diagnosis">Dados insuficientes — este produto ainda não teve nenhuma NF-e de compra sincronizada (a sincronização incremental, ver lib/purchase-history.ts, cobre só a partir de quando começou a rodar; histórico anterior a isso não é inventado aqui).</span>}
    </div>

    {detail.stockAlerts.length>0&&<div className="note"><b>Alertas de estoque abertos</b><br/>{detail.stockAlerts.map(a=><div key={a.id} className="line"><span>{a.title}</span><b className={`margin-pill ${a.priority==="alta"?"negativa":a.priority==="média"?"abaixo_piso":"bom"}`}>{a.priority}</b></div>)}</div>}

    <form onSubmit={saveDetail} className="product-edit-form">
     <label>Estoque mínimo<input name="minStock" type="number" step="1" defaultValue={String(detail.product.min_stock)}/></label>
     <label>Estoque máximo<input name="maxStock" type="number" step="1" defaultValue={String(detail.product.max_stock)}/></label>
     <label>Localização física<input name="location" defaultValue={String(detail.product.location||"")}/></label>
     <label>Subcategoria<input name="subcategory" defaultValue={String(detail.product.subcategory||"")}/></label>
     <button className="primary">Salvar</button>
    </form>
   </>}
  </div></div>}
 </div>;
}
