/** Mapeamento puro Bling → linha de `products` (Supabase). Separado de lib/products.ts de
 *  propósito — lib/products.ts importa blingApi/getSupabase (cadeia pesada de dependências),
 *  o que impede testar esta função isoladamente com o test runner nativo do Node sem simular
 *  tudo isso. Nenhuma chamada de rede ou de banco aqui — só transformação de dado.
 *  Ver tests/products-map.test.mjs. */

export type AnyRecord=Record<string,unknown>;
export const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const num=(v:unknown)=>Number(v)||0;
const text=(v:unknown)=>String(v??"").trim();
// marca/categoria do Bling às vezes vêm como string direto, às vezes como {descricao}.
// Nunca cair pro objeto cru — text(objeto) vira o literal "[object Object]" no banco.
const label=(v:unknown)=>typeof v==="string"?v.trim():text(record(v).descricao);

// FG-CL-005 Entrega 2.1-validação — bug real encontrado por investigação de código (não um
// palpite): largura/altura/profundidade do Bling vêm ANINHADAS sob `produto.dimensoes`, nunca
// como campos soltos no nível raiz do produto — confirmado contra o schema real da API v3
// (biblioteca TypeScript não-oficial AlexandreBellas/bling-erp-api-js,
// interfaces/find.interface.ts: `dimensoes?: {largura, altura, profundidade, unidadeMedida}`).
// A versão anterior lia `p.largura`/`p.altura`/`p.profundidade` — campos que não existem nesse
// nível —, por isso width/height/length saíam sempre 0 pra TODO produto sincronizado,
// independente do Bling ter o dado cadastrado ou não.
//
// `unidadeMedida` (0=metros, 1=centímetros, 2=milímetros) importa porque o resto do sistema
// assume dimensões em CENTÍMETROS: lib/pricing-engine.ts calcula peso cúbico como
// altura*largura*comprimento/divisor_cubico com divisor_cubico=6000 (padrão brasileiro de
// transportadora para dimensões em cm) — gravar sem converter distorceria o peso cúbico em até
// 100x (se o produto estiver cadastrado em metros) ou subestimaria em 10x (se em milímetros).
// pesoLiquido/pesoBruto, em contraste, JÁ são campos soltos (confirmados no mesmo schema) — o
// mapeamento de peso em si está correto; por que ainda assim fica 0 pra todo produto sincronizado
// não foi confirmado nesta etapa (ver docs/ENTREGA-2.1-FECHAMENTO.md — pode ser o endpoint de
// listagem em lote omitindo o campo, como já acontece com marca/categoria, ou lacuna real de
// cadastro no Bling; só uma chamada ao vivo a GET /produtos/{id} decide, e o conector usado pra
// checar isso estava com token expirado no momento desta investigação).
const UNIDADE_MEDIDA_PARA_CM:Record<number,number>={0:100,1:1,2:0.1};
const dimensaoEmCm=(valor:number,unidadeMedida:unknown)=>{
 if(!valor)return 0;
 const fator=UNIDADE_MEDIDA_PARA_CM[Number(unidadeMedida)];
 // unidadeMedida ausente/desconhecida: assume centímetros (padrão da UI do Bling quando o campo
 // não é informado), em vez de rejeitar o valor — mas isso é uma suposição, não uma confirmação.
 return valor*(fator??1);
};

export const mapProduct=(p:AnyRecord)=>{
 const dimensoes=record(p.dimensoes);
 const unidadeMedida=dimensoes.unidadeMedida;
 return {
  bling_product_id:text(p.id),
  sku:text(p.codigo),
  gtin:text(p.gtin||p.gtinEmbalagem),
  name:text(p.nome),
  brand:label(p.marca),
  category:label(p.categoria),
  supplier:text(record(p.fornecedor).nome),
  cost:num(p.precoCusto||record(p.fornecedor).precoCusto),
  sale_price:num(p.preco),
  weight:num(p.pesoBruto||p.pesoLiquido),
  width:dimensaoEmCm(num(dimensoes.largura),unidadeMedida),
  height:dimensaoEmCm(num(dimensoes.altura),unidadeMedida),
  length:dimensaoEmCm(num(dimensoes.profundidade||dimensoes.comprimento),unidadeMedida),
  stock_physical:num(record(p.estoque).saldoVirtualTotal||record(p.estoque).saldoFisicoTotal),
  status:text(p.situacao)==="I"?"inativo":"ativo",
  format:text(p.formato),
  // Unidade de venda do Bling (UN, CX, KG, L, M...) — capturada só pra EXIBIÇÃO/transparência
  // (ajuste da revisão de pré-implantação Sprint 02, item 3: "considerar unidades de medida" na
  // conciliação do capital imobilizado). Não afeta nenhum cálculo: custo e estoque já vêm do
  // Bling na MESMA unidade um do outro sempre (precoCusto é sempre "custo por 1 unidade de
  // venda", qualquer que seja essa unidade) — então estoque×custo já é monetariamente correto
  // independente do rótulo. O rótulo só evita que alguém estranhe uma quantidade pequena/grande
  // de um produto vendido em CX/KG/L achando que é um erro de sincronização.
  unit:text(p.unidade)||"UN",
 };
};
