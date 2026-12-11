import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {logAudit} from "../../../../../lib/audit";
import {getSupabase} from "../../../../../lib/supabase";

const num=(v:unknown)=>Number(v)||0;
const text=(v:unknown)=>String(v??"").trim();

/** Parâmetros de margem de contribuição por canal — "imposto" não existe em nenhum campo
 *  do Bling nem das APIs de marketplace (confirmado testando pedidos reais), então é o
 *  usuário quem define a alíquota aqui; o cálculo do item usa esse % sobre o faturamento. */
export async function GET(){
 try{
  await requirePermission("relatorios_cmv");
  const {data,error}=await getSupabase().from("cmv_margin_config").select("*").order("channel");
  if(error)throw new Error(error.message);
  return NextResponse.json({configs:data||[]});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar a configuração."},{status:500})}
}

const VALID_PRICING_METHOD=["contribution_margin","markup_cost"];
/** FIN-01 Gestão de Rentabilidade Rev01 — método de formação de preço por canal (margem
 *  de contribuição vs. markup sobre custo) e markup ideal, sempre em campo separado de
 *  margin_min/margin_ideal (nunca reinterpreta um pelo outro — ver lib/pricing-policy.ts). */
export async function PUT(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const body=await request.json().catch(()=>({})) as {channel?:string;taxRate?:number;marginMin?:number;marginIdeal?:number;pricingMethod?:string;markupIdeal?:number|null;active?:boolean};
  const channel=text(body.channel);
  if(!channel)return NextResponse.json({error:"Informe o canal."},{status:400});
  const pricingMethod=body.pricingMethod?text(body.pricingMethod):"contribution_margin";
  if(!VALID_PRICING_METHOD.includes(pricingMethod))return NextResponse.json({error:"Método de precificação inválido."},{status:400});
  const markupIdeal=body.markupIdeal==null||body.markupIdeal===undefined?null:num(body.markupIdeal);
  if(pricingMethod==="markup_cost"&&(markupIdeal===null||markupIdeal<=0))return NextResponse.json({error:"Informe o markup ideal (%) para o método markup sobre custo."},{status:400});
  const row={channel,tax_rate:num(body.taxRate),margin_min:num(body.marginMin),margin_ideal:num(body.marginIdeal),pricing_method:pricingMethod,markup_ideal:markupIdeal,active:body.active!==false,updated_by:user.name,updated_at:new Date().toISOString()};
  const {error}=await getSupabase().from("cmv_margin_config").upsert(row,{onConflict:"channel"});
  if(error)throw new Error(error.message);
  await logAudit({user:user.name,action:"cmv.margin_config_save",target:channel,detail:`método ${pricingMethod} · imposto ${row.tax_rate}% · mínima ${row.margin_min}% · ideal ${row.margin_ideal}%${markupIdeal!=null?` · markup ideal ${markupIdeal}%`:""}`});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível salvar."},{status:500})}
}

export async function DELETE(request:Request){
 try{
  const user=await requirePermission("relatorios_cmv");
  const channel=text(new URL(request.url).searchParams.get("channel"));
  if(!channel)return NextResponse.json({error:"Informe o canal."},{status:400});
  const {error}=await getSupabase().from("cmv_margin_config").delete().eq("channel",channel);
  if(error)throw new Error(error.message);
  await logAudit({user:user.name,action:"cmv.margin_config_delete",target:channel});
  return NextResponse.json({ok:true});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível remover."},{status:500})}
}
