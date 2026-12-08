import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {blingApi} from "../../../../lib/bling";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const text=(v:unknown)=>String(v??"").trim();
const num=(v:unknown)=>Number(v)||0;

/** Auditoria só-leitura: pega as contas a pagar (despesas) lançadas no Bling num período e
 *  mede quantas têm centro de custo e categoria preenchidos — pra avaliar se dá pra montar
 *  um DRE confiável a partir daí, antes de construir qualquer tela em cima disso. */
export async function GET(request:Request){
 try{
  await requirePermission("relatorios_cmv");
  const url=new URL(request.url);
  const from=url.searchParams.get("from")||"2026-01-01";
  const to=url.searchParams.get("to")||new Date().toISOString().slice(0,10);
  const sampleId=url.searchParams.get("sampleId");
  if(sampleId){
   const detail=record((await blingApi(`/contas/pagar/${sampleId}`)).data);
   return NextResponse.json({ok:true,detail});
  }
  if(url.searchParams.get("mode")==="categorias"){
   const cats=list((await blingApi("/categorias/receitas-despesas?pagina=1&limite=100")).data).map(record);
   return NextResponse.json({ok:true,cats});
  }
  if(url.searchParams.get("mode")==="detailed"){
   const offset=Number(url.searchParams.get("offset"))||0;
   const limit=Math.min(35,Number(url.searchParams.get("limit"))||35);
   const listResponse=await blingApi(`/contas/pagar?dataInicial=${from}&dataFinal=${to}&pagina=1&limite=100`);
   const idsAll=list(listResponse.data).map(record).map(r=>text(r.id));
   const ids=idsAll.slice(offset,offset+limit);
   const details:AnyRecord[]=[];
   for(const id of ids){
    try{details.push(record((await blingApi(`/contas/pagar/${id}`)).data))}
    catch(error){details.push({id,error:error instanceof Error?error.message:"erro"})}
   }
   return NextResponse.json({ok:true,totalIds:idsAll.length,offset,processed:details.length,details});
  }

  const rows:AnyRecord[]=[];
  let page=1;
  while(page<=40){
   const response=await blingApi(`/contas/pagar?dataInicial=${from}&dataFinal=${to}&pagina=${page}&limite=100`);
   const batch=list(response.data).map(record);
   rows.push(...batch);
   if(batch.length<100)break;
   page++;
  }

  const semCentroCusto:AnyRecord[]=[],semCategoria:AnyRecord[]=[];
  const porCategoria=new Map<string,{count:number;total:number}>();
  const porCentroCusto=new Map<string,{count:number;total:number}>();
  let totalGeral=0;

  for(const row of rows){
   const valor=num(row.valor);
   totalGeral+=valor;
   const categoria=text(record(row.categoria).descricao)||"(sem categoria)";
   const centroCusto=text(record(row.centroCusto).descricao)||text(record(row.centroCusto).nome)||"(sem centro de custo)";

   if(centroCusto==="(sem centro de custo)")semCentroCusto.push({id:row.id,descricao:row.historico||row.competencia,valor,vencimento:row.vencimento,categoria});
   if(categoria==="(sem categoria)")semCategoria.push({id:row.id,descricao:row.historico||row.competencia,valor,vencimento:row.vencimento});

   const cat=porCategoria.get(categoria)||{count:0,total:0};cat.count++;cat.total+=valor;porCategoria.set(categoria,cat);
   const cc=porCentroCusto.get(centroCusto)||{count:0,total:0};cc.count++;cc.total+=valor;porCentroCusto.set(centroCusto,cc);
  }

  return NextResponse.json({
   ok:true,from,to,
   totalLancamentos:rows.length,totalGeral,
   semCentroCusto:{count:semCentroCusto.length,totalValor:semCentroCusto.reduce((s,r)=>s+num(r.valor),0),amostra:semCentroCusto.slice(0,20)},
   semCategoria:{count:semCategoria.length,totalValor:semCategoria.reduce((s,r)=>s+num(r.valor),0),amostra:semCategoria.slice(0,20)},
   porCategoria:[...porCategoria.entries()].map(([k,v])=>({categoria:k,...v})).sort((a,b)=>b.total-a.total),
   porCentroCusto:[...porCentroCusto.entries()].map(([k,v])=>({centroCusto:k,...v})).sort((a,b)=>b.total-a.total),
   amostraCampos:rows[0]?Object.keys(rows[0]):[],
  });
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível auditar as despesas."},{status:500})}
}
