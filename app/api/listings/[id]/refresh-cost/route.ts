import {NextResponse} from 'next/server';
import {requirePermission} from '../../../../../lib/auth';
import {getRuntimeDb} from '../../../../../db/runtime';
import {blingFetch} from '../../../../../lib/bling';
import {extractBlingCost} from '../../../../../lib/bling-cost';
import {initListings} from '../../route';
export async function POST(_:Request,{params}:{params:Promise<{id:string}>}){
 const user=await requirePermission('anuncios');await initListings();
 const {id}=await params,db=getRuntimeDb();
 const row=await db.prepare('SELECT sku,bling_product_id,cost FROM listings WHERE id=?').bind(Number(id)).first<{sku:string;bling_product_id:string;cost:number}>();
 if(!row)return NextResponse.json({error:'Produto não encontrado.'},{status:404});
 if(!/^\d+$/.test(row.bling_product_id))return NextResponse.json({error:'Vincule o produto pelo importador do Bling antes de atualizar o custo.'},{status:400});
 try{
  const response=await blingFetch(`/produtos/${row.bling_product_id}`);
  if(!response.ok)return NextResponse.json({error:'Bling indisponível. Custo anterior preservado.'},{status:502});
  const payload=await response.json() as {data:Record<string,unknown>};
  const cost=extractBlingCost(payload.data??{},row.bling_product_id,row.sku),at=new Date().toISOString();
  const updated=await db.prepare("UPDATE listings SET cost=?,cost_source='bling',cost_synced_at=?,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND cost=? AND bling_product_id=? AND sku=? RETURNING id")
   .bind(cost,at,user.name,Number(id),row.cost,row.bling_product_id,row.sku).first();
  if(!updated)return NextResponse.json({error:'Cadastro alterado durante a consulta. Atualize a tela antes de tentar novamente.'},{status:409});
  return NextResponse.json({cost,source:'bling',syncedAt:at});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Falha ao consultar custo. Valor anterior preservado.'},{status:502})}
}
