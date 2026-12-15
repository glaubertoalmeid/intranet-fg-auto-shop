import {blingApi} from "./bling.ts";
import {getSupabase} from "./supabase.ts";
import {SubrequestBudget} from "./subrequest-budget.ts";
import {computeBackfillWindow,decideBackfillProgress} from "./backfill-window.ts";
export {summarizeProductPurchases,type ProductPurchaseSummary} from "./purchase-history-map.ts";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const num=(v:unknown)=>Number(v)||0;
const text=(v:unknown)=>String(v??"").trim();
const dateOnly=(d:Date)=>d.toISOString().slice(0,10);

// Tetos de FALLBACK — só usados quando esta função roda ISOLADA, sem orçamento compartilhado
// (ajuste da autorização condicionada de implantação, item 2: "implementar um controle
// compartilhado do orçamento de sub-requisições do cron"). No cron normal (worker/index.ts), o
// mesmo SubrequestBudget de syncAllProducts/runStockDetection/syncSalesBackfill é passado pra
// cá — recente e retroativo consomem do MESMO cofre, em vez de cada um ter seu próprio teto fixo
// pequeno (desenho antigo, que já era conservador o bastante pra nunca ter estourado sozinho,
// mas não coordenava com o resto do cron — risco real documentado na revisão de pré-implantação,
// nunca de fato corrigido até este ajuste).
const RECENT_SUBREQUEST_BUDGET=3;
const BACKFILL_SUBREQUEST_BUDGET=3;
// Cada chamada de busca de NF-e é 1 página (até 100 notas) + 1 detalhe por nota pendente —
// por isso o orçamento acima é de CHAMADAS, não de notas: no pior caso (nota com custo
// zerado/sku ausente, filtrada depois), ainda assim já foi gasta 1 chamada de detalhe.
const BACKFILL_WINDOW_DAYS=180;
// Piso de busca retroativa (ajuste da revisão de pré-implantação, item 1: "respeitando os
// limites da API") — não tenta reconstruir a história inteira da empresa sem limite. 10 anos
// cobre qualquer produto realisticamente relevante pra recuperação de capital hoje; se o Bling
// tiver notas mais antigas que isso, elas nunca são buscadas por este mecanismo (documentado
// como limitação conhecida, não um bug). Ajustável aqui se precisar no futuro.
const BACKFILL_FLOOR_DAYS=3650;

/** Uma linha de NF-e de entrada já normalizada — uma por item de nota. */
export type PurchaseHistoryRow={
 bling_product_id:string;sku:string;product_name:string;supplier_name:string;
 nfe_id:string;nfe_numero:string;nfe_date:string;unit_cost:number;quantity:number;
};

/** Busca NF-es de ENTRADA (compra, tipo=0) emitidas entre `from` e `to` (inclusive), mais
 *  recentes primeiro — mesmo endpoint e mesmo filtro de lib/bling-nfe.ts, mas sem filtrar por
 *  fornecedor (aqui o objetivo é popular purchase_history produto a produto, não procurar
 *  por nome). Nunca escreve nada no Bling. */
async function fetchPurchaseNfesInRange(from:string,to:string,budget:SubrequestBudget):Promise<{notes:AnyRecord[]}>{
 budget.use();
 const result=await blingApi(`/nfe?tipo=0&dataEmissaoInicial=${from}%2000:00:00&dataEmissaoFinal=${to}%2023:59:59&limite=100&pagina=1`);
 return {notes:list(result.data).map(record)};
}

/** Linha da tabela de controle `purchase_history` (só pra descobrir o que já foi sincronizado
 *  e não repetir chamada de detalhe — não precisamos do conteúdo, só do nfe_id). Usado só pelo
 *  sync "pra frente" (recente); o backfill "pra trás" nunca revisita uma janela já processada
 *  (o cursor só anda num sentido), então não precisa desta checagem. */
async function alreadySyncedNfeIds(budget:SubrequestBudget):Promise<Set<string>>{
 budget.use();
 const {data,error}=await getSupabase().from("purchase_history").select("nfe_id").order("synced_at",{ascending:false}).limit(2000);
 if(error)throw new Error(error.message);
 return new Set((data||[]).map(r=>text((r as AnyRecord).nfe_id)));
}

/** Data da NF-e de compra mais antiga já sincronizada — usado só pra ESTIMAR o ponto de
 *  partida do backfill na primeiríssima execução (antes de existir qualquer cursor
 *  persistido). Null = backfill ainda não trouxe nada. */
async function oldestSyncedNfeDate():Promise<string|null>{
 const {data}=await getSupabase().from("purchase_history").select("nfe_date").order("nfe_date",{ascending:true}).limit(1).maybeSingle().then(r=>r,()=>({data:null}));
 return (data as {nfe_date:string}|null)?.nfe_date||null;
}

async function isBackfillComplete():Promise<boolean>{
 const {data}=await getSupabase().from("stock_intelligence_config").select("purchase_backfill_complete").eq("id",1).maybeSingle().then(r=>r,()=>({data:null}));
 return Boolean((data as {purchase_backfill_complete:boolean}|null)?.purchase_backfill_complete);
}

