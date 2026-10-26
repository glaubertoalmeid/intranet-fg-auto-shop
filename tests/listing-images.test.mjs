import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {validateListingImage,MAX_IMAGE_BYTES} from '../lib/listing-image-validation.ts';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7V8AAAAASUVORK5CYII=','base64');
// Structural header fixtures; these tests do not claim full raster decoding.
const jpeg=Uint8Array.from([255,216,255,224,0,2,255,192,0,17,8,0,24,0,32,3,1,17,0,2,17,0,3,17,0,255,217]);
const webp=Buffer.alloc(30);webp.write('RIFF');webp.writeUInt32LE(22,4);webp.write('WEBPVP8X',8);webp.writeUInt32LE(10,16);webp[24]=31;webp[27]=23;
test('detects PNG JPEG WebP headers and dimensions',()=>{for(const [bytes,mime,w,h] of [[png,'image/png',1,1],[jpeg,'image/jpeg',32,24],[webp,'image/webp',32,24]]){const r=validateListingImage(bytes,mime);assert.equal(r.width,w);assert.equal(r.height,h)}});
test('rejects spoofed MIME, empty, truncated and oversized files',()=>{for(const [bytes,mime] of [[png,'image/jpeg'],[new Uint8Array(),'image/png'],[png.subarray(0,10),'image/png'],[Buffer.from('<svg/>'),'image/png'],[new Uint8Array(MAX_IMAGE_BYTES+1),'image/png']])assert.throws(()=>validateListingImage(bytes,mime))});
test('bounds decoded dimensions before storing',()=>{const huge=Buffer.from(png);huge.writeUInt32BE(100000,16);huge.writeUInt32BE(100000,20);assert.throws(()=>validateListingImage(huge,'image/png'))});
const source=readFileSync(new URL('../app/api/listing-images/route.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/^import .*;\s*$/gm,'').replace(/export /g,'');
function handler(allowed=true){let writes=[];const ctx={Request,Response,File,crypto,Uint8Array,MAX_IMAGE_BYTES,validateListingImage,NextResponse:{json:(v,o)=>Response.json(v,o)},requirePermission:async()=>{if(!allowed)throw new Response('Forbidden',{status:403})},getRuntimeBucket:()=>({put:async(...args)=>writes.push(args)})};vm.createContext(ctx);vm.runInContext(js,ctx);return {send:ctx.POST,writes}}
function request(bytes=png,type='image/png'){const form=new FormData();form.set('file',new File([bytes],'foto.png',{type}));return new Request('https://test',{method:'POST',body:form})}
test('actual upload saves verified MIME and dimensions once',async()=>{const h=handler();const r=await h.send(request());assert.equal(r.status,201);assert.equal(h.writes.length,1);assert.equal(h.writes[0][2].customMetadata.width,'1');assert.equal(h.writes[0][2].httpMetadata.contentType,'image/png')});
test('actual upload rejects spoof and oversized body before storage',async()=>{const h=handler();assert.equal((await h.send(request(png,'image/jpeg'))).status,400);assert.equal((await h.send(new Request('https://test',{method:'POST',headers:{'content-length':'99999999'},body:'x'}))).status,413);assert.equal(h.writes.length,0)});
test('unauthorized caller cannot store a photo',async()=>{const h=handler(false);await assert.rejects(h.send(request()),e=>e.status===403);assert.equal(h.writes.length,0)});
test('streaming body without content-length is stopped at the limit',async()=>{const h=handler();let cancelled=false;const body=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(1024*1024))},cancel(){cancelled=true}});const r=await h.send(new Request('https://test',{method:'POST',body,duplex:'half'}));assert.equal(r.status,413);assert.equal(cancelled,true);assert.equal(h.writes.length,0)});
