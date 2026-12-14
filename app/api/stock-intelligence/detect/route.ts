import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {logAudit} from "../../../../lib/audit";
import {fetchAllRows,getSupabase} from "../../../../lib/supabase";
import {DEFAULT_STOCK_INTEL_CONFIG,buildStockAlertCandidates,classifyProductStock,type StockClassification,type StockIntelConfig,type StockProductInput} from "../../../../lib/stock-intelligence";
import {SubrequestBudget} from "../../../../lib/subrequest-budget";

type ProductRow={bling_product_id:string;sku:string;name:string;brand:string;category:string;cost:number;stock_physical:number;format:string;status:string;kit_components:{productId:string;quantity:number}[]|null;first_seen_at:string|null;last_sale_at:string|null};
type ConfigRow={dias_leve:number;dias_moderado:number;dias_severo:number;dias_critico:number;dias_abandono:number;dias_carencia_recem_chegado:number;multiplicador_excesso:number;cobertura_ruptura_dias:number};
type ActionPlanRow={id:number;dedup_key:string|null;status:string;history?:unknown;stock_quantity:number|null;days_without_sale:number|null;bling_product_id:string;updated_at:string};

async function loadConfig():Promise<StockIntelConfig>{
 const {data}=await getSupabase().from("stock_intelligence_config").select("*").eq("id",1).maybeSingle().then(r=>r,()=>({data:null}));
 if(!data)return DEFAULT_STOCK_INTEL_CONFIG;
 const r=data as ConfigRow;
 return {diasLeve:r.dias_leve,diasModerado:r.dias_moderado,diasSevero:r.dias_severo,diasCritico:r.dias_critico,diasAbandono:r.dias_abandono,diasCarenciaRecemChegado:r.dias_carencia_recem_chegado,multiplicadorExcesso:r.multiplicador_excesso,coberturaRupturaDias:r.cobertura_ruptura_dias};
}

const historyEntry=(event:string,by:string,note:string)=>({at:new Date().toISOString(),event,by,note});

// Teto de ESCRITAS (insert/update) nesta rotina por execução (ajuste da revisão de
// pré-implantação, item 4) — as leituras já foram reduzidas a 3 chamadas fixas (produtos,
// vendas, action_plan), mas antes deste ajuste as escritas não tinham teto nenhum: um alerta
// resolvido fazia 1 SELECT + 1 UPDATE cada, sem limite, então um tick em que muitas condições
// mudassem de estado ao mesmo tempo (ex.: lote grande de vendas resolvendo várias de uma vez)
// podia sozinho estourar o teto de sub-requisições do Worker. Se o teto esgotar, o que sobrar
// fica candidato de novo no próximo tick (15-30 min depois) — nada se perde, só atrasa, mesmo
// padrão de truncamento já usado em syncAllProducts/syncPurchaseHistory.
//
// Só usado como FALLBACK quando esta rotina roda isolada (botão manual "Detectar agora" —
// POST abaixo). No cron (worker/index.ts), `sharedBudget` é o MESMO cofre de syncAllProducts +
// syncPurchaseHistory + syncSalesBackfill (ajuste da autorização condicionada de implantação,
// item 2: "controle compartilhado do orçamento de sub-requisições do cron") — as 3 leituras
// fixas abaixo e cada escrita passam a contar pra ele também, em vez de um teto próprio
// empilhado por cima do resto do cron.
const WRITE_SUBREQUEST_BUDGET=10;
// `cap` não é private pelo mesmo motivo de Budget em cmv/route.ts — precisa aceitar
// estruturalmente um SubrequestBudget real no lugar de uma WriteBudget própria.
class WriteBudget{spent=0;constructor(readonly cap:number){}get ok(){return this.spent<this.cap}use(){this.spent++}}

