// FG Auto Shop — Shopee MCP Server (Cloudflare Workers)
//
// Mesmo padrão do fg-mcp-bling / fg-mcp-ml: um Worker isolado, token OAuth
// guardado criptografado (AES-GCM) numa tabela própria do mesmo banco D1 da
// intranet, fluxo /authorize + /callback embutido no próprio Worker, e um
// conjunto de ferramentas de LEITURA expostas via MCP (JSON-RPC 2.0 sobre
// HTTP). Nenhuma ferramenta de escrita existe aqui.
//
// Diferenças em relação ao Bling/ML (específicas da API da Shopee, Open
// Platform v2 — ver lib/shopee.ts do app principal, mesmo modelo de auth):
//  - Toda chamada (inclusive a troca/renovação de token) exige uma assinatura
//    HMAC-SHA256 própria (partner_id + path + timestamp [+ access_token +
//    shop_id]), não um Bearer token simples nem Basic Auth.
//  - Não usa PKCE. A autorização usa partner_id/partner_key (equivalentes a
//    client_id/client_secret) e devolve shop_id + code no callback.
//  - get_order_list só traz order_sn/order_status (sem itens nem valor) —
//    os itens e o total do pedido exigem uma chamada extra a
//    get_order_detail (pode ser em lote, até 50 order_sn por chamada).
//  - Toda consulta por período (pedidos e devoluções) tem teto de 15 dias
//    por chamada — intervalos maiores são divididos em janelas aqui dentro.
//
// Secrets necessários no Worker (nunca colados em chat — configurar via
// `wrangler secret put <NOME>`, que lê o valor localmente sem exibi-lo):
//   SHOPEE_PARTNER_ID
//   SHOPEE_PARTNER_KEY
//   SHOPEE_REDIRECT_URI     (ex: https://fg-mcp-shopee.<conta>.workers.dev/callback)
//   ENCRYPTION_KEY           (32 bytes aleatórios, base64url — só deste Worker)

export interface Env {
 DB: D1Database;
 SHOPEE_PARTNER_ID?: string;
 SHOPEE_PARTNER_KEY?: string;
 SHOPEE_REDIRECT_URI?: string;
 ENCRYPTION_KEY?: string;
}

// Host de produção da conta BR — mesmo valor usado por lib/shopee.ts do app principal.
const SHOPEE_HOST="https://openplatform.shopee.com.br";

// ---------------------------------------------------------------------------
// Criptografia dos tokens em repouso (AES-GCM, mesmo padrão do fg-mcp-bling/ml)
// ---------------------------------------------------------------------------

function decode(v:string):Uint8Array{return Uint8Array.from(atob(v.replace(/-/g,"+").replace(/_/g,"/")),(c)=>c.charCodeAt(0))}
function encode(v:Uint8Array):string{return btoa(String.fromCharCode(...v)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")}

async function cryptoKey(env:Env):Promise<CryptoKey>{
 const raw=decode((env.ENCRYPTION_KEY||"").trim());
 if(raw.length!==32)throw new Error("ENCRYPTION_KEY ausente ou inválida (precisa de 32 bytes em base64url) — configure com `wrangler secret put ENCRYPTION_KEY`.");
 return crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]);
}

async function encryptStr(env:Env,value:string):Promise<{cipher:string;iv:string}>{
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},await cryptoKey(env),new TextEncoder().encode(value)));
 return {cipher:encode(cipher),iv:encode(iv)};
}

async function decryptStr(env:Env,cipher:string,iv:string):Promise<string>{
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(iv)},await cryptoKey(env),decode(cipher));
 return new TextDecoder().decode(plain);
}

function randomUrlSafe(bytes=32):string{return encode(crypto.getRandomValues(new Uint8Array(bytes)))}

// ---------------------------------------------------------------------------
// Assinatura HMAC-SHA256 exigida pela Shopee em toda chamada (mesma função de
// lib/shopee.ts's shopeeSign do app principal).
// ---------------------------------------------------------------------------

async function shopeeSign(partnerKey:string,base:string):Promise<string>{
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(partnerKey),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const signature=new Uint8Array(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(base)));
 return Array.from(signature,(b)=>b.toString(16).padStart(2,"0")).join("");
}

// ---------------------------------------------------------------------------
// Armazenamento do token (D1) — tabela própria, mesmo banco da intranet
// ---------------------------------------------------------------------------

type Tokens={access_token:string;refresh_token:string;expires_at:number;shop_id:string};

let dbReady=false;
async function initDb(env:Env){
 if(dbReady)return;
 await env.DB.prepare(
  `CREATE TABLE IF NOT EXISTS shopee_mcp_tokens (
    id INTEGER PRIMARY KEY,
    shop_id TEXT NOT NULL DEFAULT '',
    encrypted_access TEXT NOT NULL,
    iv_access TEXT NOT NULL,
    encrypted_refresh TEXT NOT NULL,
    iv_refresh TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`
 ).run();
 await env.DB.prepare(
  `CREATE TABLE IF NOT EXISTS shopee_mcp_oauth_state (
    id INTEGER PRIMARY KEY,
    state TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`
 ).run();
 dbReady=true;
}

async function getStoredTokens(env:Env):Promise<Tokens|null>{
 await initDb(env);
 const row=await env.DB.prepare(
  "SELECT shop_id,encrypted_access,iv_access,encrypted_refresh,iv_refresh,expires_at FROM shopee_mcp_tokens WHERE id=1"
 ).first<{shop_id:string;encrypted_access:string;iv_access:string;encrypted_refresh:string;iv_refresh:string;expires_at:number}>();
 if(!row)return null;
 const access_token=await decryptStr(env,row.encrypted_access,row.iv_access);
 const refresh_token=await decryptStr(env,row.encrypted_refresh,row.iv_refresh);
 return {access_token,refresh_token,expires_at:row.expires_at,shop_id:row.shop_id};
}