async function markBackfillComplete():Promise<void>{
 await getSupabase().from("stock_intelligence_config").update({purchase_backfill_complete:true}).eq("id",1);
}

/** Cursor persistido do backfill (ver comment na coluna, na migração) — achado real da revisão
 *  de pré-implantação (item 1): sem isso, uma janela vazia que ainda não alcançou o piso não
 *  deixa nenhum rastro em purchase_history, então a próxima execução recalcularia exatamente a
 *  mesma janela pra sempre em vez de seguir recuando. Só esta coluna avança nesse caso — os
 *  dados de purchase_history continuam sendo a fonte de verdade de QUAIS NF-es já foram
 *  importadas, nunca de até onde a BUSCA já avançou. */
async function backfillCursorTo():Promise<string|null>{
 const {data}=await getSupabase().from("stock_intelligence_config").select("purchase_backfill_cursor_to").eq("id",1).maybeSingle().then(r=>r,()=>({data:null}));
 return (data as {purchase_backfill_cursor_to:string|null}|null)?.purchase_backfill_cursor_to||null;
}

async function markBackfillCursorTo(date:string):Promise<void>{
 await getSupabase().from("stock_intelligence_config").update({purchase_backfill_cursor_to:date}).eq("id",1);
}

/** Converte um lote de NF-es (resumo de listagem) em linhas de purchase_history, detalhando
 *  cada uma (o resumo da listagem não traz os itens) dentro do orçamento disponível. Pra uma
 *  nota só parcialmente detalhada por falta de orçamento, retorna truncated=true SEM marcar
 *  as não detalhadas como "vistas" — elas voltam a aparecer na mesma janela na próxima
 *  execução (o backfill só avança o cursor quando a janela inteira foi processada). */
async function importNfeBatch(notes:AnyRecord[],budget:SubrequestBudget):Promise<{imported:number;processed:number;truncated:boolean}>{
 const supabase=getSupabase();
 let imported=0,processed=0;
 for(const n of notes){
  if(!budget.ok)return {imported,processed,truncated:true};
  let detail:AnyRecord;
  try{detail=record((await blingApi(`/nfe/${text(n.id)}`)).data);budget.use()}
  catch{processed++;continue}
  processed++;
  const supplierName=text(record(detail.contato).nome);
  const nfeId=text(n.id),nfeNumero=text(n.numero||detail.numero),nfeDate=text(n.dataEmissao||detail.dataEmissao).slice(0,10);
  if(!nfeDate)continue;
  const rawRows:PurchaseHistoryRow[]=list(detail.itens).map(record)
   .map(item=>({
    bling_product_id:text(record(item.produto).id),
    sku:text(item.codigo),
    product_name:text(item.descricao),
    supplier_name:supplierName,
    nfe_id:nfeId,nfe_numero:nfeNumero,nfe_date:nfeDate,
    unit_cost:num(item.valorUnitario||item.valor),
    quantity:num(item.quantidade)||1,
   }))
   .filter(r=>r.sku&&r.unit_cost>0&&r.quantity>0);
  // Funde linhas da MESMA nota com o mesmo SKU (bug real em produção: uma NF-e pode trazer o
  // mesmo produto em duas linhas — ex. lote parcial — e o upsert abaixo é por (nfe_id,sku); um
  // único INSERT com duas linhas colidindo no mesmo alvo de ON CONFLICT falha com "ON CONFLICT
  // DO UPDATE command cannot affect row a second time", travando o backfill inteiro nessa nota
  // pra sempre, a cada execução). Custo unitário fundido por média ponderada pela quantidade —
  // é o custo de aquisição economicamente correto quando a mesma nota tem mais de uma linha.
  const merged=new Map<string,PurchaseHistoryRow>();
  for(const r of rawRows){
   const existing=merged.get(r.sku);
   if(!existing){merged.set(r.sku,r);continue}
   const quantity=existing.quantity+r.quantity;
   const unit_cost=(existing.unit_cost*existing.quantity+r.unit_cost*r.quantity)/quantity;
   merged.set(r.sku,{...existing,quantity,unit_cost});
  }
  const rows=[...merged.values()];
  if(!rows.length)continue;
  const {error}=await supabase.from("purchase_history").upsert(rows,{onConflict:"nfe_id,sku"});
  if(error)throw new Error(error.message);
  imported+=rows.length;
 }
 return {imported,processed,truncated:false};
}

/** Etapa "pra frente" — já existia antes do ajuste de pré-implantação: pega só a janela
 *  recente (60 dias), pra pegar compras novas rapidamente a cada execução do cron.
 *  `budget` opcional: compartilhado quando vem do cron (ver syncPurchaseHistory), próprio
 *  (RECENT_SUBREQUEST_BUDGET) quando chamado isolado. */
