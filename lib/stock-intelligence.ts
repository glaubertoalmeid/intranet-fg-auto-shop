// FG-GESTAO-SUPRIMENTOS Sprint 02 — "Estoque Inteligente" (OS itens 4, 5 e 6).
// Funções puras (sem fetch/banco aqui) — ver tests/stock-intelligence.test.mjs. Separado de
// lib/products.ts (que só cobre os alertas simples já existentes: zerado/abaixo_minimo/
// excesso/parado_30/60/90) de propósito: este módulo cobre a régua estendida (120/180,
// nunca vendeu, recém-chegado, risco de ruptura) e o cálculo de capital imobilizado sem
// dupla contagem de kit, que a OS pede como uma etapa própria, mais rica.

export type StockIntelConfig={
 diasLeve:number;diasModerado:number;diasSevero:number;diasCritico:number;diasAbandono:number;
 diasCarenciaRecemChegado:number;multiplicadorExcesso:number;coberturaRupturaDias:number;
};

export const DEFAULT_STOCK_INTEL_CONFIG:StockIntelConfig={
 diasLeve:30,diasModerado:60,diasSevero:90,diasCritico:120,diasAbandono:180,
 diasCarenciaRecemChegado:14,multiplicadorExcesso:3,coberturaRupturaDias:7,
};

// Sentinela gravada pela migração 20261214000000 pra "produto já existia antes do rastreio
// de first_seen_at" — nunca pode ser lida como "cadastrado de fato em 2000".
export const FIRST_SEEN_UNKNOWN_SENTINEL="2000-01-01T00:00:00.000Z";
// Comparado por VALOR (ver uso em classifyProductStock), nunca por string — bancos/ORMs
// costumam reserializar timestamptz num formato diferente do literal gravado no código.
const FIRST_SEEN_UNKNOWN_SENTINEL_MS=Date.parse(FIRST_SEEN_UNKNOWN_SENTINEL);

export type StockProductInput={
 blingProductId:string;sku:string;name:string;brand:string;category:string;
 cost:number;stockPhysical:number;format:string;status:string;
 kitComponents:{productId:string;quantity:number}[];
 firstSeenAt:string;lastSaleAt:string;
};

export type ProductStockStatus=
 |"recem_chegado"|"nunca_vendeu"|"historico_insuficiente"
 |"parado_30"|"parado_60"|"parado_90"|"parado_120"|"parado_180"
 |"normal";

export const PARADO_STATUS_DAYS:Record<"parado_30"|"parado_60"|"parado_90"|"parado_120"|"parado_180",keyof StockIntelConfig>={
 parado_30:"diasLeve",parado_60:"diasModerado",parado_90:"diasSevero",parado_120:"diasCritico",parado_180:"diasAbandono",
};

export type StockClassification={
 status:ProductStockStatus;
 daysWithoutSale:number|null;
 isKit:boolean;
 excessoEstoque:boolean;
 riscoRuptura:boolean;
 coverageDays:number|null;
 monthlyAverage:number;
 capitalTiedUp:number;
};

/** Classifica UM produto. `now` é injetado (não Date.now() direto) pra ficar determinístico
 *  em teste. `monthlyAverage`/`qty30` vêm de cmv_sales já agregado por quem chama (este
 *  módulo não faz fetch). */