async function saveTokens(env:Env,tokens:Tokens):Promise<void>{
 await initDb(env);
 const access=await encryptStr(env,tokens.access_token);
 const refresh=await encryptStr(env,tokens.refresh_token);
 await env.DB.prepare(
  `INSERT INTO shopee_mcp_tokens (id,shop_id,encrypted_access,iv_access,encrypted_refresh,iv_refresh,expires_at,updated_at)
   VALUES (1,?,?,?,?,?,?,CURRENT_TIMESTAMP)
   ON CONFLICT(id) DO UPDATE SET
     shop_id=excluded.shop_id,
     encrypted_access=excluded.encrypted_access,
     iv_access=excluded.iv_access,
     encrypted_refresh=excluded.encrypted_refresh,
     iv_refresh=excluded.iv_refresh,
     expires_at=excluded.expires_at,
     updated_at=CURRENT_TIMESTAMP`
 ).bind(tokens.shop_id,access.cipher,access.iv,refresh.cipher,refresh.iv,tokens.expires_at).run();
}

async function saveOAuthState(env:Env,state:string):Promise<void>{
 await initDb(env);
 await env.DB.prepare(
  `INSERT INTO shopee_mcp_oauth_state (id,state,created_at) VALUES (1,?,CURRENT_TIMESTAMP)
   ON CONFLICT(id) DO UPDATE SET state=excluded.state,created_at=CURRENT_TIMESTAMP`
 ).bind(state).run();
}

async function consumeOAuthState(env:Env):Promise<string|null>{
 await initDb(env);
 const row=await env.DB.prepare("SELECT state FROM shopee_mcp_oauth_state WHERE id=1").first<{state:string}>();
 if(!row)return null;
 await env.DB.prepare("DELETE FROM shopee_mcp_oauth_state WHERE id=1").run();
 return row.state;
}

// ---------------------------------------------------------------------------
// Gerenciamento de token OAuth (assinado, sem PKCE)
// ---------------------------------------------------------------------------

async function exchangeAuthorizationCode(env:Env,code:string,shopId:string):Promise<any>{
 const partnerId=env.SHOPEE_PARTNER_ID,partnerKey=env.SHOPEE_PARTNER_KEY;
 if(!partnerId||!partnerKey)throw new Error("SHOPEE_PARTNER_ID / SHOPEE_PARTNER_KEY não configurados nos secrets do Worker.");
 const path="/api/v2/auth/token/get",timestamp=Math.floor(Date.now()/1000);
 const sign=await shopeeSign(partnerKey,`${partnerId}${path}${timestamp}`);
 const url=new URL(path,SHOPEE_HOST);
 url.searchParams.set("partner_id",partnerId);
 url.searchParams.set("timestamp",String(timestamp));
 url.searchParams.set("sign",sign);
 const res=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code,shop_id:Number(shopId),partner_id:Number(partnerId)})});
 const data:any=await res.json().catch(()=>null);
 if(!res.ok||data?.error)throw new Error(`Falha ao trocar código por token (HTTP ${res.status}): ${JSON.stringify(data)}`);
 return data;
}

async function exchangeRefreshToken(env:Env,refreshToken:string,shopId:string):Promise<any>{
 const partnerId=env.SHOPEE_PARTNER_ID,partnerKey=env.SHOPEE_PARTNER_KEY;
 if(!partnerId||!partnerKey)throw new Error("SHOPEE_PARTNER_ID / SHOPEE_PARTNER_KEY não configurados nos secrets do Worker.");
 const path="/api/v2/auth/access_token/get",timestamp=Math.floor(Date.now()/1000);
 const sign=await shopeeSign(partnerKey,`${partnerId}${path}${timestamp}`);
 const url=new URL(path,SHOPEE_HOST);
 url.searchParams.set("partner_id",partnerId);
 url.searchParams.set("timestamp",String(timestamp));
 url.searchParams.set("sign",sign);
 const res=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({refresh_token:refreshToken,partner_id:Number(partnerId),shop_id:Number(shopId)})});
 const data:any=await res.json().catch(()=>null);
 if(!res.ok||data?.error)throw new Error(`Falha ao renovar token Shopee (HTTP ${res.status}): ${JSON.stringify(data)}`);
 return data;
}

async function getValidAccessToken(env:Env):Promise<{token:string;shopId:string}>{
 let tokens=await getStoredTokens(env);
 if(!tokens){
  throw new Error("Nenhum token Shopee encontrado. Faça a autorização inicial — acesse GET /authorize neste Worker.");
 }
 if(!tokens.expires_at||tokens.expires_at-Date.now()<5*60*1000){
  const fresh=await exchangeRefreshToken(env,tokens.refresh_token,tokens.shop_id);
  tokens={
   access_token:fresh.access_token,
   refresh_token:String(fresh.refresh_token||tokens.refresh_token),
   expires_at:Date.now()+(Number(fresh.expire_in)||14400)*1000,
   shop_id:tokens.shop_id,
  };
  await saveTokens(env,tokens);
 }
 return {token:tokens.access_token,shopId:tokens.shop_id};
}

