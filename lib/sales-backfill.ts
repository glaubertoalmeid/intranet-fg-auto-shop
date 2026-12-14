import {syncSalesRange} from "../app/api/marketplaces/bling/cmv/route";
import {getSupabase} from "./supabase";
import type {SubrequestBudget} from "./subrequest-budget";
import {computeBackfillWindow,decideBackfillProgress} from "./backfill-window";

const dateOnly=(d:Date)=>d.toISOString().slice(0,10);

// Janela bem menor que a do backfill de compras (180 dias) — venda tem volume por dia
// tipicamente muito maior que nota de compra, e cada venda nova gasta pelo menos 1 chamada de
// detalhe (mais custo do item, se não vier do próprio pedido). Prefere avançar mais devagar,
// mas com previsibilidade de orçamento, a arriscar estourar o cofre compartilhado do cron numa
// janela só (ver worker/index.ts).
const SALES_BACKFILL_WINDOW_DAYS=14;
// Mesmo piso de 10 anos já usado no backfill de compras (lib/purchase-history.ts) — consistência
// deliberada, não um valor recalculado à parte.
const SALES_BACKFILL_FLOOR_DAYS=3650;

async function oldestSyncedSaleDate():Promise<string|null>{
 const {data}=await getSupabase().from("cmv_sales").select("sale_date").order("sale_date",{ascending:true}).limit(1).maybeSingle().then(r=>r,()=>({data:null}));
 return (data as {sale_date:string}|null)?.sale_date||null;
}

async function isSalesBackfillComplete():Promise<boolean>{
 const {data}=await getSupabase().from("stock_intelligence_config").select("sales_backfill_complete").eq("id",1).maybeSingle().then(r=>r,()=>({data:null}));
 return Boolean((data as {sales_backfill_complete:boolean}|null)?.sales_backfill_complete);
}

async function markSalesBackfillComplete():Promise<void>{
 await getSupabase().from("stock_intelligence_config").update({sales_backfill_complete:true}).eq("id",1);
}

async function salesBackfillCursorTo():Promise<string|null>{
 const {data}=await getSupabase().from("stock_intelligence_config").select("sales_backfill_cursor_to").eq("id",1).maybeSingle().then(r=>r,()=>({data:null}));
 return (data as {sales_backfill_cursor_to:string|null}|null)?.sales_backfill_cursor_to||null;
}

async function markSalesBackfillCursorTo(date:string):Promise<void>{
 await getSupabase().from("stock_intelligence_config").update({sales_backfill_cursor_to:date}).eq("id",1);
}

export type SalesBackfillResult={imported:number;salesChecked:number;truncated:boolean;complete:boolean;windowFrom:string|null;windowTo:string|null};

/** Recuperação histórica incremental de VENDAS (NOVA — ajuste da autorização condicionada de
 *  implantação, item 4: "a recuperação histórica de vendas deve ocorrer automaticamente, de
 *  maneira incremental, sem depender de consultas manuais do gestor"). Até este ajuste, só
 *  existia o sync "pra frente" de 15 em 15 min (janela curta, últimos 3 dias) e um botão manual
 *  na tela de Rentabilidade pra puxar um intervalo arbitrário escolhido pela pessoa — não havia
 *  nenhum mecanismo automático olhando pra trás. Mesmo desenho do backfill de compras (cursor
 *  persistido, janela por vez, piso de 10 anos, nunca marca completo num hiato sem alcançar o
 *  piso) — reaproveita `syncSalesRange` (já testado, já usado em produção) pro trabalho pesado,
 *  só adicionando a caminhada retroativa por cima.
 *
 *  `budget` é o MESMO cofre compartilhado do cron de produtos (lib/subrequest-budget.ts,
 *  worker/index.ts) — nunca um orçamento próprio, por isso sempre obrigatório aqui (diferente
 *  de syncAllProducts/syncPurchaseHistory, que aceitam rodar sozinhas fora do cron). */
export async function syncSalesBackfill(budget:SubrequestBudget):Promise<SalesBackfillResult>{
 if(await isSalesBackfillComplete())return {imported:0,salesChecked:0,truncated:false,complete:true,windowFrom:null,windowTo:null};
 if(!budget.ok)return {imported:0,salesChecked:0,truncated:true,complete:false,windowFrom:null,windowTo:null};
 const floor=dateOnly(new Date(Date.now()-SALES_BACKFILL_FLOOR_DAYS*86400000));
 const persisted=await salesBackfillCursorTo();
 let cursorTo=persisted;
 if(!cursorTo){
  const oldest=await oldestSyncedSaleDate();
  // "Ontem" (não hoje) pra não se sobrepor à janela que o sync recente de 15 em 15 min já
  // cobre — mesmo raciocínio do backfill de compras.
  cursorTo=oldest?dateOnly(new Date(new Date(oldest).getTime()-86400000)):dateOnly(new Date(Date.now()-86400000));
 }
 const window=computeBackfillWindow(cursorTo,floor,SALES_BACKFILL_WINDOW_DAYS);
 if(window.complete){await markSalesBackfillComplete();return {imported:0,salesChecked:0,truncated:false,complete:true,windowFrom:null,windowTo:null}}
 const {windowFrom,nextCursor,reachedFloor}=window;
 const result=await syncSalesRange(windowFrom,cursorTo,budget);
 const decision=decideBackfillProgress(result.truncated,reachedFloor);
 if(decision==="complete")await markSalesBackfillComplete();else if(decision==="advance")await markSalesBackfillCursorTo(nextCursor);
 return {imported:result.items,salesChecked:result.sales,truncated:result.truncated,complete:false,windowFrom,windowTo:cursorTo};
}
