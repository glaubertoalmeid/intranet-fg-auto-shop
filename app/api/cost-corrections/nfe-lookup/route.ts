import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {findSupplierPurchaseNfes} from "../../../../lib/bling-nfe";

/** Consulta read-only de NF-es de compra (entrada) por nome do fornecedor — evidência pra
 *  Gestão de Custos. Nunca grava nada no Bling. Ver lib/bling-nfe.ts sobre por que a busca é
 *  por fornecedor, não por SKU direto (orçamento de sub-requisições do Worker). */
export async function GET(request:Request){
 try{
  await requirePermission("produtos");
  const url=new URL(request.url);
  const supplier=url.searchParams.get("supplier")||"";
  const desde=url.searchParams.get("desde")||undefined;
  const {notes,errors}=await findSupplierPurchaseNfes(supplier,desde);
  return NextResponse.json({notes,errors});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível consultar as notas fiscais."},{status:500})}
}
