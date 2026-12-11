// FG-CL-004 (revisão de homologação, 08/12/2026, Missão 2 — pontos 2, 3, 4, 5, 9) — funções
// puras usadas por app/ReturnsCenterView.tsx para decidir paginação/continuação por plataforma,
// consolidar várias páginas num resultado único e classificar devoluções como abertas/encerradas.
// Isoladas aqui (sem import de next/* nem de React) pra serem testadas sem DOM/rede, no mesmo
// padrão de lib/shopee-returns-pagination.ts.
import type {ReturnCase} from "./returns-mapping";

export type Coverage={
 platform:"shopee"|"mercado_livre";account_id:string;status:"unavailable"|"partial"|"complete";
 open_returns_total:number|null;source:string;window:unknown;limitations:string[];
};
export type ConnectorResult={
 ok:boolean;error?:string;coverage?:Coverage;cases?:ReturnCase[];
 paging?:{offset:number;limit:number;total:number|null};
 claims_without_return_skipped?:number;
};

const asRecord=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"?v as Record<string,unknown>:{};

export const MAX_PAGES_PER_PLATFORM=5;

/** Decide o próximo offset de paginação do Mercado Livre a partir do último resultado — ou
 *  `null` quando é hora de parar (cobertura já completa, chamada falhou, ou total desconhecido). */
export function nextMlPage(previous:ConnectorResult,currentOffset:number,limit:number):number|null{
 if(!previous.ok||!previous.coverage)return null;
 if(previous.coverage.status==="complete")return null;
 const total=previous.paging?.total??null;
 if(total===null)return null;
 if(currentOffset+limit>=total)return null;
 return currentOffset+limit;
}

/** Combina várias páginas (já buscadas) do Mercado Livre num resultado único: casos
 *  deduplicados por case_key, claims_without_return_skipped somado, e status "complete" só
 *  quando a ÚLTIMA página confirmou cobertura completa E NENHUMA página falhou — cobertura
 *  completa precisa considerar todas as páginas e falhas, não só a última chamada isolada
 *  (revisão ChatGPT Work, 08/12/2026, itens 3/4). Retorna null se nenhuma página teve sucesso. */
export function mergeMlPages(pages:ConnectorResult[]):{coverage:Coverage;cases:ReturnCase[];claimsSkipped:number}|null{
 const okPages=pages.filter(p=>p.ok&&p.coverage);
 if(okPages.length===0)return null;
 const failedPages=pages.length-okPages.length;
 const byKey=new Map<string,ReturnCase>();
 let claimsSkipped=0;
 for(const p of okPages){
  for(const c of p.cases||[])byKey.set(c.case_key,c);
  claimsSkipped+=p.claims_without_return_skipped||0;
 }
 const last=okPages[okPages.length-1].coverage as Coverage;
 return {coverage:{...last,status:failedPages>0?"partial":last.status},cases:Array.from(byKey.values()),claimsSkipped};
}

/** Decide a próxima janela/página de continuação da Shopee a partir do coverage.window já
 *  devolvido pela rota (continue_to/continue_page — ver app/api/marketplaces/shopee/returns). */
export function nextShopeePage(previous:ConnectorResult):{to:number;page:number}|null{
 if(!previous.ok||!previous.coverage)return null;
 if(previous.coverage.status==="complete")return null;
 const win=asRecord(previous.coverage.window);
 const continueTo=win.continue_to;
 if(typeof continueTo!=="number")return null;
 const continuePage=win.continue_page;
 return {to:continueTo,page:typeof continuePage==="number"?continuePage:0};
}

/** Mesmo princípio de mergeMlPages, para a Shopee (sem claims_without_return_skipped, que é
 *  conceito exclusivo do Mercado Livre). */
export function mergeShopeePages(pages:ConnectorResult[]):{coverage:Coverage;cases:ReturnCase[]}|null{
 const okPages=pages.filter(p=>p.ok&&p.coverage);
 if(okPages.length===0)return null;
 const failedPages=pages.length-okPages.length;
 const byKey=new Map<string,ReturnCase>();
 for(const p of okPages)for(const c of p.cases||[])byKey.set(c.case_key,c);
 const last=okPages[okPages.length-1].coverage as Coverage;
 return {coverage:{...last,status:failedPages>0?"partial":last.status},cases:Array.from(byKey.values())};
}

/** Coverage sintetizada para uma plataforma cuja consulta falhou por completo (nenhuma página
 *  respondeu com sucesso) — nunca simplesmente omitir a plataforma do array de coverage, ou os
 *  cálculos de cobertura consolidada (ex.: "zero devoluções confirmadas") passam a ignorar que
 *  ela está indisponível (revisão ChatGPT Work, 08/12/2026, item 2). */
