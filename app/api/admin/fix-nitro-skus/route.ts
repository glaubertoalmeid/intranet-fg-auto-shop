import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopApi} from "../../../../lib/nuvemshop";
import {logAudit} from "../../../../lib/audit";

type Item={productId:number;variantId:number;oldSku:string;newSku:string};

/** Remove o zero à esquerda do SKU na NuvemShop para os itens da marca Nitro, em
 *  conjunto com a correção manual do mesmo código no Bling — feito nos dois lados
 *  ao mesmo tempo porque o motor de sincronização do Bling estava revertendo a
 *  edição isolada feita só lá (reconciliando de volta com o valor antigo da
 *  NuvemShop sempre que os dois lados ficavam diferentes). */
export async function POST(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  const body=await request.json().catch(()=>({})) as {items?:Item[]};
  const items=Array.isArray(body.items)?body.items:[];
  if(!items.length)return NextResponse.json({error:"Nenhum item informado."},{status:400});

  const updated:string[]=[],failed:{sku:string;error:string}[]=[];
  for(const item of items){
   try{
    const response=await nuvemshopApi(`/products/${item.productId}/variants/${item.variantId}`,{method:"PUT",body:JSON.stringify({sku:item.newSku})});
    const body=await response.json().catch(()=>({})) as {sku?:string};
    if(body.sku!==item.newSku)throw new Error(`API retornou sku="${body.sku}" em vez de "${item.newSku}"`);
    updated.push(item.newSku);
   }catch(error){failed.push({sku:item.oldSku,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  await logAudit({user:user.name,action:"nuvemshop.fix_nitro_skus",detail:`${updated.length} atualizado(s): ${updated.join(", ")}${failed.length?` · falhou: ${failed.map(f=>`${f.sku} (${f.error})`).join(", ")}`:""}`});
  return NextResponse.json({ok:true,updated,failed});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
