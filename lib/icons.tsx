// Ícones outline no padrão Lucide (viewBox 24x24, stroke-width 1.7-2, cantos arredondados) —
// mesmo conjunto de traçados usado no protótipo de referência FG-DESIGN-SYSTEM-V1 (app.js),
// reaproveitado tal como está em vez de reinterpretado, para manter fidelidade visual exata.
// `currentColor` em stroke permite herdar a cor do elemento pai (nav ativo/hover, kpi danger/warn...).
import type {SVGProps} from "react";

export type IconName=
 |"home"|"cart"|"box"|"tag"|"shop"|"return"|"chat"|"users"|"chart"|"settings"
 |"target"|"layers"|"folder"|"alert"|"clock"|"money"|"search"|"menu"|"close"|"chevron"|"filter"
 |"fin_trend"|"fin_revenue"|"fin_payout"|"fin_contribution"|"fin_margin"|"fin_count"
 |"fin_reconcile"|"fin_loss"|"fin_floor"|"fin_target"|"fin_cost"|"fin_tax"|"fin_divergence";

const paths:Record<IconName,string[]>={
 home:["m3 10 9-7 9 7v10H3z","M9 20v-7h6v7"],
 cart:["M2 3h3l3 13h11l3-10H6"],
 box:["m12 3 9 5v8l-9 5-9-5V8zM3 8l9 5 9-5M12 13v8M7 5.7l9 5"],
 tag:["M3 3h8l10 10-8 8L3 11z"],
 shop:["M3 9l2-6h14l2 6M3 9v3a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0V9M5 15v6h14v-6M3 9h18"],
 return:["M3 10a9 9 0 0 1 15-5l3 3M21 3v5h-5M21 14a9 9 0 0 1-15 5l-3-3M3 21v-5h5"],
 chat:["M21 11a9 9 0 0 1-9 9H3l2-5a9 9 0 1 1 16-4z","M8 11h8"],
 users:["M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M21 21v-3a6 6 0 0 0-4-5"],
 chart:["M3 3v18h18M7 16v-5M12 16V7M17 16V4"],
 settings:["M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"],
 target:["M12 1v4M12 19v4M1 12h4M19 12h4"],
 layers:["m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"],
 folder:["M3 5h7l2 3h9v12H3z"],
 alert:["m12 3 10 18H2zM12 9v5M12 17h.01"],
 clock:["M12 6v6l4 2"],
 money:["M15 8h-4a2 2 0 0 0 0 4h2a2 2 0 0 1 0 4H9M12 6v12"],
 search:["m15 15 5 5"],
 menu:["M3 6h18M3 12h18M3 18h18"],
 close:["m6 6 12 12M6 18 18 6"],
 chevron:["m9 5 7 7-7 7"],
 filter:["M3 6h18M6 12h12M10 18h4"],
 // Gestão de Rentabilidade (FG-CL-005) — mesmos traçados que viviam em kpiIcons/HeroIcon
 // dentro de CmvReportView.tsx; movidos aqui tal como estavam para reaproveitar o
 // componente <Icon> compartilhado em vez de um sistema de ícone próprio do módulo.
 fin_trend:["M4 19V5","M4 19h16","M8 15l3.5-4 3 2.5L19 8"],
 fin_revenue:["M3 3v18h18","m7 14 4-4 3 3 5-6"],
 fin_payout:["M2 10h20","M6 15h4"],
 fin_contribution:["M12 2v20","M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"],
 fin_margin:["M3 17l6-6 4 4 8-8","M14 7h7v7"],
 fin_count:[],
 fin_reconcile:["M3 11l18-5v12L3 14z","M11.6 16.1L5 19l1-5.5"],
 fin_loss:["M3 12h18","m17 18 4-6-4-6"],
 fin_floor:["M3 20h18","M7 20V10l5-6 5 6v10"],
 fin_target:["M12 2v6","m8 6 4 4 4-4","M4 20h16"],
 fin_cost:["M12 7v10M9 10a2.5 2.5 0 0 1 2.5-2h1A2.5 2.5 0 0 1 15 10a2.5 2.5 0 0 1-2.5 2.5h-1A2.5 2.5 0 0 0 9 15a2.5 2.5 0 0 0 2.5 2h1A2.5 2.5 0 0 0 15 15"],
 fin_tax:["m9 15 6-6"],
 fin_divergence:["M7 7h10v10","M17 7 7 17"],
};
// Círculos extras por ícone (cx,cy,r) — mesmas formas do protótipo (ex.: marcadores do carrinho,
// moldura do relógio/alvo/busca).
const circles:Partial<Record<IconName,[number,number,number][]>>={
 cart:[[9,20,1],[19,20,1]],
 tag:[[7,7,1]],
 users:[[9,8,3]],
 settings:[[12,12,3],[12,12,7]],
 target:[[12,12,9],[12,12,4]],
 clock:[[12,12,9]],
 money:[[12,12,9]],
 search:[[10,10,6]],
 fin_cost:[[12,12,9]],
 fin_tax:[[9.5,9.5,1],[14.5,14.5,1]],
};
// Retângulos extras por ícone (x,y,width,height,rx) — só os ícones de Gestão de Rentabilidade
// precisam; nenhum dos ícones já existentes usava <rect>.
const rects:Partial<Record<IconName,[number,number,number,number,number][]>>={
 fin_payout:[[2,6,20,13,2]],
 fin_count:[[3,3,7,7,1],[14,3,7,7,1],[3,14,7,7,1],[14,14,7,7,1]],
 fin_tax:[[4,4,16,16,0]],
};

export function Icon({name,size=20,...rest}:{name:IconName;size?:number}&SVGProps<SVGSVGElement>){
 return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" stroke="currentColor" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...rest}>
  {(rects[name]||[]).map(([x,y,w,h,rx],i)=><rect key={`r${i}`} x={x} y={y} width={w} height={h} rx={rx||undefined}/>)}
  {(circles[name]||[]).map(([cx,cy,r],i)=><circle key={`c${i}`} cx={cx} cy={cy} r={r}/>)}
  {paths[name].map((d,i)=><path key={i} d={d}/>)}
 </svg>;
}
