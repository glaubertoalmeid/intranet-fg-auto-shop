import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {blingFetch} from "../../../../lib/bling";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>String(v??"").trim();
const label=(v:unknown):string=>typeof v==="string"?v.trim():text((v as AnyRecord)?.descricao);
const number=(v:unknown)=>{const n=Number(v);return Number.isFinite(n)?n:0};

/** Varre todo o catálogo do Bling (fonte de verdade — pode ter produtos que nunca foram
 *  publicados na NuvemShop) e filtra pelo campo marca contendo o texto buscado. Só leitura. */
export async function GET(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const url=new URL(request.url);
  const brandQuery=(url.searchParams.get("brand")||"").trim().toLowerCase();
  if(!brandQuery)return NextResponse.json({error:"Informe a marca em ?brand="},{status:400});

  if(url.searchParams.get("probe")==="1"){
   const probes=["marca","idMarca","nomeMarca"];
   const results:Record<string,unknown>={};
   for(const key of probes){
    try{
     const params=new URLSearchParams({pagina:"1",limite:"5",[key]:url.searchParams.get("brand")||""});
     const response=await blingFetch(`/produtos?${params}`);
     const payload=await response.json().catch(()=>({})) as AnyRecord;
     results[key]={status:response.status,count:Array.isArray(payload.data)?payload.data.length:0,sample:(Array.isArray(payload.data)?payload.data as AnyRecord[]:[]).slice(0,2).map(p=>({nome:p.nome,marca:p.marca}))};
    }catch(e){results[key]={error:e instanceof Error?e.message:"erro"}}
   }
   return NextResponse.json({probe:results});
  }

  const matches:{id:string;sku:string;name:string;brand:string;rawMarca:string;price:number;status:string}[]=[];
  let total=0;
  for(let page=1;page<=40;page++){
   const params=new URLSearchParams({pagina:String(page),limite:"100"});
   const response=await blingFetch(`/produtos?${params}`);
   const payload=await response.json().catch(()=>({})) as AnyRecord;
   if(!response.ok)throw new Error(text((payload as AnyRecord).error)||`Bling recusou a página ${page} (status ${response.status})`);
   const rows=Array.isArray(payload.data)?payload.data as AnyRecord[]:[];
   if(!rows.length)break;
   total+=rows.length;
   for(const row of rows){
    const brand=label(row.marca);
    const name=text(row.nome);
    if(brand.toLowerCase().includes(brandQuery)||name.toLowerCase().includes(brandQuery)){
     matches.push({id:text(row.id),sku:text(row.codigo),name,brand,rawMarca:JSON.stringify(row.marca),price:number(row.preco),status:text(row.situacao)});
    }
   }
   if(rows.length<100)break;
  }

  return NextResponse.json({brandQuery,scanned:total,count:matches.length,matches});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível varrer o catálogo do Bling."},{status:500})}
}