async function forceRefreshAndGetToken(env:Env):Promise<{token:string;shopId:string}>{
 const tokens=await getStoredTokens(env);
 if(!tokens?.refresh_token)throw new Error("Sem refresh_token disponível para renovação.");
 const fresh=await exchangeRefreshToken(env,tokens.refresh_token,tokens.shop_id);
 const newTokens:Tokens={
  access_token:fresh.access_token,
  refresh_token:String(fresh.refresh_token||tokens.refresh_token),
  expires_at:Date.now()+(Number(fresh.expire_in)||14400)*1000,
  shop_id:tokens.shop_id,
 };
 await saveTokens(env,newTokens);
 return {token:newTokens.access_token,shopId:newTokens.shop_id};
}

// ---------------------------------------------------------------------------
// Cliente HTTP da Shopee — toda chamada autenticada precisa do mesmo tipo de
// assinatura, incluindo access_token e shop_id na base (ver lib/shopee.ts's
// shopeeRequest do app principal).
// ---------------------------------------------------------------------------

async function shopeeFetch(env:Env,path:string,{method="GET",query={}}: {method?:"GET"|"POST";query?:Record<string,unknown>}={}):Promise<any>{
 const partnerKey=env.SHOPEE_PARTNER_KEY;
 if(!partnerKey)throw new Error("SHOPEE_PARTNER_KEY não configurado.");

 const doRequest=async ({token,shopId}:{token:string;shopId:string})=>{
  const partnerId=env.SHOPEE_PARTNER_ID||"";
  const timestamp=Math.floor(Date.now()/1000);
  const sign=await shopeeSign(partnerKey,`${partnerId}${path}${timestamp}${token}${shopId}`);
  const url=new URL(path,SHOPEE_HOST);
  url.searchParams.set("partner_id",partnerId);
  url.searchParams.set("timestamp",String(timestamp));
  url.searchParams.set("access_token",token);
  url.searchParams.set("shop_id",shopId);
  url.searchParams.set("sign",sign);
  for(const [k,v] of Object.entries(query)){
   if(v===undefined||v===null||v==="")continue;
   url.searchParams.set(k,String(v));
  }
  return fetch(url,{method});
 };

 let auth=await getValidAccessToken(env);
 let res=await doRequest(auth);
 let data:any=await res.json().catch(()=>null);

 // error_auth* costuma indicar token expirado/baneado mesmo com HTTP 200 (a Shopee devolve
 // erro no corpo, não no status) — tenta renovar uma vez antes de desistir.
 if(data?.error&&String(data.error).toLowerCase().includes("auth")){
  try{
   auth=await forceRefreshAndGetToken(env);
   res=await doRequest(auth);
   data=await res.json().catch(()=>null);
  }catch{
   // mantém a resposta original se a renovação falhar
  }
 }

 if(!res.ok||data?.error){
  throw new Error(`Shopee API erro em ${path}: ${JSON.stringify(data)}`);
 }
 return data;
}

// ---------------------------------------------------------------------------
// Utilitários de data/orçamento
// ---------------------------------------------------------------------------

class Budget{spent=0;constructor(private cap:number){}get ok(){return this.spent<this.cap}use(){this.spent++}}

// Brasil não observa horário de verão desde 2019 — BRT = UTC-3 o ano todo, então um
// deslocamento fixo é seguro (evita depender de uma lib de timezone dentro do Worker).
function brtTodayISO():string{
 const brt=new Date(Date.now()-3*3600*1000);
 return brt.toISOString().slice(0,10);
}
function brtDayRangeUnix(dateStr:string):{from:number;to:number}{
 const startUtcMs=Date.parse(`${dateStr}T03:00:00.000Z`); // 00:00 BRT = 03:00 UTC
 const from=Math.floor(startUtcMs/1000);
 return {from,to:from+86399};
}
function isoToUnix(dateStr:string,endOfDay:boolean):number{
 return Math.floor(Date.parse(`${dateStr}T${endOfDay?"23:59:59":"00:00:00"}-03:00`)/1000);
}

// A Shopee limita toda consulta por período (pedidos e devoluções) a no máximo 15 dias por
// chamada — intervalos maiores são divididos aqui em janelas, da mais recente pra mais antiga
// (mesma função de lib/shopee-returns-pagination.ts do app principal).
function buildTimeWindows(from:number,to:number,windowSeconds:number,maxWindows=20):{from:number;to:number}[]{
 const windows:{from:number;to:number}[]=[];
 let windowEnd=to;
 while(windowEnd>from&&windows.length<maxWindows){
  const windowStart=Math.max(from,windowEnd-windowSeconds+1);
  windows.push({from:windowStart,to:windowEnd});
  windowEnd=windowStart-1;
 }
 return windows;
}

const WINDOW_SECONDS=15*86400;

function isCompleted(orderStatus:unknown):boolean{
 return orderStatus==="COMPLETED";
}

// ---------------------------------------------------------------------------
// Busca de pedidos em duas etapas — get_order_list só traz order_sn/status;
// valores e itens exigem get_order_detail (em lote, até 50 order_sn por chamada).
// ---------------------------------------------------------------------------

