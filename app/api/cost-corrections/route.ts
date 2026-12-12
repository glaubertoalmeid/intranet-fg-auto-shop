import {NextResponse} from "next/server";
import {requirePermission} from "../../../lib/auth";
import {logAudit} from "../../../lib/audit";
import {getSupabase} from "../../../lib/supabase";
import {overlaps,currentCorrectionFor,type CostCorrection,type CorrectionClassification} from "../../../lib/cost-corrections";

const text=(v:unknown)=>String(v??"").trim();
const num=(v:unknown)=>Number.isFinite(Number(v))?Number(v):0;
const CLASSIFICATIONS:CorrectionClassification[]=["ausente","estimado","inconsistente","aumento_custo","divergencia_kit"];
const isoDate=/^\d{4}-\d{2}-\d{2}$/;
const today=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/Fortaleza"}).format(new Date());

type Row={id:number;bling_product_id:string;sku:string;product_name:string;classification:string;previous_cost:number|null;corrected_cost:number;evidence:string;valid_from:string;valid_to:string|null;source_occurrence_dedup_key:string|null;superseded:boolean;created_by:string;created_at:string};
const toCorrection=(r:Row):CostCorrection=>({id:r.id,blingProductId:r.bling_product_id,sku:r.sku,productName:r.product_name,classification:r.classification as CorrectionClassification,previousCost:r.previous_cost,correctedCost:r.corrected_cost,evidence:r.evidence,validFrom:r.valid_from,validTo:r.valid_to,sourceOccurrenceDedupKey:r.source_occurrence_dedup_key,superseded:r.superseded,createdBy:r.created_by,createdAt:r.created_at});

/** Busca produto(s) por SKU/código Bling/nome e devolve, pra cada um: referência do Bling
 *  (custo, composição de kit — já sincronizados em `products`) + histórico completo de
 *  correções internas (cost_corrections) + a correção vigente hoje (nunca aplica fora da
 *  janela de validade). Nunca lê nem grava nada fora dessas duas tabelas internas. */