/** Determina o motivo REAL de uma resolução automática (ajuste da revisão de pré-implantação,
 *  item 5): "uma condição encerrada por falta de estoque, alteração cadastral ou correção de
 *  dados não pode ser interpretada automaticamente como recuperação de capital por venda".
 *  `daysWithoutSale` só pode DIMINUIR no tempo por causa de uma venda nova (o relógio reinicia
 *  em lastSaleAt) — nunca por passagem do tempo sozinha —, então comparar o valor antigo
 *  (gravado na própria linha) com o recalculado agora é prova objetiva de venda, sem precisar
 *  adivinhar se os limiares configurados mudaram nesse meio-tempo. Estoque funciona do mesmo
 *  jeito: queda de estoque pode ser venda OU correção/baixa manual (ambíguo, nunca afirma
 *  venda); alta de estoque é reposição (nunca é venda). */
/** Capital REAL recuperado por venda confirmada (ajuste da autorização condicionada de
 *  implantação, item 5: "diferenciar capital recuperado por vendas comprovadas de simples
 *  redução de estoque... mensurar o custo correspondente às quantidades efetivamente
 *  vendidas") — quantidade vendida DESDE a última vez que este alerta foi avaliado
 *  (`alertUpdatedAt`) × custo do produto AGORA. Nunca reaproveita capital_tied_up (é a
 *  estimativa de estoque parado de quando o alerta foi aberto, não o valor realmente vendido). */
export function capitalRecoveredBySale(sales:{sale_id:string;item_id:string;sale_date:string;quantity:number}[],alertUpdatedAt:string,cost:number):{quantity:number;value:number}{
 const since=alertUpdatedAt.slice(0,10);
 // Dedup por sale_id+item_id (autorização condicionada de implantação: "não contabilize
 // vendas duplicadas na recuperação do capital") — cmv_sales já é upsert por essa mesma chave
 // (nunca deveria ter linha repetida), mas a soma aqui nunca confia nisso implicitamente: cada
 // item de venda só entra uma vez, mesmo que a lista de entrada viesse com repetição por
 // qualquer motivo (reprocessamento, corrida entre sincronizações).
 const seen=new Set<string>();
 let quantity=0;
 for(const s of sales){
  if(s.sale_date<since)continue;
  const key=`${s.sale_id}:${s.item_id}`;
  if(seen.has(key))continue;
  seen.add(key);
  quantity+=s.quantity;
 }
 return {quantity,value:Math.round(quantity*cost*100)/100};
}

function diagnoseResolution(
 dedupKey:string,
 oldRow:{stockQuantity:number|null;daysWithoutSale:number|null;updatedAt:string},
 live:{isActive:boolean;product:StockProductInput;classification:StockClassification}|undefined,
 salesByProduct:Map<string,{sale_id:string;item_id:string;sale_date:string;quantity:number}[]>,
 blingProductId:string,
):{event:string;note:string;capitalRecovered:number|null}{
 const type=dedupKey.split(":")[1]||"";
 if(!live||!live.isActive){
  return {event:"resolvida_automaticamente_inativacao",note:"O produto foi desativado (ou não está mais no catálogo ativo sincronizado) — a condição deixou de ser avaliada por isso, não por venda nem por reposição de estoque.",capitalRecovered:null};
 }
 const {product,classification}=live;
 if(type==="parado_30"||type==="parado_60"||type==="parado_90"||type==="parado_120"||type==="parado_180"||type==="nunca_vendeu"||type==="historico_insuficiente"){
  const oldDays=oldRow.daysWithoutSale,newDays=classification.daysWithoutSale;
  if(newDays!=null&&(oldDays==null||newDays<oldDays)){
   const {quantity,value}=capitalRecoveredBySale(salesByProduct.get(blingProductId)||[],oldRow.updatedAt,product.cost);
   return {event:"resolvida_automaticamente_venda",note:`Uma venda foi registrada para este produto desde a última detecção (dias sem vender diminuiu) — recuperação de capital por venda confirmada: ${quantity} unidade(s) vendida(s), R$ ${value.toFixed(2)} de custo recuperado.`,capitalRecovered:value};
  }
  return {event:"resolvida_automaticamente_indeterminado",note:"A condição não foi mais observada, mas não há evidência de venda nova (dias sem vender não diminuiu) — verifique se os limiares configurados em \"Limiares de estoque parado\" mudaram, ou se houve correção de cadastro (ex.: alteração do status do produto). Não interpretar como recuperação de capital até confirmar a causa.",capitalRecovered:null};
 }
 if(type==="excesso"){
  const oldQty=oldRow.stockQuantity;
  if(oldQty!=null&&product.stockPhysical<oldQty){
   return {event:"resolvida_automaticamente_estoque_reduzido",note:`Estoque caiu de ${oldQty} para ${product.stockPhysical} unidade(s) — pode ser venda OU uma correção de cadastro/baixa manual no Bling; confirme a origem antes de tratar como recuperação de capital por venda.`,capitalRecovered:null};
  }
  return {event:"resolvida_automaticamente_demanda",note:"O estoque não diminuiu — a condição foi resolvida porque a média de vendas mensal aumentou, não por redução de capital imobilizado. Não é recuperação de capital.",capitalRecovered:null};
 }
 if(type==="risco_ruptura"){
  const oldQty=oldRow.stockQuantity;
  if(oldQty!=null&&product.stockPhysical>oldQty){
   return {event:"resolvida_automaticamente_reposicao",note:`Estoque subiu de ${oldQty} para ${product.stockPhysical} unidade(s) — resolvido por reposição (compra), não por venda.`,capitalRecovered:null};
  }
  return {event:"resolvida_automaticamente_demanda",note:"O estoque não aumentou — a condição foi resolvida porque a velocidade de vendas caiu e a cobertura voltou a ficar confortável. Não é recuperação de capital.",capitalRecovered:null};
 }
 return {event:"resolvida_automaticamente",note:"A condição que gerou este alerta não foi mais observada na detecção mais recente.",capitalRecovered:null};
}