async function fetchOrderSns(env:Env,from:number,to:number,budget:Budget):Promise<{order_sn:string;order_status:string}[]>{
 const out:{order_sn:string;order_status:string}[]=[];
 const windows=buildTimeWindows(from,to,WINDOW_SECONDS);
 outer:
 for(const win of windows){
  let cursor="",more=true;
  while(more){
   if(!budget.ok)break outer;
   budget.use();
   const resp=await shopeeFetch(env,"/api/v2/order/get_order_list",{query:{
    time_range_field:"create_time",time_from:win.from,time_to:win.to,page_size:100,cursor,
   }});
   const response=resp?.response||{};
   const page=Array.isArray(response.order_list)?response.order_list:[];
   for(const o of page){
    const sn=String(o?.order_sn||"");
    if(sn)out.push({order_sn:sn,order_status:String(o?.order_status||"")});
   }
   more=Boolean(response.more)&&page.length>0;
   cursor=String(response.next_cursor||"");
   if(!cursor)more=false;
  }
 }
 return out;
}

async function fetchOrderDetails(env:Env,orderSns:string[],fields:string,budget:Budget):Promise<any[]>{
 const out:any[]=[];
 for(let i=0;i<orderSns.length;i+=50){
  if(!budget.ok)break;
  const chunk=orderSns.slice(i,i+50);
  budget.use();
  const resp=await shopeeFetch(env,"/api/v2/order/get_order_detail",{query:{
   order_sn_list:chunk.join(","),response_optional_fields:fields,
  }});
  const list=resp?.response?.order_list;
  if(Array.isArray(list))out.push(...list);
 }
 return out;
}

// ---------------------------------------------------------------------------
// Busca de produtos em duas etapas — get_item_list só traz item_id/status;
// título/preço/estoque exigem get_item_base_info (em lote, até 50 por chamada).
// ---------------------------------------------------------------------------

async function fetchItemIds(env:Env,budget:Budget,maxPaginas=5):Promise<string[]>{
 const ids:string[]=[];
 let offset=0;
 for(let pagina=0;pagina<maxPaginas;pagina++){
  if(!budget.ok)break;
  budget.use();
  const resp=await shopeeFetch(env,"/api/v2/product/get_item_list",{query:{offset,page_size:100,item_status:"NORMAL"}});
  const page=resp?.response?.item||[];
  for(const it of page){const id=String(it?.item_id||"");if(id)ids.push(id)}
  if(page.length<100)break;
  offset+=100;
 }
 return ids;
}

async function fetchItemsBaseInfo(env:Env,ids:string[],budget:Budget):Promise<any[]>{
 const out:any[]=[];
 for(let i=0;i<ids.length;i+=50){
  if(!budget.ok)break;
  const chunk=ids.slice(i,i+50);
  budget.use();
  const resp=await shopeeFetch(env,"/api/v2/product/get_item_base_info",{query:{item_id_list:chunk.join(",")}});
  const list=resp?.response?.item_list;
  if(Array.isArray(list))out.push(...list);
 }
 return out;
}

function itemStock(item:any):number|null{
 const summary=item?.stock_info_v2?.summary_info;
 if(summary&&summary.total_available_stock!==undefined)return Number(summary.total_available_stock)||0;
 const seller=item?.stock_info_v2?.seller_stock?.[0]?.stock;
 return seller!==undefined?Number(seller)||0:null;
}
function itemPrice(item:any):number|null{
 const price=item?.price_info?.[0]?.current_price;
 return price!==undefined?Number(price)||0:null;
}

async function resolveItemId(env:Env,{id,sku}:{id?:string;sku?:string},budget:Budget):Promise<string>{
 if(id)return id;
 if(sku){
  const ids=await fetchItemIds(env,budget,5);
  const itens=await fetchItemsBaseInfo(env,ids,budget);
  const match=itens.find((it:any)=>String(it?.item_sku||"")===sku);
  if(!match)throw new Error(`Nenhum anúncio ativo encontrado com o SKU ${sku} (busca limitada aos itens ativos analisados pelo orçamento desta chamada).`);
  return String(match.item_id);
 }
 throw new Error("Informe 'id' ou 'sku'.");
}

// ---------------------------------------------------------------------------
// Ferramentas de leitura
// ---------------------------------------------------------------------------

async function pedidos_hoje(env:Env){
 const hoje=brtTodayISO();
 const {from,to}=brtDayRangeUnix(hoje);
 const budget=new Budget(40);
 const sns=await fetchOrderSns(env,from,to,budget);
 const completos=sns.filter((s)=>isCompleted(s.order_status));
 const detalhes=await fetchOrderDetails(env,completos.map((s)=>s.order_sn),"total_amount,order_status",budget);
 const faturamento=detalhes.reduce((sum:number,d:any)=>sum+(Number(d.total_amount)||0),0);
 return {
  data:hoje,
  quantidade_pedidos:completos.length,
  quantidade_pedidos_total_no_dia:sns.length,
  faturamento_total:faturamento,
  pedidos:detalhes,
  nota:"Conta só pedidos com order_status 'COMPLETED'. Pedidos em outros estados (aguardando "+
   "envio, cancelado etc.) no dia aparecem em quantidade_pedidos_total_no_dia mas não entram "+
   "no faturamento. Dia considerado no fuso de Brasília (BRT, UTC-3).",
 };
}

async function listar_pedidos(env:Env,{dataInicial,dataFinal,limite}:{dataInicial?:string;dataFinal?:string;limite?:number}={}){
 const fim=dataFinal||brtTodayISO();
 const inicio=dataInicial||(()=>{const d=new Date(Date.now()-3*3600*1000);d.setDate(d.getDate()-6);return d.toISOString().slice(0,10)})();
 const from=isoToUnix(inicio,false),to=isoToUnix(fim,true);
 const budget=new Budget(40);
 const sns=await fetchOrderSns(env,from,to,budget);
 const limitados=sns.slice(0,limite??100);
 const detalhes=await fetchOrderDetails(env,limitados.map((s)=>s.order_sn),"total_amount,order_status,buyer_username,create_time",budget);
 return {
  periodo:{inicio,fim},
  total_pedidos_no_periodo:sns.length,
  pedidos:detalhes,
  nota:sns.length>limitados.length?`Retornados ${limitados.length} de ${sns.length} pedidos no período (parâmetro 'limite', padrão 100).`:undefined,
 };
}