export function classifyProductStock(
 product:StockProductInput,
 sales:{qty30:number;monthlyAverage:number},
 config:StockIntelConfig,
 now:number,
):StockClassification{
 const isKit=product.format==="E";
 const hasEverSold=Boolean(product.lastSaleAt);
 // Sentinela (ver FIRST_SEEN_UNKNOWN_SENTINEL) = produto que já existia antes desta aplicação
 // rastrear "primeira vez visto" — pra esses, não dá pra confirmar que o produto NUNCA vendeu,
 // só que não há venda registrada NA JANELA que esta aplicação enxerga. Ajuste pedido na
 // revisão de pré-implantação (item 2): "não classificar como nunca vendeu quando não houver
 // evidência suficiente" — ver historico_insuficiente abaixo, nunca nunca_vendeu pra esse caso.
 //
 // Comparação por VALOR de tempo, não por string: achado real de homologação (não um palpite)
 // — o Postgres/PostgREST nunca devolve a sentinela com o mesmo texto exato gravado no código
 // (ex.: "2000-01-01T00:00:00+00:00", não "2000-01-01T00:00:00.000Z"), então uma comparação de
 // string (`!==`) nunca batia e TODO produto sentinela caía incorretamente em "nunca_vendeu".
 const firstSeenMs=product.firstSeenAt?new Date(product.firstSeenAt).getTime():NaN;
 const hasReliableFirstSeen=Number.isFinite(firstSeenMs)&&firstSeenMs!==FIRST_SEEN_UNKNOWN_SENTINEL_MS;
 const daysSinceFirstSeen=Number.isFinite(firstSeenMs)?(now-firstSeenMs)/86400000:Infinity;
 const isRecemChegado=!hasEverSold&&hasReliableFirstSeen&&daysSinceFirstSeen<config.diasCarenciaRecemChegado;

 const daysWithoutSale=hasEverSold?(now-new Date(product.lastSaleAt).getTime())/86400000:null;

 let status:ProductStockStatus="normal";
 if(!hasEverSold){
  status=isRecemChegado?"recem_chegado":!hasReliableFirstSeen?"historico_insuficiente":"nunca_vendeu";
 }else if(daysWithoutSale!=null){
  if(daysWithoutSale>=config.diasAbandono)status="parado_180";
  else if(daysWithoutSale>=config.diasCritico)status="parado_120";
  else if(daysWithoutSale>=config.diasSevero)status="parado_90";
  else if(daysWithoutSale>=config.diasModerado)status="parado_60";
  else if(daysWithoutSale>=config.diasLeve)status="parado_30";
 }

 // Excesso só faz sentido com histórico de venda real (senão qualquer estoque > 0 seria
 // "excesso" por multiplicar por zero) — e nunca pra kit (estoque virtual, ver capital abaixo).
 const excessoEstoque=!isKit&&sales.monthlyAverage>0&&product.stockPhysical>sales.monthlyAverage*config.multiplicadorExcesso;

 const avgDaily=sales.qty30/30;
 const coverageDays=avgDaily>0?product.stockPhysical/avgDaily:null;
 const riscoRuptura=!isKit&&product.stockPhysical>0&&coverageDays!=null&&coverageDays<config.coberturaRupturaDias;

 // Capital imobilizado: kit nunca entra aqui — o estoque dele é virtual (derivado dos
 // componentes, que já têm sua própria linha "formato simples" contando o capital real).
 // Contar o kit também duplicaria o mesmo capital físico (OS item 4: "evitar dupla
 // contagem de estoque/capital na composição de kits").
 const capitalTiedUp=isKit?0:Math.max(0,product.stockPhysical)*Math.max(0,product.cost);

 return {status,daysWithoutSale,isKit,excessoEstoque,riscoRuptura,coverageDays,monthlyAverage:sales.monthlyAverage,capitalTiedUp};
}

export type StockOverview={
 capitalImobilizadoTotal:number;
 capitalImobilizadoParado:number;
 contagem:Record<ProductStockStatus,number>;
 excessoCount:number;rupturaCount:number;
 produtosConsiderados:number;produtosExcluidosPorSeremKit:number;
 produtosComCustoAusente:number;produtosComEstoqueNegativo:number;
};

/** Agregado pra "Visão geral" / conciliação com o valor total de estoque pré-existente (OS
 *  item 4, pedido explícito: "validar a composição do valor de R$171.750,86"; detalhado na
 *  revisão de pré-implantação, item 3: "considerar kits, estoque negativo, custos ausentes e
 *  unidades de medida"). Esta soma difere do "ESTOQUE A CUSTO" já exibido em Produtos/Visão
 *  geral (/api/products, preservado como estava, nunca alterado por esta sprint) em TRÊS
 *  pontos, cada um contado separadamente abaixo pra permitir a conciliação exata dos dois
 *  números (ver docs/FG-GESTAO-SUPRIMENTOS-SPRINT02.md pra um exemplo numérico real):
 *   1. Kit nunca entra aqui (estoque virtual, já contado nos componentes) — ESTOQUE A CUSTO
 *      inclui kit se ele tiver custo próprio diferente de zero no Bling.
 *   2. Produto INATIVO nunca entra aqui — ESTOQUE A CUSTO soma todos os produtos, ativos ou não.
 *   3. Estoque NEGATIVO (ajuste de inventário no Bling) é tratado como 0 aqui (nunca reduz o
 *      capital imobilizado) — ESTOQUE A CUSTO multiplica o valor negativo direto, o que pode
 *      SUBTRAIR do total (um artefato da fórmula simples, não uma correção intencional).
 *  Unidade de medida (produtos vendidos em CX/KG/L etc., ver products.unit) NÃO entra como uma
 *  correção aqui — custo e estoque já vêm do Bling na mesma unidade um do outro sempre, então
 *  estoque×custo já é monetariamente correto independente do rótulo da unidade; o rótulo é só
 *  exibido na ficha do produto pra transparência, nunca usado em nenhum cálculo. Custo AUSENTE
 *  (cost=0 com estoque>0) não é "corrigido" (não dá pra inventar um custo) — só contado à parte
 *  (produtosComCustoAusente) como alerta de qualidade de dado: o capital desses produtos está
 *  subestimado em ambos os números, não só neste novo. */