export function synthesizeUnavailableCoverage(platform:"shopee"|"mercado_livre",source:string):Coverage{
 return {
  platform,account_id:"—",status:"unavailable",open_returns_total:null,source,window:null,
  limitations:["A consulta a esta plataforma falhou por completo nesta tentativa — nenhuma página respondeu com sucesso."],
 };
}

/** Diferencia devolução aberta de encerrada (revisão ChatGPT Work, 08/12/2026, item 5/9).
 *  Mercado Livre: claim.status documentado é binário "opened"/"closed" — sem ambiguidade.
 *  Shopee: o enum de status não é binário; só os valores abaixo são terminais conforme a doc
 *  oficial (CANCELLED/CLOSED/REJECTED) — qualquer status fora dessa lista (conhecido ou não) é
 *  tratado como aberto por cautela, nunca presumindo encerramento sem confirmação explícita. */
export function isCaseOpen(c:ReturnCase):boolean{
 if(c.platform==="mercado_livre")return c.provider_status!=="closed";
 return !["CANCELLED","CLOSED","REJECTED"].includes(c.provider_status);
}

const DAY=86400000;

/** Prazo "vencido"/"vence em até 3 dias" só conta como pendência operacional quando (a) o caso
 *  ainda está ABERTO — um prazo vencido de um caso já encerrado não é algo a resolver agora — e
 *  (b) a ação é do VENDEDOR — um prazo cuja ação é do comprador/transportadora/marketplace não é
 *  uma pendência nossa (revisão ChatGPT Work, V2.2 item técnico 1). `now` é parâmetro (não
 *  Date.now() interno) para o cálculo ser determinístico e testável. */
export function isOverdueForSeller(c:ReturnCase,now:number):boolean{
 return isCaseOpen(c)&&c.deadlines.some(d=>d.actor==="seller"&&new Date(d.at).getTime()<now);
}
export function isDueSoonForSeller(c:ReturnCase,now:number):boolean{
 return isCaseOpen(c)&&c.deadlines.some(d=>{
  if(d.actor!=="seller")return false;
  const t=new Date(d.at).getTime();
  return t>=now&&t<=now+3*DAY;
 });
}
export function isUrgentForSeller(c:ReturnCase,now:number):boolean{
 return isOverdueForSeller(c,now)||isDueSoonForSeller(c,now);
}

/** Prazo "principal" pra exibir numa única coluna/linha (correção pós-homologação FG-PT-004,
 *  P1 "Regras operacionais" — precedência de prazos por ator): entre os prazos conhecidos do
 *  caso, prioriza a obrigação do VENDEDOR sobre a de terceiros (comprador/transportadora/
 *  marketplace) — a data cronologicamente mais próxima entre QUALQUER ator pode ser irrelevante
 *  pro que o vendedor precisa fazer, e mostrá-la como "o" prazo confundia a leitura. Sem prazo do
 *  vendedor, cai pro mais próximo de qualquer ator (ainda informativo, só não é tratado como
 *  pendência — ver isOverdueForSeller/isDueSoonForSeller, que já restringem a ator=seller e caso
 *  aberto independente do que esta função devolve). Não depende de `stage`/estágio do claim do
 *  Mercado Livre: a documentação oficial sobre se `available_actions` pode conter entradas de um
 *  estágio anterior não pôde ser confirmada nesta revisão (página bloqueada para consulta) — ver
 *  limitação registrada no relatório de entrega. Até essa confirmação, todo due_date informado
 *  pelo provedor é tratado como vigente, nunca descartado por suposição. */
export function primaryDeadline(c:ReturnCase):ReturnCase["deadlines"][number]|null{
 const sorted=c.deadlines.slice().sort((a,b)=>a.at.localeCompare(b.at));
 const sellerDeadlines=sorted.filter(d=>d.actor==="seller");
 return sellerDeadlines[0]||sorted[0]||null;
}

/** Os 4 estados reais de conciliação financeira, derivados do que o conector de fato entrega
 *  (revisão ChatGPT Work, V2.2 item técnico 2). `reconciled:boolean|null` não pode ser tratado
 *  como "true = conciliado, qualquer outra coisa = pendência": um caso sem nenhum valor
 *  registrado não tem o que conciliar ("sem_valor"), e reconciled===null significa que não
 *  sabemos o status ("desconhecido"), não que está confirmadamente pendente. */
export type FinancialState="sem_valor"|"conciliado"|"pendente"|"desconhecido";
export function hasFinancialValue(c:ReturnCase):boolean{
 return Boolean(c.financial.refund_amount)||Boolean(c.financial.seller_compensation);
}
export function financialState(c:ReturnCase):FinancialState{
 if(!hasFinancialValue(c))return "sem_valor";
 if(c.financial.reconciled===true)return "conciliado";
 if(c.financial.reconciled===false)return "pendente";
 return "desconhecido";
}
/** Rótulo de exibição: compensação bruta do vendedor (quando o marketplace informa uma), senão
 *  deriva do financialState. */
