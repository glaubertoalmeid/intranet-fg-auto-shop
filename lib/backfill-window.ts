const dateOnly=(d:Date)=>d.toISOString().slice(0,10);

export type BackfillWindow={complete:true}|{complete:false;windowFrom:string;nextCursor:string;reachedFloor:boolean};

/** Matemática PURA da janela de um passo do backfill (compras em lib/purchase-history.ts,
 *  vendas em lib/sales-backfill.ts — mesmo desenho nos dois). Extraída pra ser testável sem
 *  mockar Supabase/Bling (autorização condicionada de implantação, Sprint 02, item 3:
 *  "adicionar testes automatizados da progressão do cursor" — ver tests/backfill-window.test.mjs). */
export function computeBackfillWindow(cursorTo:string,floor:string,windowDays:number):BackfillWindow{
 if(cursorTo<floor)return {complete:true};
 const windowFromDate=new Date(Math.max(new Date(cursorTo).getTime()-windowDays*86400000,new Date(floor).getTime()));
 const windowFrom=dateOnly(windowFromDate);
 const nextCursor=dateOnly(new Date(windowFromDate.getTime()-86400000));
 const reachedFloor=windowFrom<=floor;
 return {complete:false,windowFrom,nextCursor,reachedFloor};
}

export type BackfillProgressDecision="complete"|"advance"|"retry";

/** Decide o que fazer com o cursor persistido depois de processar uma janela (bug real
 *  encontrado e corrigido na revisão de pré-implantação: uma janela SEM NENHUM resultado não
 *  deixa rastro nenhum na tabela de dados, então sem esta decisão explícita a mesma janela
 *  vazia seria recalculada pra sempre em vez de avançar). `truncated` sempre vence (nunca
 *  avança/completa no meio de uma janela sem orçamento pra terminar) — senão, alcançar o piso
 *  marca completo, e qualquer outro caso (incl. janela vazia) avança o cursor. */
export function decideBackfillProgress(truncated:boolean,reachedFloor:boolean):BackfillProgressDecision{
 if(truncated)return "retry";
 return reachedFloor?"complete":"advance";
}
