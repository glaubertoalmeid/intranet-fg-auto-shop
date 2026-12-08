import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {blingApi} from "../../../../../lib/bling";
import {logAudit} from "../../../../../lib/audit";
import {getSupabase} from "../../../../../lib/supabase";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const text=(v:unknown)=>String(v??"").trim();
const num=(v:unknown)=>Number(v)||0;
const isDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v);

class Budget{spent=0;constructor(private cap:number){}get ok(){return this.spent<this.cap}use(){this.spent++}}

/** Pra achar nome/grupo DRE de uma categoria, a API só devolve {id} no lançamento —
 *  busca a lista de categorias financeiras (nativa do Bling, já com idGrupoDre mapeado)
 *  uma vez por execução e casa pelo id. */
async function categoriaMap(){
 const cats=list((await blingApi("/categorias/receitas-despesas?pagina=1&limite=100")).data).map(record);
 const map=new Map<string,{nome:string;grupoDre:number}>();
 for(const c of cats)map.set(text(c.id),{nome:text(c.descricao),grupoDre:num(c.idGrupoDre)});
 return map;
}

/** Sincroniza "contas a pagar" (despesas) do Bling pra Supabase, com categoria/grupoDre já
 *  resolvidos — a listagem do Bling não traz esses campos (só o detalhe por id traz), então
 *  isso evita ter que buscar o detalhe de cada lançamento toda vez que a tela de DRE abre.
 *  Pula quem já está sincronizado (mesmo padrão dos outros syncs), processando só os novos
 *  a cada clique até esgotar o orçamento de sub-requisições desta execução. */
export async function POST(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as {from?:string;to?:string};
  const now=new Date().toISOString().slice(0,10);
  const to=isDate(body.to||"")?body.to!:now,from=isDate(body.from||"")?body.from!:"2026-01-01";

  const budget=new Budget(40);
  const supabase=getSupabase();
  const cats=await categoriaMap();budget.use();

  const {data:existingRows}=await supabase.from("bling_expenses").select("bling_id");
  const existing=new Set((existingRows||[]).map(r=>r.bling_id as string));

  const idsAll:string[]=[];
  let page=1,maxPage=1;
  while(page<=maxPage&&budget.ok){
   budget.use();
   const response=await blingApi(`/contas/pagar?dataInicial=${from}&dataFinal=${to}&pagina=${page}&limite=100`);
   const batch=list(response.data).map(record);
   for(const row of batch)idsAll.push(text(row.id));
   if(batch.length<100)break;
   page++;maxPage=page; // segue enquanto a página vier cheia — não há total count exposto aqui
  }
  const pendingIds=idsAll.filter(id=>!existing.has(id));

  let updated=0;const failed:{id:string;error:string}[]=[];
  for(const id of pendingIds){
   if(!budget.ok)break;
   budget.use();
   try{
    const detail=record((await blingApi(`/contas/pagar/${id}`)).data);
    const categoriaId=text(record(detail.categoria).id);
    const cat=cats.get(categoriaId);
    const {error}=await supabase.from("bling_expenses").upsert({
     bling_id:id,historico:text(detail.historico),categoria_id:categoriaId,
     categoria_nome:cat?.nome||"",grupo_dre:cat?.grupoDre||0,valor:num(detail.valor),
     vencimento:text(detail.vencimento)||null,competencia:text(detail.competencia)||null,
     situacao:num(detail.situacao),synced_at:new Date().toISOString(),
    },{onConflict:"bling_id"});
    if(error)throw new Error(error.message);
    updated++;
   }catch(error){failed.push({id,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  const remaining=pendingIds.length-updated-failed.length;
  await logAudit({user:user.name,action:"dre.expenses_sync",target:`${from}..${to}`,detail:`${updated} atualizados${remaining>0?` · ${remaining} restando`:""}${failed.length?` · falhou: ${failed.length}`:""}`});
  return NextResponse.json({ok:true,totalLancamentos:idsAll.length,pending:pendingIds.length,updated,truncated:remaining>0,remaining,failed});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível sincronizar as despesas."},{status:500})}
}