export function computeStockOverview(
 products:StockProductInput[],
 salesByProduct:Map<string,{qty30:number;monthlyAverage:number}>,
 config:StockIntelConfig,
 now:number,
):{overview:StockOverview;classifications:Map<string,StockClassification>}{
 const contagem:Record<ProductStockStatus,number>={recem_chegado:0,nunca_vendeu:0,historico_insuficiente:0,parado_30:0,parado_60:0,parado_90:0,parado_120:0,parado_180:0,normal:0};
 let capitalTotal=0,capitalParado=0,excessoCount=0,rupturaCount=0,consideredCount=0,kitExcluded=0,custoAusente=0,estoqueNegativo=0;
 const classifications=new Map<string,StockClassification>();
 for(const p of products){
  if(p.status!=="ativo")continue;
  const sales=salesByProduct.get(p.blingProductId)||{qty30:0,monthlyAverage:0};
  const c=classifyProductStock(p,sales,config,now);
  classifications.set(p.blingProductId,c);
  if(!c.isKit&&p.stockPhysical>0&&p.cost<=0)custoAusente++;
  if(!c.isKit&&p.stockPhysical<0)estoqueNegativo++;
  if(c.isKit){kitExcluded++;continue}
  consideredCount++;
  contagem[c.status]++;
  capitalTotal+=c.capitalTiedUp;
  if(c.status.startsWith("parado_"))capitalParado+=c.capitalTiedUp;
  if(c.excessoEstoque)excessoCount++;
  if(c.riscoRuptura)rupturaCount++;
 }
 return {overview:{capitalImobilizadoTotal:Math.round(capitalTotal*100)/100,capitalImobilizadoParado:Math.round(capitalParado*100)/100,contagem,excessoCount,rupturaCount,produtosConsiderados:consideredCount,produtosExcluidosPorSeremKit:kitExcluded,produtosComCustoAusente:custoAusente,produtosComEstoqueNegativo:estoqueNegativo},classifications};
}

export type StockAlertCandidate={
 dedupKey:string;title:string;problem:string;evidence:string;action:string;indicator:string;
 priority:"alta"|"média"|"baixa";blingProductId:string;sku:string;
 stockQuantity:number;daysWithoutSale:number|null;capitalTiedUp:number;
};

const money=(v:number)=>new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(v||0);

const PARADO_LABEL:Record<string,string>={parado_30:"30",parado_60:"60",parado_90:"90",parado_120:"120",parado_180:"180"};
const PARADO_PRIORITY:Record<string,"alta"|"média"|"baixa">={parado_30:"baixa",parado_60:"média",parado_90:"média",parado_120:"alta",parado_180:"alta"};

/** Gera candidatos de alerta pra persistir em action_plan (domain='estoque') — UM candidato
 *  por produto por classificação ativa, com dedup_key determinística (OS item 5: "evitar
 *  alertas duplicados" — quem grava decide se já existe uma linha aberta com essa chave,
 *  ver app/api/stock-intelligence/detect/route.ts). Produto "normal" ou "recém-chegado"
 *  nunca gera alerta. */