async function buscar_pedido(env:Env,{orderSn}:{orderSn?:string}={}){
 if(!orderSn)throw new Error("Parâmetro 'orderSn' é obrigatório.");
 const resp=await shopeeFetch(env,"/api/v2/order/get_order_detail",{query:{
  order_sn_list:orderSn,
  response_optional_fields:"buyer_user_id,buyer_username,recipient_address,item_list,pay_time,create_time,total_amount,order_status,shipping_carrier,payment_method,actual_shipping_fee,estimated_shipping_fee",
 }});
 const pedido=resp?.response?.order_list?.[0]||null;
 if(!pedido)throw new Error(`Pedido ${orderSn} não encontrado.`);
 return pedido;
}

async function itens_pedido(env:Env,{orderSn}:{orderSn?:string}={}){
 const pedido=await buscar_pedido(env,{orderSn});
 return {order_sn:orderSn,itens:pedido?.item_list??[]};
}

async function listar_produtos(env:Env,{limite,offset}:{limite?:number;offset?:number}={}){
 const budget=new Budget(40);
 const resp=await shopeeFetch(env,"/api/v2/product/get_item_list",{query:{offset:offset??0,page_size:limite??50,item_status:"NORMAL"}});
 const page=resp?.response?.item||[];
 const ids=page.map((it:any)=>String(it?.item_id||"")).filter(Boolean);
 const itens=await fetchItemsBaseInfo(env,ids,budget);
 return {
  total:resp?.response?.total_count??itens.length,
  itens:itens.map((item:any)=>({
   id:item.item_id,title:item.item_name,sku:item.item_sku,price:itemPrice(item),
   estoque_disponivel:itemStock(item),status:item.item_status,
  })),
 };
}

async function buscar_produto(env:Env,{id,sku}:{id?:string;sku?:string}={}){
 const budget=new Budget(40);
 const itemId=await resolveItemId(env,{id,sku},budget);
 const resp=await shopeeFetch(env,"/api/v2/product/get_item_base_info",{query:{item_id_list:itemId}});
 return resp?.response?.item_list?.[0]??null;
}

async function consultar_estoque(env:Env,{id,sku}:{id?:string;sku?:string}={}){
 const budget=new Budget(40);
 const itemId=await resolveItemId(env,{id,sku},budget);
 const resp=await shopeeFetch(env,"/api/v2/product/get_item_base_info",{query:{item_id_list:itemId}});
 const item=resp?.response?.item_list?.[0];
 return {id:itemId,title:item?.item_name,estoque_disponivel:itemStock(item),status:item?.item_status};
}

async function estoque_critico(env:Env,{limiteMinimo}:{limiteMinimo?:number}={}){
 const minimo=limiteMinimo??3;
 const budget=new Budget(40);
 const ids=await fetchItemIds(env,budget,5);
 const itens=await fetchItemsBaseInfo(env,ids,budget);
 const criticos=itens
  .map((item:any)=>({id:item.item_id,title:item.item_name,estoque_disponivel:itemStock(item),price:itemPrice(item)}))
  .filter((item)=>(item.estoque_disponivel??0)<=minimo);
 return {
  total_itens_analisados:itens.length,
  limite_minimo_usado:minimo,
  total_criticos:criticos.length,
  itens:criticos,
  nota:"Analisa até 500 anúncios ativos (5 páginas de 100). A Shopee não tem um 'mínimo' "+
   "configurado por anúncio como o Bling — o limite usado aqui é um valor fixo (padrão 3), "+
   "ajustável pelo parâmetro 'limiteMinimo'.",
 };
}

async function vendas_por_produto(env:Env,{dataInicial,dataFinal}:{dataInicial?:string;dataFinal?:string}={}){
 const fim=dataFinal||brtTodayISO();
 const inicio=dataInicial||(()=>{const d=new Date(Date.now()-3*3600*1000);d.setDate(d.getDate()-30);return d.toISOString().slice(0,10)})();
 const from=isoToUnix(inicio,false),to=isoToUnix(fim,true);
 const budget=new Budget(40);

 const sns=await fetchOrderSns(env,from,to,budget);
 const completos=sns.filter((s)=>isCompleted(s.order_status)).map((s)=>s.order_sn);
 const detalhes=await fetchOrderDetails(env,completos,"item_list",budget);

 const agregado=new Map<string,any>();
 for(const pedido of detalhes){
  for(const item of pedido.item_list||[]){
   const key=String(item.item_id||item.item_name);
   const atual=agregado.get(key)||{id:item.item_id,titulo:item.item_name,quantidade:0,valor_total:0};
   atual.quantidade+=Number(item.model_quantity_purchased)||0;
   atual.valor_total+=(Number(item.model_discounted_price)||0)*(Number(item.model_quantity_purchased)||0);
   agregado.set(key,atual);
  }
 }

 const lista=Array.from(agregado.values()).sort((a,b)=>b.valor_total-a.valor_total);
 const totalFaturamento=lista.reduce((s,p)=>s+p.valor_total,0);
 let acumulado=0;
 for(const p of lista){
  acumulado+=p.valor_total;
  const pct=totalFaturamento>0?acumulado/totalFaturamento:0;
  p.curva_abc=pct<=0.8?"A":pct<=0.95?"B":"C";
  p.percentual_faturamento=totalFaturamento>0?Number(((p.valor_total/totalFaturamento)*100).toFixed(2)):0;
 }

 return {
  periodo:{inicio,fim},
  total_pedidos_analisados:completos.length,
  total_faturamento:totalFaturamento,
  produtos:lista,
  nota:!budget.ok?"Orçamento de sub-requisições do Worker esgotado antes de cobrir todo o período — resultado parcial.":undefined,
 };
}