/** Núcleo da detecção (OS item 5) — chamado tanto pela rota manual (POST) quanto pelo cron
 *  (worker/index.ts, de carona no PRODUCTS_SYNC_CRON). Gera no máximo UM alerta aberto por
 *  dedup_key (nunca duplica — "evitar alertas duplicados"), resolve automaticamente alertas
 *  cuja condição deixou de existir e reabre os que voltaram a ocorrer depois de resolvidos,
 *  identificando o motivo real de cada resolução (ver diagnoseResolution) em vez de presumir
 *  recuperação de capital por venda. */
export async function runStockDetection(actor:string,sharedBudget?:SubrequestBudget):Promise<{created:number;updated:number;resolved:number;reopened:number;candidates:number;truncated:boolean;errors:number}>{
 const supabase=getSupabase();
 // As 3 leituras fixas abaixo (produtos, vendas, action_plan) só são checadas contra
 // `sharedBudget` quando ele existe (cron) — chamada isolada (botão manual) preserva o
 // comportamento antigo: essas 3 leituras sempre rodam, nunca truncam sozinhas.
 if(sharedBudget&&!sharedBudget.ok)return {created:0,updated:0,resolved:0,reopened:0,candidates:0,truncated:true,errors:0};
 const config=await loadConfig();
 const productsRaw=await fetchAllRows<ProductRow>((from_,to_)=>supabase.from("products").select("bling_product_id,sku,name,brand,category,cost,stock_physical,format,status,kit_components,first_seen_at,last_sale_at").eq("status","ativo").range(from_,to_),sharedBudget);
 sharedBudget?.use();
 if(sharedBudget&&!sharedBudget.ok)return {created:0,updated:0,resolved:0,reopened:0,candidates:0,truncated:true,errors:0};
 const salesRows=await fetchAllRows<{sale_id:string;item_id:string;product_id:string;quantity:number;sale_date:string}>((from_,to_)=>supabase.from("cmv_sales").select("sale_id,item_id,product_id,quantity,sale_date").eq("cancelled",false).gte("sale_date",new Date(Date.now()-90*86400000).toISOString().slice(0,10)).range(from_,to_),sharedBudget);
 sharedBudget?.use();
 const day30=Date.now()-30*86400000;
 const qty30=new Map<string,number>(),qty90=new Map<string,number>();
 // Reaproveitado por diagnoseResolution (capitalRecoveredBySale) — mesmas 90 dias de vendas já
 // carregados aqui, nenhuma chamada extra por alerta resolvido (mesmo princípio de "achado da
 // revisão, item 4" já aplicado a liveByProduct). sale_id/item_id guardados pra dedup explícita
 // (autorização condicionada de implantação: "não contabilize vendas duplicadas").
 const salesByProduct=new Map<string,{sale_id:string;item_id:string;sale_date:string;quantity:number}[]>();
 for(const row of salesRows){
  if(!row.product_id)continue;
  const qty=Number(row.quantity)||0;
  qty90.set(row.product_id,(qty90.get(row.product_id)||0)+qty);
  if(new Date(row.sale_date).getTime()>=day30)qty30.set(row.product_id,(qty30.get(row.product_id)||0)+qty);
  const entry={sale_id:row.sale_id,item_id:row.item_id,sale_date:row.sale_date,quantity:qty};
  const list=salesByProduct.get(row.product_id);
  if(list)list.push(entry);else salesByProduct.set(row.product_id,[entry]);
 }

 const now=Date.now();
 const candidatesByKey=new Map<string,ReturnType<typeof buildStockAlertCandidates>[number]>();
 // Guarda a classificação de TODO produto ativo (não só os que geram alerta) — usado em
 // diagnoseResolution pra saber o estado ATUAL de um produto cujo alerta foi resolvido, sem
 // precisar de nenhuma chamada extra ao banco por alerta (ver achado da revisão, item 4).
 const liveByProduct=new Map<string,{isActive:true;product:StockProductInput;classification:StockClassification}>();
 for(const p of productsRaw){
  if(p.format==="E")continue; // kit: oportunidade pronta/bloqueada já coberta por /api/intelligence/opportunities
  const product:StockProductInput={blingProductId:p.bling_product_id,sku:p.sku,name:p.name,brand:p.brand,category:p.category,cost:Number(p.cost)||0,stockPhysical:Number(p.stock_physical)||0,format:p.format||"",status:p.status,kitComponents:p.kit_components||[],firstSeenAt:p.first_seen_at||"",lastSaleAt:p.last_sale_at||""};
  const q30=qty30.get(p.bling_product_id)||0,q90=qty90.get(p.bling_product_id)||0;
  const classification=classifyProductStock(product,{qty30:q30,monthlyAverage:Math.round((q90/90)*30*100)/100},config,now);
  liveByProduct.set(p.bling_product_id,{isActive:true,product,classification});
  for(const candidate of buildStockAlertCandidates(product,classification))candidatesByKey.set(candidate.dedupKey,candidate);
 }

 if(sharedBudget&&!sharedBudget.ok)return {created:0,updated:0,resolved:0,reopened:0,candidates:0,truncated:true,errors:0};
 // Uma única leitura cobrindo aberto+resolvido (ajuste do item 4 — antes eram 2 SELECTs
 // separados, mais 1 SELECT extra POR alerta resolvido só pra pegar o histórico atual).
 const {data:rows,error:readError}=await supabase.from("action_plan").select("id,dedup_key,status,history,stock_quantity,days_without_sale,bling_product_id,updated_at").eq("domain","estoque").in("status",["pendente","em_andamento","concluido"]);
 sharedBudget?.use();
 if(readError)throw new Error(readError.message);
 const openByKey=new Map<string,ActionPlanRow>(),resolvedByKey=new Map<string,ActionPlanRow>();
 for(const row of (rows||[]) as ActionPlanRow[]){
  if(!row.dedup_key)continue;
  (row.status==="concluido"?resolvedByKey:openByKey).set(row.dedup_key,row);
 }

 // No cron, soma no MESMO cofre compartilhado (ver nota em WRITE_SUBREQUEST_BUDGET) — isolado
 // (botão manual), mantém o teto próprio de sempre.
 const budget=sharedBudget||new WriteBudget(WRITE_SUBREQUEST_BUDGET);
 let created=0,updated=0,resolved=0,reopened=0,errors=0,truncated=false;
 const toInsert:Record<string,unknown>[]=[];
 for(const [key,candidate] of candidatesByKey){
  if(!budget.ok){truncated=true;break}
  const existing=openByKey.get(key);
  if(existing){
   budget.use();
   const {error}=await supabase.from("action_plan").update({
    stock_quantity:candidate.stockQuantity,days_without_sale:candidate.daysWithoutSale,capital_tied_up:candidate.capitalTiedUp,
    evidence:candidate.evidence,updated_at:new Date().toISOString(),
   }).eq("id",existing.id);
   if(error)errors++;else updated++;
   continue;
  }
  const resolvedRow=resolvedByKey.get(key);
  if(resolvedRow){
   budget.use();
   const history=[...(Array.isArray(resolvedRow.history)?resolvedRow.history:[]),historyEntry("reaberta",actor,"A condição voltou a ser observada após a resolução anterior.")];
   const {error}=await supabase.from("action_plan").update({
    status:"pendente",stock_quantity:candidate.stockQuantity,days_without_sale:candidate.daysWithoutSale,capital_tied_up:candidate.capitalTiedUp,
    evidence:candidate.evidence,updated_at:new Date().toISOString(),history,
   }).eq("id",resolvedRow.id);
   if(error)errors++;else reopened++;
   continue;
  }
  toInsert.push({
   title:candidate.title,problem:candidate.problem,evidence:candidate.evidence,action:candidate.action,indicator:candidate.indicator,
   priority:candidate.priority,status:"pendente",responsible:"",bling_product_id:candidate.blingProductId,opportunity_type:"estoque_inteligente",
   created_by:actor,domain:"estoque",sku:candidate.sku,stock_quantity:candidate.stockQuantity,days_without_sale:candidate.daysWithoutSale,
   capital_tied_up:candidate.capitalTiedUp,dedup_key:candidate.dedupKey,history:[historyEntry("criada",actor,"Detectado automaticamente pelo Estoque Inteligente (Sprint 02).")],
  });
 }
 if(toInsert.length&&budget.ok){
  budget.use(); // um lote só (multi-row insert) — não um insert por candidato novo.
  const {error}=await supabase.from("action_plan").insert(toInsert);
  if(error)errors++;else created+=toInsert.length;
 }else if(toInsert.length){
  truncated=true;
 }

 // Alertas abertos cuja condição não existe mais no catálogo ativo (produto voltou a vender,
 // saiu do excesso, foi reposto, ficou inativo etc.) — resolvidos automaticamente, com o
 // MOTIVO REAL registrado no histórico (nunca "recuperação de capital" sem confirmar venda).
 for(const [key,row] of openByKey){
  if(candidatesByKey.has(key))continue;
  if(!budget.ok){truncated=true;break}
  budget.use();
  const diagnosis=diagnoseResolution(key,{stockQuantity:row.stock_quantity,daysWithoutSale:row.days_without_sale,updatedAt:row.updated_at},liveByProduct.get(row.bling_product_id),salesByProduct,row.bling_product_id);
  const history=[...(Array.isArray(row.history)?row.history:[]),historyEntry(diagnosis.event,actor,diagnosis.note)];
  const {error}=await supabase.from("action_plan").update({status:"concluido",updated_at:new Date().toISOString(),history,capital_recovered:diagnosis.capitalRecovered}).eq("id",row.id);
  if(error)errors++;else resolved++;
 }

 return {created,updated,resolved,reopened,candidates:candidatesByKey.size,truncated,errors};
}

export async function POST(){
 try{
  const user=await requirePermission("produtos");
  const result=await runStockDetection(user.name);
  await logAudit({user:user.name,action:"stock_intelligence.detect",detail:`${result.created} nova(s) · ${result.updated} atualizada(s) · ${result.reopened} reaberta(s) · ${result.resolved} resolvida(s) automaticamente · ${result.candidates} candidato(s) no total${result.truncated?" · truncado neste ciclo (sobra pro próximo)":""}${result.errors?` · ${result.errors} erro(s) de escrita`:""}`});
  return NextResponse.json({ok:true,...result});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível detectar alertas de estoque."},{status:500})}
}
