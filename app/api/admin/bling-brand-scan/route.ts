import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {blingFetch} from "../../../../lib/bling";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>String(v??"").trim();
const label=(v:unknown):string=>typeof v==="string"?v.trim():text((v as AnyRecord)?.descricao);
const number=(v:unknown)=>{const n=Number(v);return Number.isFinite(n)?n:0};

/** A listagem /produtos do Bling não devolve o campo marca preenchido — só a página de
 *  detalhe por id (/produtos/{id}) traz isso (confirmado ao vivo). Por isso o scan de marca
 *  é em duas fases: GET lista todos os ids/sku/nome do catálogo (rápido, cabe num convite);
 *  POST recebe um lote de ids e busca o detalhe de cada um pra checar a marca — processado
 *  em lotes pra não estourar o teto de sub-requisições do Worker. Só leitura. */
export async function GET(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const all:{id:string;sku:string;name:string}[]=[];
  for(let page=1;page<=40;page++){
   const params=new URLSearchParams({pagina:String(page),limite:"100"});
   const response=await blingFetch(`/produtos?${params}`);
   const payload=await response.json().catch(()=>({})) as AnyRecord;
   if(!response.ok)throw new Error(`Falha na página ${page} (status ${response.status})`);
   const rows=Array.isArray(payload.data)?payload.data as AnyRecord[]:[];
   if(!rows.length)break;
   for(const row of rows)all.push({id:text(row.id),sku:text(row.codigo),name:text(row.nome)});
   if(rows.length<100)break;
  }

  return NextResponse.json({total:all.length,items:all});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível listar o catálogo do Bling."},{status:500})}
}

export async function POST(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const body=await request.json().catch(()=>({})) as {ids?:string[];brand?:string};
  const brandQuery=(body.brand||"").trim().toLowerCase();
  const ids=(Array.isArray(body.ids)?body.ids:[]).map(text).filter(id=>/^\d+$/.test(id)).slice(0,40);
  if(!brandQuery)return NextResponse.json({error:"Informe a marca."},{status:400});
  if(!ids.length)return NextResponse.json({error:"Informe ao menos um id."},{status:400});

  const matches:{id:string;sku:string;name:string;brand:string;price:number}[]=[];
  const failed:{id:string;error:string}[]=[];
  for(const id of ids){
   try{
    const response=await blingFetch(`/produtos/${id}`);
    const payload=await response.json().catch(()=>({})) as AnyRecord;
    if(!response.ok)throw new Error(`status ${response.status}`);
    const detail=(payload.data||{}) as AnyRecord;
    const brand=label(detail.marca);
    if(brand.toLowerCase().includes(brandQuery)){
     matches.push({id,sku:text(detail.codigo),name:text(detail.nome),brand,price:number(detail.preco)});
    }
   }catch(error){failed.push({id,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  return NextResponse.json({processed:ids.length,matches,failed});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível checar os detalhes."},{status:500})}
}