export function buildStockAlertCandidates(product:StockProductInput,classification:StockClassification):StockAlertCandidate[]{
 const candidates:StockAlertCandidate[]=[];
 if(classification.status.startsWith("parado_")){
  const days=PARADO_LABEL[classification.status];
  candidates.push({
   dedupKey:`estoque:${classification.status}:${product.blingProductId}`,
   title:`${product.name} — ${days}+ dias sem vender`,
   problem:`${product.stockPhysical} unidade(s) em estoque, sem nenhuma venda registrada há pelo menos ${days} dias.`,
   evidence:`Capital imobilizado estimado: ${money(classification.capitalTiedUp)} (${product.stockPhysical} un. × ${money(product.cost)}).`,
   action:"Avaliar oferta/promoção, revisão de anúncio ou suspensão de novas compras deste produto (ver Gestão de Rentabilidade).",
   indicator:"Dias sem vender volta a cair pra 0 após a próxima venda registrada.",
   priority:PARADO_PRIORITY[classification.status],
   blingProductId:product.blingProductId,sku:product.sku,stockQuantity:product.stockPhysical,
   daysWithoutSale:classification.daysWithoutSale,capitalTiedUp:classification.capitalTiedUp,
  });
 }
 if(classification.status==="nunca_vendeu"){
  candidates.push({
   dedupKey:`estoque:nunca_vendeu:${product.blingProductId}`,
   title:`${product.name} — nunca vendeu`,
   problem:`${product.stockPhysical} unidade(s) em estoque, nenhuma venda registrada desde que o produto passou a ser rastreado por esta aplicação.`,
   evidence:`Capital imobilizado estimado: ${money(classification.capitalTiedUp)}.`,
   action:"Confirmar se o produto está anunciado nos canais digitais; se não estiver, essa pode ser a causa raiz (hipótese, não confirmada).",
   indicator:"Primeira venda registrada.",
   priority:classification.capitalTiedUp>1000?"alta":"média",
   blingProductId:product.blingProductId,sku:product.sku,stockQuantity:product.stockPhysical,
   daysWithoutSale:null,capitalTiedUp:classification.capitalTiedUp,
  });
 }
 // Ajuste da revisão de pré-implantação (item 2): produto que já existia antes do rastreio de
 // first_seen_at (sentinela) e nunca tem venda registrada NÃO pode virar "nunca vendeu" — só
 // sabemos que não há venda na janela que esta aplicação enxerga, não que o produto nunca
 // vendeu de fato (pode ter vendido antes do histórico sincronizado começar). Alerta próprio,
 // prioridade mais baixa, pedindo confirmação manual em vez de afirmar a causa.
 if(classification.status==="historico_insuficiente"){
  candidates.push({
   dedupKey:`estoque:historico_insuficiente:${product.blingProductId}`,
   title:`${product.name} — histórico de vendas insuficiente pra avaliar`,
   problem:`${product.stockPhysical} unidade(s) em estoque, sem nenhuma venda registrada no histórico sincronizado até agora — mas este produto já existia antes do rastreamento desta aplicação começar, então isso NÃO confirma que o produto nunca vendeu.`,
   evidence:`Capital imobilizado estimado: ${money(classification.capitalTiedUp)}. Confirme no Bling (ou complete a sincronização retroativa de vendas) antes de tratar este produto como parado/nunca vendido.`,
   action:"Verificar manualmente o histórico de vendas deste produto no Bling antes de qualquer decisão de compra/promoção; se confirmado que nunca vendeu, reavaliar como oportunidade de recuperação de capital.",
   indicator:"Histórico de vendas sincronizado passa a cobrir todo o período de existência do produto, ou uma venda é registrada.",
   priority:"baixa",
   blingProductId:product.blingProductId,sku:product.sku,stockQuantity:product.stockPhysical,
   daysWithoutSale:null,capitalTiedUp:classification.capitalTiedUp,
  });
 }
 if(classification.excessoEstoque){
  candidates.push({
   dedupKey:`estoque:excesso:${product.blingProductId}`,
   title:`${product.name} — excesso de estoque`,
   problem:`Estoque atual (${product.stockPhysical} un.) muito acima da média de vendas mensal (${classification.monthlyAverage.toFixed(1)} un./mês).`,
   evidence:`Capital imobilizado estimado: ${money(classification.capitalTiedUp)}.`,
   action:"Suspender novas compras deste produto e avaliar campanha promocional pra escoar o excedente.",
   indicator:"Estoque volta a ficar dentro do limite configurado em relação à média de vendas.",
   priority:"média",
   blingProductId:product.blingProductId,sku:product.sku,stockQuantity:product.stockPhysical,
   daysWithoutSale:classification.daysWithoutSale,capitalTiedUp:classification.capitalTiedUp,
  });
 }
 if(classification.riscoRuptura){
  candidates.push({
   dedupKey:`estoque:risco_ruptura:${product.blingProductId}`,
   title:`${product.name} — risco de ruptura`,
   problem:`Cobertura de estoque estimada em ${classification.coverageDays?.toFixed(1)} dia(s) no ritmo de venda atual — produto com giro ativo e estoque baixo.`,
   evidence:`Estoque atual: ${product.stockPhysical} un. · Média mensal: ${classification.monthlyAverage.toFixed(1)} un.`,
   action:"Priorizar reposição deste produto (ver Compras/Radar de reposição).",
   indicator:"Cobertura volta a ficar acima do limite configurado.",
   priority:"alta",
   blingProductId:product.blingProductId,sku:product.sku,stockQuantity:product.stockPhysical,
   daysWithoutSale:classification.daysWithoutSale,capitalTiedUp:classification.capitalTiedUp,
  });
 }
 return candidates;
}
