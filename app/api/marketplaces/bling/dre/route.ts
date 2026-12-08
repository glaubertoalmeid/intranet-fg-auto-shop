import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {fetchAllRows,getSupabase} from "../../../../../lib/supabase";

type AnyRecord=Record<string,unknown>;
const num=(v:unknown)=>Number(v)||0;
const isDate=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v);

// Grupo 1 ("Compras de fornecedores", "Empréstimos e Financiamentos", "Amortização de
// Empréstimos", "Transferências", "Saldo inicial") é movimentação de caixa/balanço, não
// entra no DRE (comprar estoque não é despesa até ser vendido — isso já é o CMV calculado
// à parte; empréstimo/transferência não é resultado). Fica de fora de propósito, mas o
// total aparece à parte pra não sumir silenciosamente.
const GRUPOS:Record<number,{linha:string;sinal:1|-1}>= {
 7:{linha:"despesasOperacionais",sinal:-1},
 8:{linha:"receitasFinanceiras",sinal:1},
 9:{linha:"despesasFinanceiras",sinal:-1},
 10:{linha:"receitasNaoOperacionais",sinal:1},
 11:{linha:"despesasNaoOperacionais",sinal:-1},
 13:{linha:"impostosSobreLucro",sinal:-1},
};

/** Monta o DRE do período juntando dois dados já sincronizados separadamente: a Receita/CMV/
 *  Comissão+Frete por venda (cmv_sales, mesma fonte do relatório de CMV) e as Despesas por
 *  categoria nativa do Bling (bling_expenses, sincronizado em dre-sync). Não busca nada ao
 *  vivo no Bling — por isso os dois botões de sincronizar, cada um na sua tela. */
export async function GET(request:Request){
 try{
  await requirePermission("relatorios_cmv");
  const url=new URL(request.url);
  const to=isDate(url.searchParams.get("to")||"")?url.searchParams.get("to")!:new Date().toISOString().slice(0,10);
  const from=isDate(url.searchParams.get("from")||"")?url.searchParams.get("from")!:"2026-01-01";
  const supabase=getSupabase();

  const marginRows=await fetchAllRows<{channel:string;tax_rate:number}>((f,t)=>supabase.from("cmv_margin_config").select("channel,tax_rate").eq("active",true).range(f,t));
  const taxByChannel=new Map(marginRows.map(m=>[m.channel,num(m.tax_rate)]));
  const taxFor=(ch:string)=>taxByChannel.get(ch)??taxByChannel.get("geral")??0;

  const sales=await fetchAllRows<{revenue:number;cost:number;quantity:number;commission:number;freight_cost:number;channel:string}>((f,t)=>
   supabase.from("cmv_sales").select("revenue,cost,quantity,commission,freight_cost,channel").eq("cancelled",false).gte("sale_date",from).lte("sale_date",to).range(f,t));

  let receitaBruta=0,cmv=0,comissaoFrete=0,impostosVendas=0;
  for(const s of sales){
   const revenue=num(s.revenue);
   receitaBruta+=revenue;
   cmv+=num(s.quantity)*num(s.cost);
   comissaoFrete+=num(s.commission)+num(s.freight_cost);
   impostosVendas+=revenue*(taxFor(s.channel)/100);
  }

  const expenses=await fetchAllRows<AnyRecord>((f,t)=>supabase.from("bling_expenses").select("categoria_nome,grupo_dre,valor,vencimento").gte("vencimento",from).lte("vencimento",to).range(f,t));

  const linhas:Record<string,number>={despesasOperacionais:0,receitasFinanceiras:0,despesasFinanceiras:0,receitasNaoOperacionais:0,despesasNaoOperacionais:0,impostosSobreLucro:0};
  const porCategoria=new Map<string,{grupo:number;total:number;linha:string}>();
  let semCategoriaTotal=0,semCategoriaCount=0,foraDre=0;

  for(const e of expenses){
   const grupo=num(e.grupo_dre),valor=num(e.valor),nome=String(e.categoria_nome||"").trim();
   if(!grupo){ // 0 = sem categoria nenhuma (categoria.id vazio) OU grupo não mapeado
    semCategoriaTotal+=valor;semCategoriaCount++;continue;
   }
   const g=GRUPOS[grupo];
   if(!g){foraDre+=valor;continue} // grupo 1 e outros fora do DRE
   linhas[g.linha]+=valor;
   const key=`${g.linha}::${nome||"(sem nome)"}`;
   const entry=porCategoria.get(key)||{grupo,total:0,linha:g.linha};
   entry.total+=valor;porCategoria.set(key,entry);
  }

  const receitaLiquida=receitaBruta-impostosVendas;
  const lucroBruto=receitaLiquida-cmv;
  const resultadoOperacional=lucroBruto-comissaoFrete-linhas.despesasOperacionais;
  const resultadoFinanceiro=linhas.receitasFinanceiras-linhas.despesasFinanceiras;
  const resultadoAntesNaoOp=resultadoOperacional+resultadoFinanceiro;
  const resultadoNaoOperacional=linhas.receitasNaoOperacionais-linhas.despesasNaoOperacionais;
  const resultadoAntesImpostoLucro=resultadoAntesNaoOp+resultadoNaoOperacional;
  const lucroLiquido=resultadoAntesImpostoLucro-linhas.impostosSobreLucro;

  return NextResponse.json({
   ok:true,from,to,
   receitaBruta,impostosVendas,receitaLiquida,cmv,lucroBruto,
   comissaoFrete,despesasOperacionais:linhas.despesasOperacionais,resultadoOperacional,
   receitasFinanceiras:linhas.receitasFinanceiras,despesasFinanceiras:linhas.despesasFinanceiras,resultadoFinanceiro,resultadoAntesNaoOp,
   receitasNaoOperacionais:linhas.receitasNaoOperacionais,despesasNaoOperacionais:linhas.despesasNaoOperacionais,resultadoNaoOperacional,resultadoAntesImpostoLucro,
   impostosSobreLucro:linhas.impostosSobreLucro,lucroLiquido,
   margemLiquida:receitaBruta?lucroLiquido/receitaBruta*100:0,
   categorias:[...porCategoria.entries()].map(([k,v])=>({linha:v.linha,categoria:k.split("::")[1],total:v.total})).sort((a,b)=>b.total-a.total),
   semCategoria:{count:semCategoriaCount,total:semCategoriaTotal},
   foraDre,
   totalLancamentosDespesas:expenses.length,
  });
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível montar o DRE."},{status:500})}
}
