import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {fetchAllRows,getSupabase} from "../../../../lib/supabase";

const isDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v);
const num=(v:unknown)=>Number(v)||0;
const fortalezaToday=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Fortaleza"}).format(new Date());

type SaleRow={sale_id:string;sale_date:string;revenue:number;channel:string};
type DayPoint={date:string;weekday:string;revenue:number;orders:number;ticketMedio:number;available:boolean;inProgress:boolean;byChannel:{label:string;revenue:number}[]};

function dayCount(from:string,to:string){return Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/86400000)+1}
function addDays(d:string,n:number){const dt=new Date(`${d}T00:00:00Z`);dt.setUTCDate(dt.getUTCDate()+n);return dt.toISOString().slice(0,10)}
function weekdayShort(d:string){return new Intl.DateTimeFormat("pt-BR",{weekday:"short",timeZone:"UTC"}).format(new Date(`${d}T00:00:00Z`)).replace(".","")}
function mondayOf(d:string){const dt=new Date(`${d}T00:00:00Z`);const dow=dt.getUTCDay();dt.setUTCDate(dt.getUTCDate()+(dow===0?-6:1-dow));return dt.toISOString().slice(0,10)}
function monthOf(d:string){return d.slice(0,7)}

// Soma de faturamento bruto no período/canal — mesma leitura de cmv_sales/revenue usada por
// /api/commercial (sem filtro de cancelled: reaproveita a mesma definição de "faturamento" já
// exibida nos KPIs do Comercial, pra que a soma diária reconcilie com o total já mostrado ali).
async function sumRevenue(from:string,to:string,channel:string|null){
 const rows=await fetchAllRows<{revenue:number}>((f,t)=>{
  let q=getSupabase().from("cmv_sales").select("revenue").gte("sale_date",from).lte("sale_date",to).range(f,t);
  if(channel)q=q.eq("channel",channel);
  return q;
 });
 return rows.reduce((a,r)=>a+num(r.revenue),0);
}

export async function GET(request:Request){
 try{
  await requirePermission("comercial");
  const url=new URL(request.url);
  const from=url.searchParams.get("from")||"",to=url.searchParams.get("to")||"";
  if(!isDate(from)||!isDate(to)||from>to)return NextResponse.json({error:"Período inválido."},{status:400});
  const channelParam=url.searchParams.get("channel");
  const channel=channelParam&&channelParam!=="all"?channelParam:null;

  const rows=await fetchAllRows<SaleRow>((f,t)=>{
   let q=getSupabase().from("cmv_sales").select("sale_id,sale_date,revenue,channel").gte("sale_date",from).lte("sale_date",to).range(f,t);
   if(channel)q=q.eq("channel",channel);
   return q;
  });

  const today=fortalezaToday();
  const totalDays=dayCount(from,to);

  const byDay=new Map<string,{revenue:number;orders:Set<string>;channels:Map<string,number>}>();
  for(const r of rows){
   const d=r.sale_date;
   const g=byDay.get(d)||{revenue:0,orders:new Set<string>(),channels:new Map<string,number>()};
   g.revenue+=num(r.revenue);g.orders.add(r.sale_id);
   const label=r.channel||"Sem canal";
   g.channels.set(label,(g.channels.get(label)||0)+num(r.revenue));
   byDay.set(d,g);
  }

  const days:DayPoint[]=[];
  for(let i=0;i<totalDays;i++){
   const d=addDays(from,i);
   const g=byDay.get(d);
   const isFuture=d>today;
   days.push({
    date:d,weekday:weekdayShort(d),
    revenue:g?g.revenue:0,orders:g?g.orders.size:0,
    ticketMedio:g&&g.orders.size?g.revenue/g.orders.size:0,
    available:!isFuture,inProgress:d===today,
    byChannel:g?[...g.channels.entries()].map(([label,revenue])=>({label,revenue})).sort((a,b)=>b.revenue-a.revenue):[],
   });
  }

  const weekMap=new Map<string,{start:string;revenue:number;orders:number;hasFuture:boolean}>();
  for(const d of days){
   const wk=mondayOf(d.date);
   const g=weekMap.get(wk)||{start:wk,revenue:0,orders:0,hasFuture:false};
   if(d.available){g.revenue+=d.revenue;g.orders+=d.orders}else g.hasFuture=true;
   weekMap.set(wk,g);
  }
  const weeks=[...weekMap.values()].sort((a,b)=>a.start<b.start?-1:1)
   .map(w=>({label:`${w.start.slice(8,10)}/${w.start.slice(5,7)}`,start:w.start,revenue:w.revenue,orders:w.orders,inProgress:w.hasFuture||days.some(d=>mondayOf(d.date)===w.start&&d.inProgress)}));

  const monthMap=new Map<string,{revenue:number;orders:number;hasFuture:boolean}>();
  for(const d of days){
   const m=monthOf(d.date);
   const g=monthMap.get(m)||{revenue:0,orders:0,hasFuture:false};
   if(d.available){g.revenue+=d.revenue;g.orders+=d.orders}else g.hasFuture=true;
   monthMap.set(m,g);
  }
  const monthNames=["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"];
  const months=[...monthMap.entries()].sort((a,b)=>a[0]<b[0]?-1:1)
   .map(([m,g])=>({label:`${monthNames[Number(m.slice(5,7))-1]}/${m.slice(2,4)}`,month:m,revenue:g.revenue,orders:g.orders,inProgress:g.hasFuture}));

  const totals=days.reduce((a,d)=>({revenue:a.revenue+d.revenue,orders:a.orders+d.orders}),{revenue:0,orders:0});
  const elapsedDays=days.filter(d=>d.available).length||1;
  const dailyAverage=totals.revenue/elapsedDays;
  const ticketMedio=totals.orders?totals.revenue/totals.orders:0;

  const soldDays=days.filter(d=>d.orders>0);
  const bestDay=soldDays.length?soldDays.reduce((a,d)=>d.revenue>a.revenue?d:a):null;
  const worstDay=soldDays.length?soldDays.reduce((a,d)=>d.revenue<a.revenue?d:a):null;

  // Comparação com período anterior equivalente — exclui o dia de hoje quando ele está em
  // andamento (dado parcial), senão o período atual perderia pra um período anterior inteiro só
  // por ainda não ter acabado. Comparação some (não aparece 0% nem distorcida) quando sobra zero
  // dia completo pra comparar (ex.: usuário seleciona só "hoje").
  const hasInProgress=days.some(d=>d.inProgress);
  const comparisonDays=hasInProgress?totalDays-1:totalDays;
  let previousFrom="",previousTo="",previousRevenue=0,comparisonPct:number|null=null,comparisonReason:string|undefined;
  if(comparisonDays>0){
   const comparisonTo=addDays(from,comparisonDays-1);
   const currentComparable=days.filter(d=>d.date<=comparisonTo).reduce((a,d)=>a+d.revenue,0);
   previousTo=addDays(from,-1);previousFrom=addDays(previousTo,-(comparisonDays-1));
   previousRevenue=await sumRevenue(previousFrom,previousTo,channel);
   comparisonPct=previousRevenue>0?((currentComparable-previousRevenue)/previousRevenue)*100:null;
  }else comparisonReason="dia_em_andamento";

  return NextResponse.json({
   from,to,channel:channel||"all",totalDays,elapsedDays,
   days,weeks,months,
   totals:{...totals,ticketMedio},dailyAverage,bestDay,worstDay,
   comparison:{previousFrom,previousTo,previousRevenue,pct:comparisonPct,reason:comparisonReason},
  });
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar a evolução do faturamento."},{status:500})}
}