export async function GET(request:Request){
 try{
  await requirePermission("produtos");
  const q=text(new URL(request.url).searchParams.get("q"));
  if(q.length<2)return NextResponse.json({products:[]});
  const supabase=getSupabase();
  const {data:products,error:productsError}=await supabase.from("products")
   .select("id,bling_product_id,sku,name,brand,supplier,cost,format,kit_components")
   .or(`sku.ilike.%${q}%,name.ilike.%${q}%,bling_product_id.ilike.%${q}%`)
   .limit(20);
  if(productsError)throw new Error(productsError.message);
  const blingIds=(products||[]).map(p=>p.bling_product_id);
  const {data:corrections,error:correctionsError}=blingIds.length?await supabase.from("cost_corrections").select("*").in("bling_product_id",blingIds).order("created_at",{ascending:false}):{data:[] as Row[],error:null};
  if(correctionsError)throw new Error(correctionsError.message);

  // Resolve nome/SKU dos componentes de kit (kit_components guarda só {productId,quantity},
  // productId = bling_product_id do componente — igual ao resto do schema, nunca products.id).
  const componentIds=[...new Set((products||[]).flatMap(p=>Array.isArray(p.kit_components)?(p.kit_components as {productId?:string}[]).map(c=>text(c.productId)):[]).filter(Boolean))];
  const {data:componentProducts}=componentIds.length?await supabase.from("products").select("bling_product_id,sku,name").in("bling_product_id",componentIds):{data:[]};
  const componentById=new Map((componentProducts||[]).map(p=>[p.bling_product_id,{sku:p.sku,name:p.name}]));

  const byProduct=new Map<string,CostCorrection[]>();
  for(const row of (corrections||[]) as Row[]){
   const c=toCorrection(row);
   const list=byProduct.get(c.blingProductId)||[];
   list.push(c);
   byProduct.set(c.blingProductId,list);
  }
  const todayIso=today();
  const result=(products||[]).map(p=>{
   const history=byProduct.get(p.bling_product_id)||[];
   const current=currentCorrectionFor(history,p.bling_product_id,todayIso);
   const kitComponents=(Array.isArray(p.kit_components)?p.kit_components as {productId?:string;quantity?:number}[]:[]).map(c=>({
    blingProductId:text(c.productId),quantity:Number(c.quantity)||0,
    sku:componentById.get(text(c.productId))?.sku||"",name:componentById.get(text(c.productId))?.name||"(componente não encontrado em products)",
   }));
   return {
    id:p.id,blingProductId:p.bling_product_id,sku:p.sku,name:p.name,brand:p.brand,supplier:p.supplier,
    blingCost:Number(p.cost)||0,isKit:p.format==="E",kitComponents,
    history,current,
   };
  });
  return NextResponse.json({products:result});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível buscar os produtos."},{status:500})}
}

/** Registra uma correção manual de custo. Nunca altera products.cost, preço de venda,
 *  estoque, marketplace, Nuvemshop ou documento fiscal — só grava nesta tabela interna.
 *  Correções existentes do mesmo produto cuja janela se sobrepõe à nova são marcadas
 *  `superseded` (sinalização de histórico, nunca apagadas/editadas). */
export async function POST(request:Request){
 try{
  const user=await requirePermission("produtos");
  const b=await request.json() as Record<string,unknown>;
  const blingProductId=text(b.blingProductId);
  const classification=text(b.classification) as CorrectionClassification;
  const correctedCost=num(b.correctedCost);
  const validFrom=text(b.validFrom);
  const validTo=text(b.validTo)||null;
  const evidence=text(b.evidence);
  if(!blingProductId)return NextResponse.json({error:"Produto não identificado."},{status:400});
  if(!CLASSIFICATIONS.includes(classification))return NextResponse.json({error:"Classificação inválida."},{status:400});
  if(!(correctedCost>0))return NextResponse.json({error:"Informe o custo corrigido (maior que zero)."},{status:400});
  if(!isoDate.test(validFrom))return NextResponse.json({error:"Informe a data de início de validade."},{status:400});
  if(validTo&&!isoDate.test(validTo))return NextResponse.json({error:"Data de fim de validade inválida."},{status:400});
  if(validTo&&validTo<validFrom)return NextResponse.json({error:"A data final não pode ser antes da data inicial."},{status:400});
  if(!evidence)return NextResponse.json({error:"Informe a evidência da correção (nota fiscal, cálculo ou referência usada)."},{status:400});

  const supabase=getSupabase();
  const {data:existingRows,error:existingError}=await supabase.from("cost_corrections").select("id,valid_from,valid_to").eq("bling_product_id",blingProductId).eq("superseded",false);
  if(existingError)throw new Error(existingError.message);
  const toSupersede=(existingRows||[]).filter(r=>overlaps({validFrom:r.valid_from,validTo:r.valid_to},{validFrom,validTo})).map(r=>r.id);
  if(toSupersede.length){
   const {error}=await supabase.from("cost_corrections").update({superseded:true}).in("id",toSupersede);
   if(error)throw new Error(error.message);
  }

  const {data,error}=await supabase.from("cost_corrections").insert({
   bling_product_id:blingProductId,sku:text(b.sku),product_name:text(b.productName),classification,
   previous_cost:b.previousCost!=null?num(b.previousCost):null,corrected_cost:correctedCost,evidence,
   valid_from:validFrom,valid_to:validTo,source_occurrence_dedup_key:text(b.sourceOccurrenceDedupKey)||null,
   created_by:user.name,
  }).select("id").single();
  if(error)throw new Error(error.message);
  await logAudit({user:user.name,action:"cost_correction.create",target:blingProductId,detail:`${classification} · custo ${correctedCost} · vigência ${validFrom}${validTo?` a ${validTo}`:" (indefinida)"}`});
  return NextResponse.json({ok:true,id:data.id,supersededCount:toSupersede.length},{status:201});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível salvar a correção."},{status:500})}
}
