/* FG Busca Inteligente — MIT */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.FGSearch=factory();})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const normalize=s=>String(s??'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
const compact=s=>normalize(s).replace(/ /g,'');
const aliases={'tokfinal':'tok final','vfloc':'v floc','sint ra':'sintra'};
function distance(a,b){let prev=Array.from({length:b.length+1},(_,i)=>i),before;for(let i=1;i<=a.length;i++){const row=[i];for(let j=1;j<=b.length;j++){row[j]=Math.min(row[j-1]+1,prev[j]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));if(before&&i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])row[j]=Math.min(row[j],before[j-2]+1);}before=prev;prev=row;}return prev[b.length];}
function create(products){const rows=products.map(p=>{const name=normalize(p.name),sku=normalize(p.sku),meta=normalize([p.brand,p.tags].flat().filter(Boolean).join(' '));const words=(name+' '+meta+' '+sku).split(' ').filter(Boolean);const grams=new Set(words);for(let i=0;i<words.length;i++)for(let n=2;n<=3&&i+n<=words.length;n++)grams.add(words.slice(i,i+n).join(''));return {p,name,sku,meta,words,grams:[...grams]};});
return function search(raw,limit=8){let q=normalize(raw).slice(0,100);if(q.length<2)return [];q=aliases[q]||q;let tokens=q.split(' '),cq=compact(q);return rows.map(r=>{let score=0;if(r.sku&&compact(r.sku)===cq)score=1000;else {for(const t of tokens){let best=0;for(const w of r.grams){if(w===t)best=Math.max(best,100);else if(w.startsWith(t))best=Math.max(best,70);else if(t.length>=4&&Math.abs(w.length-t.length)<=2){let d=distance(t,w),allowed=t.length>=8?2:1;if(d<=allowed)best=Math.max(best,45-d*10);}}if(!best)return null;score+=best;}if(compact(r.name).includes(cq))score+=140;if(r.name===q)score+=200;if(r.name.startsWith(q))score+=40;if(/\bkit\b/.test(r.name)&&!tokens.includes('kit'))score-=12;}return {product:r.p,score};}).filter(Boolean).sort((a,b)=>b.score-a.score||a.product.name.localeCompare(b.product.name,'pt-BR')).slice(0,limit);};}
return {normalize,compact,distance,create};
});