async function cobertura_estoque(env:Env,{id,sku,diasHistorico}:{id?:string;sku?:string;diasHistorico?:number}={}){
 const budget=new Budget(40);
 const itemId=await resolveItemId(env,{id,sku},budget);
 const resp=await shopeeFetch(env,"/api/v2/product/get_item_base_info",{query:{item_id_list:itemId}});
 const item=resp?.response?.item_list?.[0];
 const saldo=itemStock(item);

 const dias=diasHistorico??30;
 const fim=brtTodayISO();
 const inicioDate=new Date(Date.now()-3*3600*1000);
 inicioDate.setDate(inicioDate.getDate()-dias);
 const inicio=inicioDate.toISOString().slice(0,10);

 const vendas=await vendas_por_produto(env,{dataInicial:inicio,dataFinal:fim});
 const produtoVendido=vendas.produtos.find((p:any)=>String(p.id)===itemId);
 const totalVendido=produtoVendido?.quantidade??0;
 const mediaDiaria=totalVendido/dias;

 return {
  produto:{id:itemId,titulo:item?.item_name},
  saldo_atual:saldo,
  vendido_no_periodo:totalVendido,
  dias_analisados:dias,
  media_venda_diaria:Number(mediaDiaria.toFixed(2)),
  dias_de_cobertura:mediaDiaria>0?Number(((saldo??0)/mediaDiaria).toFixed(1)):(saldo??0)>0?"sem giro no período analisado":0,
 };
}

async function devolucoes_abertas(env:Env,{dataInicial,dataFinal}:{dataInicial?:string;dataFinal?:string}={}){
 const fim=dataFinal||brtTodayISO();
 const inicio=dataInicial||(()=>{const d=new Date(Date.now()-3*3600*1000);d.setDate(d.getDate()-15);return d.toISOString().slice(0,10)})();
 const from=isoToUnix(inicio,false),to=isoToUnix(fim,true);
 const budget=new Budget(40);
 const windows=buildTimeWindows(from,to,WINDOW_SECONDS);

 const byReturnSn=new Map<string,any>();
 outer:
 for(const win of windows){
  let pageNo=0,more=true;
  while(more){
   if(!budget.ok)break outer;
   budget.use();
   const resp=await shopeeFetch(env,"/api/v2/returns/get_return_list",{query:{
    update_time_from:win.from,update_time_to:win.to,page_size:40,page_no:pageNo,
   }});
   const response=resp?.response||{};
   const page=Array.isArray(response.return)?response.return:[];
   for(const r of page){const sn=String(r?.return_sn||"");if(sn)byReturnSn.set(sn,r)}
   more=Boolean(response.more)&&page.length>0;
   pageNo++;
  }
 }

 const todas=Array.from(byReturnSn.values());
 const abertas=todas.filter((r:any)=>!["CLOSED","REFUND_SUCCESS","REFUND_CLOSED"].includes(String(r.status||"")));
 return {
  periodo:{inicio,fim},
  total_devolucoes_no_periodo:todas.length,
  total_abertas:abertas.length,
  devolucoes:abertas,
  nota:"'Abertas' = status fora de CLOSED/REFUND_SUCCESS/REFUND_CLOSED — a Shopee tem mais "+
   "estados intermediários (ex: SELLER_DISPUTE, JUDGING) tratados aqui como em aberto. "+
   "Janela padrão: últimos 15 dias, por data de atualização (update_time).",
 };
}

async function repasse_pedido(env:Env,{orderSn}:{orderSn?:string}={}){
 if(!orderSn)throw new Error("Parâmetro 'orderSn' é obrigatório.");
 const [escrow,detalhe]=await Promise.all([
  shopeeFetch(env,"/api/v2/payment/get_escrow_detail",{query:{order_sn:orderSn}}),
  shopeeFetch(env,"/api/v2/order/get_order_detail",{query:{order_sn_list:orderSn,response_optional_fields:"order_status,total_amount"}}),
 ]);
 const income=escrow?.response?.order_income||{};
 const pedido=detalhe?.response?.order_list?.[0]||{};
 const comissao=Number(income.commission_fee)||0;
 // O frete bruto cobrado pelo parceiro logístico costuma ser reembolsado (total ou parcial)
 // pela Shopee via shopee_shipping_rebate — sem descontar isso o frete é contado em dobro
 // contra o vendedor (mesma lição já aplicada em app/api/marketplaces/shopee/cmv-fees).
 const freteLiquido=Math.max(0,(Number(income.actual_shipping_fee)||0)-(Number(income.shopee_shipping_rebate)||0)-(Number(income.shipping_fee_discount_from_3pl)||0));
 return {
  order_sn:orderSn,
  order_status:pedido.order_status??null,
  total_pedido:pedido.total_amount??null,
  comissao_shopee:comissao,
  frete_liquido:freteLiquido,
  valor_liquido_repassado:Number(income.escrow_amount)||0,
  detalhe_bruto_shopee:income,
  nota:"comissao_shopee e frete_liquido já vêm calculados (frete líquido descontando o rebate "+
   "da Shopee). valor_liquido_repassado é o escrow_amount informado pela própria Shopee — não "+
   "é um resíduo recalculado contra o valor do pedido no Bling/Supabase, ao contrário da rotina "+
   "interna de sincronização de CMV.",
 };
}

