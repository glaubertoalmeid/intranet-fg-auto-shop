/* FG Busca Inteligente — adaptado para anexar no form.js-search-form real do Ipanema
   (desktop expansível + modal mobile), em vez de criar um campo próprio.
   Requires search-core.js. Nenhuma credencial. O formulário/campo nativos nunca são
   substituídos — só recebem um painel de sugestões anexado como elemento irmão; sem
   JS, com falha de rede ou índice vencido, o formulário original continua funcionando
   exatamente como sempre funcionou, porque nunca foi tocado.
   Listeners são delegados no <form> (não presos num <input> específico): o tema Ipanema
   troca o nó <input> dentro do form ao abrir/fechar a busca (confirmado ao vivo), o que
   órfã qualquer listener preso direto nele. O <form> em si permanece estável.
   Enter sem sugestão ativa deixa o form nativo submeter pro /search/ normalmente — o tema
   tem lá dentro seu próprio tratamento de Enter, por um caminho que preventDefault()
   (keydown ou submit, mesmo em fase de captura com stopImmediatePropagation()) não
   consegue barrar de forma confiável (testado ao vivo, repetidas vezes). Uma tentativa de
   reforçar a página nativa de "não encontramos nada" (rodando o índice ali e injetando
   sugestões) foi revertida: funcionava isolada, mas ao lado do mount() completo (listeners
   reais, não versões simplificadas) parava de funcionar de um jeito que não foi possível
   isolar com confiança — preferível não publicar algo que falha sem explicação conhecida. */
