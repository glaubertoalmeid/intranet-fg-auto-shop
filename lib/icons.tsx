// Ícones outline no padrão Lucide (viewBox 24x24, stroke-width 1.7-2, cantos arredondados) —
// mesmo conjunto de traçados usado no protótipo de referência FG-DESIGN-SYSTEM-V1 (app.js),
// reaproveitado tal como está em vez de reinterpretado, para manter fidelidade visual exata.
// `currentColor` em stroke permite herdar a cor do elemento pai (nav ativo/hover, kpi danger/warn...).
import type {SVGProps} from "react";

export type IconName=
 |"home"|"cart"|"box"|"tag"|"shop"|"return"|"chat"|"users"|"chart"|"settings"
 |"target"|"layers"|"folder"|"alert"|"clock"|"money"|"search"|"menu"|"close"|"chevron"|"filter";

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
};

export function Icon({name,size=20,...rest}:{name:IconName;size?:number}&SVGProps<SVGSVGElement>){
 return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" stroke="currentColor" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" {...rest}>
  {(circles[name]||[]).map(([cx,cy,r],i)=><circle key={`c${i}`} cx={cx} cy={cy} r={r}/>)}
  {paths[name].map((d,i)=><path key={i} d={d}/>)}
 </svg>;
}
