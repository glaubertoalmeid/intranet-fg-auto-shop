"use client";
import {useEffect,useMemo,useState} from "react";

type Group={label:string;revenue:number;cmv:number;profit:number;margin:number;quantity:number;orders:number;ticketMedio:number};
type Data={from:string;to:string;empty?:boolean;totals:Group;byChannel:Group[];bySeller:Group[];byBrand:Group[];byCategory:Group[];topProducts:(Group&{sku:string})[];bottomProducts:(Group&{sku:string})[];topCustomers:Group[];leaders:{revenueLeader:Group|null;profitLeader:Group|null}};

const money=(v:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(v||0);
const pct=(v:number)=>`${(v||0).toFixed(1).replace(".",",")}%`;

type TimelineDay={date:string;weekday:string;revenue:number;orders:number;ticketMedio:number;available:boolean;inProgress:boolean;byChannel:{label:string;revenue:number}[]};
type TimelinePeriod={label:string;revenue:number;orders:number;inProgress?:boolean};
type TimelineData={from:string;to:string;channel:string;totalDays:number;elapsedDays:number;days:TimelineDay[];weeks:TimelinePeriod[];months:TimelinePeriod[];totals:{revenue:number;orders:number;ticketMedio:number};dailyAverage:number;bestDay:TimelineDay|null;worstDay:TimelineDay|null;comparison:{previousFrom:string;previousTo:string;previousRevenue:number;pct:number|null;reason?:string}};

const dateBR=(d:string)=>new Intl.DateTimeFormat("pt-BR",{day:"2-digit",month:"2-digit",timeZone:"UTC"}).format(new Date(`${d}T00:00:00Z`));
const weekdayLong=(d:string)=>{const s=new Intl.DateTimeFormat("pt-BR",{weekday:"long",timeZone:"UTC"}).format(new Date(`${d}T00:00:00Z`));return s.charAt(0).toUpperCase()+s.slice(1)};
const signedPct=(v:number|null)=>v===null?"—":`${v>=0?"+":""}${v.toFixed(1).replace(".",",")}%`;
const moneyAxis=(v:number)=>{const abs=Math.abs(v);if(abs>=1000000)return `R$ ${(v/1000000).toFixed(1).replace(".",",")}mi`;if(abs>=1000)return `R$ ${(v/1000).toFixed(v%1000===0?0:1).replace(".",",")}mil`;return money(v)};
// Escala "redonda" pro eixo Y (0, step, 2*step...) em vez do valor máximo bruto — mesma técnica de qualquer
// biblioteca de gráfico, implementada à mão aqui porque o projeto não usa lib de gráfico (ver globals.css).
function buildAxisTicks(max:number){
 if(max<=0)return {axisMax:10,ticks:[0,10]};
 const rough=max/4,mag=Math.pow(10,Math.floor(Math.log10(rough))),norm=rough/mag;
 const step=(norm<1.5?1:norm<3?2:norm<7?5:10)*mag;
 const axisMax=Math.ceil(max/step)*step;
 const ticks:number[]=[];
 for(let v=0;v<=axisMax+1e-9;v+=step)ticks.push(Math.round(v*100)/100);
 return {axisMax,ticks};
}
// Nome comercial simplificado só pra exibição (ex.: "Shopee - Via APP Bling 14/04/2025 12:49:59" -> "Shopee") —
// nunca usado como chave de agrupamento/cor/filtro, que continuam no identificador completo original.
const simplifyChannelName=(label:string)=>label.split(" - ")[0].trim()||label;

export default function ComercialView(){
 // Padrão = mês vigente (dia 1 até hoje), pela data local — toISOString() é UTC e vira o dia seguinte à noite.
 const now=new Date(),pad=(n:number)=>String(n).padStart(2,"0");
 const today=`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())}`,monthStart=`${now.getFullYear()}-${pad(now.getMonth()+1)}-01`;
 const [from,setFrom]=useState(monthStart),[to,setTo]=useState(today),[data,setData]=useState<Data|null>(null),[loading,setLoading]=useState(true),[tab,setTab]=useState<"canais"|"produtos"|"clientes">("canais");

 async function load(){setLoading(true);const r=await fetch(`/api/commercial?from=${from}&to=${to}`);if(r.ok)setData(await r.json());setLoading(false)}
 useEffect(()=>{load()},[]); // eslint-disable-line react-hooks/exhaustive-deps

 const totals=data?.totals||{revenue:0,cmv:0,profit:0,margin:0,quantity:0,orders:0,ticketMedio:0};
 const {revenueLeader,profitLeader}=data?.leaders||{revenueLeader:null,profitLeader:null};
 const sameLeader=revenueLeader&&profitLeader&&revenueLeader.label===profitLeader.label;
 const channelNames=useMemo(()=>(data?.byChannel||[]).map(c=>c.label),[data]);

 return <div className="cmv-area comercial-area">
  <header className="cmv-head"><div><p className="eyebrow">COMERCIAL</p><h1>De onde vem o faturamento</h1><p>Canais, vendedores, marcas, categorias, produtos e clientes.</p></div></header>

  <section className="cmv-filters panel comercial-filters">
   <label>Período<input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label>
   <label>até<input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label>
   <button className="secondary" onClick={load}>Aplicar período</button>
  </section>

  {loading?<div className="loading">Carregando…</div>:data?.empty?<div className="cmv-empty"><span>▥</span><strong>Ainda não há vendas sincronizadas</strong><p>Sincronize o CMV em Gestão de Rentabilidade para alimentar o Comercial.</p></div>:<>
   <section className="cmv-kpis comercial-kpis">
    <article className="panel"><span>FATURAMENTO</span><strong>{money(totals.revenue)}</strong></article>
    <article className="panel"><span>PEDIDOS</span><strong>{totals.orders}</strong></article>
    <article className="panel"><span>TICKET MÉDIO</span><strong>{money(totals.ticketMedio)}</strong></article>
    <article className="panel"><span>LUCRO BRUTO</span><strong>{money(totals.profit)}</strong></article>
    <article className="panel"><span>MARGEM</span><strong>{pct(totals.margin)}</strong></article>
   </section>

   <RevenueTimeline from={data?.from||""} to={data?.to||""} channels={channelNames}/>

   {revenueLeader&&profitLeader&&<section className="leader-callout">
    <div><span>CANAL QUE MAIS VENDE</span><strong>{revenueLeader.label}</strong><small>{money(revenueLeader.revenue)} em faturamento</small></div>
    <div><span>CANAL QUE MAIS DÁ LUCRO</span><strong>{profitLeader.label}</strong><small>{money(profitLeader.profit)} de lucro · {pct(profitLeader.margin)} de margem</small></div>
    {!sameLeader&&<p className="leader-note">São canais diferentes — faturar mais não é o mesmo que lucrar mais; comissão e frete corroem a margem de forma desigual entre canais.</p>}
   </section>}

   <div className="purchasing-tabs">
    <button className={tab==="canais"?"tab active":"tab"} onClick={()=>setTab("canais")}>Canais, vendedores, marcas</button>
    <button className={tab==="produtos"?"tab active":"tab"} onClick={()=>setTab("produtos")}>Produtos</button>
    <button className={tab==="clientes"?"tab active":"tab"} onClick={()=>setTab("clientes")}>Clientes</button>
   </div>

   {tab==="canais"&&<>
    <ChannelShareChart rows={data?.byChannel||[]} totalRevenue={totals.revenue}/>
    <div className="comercial-groups">
     <GroupTable title="Por canal" rows={data?.byChannel||[]}/>
     <GroupTable title="Por vendedor" rows={data?.bySeller||[]}/>
     <GroupTable title="Por marca" rows={data?.byBrand||[]}/>
     <GroupTable title="Por categoria" rows={data?.byCategory||[]}/>
    </div>
   </>}

   {tab==="produtos"&&<div className="comercial-groups">
    <ProductTable title="Produtos mais vendidos" rows={data?.topProducts||[]}/>
    <ProductTable title="Produtos menos vendidos" rows={data?.bottomProducts||[]}/>
   </div>}

   {tab==="clientes"&&<section className="panel cmv-table">
    <div className="cmv-columns comercial-columns"><span>Cliente</span><span>Pedidos</span><span>Faturamento</span><span>Ticket médio</span></div>
    {(data?.topCustomers||[]).length?data!.topCustomers.map(c=><div className="cmv-columns comercial-columns" key={c.label}><span>{c.label}</span><span>{c.orders}</span><span>{money(c.revenue)}</span><span>{money(c.ticketMedio)}</span></div>):<div className="cmv-empty"><span>▥</span><strong>Sem dados de cliente</strong><p>O Bling não retornou nome de contato para os pedidos do período.</p></div>}
   </section>}
  </>}
 </div>;
}

// Paleta categórica validada (ordem fixa — nunca reciclada por posição/rank) e cor
// atribuída pela identidade do canal (hash do nome), não pelo lugar no ranking, pra que
// o mesmo canal sempre apareça com a mesma cor mesmo quando o período muda a ordem.
const CHANNEL_PALETTE=["#2a78d6","#eb6834","#1baf7a","#eda100","#e87ba4","#008300","#4a3aa7","#e34948"];
function colorForChannel(label:string){
 let hash=0;for(let i=0;i<label.length;i++)hash=(hash*31+label.charCodeAt(i))|0;
 return CHANNEL_PALETTE[Math.abs(hash)%CHANNEL_PALETTE.length];
}

function ChannelShareChart({rows,totalRevenue}:{rows:Group[];totalRevenue:number}){
 if(!rows.length)return null;
 const max=Math.max(...rows.map(r=>r.revenue),1);
 return <section className="panel comercial-chart">
  <div className="table-head"><strong>Faturamento por canal</strong><span> · % do total do período</span></div>
  <div className="channel-chart">
   {rows.map(r=>{
    const share=totalRevenue?(r.revenue/totalRevenue)*100:0;
    const widthPct=(r.revenue/max)*100;
    return <div className="channel-bar-row" key={r.label}>
     <span className="channel-bar-label">{r.label}</span>
     <div className="channel-bar-track">
      <div className="channel-bar-fill" style={{width:`${widthPct}%`,background:colorForChannel(r.label)}}/>
     </div>
     <span className="channel-bar-value">{money(r.revenue)} · {pct(share)}</span>
    </div>;
   })}
  </div>
 </section>;
}

function GroupTable({title,rows}:{title:string;rows:Group[]}){
 return <section className="panel cmv-table comercial-group-table">
  <div className="table-head"><strong>{title}</strong></div>
  <div className="cmv-columns comercial-columns"><span>{title.replace("Por ","")}</span><span>Pedidos</span><span>Faturamento</span><span>Margem</span></div>
  {rows.length?rows.map(r=><div className="cmv-columns comercial-columns" key={r.label}><span>{r.label}</span><span>{r.orders}</span><span>{money(r.revenue)}</span><span>{pct(r.margin)}</span></div>):<div className="cmv-empty small"><p>Sem dados no período.</p></div>}
 </section>;
}

function ProductTable({title,rows}:{title:string;rows:(Group&{sku:string})[]}){
 return <section className="panel cmv-table comercial-group-table">
  <div className="table-head"><strong>{title}</strong></div>
  <div className="cmv-columns comercial-columns"><span>Produto</span><span>Qtd.</span><span>Faturamento</span><span>Margem</span></div>
  {rows.length?rows.map(r=><div className="cmv-columns comercial-columns" key={`${r.label}-${r.sku}`}><span><strong>{r.label}</strong><small>{r.sku}</small></span><span>{r.quantity}</span><span>{money(r.revenue)}</span><span>{pct(r.margin)}</span></div>):<div className="cmv-empty small"><p>Sem dados no período.</p></div>}
 </section>;
}

// Evolução do faturamento (Comercial) — reaproveita a mesma cmv_sales/revenue já usada pelo
// restante do Comercial (mesma regra de contabilização, mesmo filtro de período), só reagrupada
// por dia/semana/mês em vez de por canal/vendedor. Busca própria em /api/commercial/revenue-timeline,
// disparada só quando o período já aplicado muda (data?.from/data?.to), nunca a cada tecla do filtro.
function RevenueTimeline({from,to,channels}:{from:string;to:string;channels:string[]}){
 const [channel,setChannel]=useState("all");
 const [granularity,setGranularity]=useState<"diario"|"semanal"|"mensal"|"acumulado">("diario");
 const [timeline,setTimeline]=useState<TimelineData|null>(null);
 const [loading,setLoading]=useState(true);
 const [selected,setSelected]=useState<number|null>(null);

 useEffect(()=>{
  if(!from||!to)return;
  setLoading(true);setSelected(null); // eslint-disable-line react-hooks/set-state-in-effect -- carga via fetch ao mudar período/canal, mesmo padrão já usado nas outras telas do app
  const qs=new URLSearchParams({from,to});
  if(channel!=="all")qs.set("channel",channel);
  fetch(`/api/commercial/revenue-timeline?${qs}`).then(r=>r.ok?r.json():null).then(d=>{if(d&&!d.error)setTimeline(d)}).finally(()=>setLoading(false));
 },[from,to,channel]);

 const cumulative=useMemo(()=>{
  if(!timeline)return [];
  let running=0;
  return timeline.days.map(d=>{if(d.available)running+=d.revenue;return {...d,cumulative:running}});
 },[timeline]);

 if(!from||!to)return null;

 return <section className="panel revenue-timeline">
  <div className="table-head revenue-timeline-head">
   <strong>Evolução do faturamento</strong>
   <div className="revenue-timeline-controls">
    <select value={channel} onChange={e=>setChannel(e.target.value)}>
     <option value="all">Todos os canais</option>
     {channels.map(c=><option key={c} value={c}>{simplifyChannelName(c)}</option>)}
    </select>
    <div className="purchasing-tabs revenue-granularity-tabs">
     {(["diario","semanal","mensal","acumulado"] as const).map(g=><button key={g} type="button" className={granularity===g?"tab active":"tab"} onClick={()=>setGranularity(g)}>{g==="diario"?"Diário":g==="semanal"?"Semanal":g==="mensal"?"Mensal":"Acumulado"}</button>)}
    </div>
   </div>
  </div>

  {loading?<div className="loading">Carregando…</div>:!timeline?<div className="cmv-empty small"><p>Não foi possível carregar a evolução do faturamento.</p></div>:<>
   <div className="revenue-timeline-kpis">
    {channel!=="all"&&<article><span>FATURAMENTO · {simplifyChannelName(channel).toUpperCase()}</span><strong>{money(timeline.totals.revenue)}</strong></article>}
    <article><span>MÉDIA DIÁRIA</span><strong>{money(timeline.dailyAverage)}</strong></article>
    <article><span>MELHOR DIA</span><strong>{timeline.bestDay?money(timeline.bestDay.revenue):"—"}</strong><small>{timeline.bestDay?dateBR(timeline.bestDay.date):"sem vendas no período"}</small></article>
    <article><span>PIOR DIA</span><strong>{timeline.worstDay?money(timeline.worstDay.revenue):"—"}</strong><small>{timeline.worstDay?dateBR(timeline.worstDay.date):"sem vendas no período"}</small></article>
    {channel!=="all"&&<article><span>PEDIDOS · {simplifyChannelName(channel).toUpperCase()}</span><strong>{timeline.totals.orders}</strong></article>}
    <article><span>VS. PERÍODO ANTERIOR</span><strong className={timeline.comparison.pct!==null&&timeline.comparison.pct<0?"revenue-neg":timeline.comparison.pct!==null&&timeline.comparison.pct>0?"revenue-pos":""}>{timeline.comparison.reason==="dia_em_andamento"?"—":signedPct(timeline.comparison.pct)}</strong><small>{timeline.comparison.reason==="dia_em_andamento"?"dia ainda em andamento, sem dia completo pra comparar":timeline.comparison.previousRevenue?`período anterior: ${money(timeline.comparison.previousRevenue)}`:"sem base de comparação"}</small></article>
   </div>

   {granularity==="acumulado"
    ?<CumulativeChart days={cumulative}/>
    :<BarTimeline
       rows={
        granularity==="diario"?timeline.days.map(d=>({key:d.date,label:dateBR(d.date),revenue:d.revenue,orders:d.orders,available:d.available,inProgress:d.inProgress})):
        granularity==="semanal"?timeline.weeks.map(w=>({key:w.label,label:w.label,revenue:w.revenue,orders:w.orders,available:true,inProgress:!!w.inProgress})):
        timeline.months.map(m=>({key:m.label,label:m.label,revenue:m.revenue,orders:m.orders,available:true,inProgress:!!m.inProgress}))
       }
       selectable={granularity==="diario"}
       selected={selected}
       onSelect={setSelected}
     />}

   {granularity==="diario"&&selected!==null&&timeline.days[selected]&&<DayDetail day={timeline.days[selected]}/>}
  </>}
 </section>;
}

function BarTimeline({rows,selectable,selected,onSelect}:{rows:{key:string;label:string;revenue:number;orders:number;available:boolean;inProgress:boolean}[];selectable:boolean;selected:number|null;onSelect:(i:number|null)=>void}){
 // Tooltip por toque: :hover do CSS não existe em celular/tablet — o tap já dispara onClick,
 // então alternamos aqui uma classe que força a mesma exibição do tooltip, sem duplicar lógica de
 // CSS. Reseta quando o conjunto de colunas muda (outro período/canal/granularidade), mas não a
 // cada clique (a assinatura usa as chaves das linhas, não a referência do array).
 const [tooltipIndex,setTooltipIndex]=useState<number|null>(null);
 const rowsSignature=rows.map(r=>r.key).join("|");
 useEffect(()=>{setTooltipIndex(null)},[rowsSignature]); // eslint-disable-line react-hooks/set-state-in-effect -- reseta o tooltip ativo ao trocar período/canal/granularidade, mesmo padrão já usado nas outras telas do app

 if(!rows.length)return <div className="cmv-empty small"><p>Sem dados no período.</p></div>;
 const max=Math.max(...rows.filter(r=>r.available).map(r=>r.revenue),1);
 const {axisMax,ticks}=buildAxisTicks(max);
 // Barras preenchem a largura toda (flex:1 por coluna) — rótulo de todo dia só cabe sem
 // sobreposição até ~8 colunas; acima disso, espaça e inclina a cada N colunas. O dia em
 // andamento sempre mostra o próprio rótulo (com "*"), mesmo fora do espaçamento normal.
 const compact=rows.length>8;
 const labelEvery=Math.max(1,Math.ceil(rows.length/(compact?16:rows.length)));
 const showValues=rows.length<=20;
 const hasInProgress=rows.some(r=>r.inProgress);
 return <div className="revenue-chart-wrap">
  <div className="revenue-chart-grid">
   {/* Eixo Y em coluna própria — nunca sobrepõe as barras nem o eixo X, que fica numa linha
      própria abaixo do gráfico (não dentro de cada coluna), garantindo que toda barra tenha
      exatamente a mesma linha de base, tenha ou não rótulo de data visível. */}
   <div className="revenue-yaxis">
    {ticks.map(t=><span key={t} className="revenue-ytick" style={{bottom:`${axisMax?(t/axisMax)*100:0}%`}}>{moneyAxis(t)}</span>)}
   </div>
   <div className="revenue-plot-col">
    <div className="revenue-plot">
     <div className="revenue-gridlines">
      {ticks.map(t=><div key={t} className="revenue-gridline-h" style={{bottom:`${axisMax?(t/axisMax)*100:0}%`}}/>)}
     </div>
     <div className="revenue-bar-row">
      {rows.map((r,i)=>{
       const heightPct=r.available?(r.revenue>0?Math.max((r.revenue/axisMax)*100,1.5):0):0;
       const cls=["revenue-bar-col"];
       if(!r.available)cls.push("future");
       if(r.inProgress)cls.push("today");
       if(selectable)cls.push("clickable");
       if(selected===i)cls.push("selected");
       if(tooltipIndex===i)cls.push("tooltip-active");
       return <div className={cls.join(" ")} key={r.key} onClick={()=>{setTooltipIndex(p=>p===i?null:i);if(selectable)onSelect(selected===i?null:i)}}>
        <div className="revenue-bar-track">
         {r.available?<div className="revenue-bar-fill" style={{height:`${heightPct}%`}}>
           {showValues&&r.revenue>0&&<span className="revenue-bar-value">{moneyAxis(r.revenue)}</span>}
          </div>:<div className="revenue-bar-placeholder"/>}
         <div className="revenue-bar-tooltip">
          <strong>{r.label}</strong>
          <span>{r.available?money(r.revenue):"Dado indisponível"}</span>
          {r.available&&<span>{r.orders} pedido{r.orders===1?"":"s"}</span>}
          {r.inProgress&&<span className="revenue-tooltip-partial">Valor parcial — dia ainda não fechado</span>}
         </div>
        </div>
       </div>;
      })}
     </div>
     <div className="revenue-xaxis-row">
      {rows.map((r,i)=><span key={r.key} className={compact?"revenue-bar-label rotated":"revenue-bar-label"}>{(i%labelEvery===0||r.inProgress)?`${r.label}${r.inProgress?"*":""}`:""}</span>)}
     </div>
    </div>
   </div>
  </div>
  {hasInProgress&&<p className="revenue-chart-note">* dia em andamento — valor parcial, ainda não fechado</p>}
 </div>;
}

function CumulativeChart({days}:{days:(TimelineDay&{cumulative:number})[]}){
 const available=days.filter(d=>d.available);
 if(!available.length)return <div className="cmv-empty small"><p>Sem dados no período.</p></div>;
 const max=Math.max(...available.map(d=>d.cumulative),1);
 const w=Math.max(days.length*8,320),h=180;
 const pts=days.map((d,i)=>({x:(i/Math.max(days.length-1,1))*w,y:d.available?h-(d.cumulative/max)*h:null,d}));
 const linePts=pts.filter((p):p is {x:number;y:number;d:TimelineDay&{cumulative:number}}=>p.y!==null);
 const path=linePts.map((p,i)=>`${i===0?"M":"L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
 const last=linePts[linePts.length-1];
 return <div className="revenue-chart-wrap">
  <svg className="revenue-line-svg" viewBox={`0 0 ${w} ${h}`} style={{minWidth:`${w}px`}} preserveAspectRatio="none" role="img" aria-label="Faturamento acumulado no período">
   {[0,0.5,1].map(f=><line key={f} x1={0} x2={w} y1={h-f*h} y2={h-f*h} className="revenue-gridline"/>)}
   <path d={path} className="revenue-line-path" fill="none"/>
   {last&&<circle cx={last.x} cy={last.y} r={4} className="revenue-line-dot"/>}
  </svg>
 </div>;
}

function DayDetail({day}:{day:TimelineDay}){
 const total=day.byChannel.reduce((a,c)=>a+c.revenue,0);
 return <div className="panel revenue-daydetail">
  <div className="table-head"><strong>{weekdayLong(day.date)}, {dateBR(day.date)}</strong>{day.inProgress&&<span className="revenue-badge-progress">Dia em andamento</span>}</div>
  <div className="revenue-daydetail-kpis">
   <article><span>FATURAMENTO</span><strong>{money(day.revenue)}</strong></article>
   <article><span>PEDIDOS</span><strong>{day.orders}</strong></article>
   <article><span>TICKET MÉDIO</span><strong>{money(day.ticketMedio)}</strong></article>
  </div>
  {day.byChannel.length?<div className="revenue-daydetail-channels">
   <div className="channel-stack-bar">{day.byChannel.map(c=><div key={c.label} style={{width:`${total?(c.revenue/total)*100:0}%`,background:colorForChannel(c.label)}} title={`${simplifyChannelName(c.label)} · ${money(c.revenue)}`}/>)}</div>
   <ul className="channel-stack-legend">
    {day.byChannel.map(c=><li key={c.label}><span className="legend-dot" style={{background:colorForChannel(c.label)}}/>{simplifyChannelName(c.label)}<b>{money(c.revenue)}</b><small>{total?pct((c.revenue/total)*100):"0,0%"}</small></li>)}
   </ul>
  </div>:<div className="cmv-empty small"><p>Sem vendas neste dia.</p></div>}
 </div>;
}
