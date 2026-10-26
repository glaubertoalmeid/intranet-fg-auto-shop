import {NextResponse} from 'next/server';
import {getRuntimeBucket} from '../../../db/runtime';
import {requirePermission} from '../../../lib/auth';
import {validateListingImage,MAX_IMAGE_BYTES} from '../../../lib/listing-image-validation';

export async function POST(req:Request){
 await requirePermission('anuncios');
 // Bound multipart buffering as well as the file itself (includes form overhead).
 const maxRequest=MAX_IMAGE_BYTES+1024*1024;
 if(Number(req.headers.get('content-length'))>maxRequest)return NextResponse.json({error:'Envio acima do limite permitido.'},{status:413});
 const reader=req.body?.getReader();if(!reader)return NextResponse.json({error:'Envie uma imagem.'},{status:400});
 const chunks:Uint8Array[]=[];let size=0;
 try{
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxRequest){await reader.cancel();return NextResponse.json({error:'Envio acima do limite permitido.'},{status:413})}chunks.push(value)}
 }finally{reader.releaseLock()}
 const body=new Uint8Array(size);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.length}
 let file:FormDataEntryValue|null;
 try{file=(await new Response(body,{headers:{'content-type':req.headers.get('content-type')||''}}).formData()).get('file')}
 catch{return NextResponse.json({error:'Formulário de imagem inválido.'},{status:400})}
 if(!(file instanceof File))return NextResponse.json({error:'Envie uma imagem JPG, PNG ou WebP.'},{status:400});
 if(file.size>MAX_IMAGE_BYTES)return NextResponse.json({error:'A imagem deve ter no máximo 8 MB.'},{status:413});
 const bytes=new Uint8Array(await file.arrayBuffer());let image;
 try{image=validateListingImage(bytes,file.type)}catch(error){return NextResponse.json({error:error instanceof Error?error.message:'Imagem inválida.'},{status:400})}
 const key=`anuncio-${crypto.randomUUID()}.${image.extension}`;
 await getRuntimeBucket().put(key,file.stream(),{httpMetadata:{contentType:image.type},customMetadata:{originalName:file.name,width:String(image.width),height:String(image.height)}});
 return NextResponse.json({key,width:image.width,height:image.height},{status:201});
}
