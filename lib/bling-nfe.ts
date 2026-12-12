import {blingApi} from "./bling";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const num=(v:unknown)=>Number(v)||0;
const text=(v:unknown)=>String(v??"").trim();

export type NfeItem={codigo:string;descricao:string;quantidade:number;valor:number};
export type NfeNote={id:string;numero:string;data:string;valor:number;itens:NfeItem[]};

/** Busca read-only de NF-es de ENTRADA (compra, tipo=0) por trecho do nome do fornecedor —
 *  nunca escreve nada no Bling. Mesma lógica (e mesmo orçamento de sub-requisições: até 5
 *  páginas de listagem + até 6 detalhes = no máximo 11 chamadas, bem abaixo do teto de 50 por
 *  invocação do Worker) já usada e validada em produção por
 *  app/api/admin/price-from-nfe/route.ts (ação "supplier-notes", master-only) — extraída aqui
 *  pra reuso sem alterar aquele endpoint. Buscar por SKU direto não é viável dentro do
 *  orçamento: a listagem do Bling não traz os itens da nota, só o detalhe por NF-e, e varrer
 *  o histórico inteiro pra achar um SKU estouraria o teto de sub-requisições. */
export async function findSupplierPurchaseNfes(supplierNameFragment:string,desde?:string):Promise<{notes:NfeNote[];errors:string[]}>{
 const nome=text(supplierNameFragment).toLowerCase();
 if(nome.length<3)return {notes:[],errors:["Informe ao menos 3 letras do nome do fornecedor."]};
 const since=desde&&/^\d{4}-\d{2}-\d{2}$/.test(desde)?desde:"2025-01-01";
 const hoje=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Fortaleza"}).format(new Date());
 const errors:string[]=[];
 const matched:AnyRecord[]=[];
 for(let pagina=1;pagina<=5;pagina++){
  let rows:AnyRecord[]=[];
  try{rows=list((await blingApi(`/nfe?tipo=0&dataEmissaoInicial=${since}%2000:00:00&dataEmissaoFinal=${hoje}%2023:59:59&limite=100&pagina=${pagina}`)).data).map(record)}
  catch(error){errors.push(`busca de NF-es: ${error instanceof Error?error.message:"erro"}`);break}
  matched.push(...rows.filter(n=>text(record(n.contato).nome).toLowerCase().includes(nome)));
  if(rows.length<100)break;
 }
 const notes:NfeNote[]=[];
 for(const n of matched.slice(0,6)){
  try{
   const d=record((await blingApi(`/nfe/${text(n.id)}`)).data);
   notes.push({id:text(n.id),numero:text(n.numero),data:text(n.dataEmissao),valor:num(n.valorNota),itens:list(d.itens).map(record).map(i=>({codigo:text(i.codigo),descricao:text(i.descricao),quantidade:num(i.quantidade),valor:num(i.valor)}))});
  }catch(error){errors.push(`NF ${text(n.numero)}: ${error instanceof Error?error.message:"erro"}`)}
 }
 return {notes,errors};
}
