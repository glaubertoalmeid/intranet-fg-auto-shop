import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopFetch} from "../../../../lib/nuvemshop";

const paths=[
 "/products",
 "/products?page=1",
 "/products?per_page=50",
 "/products?page=1&per_page=50",
 "/products?page=1&per_page=200",
 "/products/279136904",
];

/** Diagnóstico temporário: testa várias variações de chamada contra a API da NuvemShop e
 *  devolve status HTTP + corpo bruto de cada uma, pra descobrir exatamente qual parâmetro
 *  está sendo recusado (o cliente padrão nuvemshopApi() engole isso em uma mensagem genérica). */
export async function GET(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const results=[];
  for(const path of paths){
   try{
    const response=await nuvemshopFetch(path);
    const bodyText=await response.text();
    results.push({
     path,
     status:response.status,
     totalCount:response.headers.get("x-total-count"),
     link:response.headers.get("link"),
     bodySnippet:bodyText.slice(0,300),
    });
   }catch(error){results.push({path,error:error instanceof Error?error.message:"erro desconhecido"})}
  }
  return NextResponse.json({results});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