(function(){'use strict';if(window.FGSearchWidgetLoaded)return;window.FGSearchWidgetLoaded=true;
const cfg=window.FG_SEARCH_CONFIG||{};const store=new URL(cfg.storeOrigin||'https://loja.fgauto.com.br');let counter=0;
function safeURL(value,image){try{let u=new URL(value,store);if(u.protocol!=='https:')return null;if(!image&&u.origin!==store.origin)return null;return u.href;}catch{return null;}}
let pending;function load(){if(!pending)pending=fetch(cfg.indexUrl||new URL('catalog.json',document.currentScript?.src||location.href).href,{credentials:'omit',signal:AbortSignal.timeout(6000)}).then(r=>{if(!r.ok)throw Error('index');return r.json();}).then(d=>{if(!Array.isArray(d.products)||!d.products.length)throw Error('schema');if(d.demo&&!cfg.allowDemo)throw Error('demo');const date=Date.parse(d.generatedAt);if(!Number.isFinite(date)||Date.now()-date>(cfg.maxAgeHours||48)*3600000)throw Error('stale');return window.FGSearch.create(d.products.filter(p=>typeof p.name==='string'&&safeURL(p.url,false)));}).catch(e=>{pending=null;throw e;});return pending;}
if(!cfg.indexUrl)cfg.indexUrl=new URL('catalog.json',document.currentScript?.src||location.href).href;

function mount(form){
 if(form.dataset.fgMounted)return;form.dataset.fgMounted='true';
 if(!form.querySelector('input[name="q"], input[type="search"]'))return; // markup do tema mudou; não força nada, fallback nativo intacto
 const id='fg-search-'+(++counter);
 form.classList.add('fg-search-anchor');
 const panel=document.createElement('div');panel.className='fg-search-panel';panel.hidden=true;
 const status=document.createElement('p');status.className='fg-search-status';
 const list=document.createElement('div');list.id=id+'-list';list.setAttribute('role','listbox');list.setAttribute('aria-label','Produtos sugeridos');
 const fallback=document.createElement('a');fallback.className='fg-search-fallback';fallback.textContent='Ver todos os resultados';
 const live=document.createElement('span');live.className='fg-search-live';live.setAttribute('role','status');live.setAttribute('aria-live','polite');
 panel.append(status,list,fallback);form.append(panel,live);
 let active=-1,timer,revision=0,links=[];
 function isSearchInput(el){return !!(el&&el.matches&&el.matches('input[name="q"], input[type="search"]'));}
 function currentInput(){return form.querySelector('input[name="q"], input[type="search"]');}
 function ensureAria(input){
  if(input.dataset.fgAria)return;input.dataset.fgAria='true';
  input.setAttribute('role','combobox');input.setAttribute('aria-autocomplete','list');input.setAttribute('aria-expanded','false');input.setAttribute('aria-controls',id+'-list');input.setAttribute('aria-owns',id+'-list');
 }
 function close(input){clearTimeout(timer);revision++;panel.hidden=true;if(input){input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');}active=-1;}
 function select(input,i){active=i;links.forEach((a,n)=>a.setAttribute('aria-selected',String(n===i)));if(i<0)input.removeAttribute('aria-activedescendant');else{input.setAttribute('aria-activedescendant',links[i].id);links[i].scrollIntoView({block:'nearest'});}}
 function renderList(results){
  list.replaceChildren();links=[];
  status.textContent=results.length?'Sugestões de produtos':'Nenhuma sugestão. Tente a busca original.';
  live.textContent=results.length+' sugestões';
  for(const {product:p} of results){
   const a=document.createElement('a');a.href=safeURL(p.url,false);a.className='fg-search-result';a.id=id+'-option-'+links.length;a.setAttribute('role','option');a.setAttribute('aria-selected','false');a.tabIndex=-1;
   if(p.image){const src=safeURL(p.image,true);if(src){const img=document.createElement('img');img.src=src;img.alt='';img.loading='lazy';img.referrerPolicy='no-referrer';img.onerror=()=>img.remove();a.append(img);}}
   const name=document.createElement('span');name.textContent=p.name;
   const info=document.createElement('small');
   const price=typeof p.price==='number'&&Number.isFinite(p.price)?new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(p.price):'Consulte o preço';
   info.textContent=price+(p.available===false?' · Indisponível':p.available===null?' · Confira disponibilidade':'');
   name.append(info);a.append(name);
   a.addEventListener('mousedown',e=>e.preventDefault());
   list.append(a);links.push(a);
  }
 }
 async function update(input){
  const rev=++revision,q=input.value.trim();
  if(q.length<2){close(input);return;}
  const url=new URL(form.action||'/search/',store);url.searchParams.set(input.name||'q',q);fallback.href=url.href;
  panel.hidden=false;input.setAttribute('aria-expanded','true');list.replaceChildren();links=[];select(input,-1);status.textContent='Buscando produtos…';
  try{
   const search=await load();
   if(rev!==revision||document.activeElement!==input)return;
   renderList(search(q,8));
  }catch{
   if(rev!==revision)return;
   list.replaceChildren();links=[];select(input,-1);
   status.textContent='Sugestões indisponíveis. Use a busca original.';live.textContent=status.textContent;
  }
 }
 form.addEventListener('input',e=>{
  if(!isSearchInput(e.target))return;
  ensureAria(e.target);
  clearTimeout(timer);revision++;select(e.target,-1);
  timer=setTimeout(()=>update(e.target),140);
 });
 form.addEventListener('focusin',e=>{
  if(!isSearchInput(e.target))return;
  ensureAria(e.target);
  if(e.target.value.trim().length>=2)update(e.target);
 });
 form.addEventListener('keydown',e=>{
  if(!isSearchInput(e.target))return;
  const input=e.target;
  if(e.key==='Escape'){close(input);return;}
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   if(panel.hidden||!links.length)return;
   e.preventDefault();
   select(input,active<0?(e.key==='ArrowDown'?0:links.length-1):(active+(e.key==='ArrowDown'?1:-1)+links.length)%links.length);
   return;
  }
  if(e.key==='Enter'&&!panel.hidden&&active>=0){e.preventDefault();location.assign(links[active].href);}
 });
 form.addEventListener('focusout',e=>{if(!form.contains(e.relatedTarget))close(currentInput());});
 document.addEventListener('pointerdown',e=>{if(!form.contains(e.target))close(currentInput());});
}

function scan(){document.querySelectorAll('form.js-search-form').forEach(mount);}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',scan,{once:true});else scan();
new MutationObserver(scan).observe(document.documentElement,{childList:true,subtree:true});
})();
