import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {logAudit} from "../../../../lib/audit";
import {getSupabase} from "../../../../lib/supabase";
import {DEFAULT_STOCK_INTEL_CONFIG,type StockIntelConfig} from "../../../../lib/stock-intelligence";

type ConfigRow={dias_leve:number;dias_moderado:number;dias_severo:number;dias_critico:number;dias_abandono:number;dias_carencia_recem_chegado:number;multiplicador_excesso:number;cobertura_ruptura_dias:number};

const toConfig=(r:ConfigRow):StockIntelConfig=>({
 diasLeve:r.dias_leve,diasModerado:r.dias_moderado,diasSevero:r.dias_severo,diasCritico:r.dias_critico,diasAbandono:r.dias_abandono,
 diasCarenciaRecemChegado:r.dias_carencia_recem_chegado,multiplicadorExcesso:r.multiplicador_excesso,coberturaRupturaDias:r.cobertura_ruptura_dias,
});

/** Limiares configuráveis da régua de estoque (OS Sprint 02, item 4: "os períodos e limites
 *  deverão ser configuráveis"). Linha única em stock_intelligence_config — se a tabela ainda
 *  não existir (migração não aplicada neste ambiente), cai nos valores padrão da OS sem
 *  quebrar a tela. */
export async function GET(){
 try{
  await requirePermission("produtos");
  const {data,error}=await getSupabase().from("stock_intelligence_config").select("*").eq("id",1).maybeSingle();
  if(error)return NextResponse.json({config:DEFAULT_STOCK_INTEL_CONFIG,usingDefaults:true,warning:"Tabela de configuração ainda não existe neste ambiente — usando valores padrão da OS até a migração ser aplicada."});
  return NextResponse.json({config:data?toConfig(data as ConfigRow):DEFAULT_STOCK_INTEL_CONFIG,usingDefaults:!data});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível carregar a configuração."},{status:500})}
}

export async function PATCH(request:Request){
 try{
  const user=await requirePermission("produtos");
  const body=await request.json().catch(()=>({})) as Partial<Record<keyof StockIntelConfig,unknown>>;
  const num=(v:unknown,min:number)=>{const n=Number(v);return Number.isFinite(n)&&n>min?n:null};
  const current=await getSupabase().from("stock_intelligence_config").select("*").eq("id",1).maybeSingle();
  const base=current.data?toConfig(current.data as ConfigRow):DEFAULT_STOCK_INTEL_CONFIG;
  const next:StockIntelConfig={
   diasLeve:num(body.diasLeve,0)??base.diasLeve,
   diasModerado:num(body.diasModerado,0)??base.diasModerado,
   diasSevero:num(body.diasSevero,0)??base.diasSevero,
   diasCritico:num(body.diasCritico,0)??base.diasCritico,
   diasAbandono:num(body.diasAbandono,0)??base.diasAbandono,
   diasCarenciaRecemChegado:num(body.diasCarenciaRecemChegado,-1)??base.diasCarenciaRecemChegado,
   multiplicadorExcesso:num(body.multiplicadorExcesso,1)??base.multiplicadorExcesso,
   coberturaRupturaDias:num(body.coberturaRupturaDias,0)??base.coberturaRupturaDias,
  };
  if(!(next.diasLeve<next.diasModerado&&next.diasModerado<next.diasSevero&&next.diasSevero<next.diasCritico&&next.diasCritico<next.diasAbandono))
   return NextResponse.json({error:"Os limiares precisam estar em ordem crescente (leve < moderado < severo < crítico < abandono)."},{status:400});
  const {error}=await getSupabase().from("stock_intelligence_config").upsert({
   id:1,dias_leve:next.diasLeve,dias_moderado:next.diasModerado,dias_severo:next.diasSevero,dias_critico:next.diasCritico,dias_abandono:next.diasAbandono,
   dias_carencia_recem_chegado:next.diasCarenciaRecemChegado,multiplicador_excesso:next.multiplicadorExcesso,cobertura_ruptura_dias:next.coberturaRupturaDias,
   updated_by:user.name,updated_at:new Date().toISOString(),
  },{onConflict:"id"});
  if(error)throw new Error(error.message);
  await logAudit({user:user.name,action:"stock_intelligence.config_update",detail:JSON.stringify(next)});
  return NextResponse.json({ok:true,config:next});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível salvar a configuração."},{status:500})}
}
