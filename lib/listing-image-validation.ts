import {imageSize} from 'image-size';

export const MAX_IMAGE_BYTES=8*1024*1024;
// Local resource guard, not a marketplace requirement. Review during homologation.
export const MAX_IMAGE_PIXELS=40_000_000;
export function validateListingImage(bytes:Uint8Array,declaredType:string){
 if(!bytes.length||bytes.length>MAX_IMAGE_BYTES)throw new Error('Envie uma imagem não vazia de até 8 MB.');
 const starts=(values:number[])=>values.every((v,i)=>bytes[i]===v);
 const ascii=(a:number,b:number)=>String.fromCharCode(...bytes.slice(a,b));
 const type=starts([0xff,0xd8,0xff])?'image/jpeg':starts([137,80,78,71,13,10,26,10])?'image/png':ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP'?'image/webp':'';
 if(!type||type!==declaredType)throw new Error('O conteúdo do arquivo não corresponde ao formato JPG, PNG ou WebP informado.');
 let dimensions;
 try{dimensions=imageSize(bytes)}catch{throw new Error('Não foi possível ler as dimensões da imagem. Exporte a foto novamente.');}
 const {width,height}=dimensions;
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0||width*height>MAX_IMAGE_PIXELS)throw new Error('Dimensões inválidas ou imagem acima do limite local de 40 megapixels.');
 return {width,height,type,extension:type==='image/jpeg'?'jpg':type==='image/png'?'png':'webp'};
}