async function resumo_operacao(env:Env){
 const [hoje,criticos,devolucoes]=await Promise.all([pedidos_hoje(env),estoque_critico(env),devolucoes_abertas(env)]);
 return {
  data:hoje.data,
  pedidos_hoje:hoje.quantidade_pedidos,
  faturamento_hoje:hoje.faturamento_total,
  anuncios_estoque_critico:criticos.total_criticos,
  detalhe_estoque_critico:criticos.itens,
  devolucoes_abertas_ultimos_15_dias:devolucoes.total_abertas,
 };
}

// ---------------------------------------------------------------------------
// Definição das ferramentas (MCP tools/list)
// ---------------------------------------------------------------------------

type ToolHandler=(env:Env,args:any)=>Promise<any>;
type ToolDef={description:string;inputSchema:Record<string,unknown>;handler:ToolHandler};

const TOOLS:Record<string,ToolDef>={
 resumo_operacao:{
  description:"Resumo do dia: pedidos, faturamento, anúncios com estoque crítico e devoluções em aberto na Shopee",
  inputSchema:{type:"object",properties:{}},
  handler:resumo_operacao,
 },
 pedidos_hoje:{
  description:"Pedidos e faturamento do dia atual (fuso de Brasília) na Shopee",
  inputSchema:{type:"object",properties:{}},
  handler:pedidos_hoje,
 },
 listar_pedidos:{
  description:"Lista pedidos num período (padrão: últimos 7 dias). Toda consulta por período na Shopee tem teto de 15 dias por chamada, dividido automaticamente aqui.",
  inputSchema:{
   type:"object",
   properties:{
    dataInicial:{type:"string",description:"Data inicial (AAAA-MM-DD)"},
    dataFinal:{type:"string",description:"Data final (AAAA-MM-DD)"},
    limite:{type:"number",description:"Máximo de pedidos a detalhar (padrão 100)"},
   },
  },
  handler:listar_pedidos,
 },
 buscar_pedido:{
  description:"Detalhes de um pedido pelo order_sn",
  inputSchema:{type:"object",properties:{orderSn:{type:"string"}},required:["orderSn"]},
  handler:buscar_pedido,
 },
 itens_pedido:{
  description:"Retorna todos os itens, quantidades e valores de um pedido específico",
  inputSchema:{type:"object",properties:{orderSn:{type:"string"}},required:["orderSn"]},
  handler:itens_pedido,
 },
 listar_produtos:{
  description:"Lista anúncios ativos (NORMAL) da loja com preço e estoque",
  inputSchema:{type:"object",properties:{limite:{type:"number"},offset:{type:"number"}}},
  handler:listar_produtos,
 },
 buscar_produto:{
  description:"Busca detalhes completos de um anúncio pelo item_id ou SKU (item_sku)",
  inputSchema:{type:"object",properties:{id:{type:"string"},sku:{type:"string",description:"SKU cadastrado no anúncio (item_sku)"}}},
  handler:buscar_produto,
 },
 consultar_estoque:{
  description:"Consulta saldo de estoque disponível de um anúncio pelo item_id ou SKU",
  inputSchema:{type:"object",properties:{id:{type:"string"},sku:{type:"string"}}},
  handler:consultar_estoque,
 },
 estoque_critico:{
  description:"Lista anúncios ativos com estoque igual ou abaixo de um limite (padrão 3, sem configuração por item na Shopee)",
  inputSchema:{type:"object",properties:{limiteMinimo:{type:"number",description:"Padrão: 3"}}},
  handler:estoque_critico,
 },
 cobertura_estoque:{
  description:"Calcula quantos dias de estoque restam por anúncio com base no histórico de vendas",
  inputSchema:{
   type:"object",
   properties:{id:{type:"string"},sku:{type:"string"},diasHistorico:{type:"number",description:"Padrão: 30 dias"}},
  },
  handler:cobertura_estoque,
 },
 vendas_por_produto:{
  description:"Agrega vendas por anúncio em um período e calcula a curva ABC (A=80% faturamento, B=95%, C=resto)",
  inputSchema:{type:"object",properties:{dataInicial:{type:"string"},dataFinal:{type:"string"}}},
  handler:vendas_por_produto,
 },
 devolucoes_abertas:{
  description:"Lista devoluções/disputas em aberto num período (padrão: últimos 15 dias)",
  inputSchema:{type:"object",properties:{dataInicial:{type:"string"},dataFinal:{type:"string"}}},
  handler:devolucoes_abertas,
 },
 repasse_pedido:{
  description:"Detalha o repasse financeiro (escrow) de um pedido: comissão, frete líquido e valor líquido repassado pela Shopee",
  inputSchema:{type:"object",properties:{orderSn:{type:"string"}},required:["orderSn"]},
  handler:repasse_pedido,
 },
};

// ---------------------------------------------------------------------------
// Transporte MCP (JSON-RPC 2.0 sobre HTTP) — idêntico ao fg-mcp-bling/ml
// ---------------------------------------------------------------------------

function jsonRpcResult(id:unknown,result:unknown){return {jsonrpc:"2.0",id,result}}
function jsonRpcError(id:unknown,code:number,message:string){return {jsonrpc:"2.0",id,error:{code,message}}}

