import {NextResponse} from 'next/server';
import {requirePermission} from '../../../../lib/auth';
import {initPricing} from '../route';
import {serverPrice} from '../../../../lib/pricing-server';
export async function POST(req:Request){
 await requirePermission('preco_ecommerce');await initPricing();
 try{return NextResponse.json(await serverPrice(await req.json()))}
 catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Cálculo inválido.'},{status:400})}
}