export function financialLabel(c:ReturnCase):string{
 if(c.financial.seller_compensation)return c.financial.seller_compensation;
 const state=financialState(c);
 return state==="conciliado"?"Conferido":state==="pendente"?"Pendente de conciliação":state==="desconhecido"?"Desconhecido":"Sem valor registrado";
}
export function financialTone(c:ReturnCase):string{
 const state=financialState(c);
 if(state==="conciliado")return "good";
 if(c.financial.seller_compensation==="PENDING_REQUEST")return "pending";
 if(state==="pendente"||state==="desconhecido")return "pending";
 return "";
}

export type CurrencyTotals=Record<string,number>;
/** Separa 3 somas nominais distintas (correção pós-homologação FG-PT-004, P1 "Financeiro" — a
 *  entrega anterior somava TODOS os casos com valor num único número "valor envolvido",
 *  misturando casos encerrados/cancelados com ativos e sem distinguir o que já foi efetivamente
 *  conciliado): `total` = todo caso com valor nominal, inclusive encerrado/cancelado; `active` =
 *  só casos ainda ABERTOS (a leitura mais próxima de "exposição atual"); `confirmed` = só os
 *  casos com financialState()==="conciliado" (movimento financeiro efetivamente comprovado).
 *  Nunca tratar `total` como prejuízo/débito/crédito confirmado — é só a soma nominal de tudo que
 *  tem valor registrado, encerrado ou não. */
export function financialBreakdown(cases:ReturnCase[]):{total:CurrencyTotals;active:CurrencyTotals;confirmed:CurrencyTotals}{
 const total:CurrencyTotals={},active:CurrencyTotals={},confirmed:CurrencyTotals={};
 const add=(bucket:CurrencyTotals,currency:string,amount:number)=>{bucket[currency]=(bucket[currency]||0)+amount};
 for(const c of cases){
  const amount=Number(c.financial.refund_amount);
  if(!amount)continue;
  const currency=c.financial.currency||"__sem_moeda__";
  add(total,currency,amount);
  if(isCaseOpen(c))add(active,currency,amount);
  if(financialState(c)==="conciliado")add(confirmed,currency,amount);
 }
 return {total,active,confirmed};
}

// Traduções pra português (correção pós-homologação FG-PT-004, P2 "Apresentação") restritas aos
// valores já confirmados contra documentação oficial NESTE código (ver isCaseOpen acima: ML
// "opened"/"closed" é documentado como binário; Shopee CANCELLED/CLOSED/REJECTED são os 3
// terminais confirmados na doc). Os demais status brutos da Shopee (ex.: PROCESSING, ACCEPTED,
// REQUESTED, JUDGING) não puderam ser confirmados contra o enum oficial completo nesta revisão —
// a página de documentação ficou bloqueada para consulta automatizada na sessão desta entrega
// (ver limitação registrada no relatório). Em vez de adivinhar uma tradução, esses ficam sem
// tradução — nunca inventada — mostrando só o código original.
const ML_STATUS_LABEL_PT:Record<string,string>={opened:"Aberta",closed:"Encerrada"};
const SHOPEE_STATUS_LABEL_PT:Record<string,string>={CANCELLED:"Cancelada",CLOSED:"Encerrada",REJECTED:"Rejeitada"};
/** Status pra exibição: traduz pra português quando a tradução está confirmada (ver tabelas
 *  acima), sempre preservando o código original entre parênteses — nunca substitui, nunca
 *  inventa tradução pro que não está confirmado. */
export function statusDisplay(c:ReturnCase):string{
 if(!c.provider_status)return "—";
 const table=c.platform==="mercado_livre"?ML_STATUS_LABEL_PT:SHOPEE_STATUS_LABEL_PT;
 const pt=table[c.provider_status];
 return pt?`${pt} (${c.provider_status})`:c.provider_status;
}

/** Guarda de concorrência genérica (revisão ChatGPT Work, V2.2 item técnico 4): "Atualizar
 *  agora", "Aplicar" (período/status) e o toggle do modo simulado podem todos disparar ou
 *  invalidar uma busca assíncrona em andamento. Sem isso, uma resposta antiga que termina DEPOIS
 *  de uma mais nova (ou depois do modo simulado ser ativado/desativado) sobrescreve dados já
 *  atuais. Cada chamador pega um token com next() antes de iniciar a busca; só aplica o
 *  resultado se isCurrent(token) ainda for true quando a busca terminar. invalidate() descarta
 *  qualquer busca em andamento sem iniciar uma nova (ex.: ao alternar o modo simulado). */
export function createRequestSequencer(){
 let seq=0;
 return {
  next():number{return ++seq;},
  invalidate():void{seq++},
  isCurrent(token:number):boolean{return token===seq;},
 };
}