async function handleRpc(env:Env,msg:any):Promise<any>{
 const {id,method,params}=msg||{};

 if(method==="initialize"){
  return jsonRpcResult(id,{
   protocolVersion:"2024-11-05",
   capabilities:{tools:{}},
   serverInfo:{name:"fg-auto-shop-shopee",version:"1.0.0"},
  });
 }

 if(method==="notifications/initialized")return null;

 if(method==="tools/list"){
  const tools=Object.entries(TOOLS).map(([name,t])=>({name,description:t.description,inputSchema:t.inputSchema}));
  return jsonRpcResult(id,{tools});
 }

 if(method==="tools/call"){
  const toolName=params?.name;
  const args=params?.arguments||{};
  const tool=TOOLS[toolName];
  if(!tool){
   return jsonRpcResult(id,{content:[{type:"text",text:`Ferramenta desconhecida: ${toolName}`}],isError:true});
  }
  try{
   const result=await tool.handler(env,args);
   return jsonRpcResult(id,{content:[{type:"text",text:JSON.stringify(result,null,2)}]});
  }catch(e:any){
   return jsonRpcResult(id,{content:[{type:"text",text:`Erro: ${e.message}`}],isError:true});
  }
 }

 if(method==="ping")return jsonRpcResult(id,{});

 return jsonRpcError(id,-32601,`Método não suportado: ${method}`);
}

// ---------------------------------------------------------------------------
// Fluxo de autorização OAuth (assinado, sem PKCE). GET /authorize redireciona
// pro consentimento da Shopee; GET /callback troca o código por token e grava
// no D1.
// ---------------------------------------------------------------------------

async function handleAuthorize(env:Env):Promise<Response>{
 if(!env.SHOPEE_PARTNER_ID||!env.SHOPEE_PARTNER_KEY||!env.SHOPEE_REDIRECT_URI){
  return new Response("SHOPEE_PARTNER_ID / SHOPEE_PARTNER_KEY / SHOPEE_REDIRECT_URI não configurados neste Worker.",{status:500});
 }
 const state=randomUrlSafe(24);
 await saveOAuthState(env,state);
 const path="/api/v2/shop/auth_partner",timestamp=Math.floor(Date.now()/1000);
 const sign=await shopeeSign(env.SHOPEE_PARTNER_KEY,`${env.SHOPEE_PARTNER_ID}${path}${timestamp}`);
 const url=new URL(path,SHOPEE_HOST);
 url.searchParams.set("partner_id",env.SHOPEE_PARTNER_ID);
 url.searchParams.set("redirect",env.SHOPEE_REDIRECT_URI);
 url.searchParams.set("timestamp",String(timestamp));
 url.searchParams.set("sign",sign);
 url.searchParams.set("state",state);
 return Response.redirect(url.toString(),302);
}

async function handleCallback(env:Env,request:Request):Promise<Response>{
 const url=new URL(request.url);
 const code=url.searchParams.get("code")||"";
 const shopId=url.searchParams.get("shop_id")||"";
 const state=url.searchParams.get("state")||"";
 if(!code||!shopId)return new Response("Parâmetro 'code' ou 'shop_id' ausente na URL de callback.",{status:400});
 const savedState=await consumeOAuthState(env);
 if(!savedState)return new Response("Sessão de autorização expirada ou não encontrada — acesse GET /authorize novamente.",{status:400});
 if(state&&state!==savedState)return new Response("Parâmetro 'state' não confere — possível tentativa de autorização inválida. Acesse GET /authorize novamente.",{status:400});
 try{
  const fresh=await exchangeAuthorizationCode(env,code,shopId);
  await saveTokens(env,{
   access_token:fresh.access_token,
   refresh_token:fresh.refresh_token,
   expires_at:Date.now()+(Number(fresh.expire_in)||14400)*1000,
   shop_id:shopId,
  });
  return new Response("Autorização concluída — token salvo (criptografado) no D1. Pode fechar esta aba.",{
   headers:{"Content-Type":"text/plain; charset=utf-8"},
  });
 }catch(e:any){
  return new Response(`Falha ao concluir autorização: ${e.message}`,{status:500});
 }
}

// ---------------------------------------------------------------------------

export default {
 async fetch(request:Request,env:Env):Promise<Response>{
  const url=new URL(request.url);

  if(request.method==="GET"&&url.pathname==="/authorize")return handleAuthorize(env);
  if(request.method==="GET"&&url.pathname==="/callback")return handleCallback(env,request);

  if(request.method==="GET"){
   return new Response(JSON.stringify({status:"ok",server:"fg-auto-shop-shopee-cf"}),{
    headers:{"Content-Type":"application/json"},
   });
  }

  if(request.method!=="POST"){
   return new Response("Method Not Allowed",{status:405});
  }

  let body:any;
  try{
   body=await request.json();
  }catch{
   return new Response(JSON.stringify(jsonRpcError(null,-32700,"Parse error")),{
    status:400,
    headers:{"Content-Type":"application/json"},
   });
  }

  const messages=Array.isArray(body)?body:[body];
  const responses:any[]=[];
  for(const msg of messages){
   const resp=await handleRpc(env,msg);
   if(resp)responses.push(resp);
  }

  if(responses.length===0){
   return new Response(null,{status:204});
  }

  const payload=Array.isArray(body)?responses:responses[0];
  return new Response(JSON.stringify(payload),{headers:{"Content-Type":"application/json"}});
 },
};