async function syncRecent(budget?:SubrequestBudget):Promise<{imported:number;notesChecked:number;truncated:boolean}>{
 const own=budget||new SubrequestBudget(RECENT_SUBREQUEST_BUDGET);
 if(!own.ok)return {imported:0,notesChecked:0,truncated:true};
 const since=dateOnly(new Date(Date.now()-60*86400000)),hoje=dateOnly(new Date());
 const {notes}=await fetchPurchaseNfesInRange(since,hoje,own);
 if(!own.ok)return {imported:0,notesChecked:0,truncated:true};
 const known=await alreadySyncedNfeIds(own);
 const pending=notes.filter(n=>!known.has(text(n.id)));
 const {imported,truncated}=await importNfeBatch(pending,own);
 return {imported,notesChecked:pending.length,truncated};
}

/** Etapa "pra trás" (NOVA — ajuste da revisão de pré-implantação, item 1: "confirmar a
 *  capacidade de recuperar o histórico de compras... anterior à implantação, implementando
 *  recuperação histórica incremental, respeitando os limites da API"). Anda uma janela de
 *  BACKFILL_WINDOW_DAYS por vez, da mais recente synced_at pra trás, até o piso configurado
 *  ou até uma janela não trazer nenhuma NF-e (sinal de que não há compra mais antiga que isso
 *  no Bling). Só avança o cursor quando a janela inteira foi processada dentro do orçamento —
 *  se faltar orçamento no meio, a MESMA janela é retentada do zero na próxima execução (nunca
 *  perde nota, só atrasa — mesmo princípio de "recuperação de falha" já usado no resto do
 *  módulo). */
async function syncBackfill(budget?:SubrequestBudget):Promise<{imported:number;notesChecked:number;truncated:boolean;complete:boolean;windowFrom:string|null;windowTo:string|null}>{
 if(await isBackfillComplete())return {imported:0,notesChecked:0,truncated:false,complete:true,windowFrom:null,windowTo:null};
 const own=budget||new SubrequestBudget(BACKFILL_SUBREQUEST_BUDGET);
 if(!own.ok)return {imported:0,notesChecked:0,truncated:true,complete:false,windowFrom:null,windowTo:null};
 const floor=dateOnly(new Date(Date.now()-BACKFILL_FLOOR_DAYS*86400000));
 const persistedCursor=await backfillCursorTo();
 // Cursor persistido (ver comentário na função) manda sempre que existir — só na
 // PRIMEIRÍSSIMA execução (nenhum cursor ainda) ele é estimado a partir da NF-e mais antiga já
 // sincronizada, ou de ontem se nada foi sincronizado ainda (pra não se sobrepor ao que
 // syncRecent já cobre hoje).
 let cursorTo=persistedCursor;
 if(!cursorTo){
  const oldest=await oldestSyncedNfeDate();
  cursorTo=oldest?dateOnly(new Date(new Date(oldest).getTime()-86400000)):dateOnly(new Date(Date.now()-86400000));
 }
 const window=computeBackfillWindow(cursorTo,floor,BACKFILL_WINDOW_DAYS);
 if(window.complete){await markBackfillComplete();return {imported:0,notesChecked:0,truncated:false,complete:true,windowFrom:null,windowTo:null}}
 const {windowFrom,nextCursor,reachedFloor}=window;
 const {notes}=await fetchPurchaseNfesInRange(windowFrom,cursorTo,own);
 if(!own.ok)return {imported:0,notesChecked:0,truncated:true,complete:false,windowFrom,windowTo:cursorTo};
 if(!notes.length){
  const decision=decideBackfillProgress(false,reachedFloor);
  if(decision==="complete")await markBackfillComplete();else await markBackfillCursorTo(nextCursor);
  return {imported:0,notesChecked:0,truncated:false,complete:decision==="complete",windowFrom,windowTo:cursorTo};
 }
 const {imported,processed,truncated}=await importNfeBatch(notes,own);
 const decision=decideBackfillProgress(truncated,reachedFloor);
 if(decision==="complete")await markBackfillComplete();else if(decision==="advance")await markBackfillCursorTo(nextCursor);
 return {imported,notesChecked:processed,truncated,complete:false,windowFrom,windowTo:cursorTo};
}

/** Ponto de entrada chamado pelo cron (worker/index.ts) — roda as duas etapas (recente +
 *  backfill) numa só execução. `budget` opcional (ajuste da autorização condicionada de
 *  implantação, item 2): quando vem do cron, recente e retroativo consomem do MESMO cofre
 *  compartilhado com syncAllProducts/runStockDetection/syncSalesBackfill — nunca dois tetos
 *  fixos independentes como antes. Sem `budget` (chamada isolada, se um dia existir um botão
 *  manual equivalente), cada etapa cria seu próprio orçamento de fallback. Nunca inventa dado
 *  anterior ao que o Bling realmente tem (ou ao piso configurado). */
export async function syncPurchaseHistory(budget?:SubrequestBudget):Promise<{imported:number;notesChecked:number;truncated:boolean;backfill:{imported:number;notesChecked:number;truncated:boolean;complete:boolean;windowFrom:string|null;windowTo:string|null}}>{
 const recent=await syncRecent(budget);
 const backfill=await syncBackfill(budget);
 return {...recent,backfill};
}
