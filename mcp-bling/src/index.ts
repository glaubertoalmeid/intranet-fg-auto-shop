// FG Auto Shop — Bling MCP Server (v3, Cloudflare Workers)
//
// Porta de fg-mcp-bling v2.0.0 (originalmente Netlify Functions, código recuperado
// do deploy publicado em 23/06 via "Deploy file browser" do Netlify — o projeto
// local em C:\MCP Bling não tinha mais o arquivo). Mesma lógica de token e as
// mesmas 13 ferramentas de leitura, linha a linha; só duas coisas mudaram:
//
//  1. Armazenamento do token: Netlify Blobs → tabela D1 própria (bling_mcp_tokens),
//     reaproveitando o mesmo banco D1 da intranet (sem provisionar nada novo),
//     com o token criptografado em repouso (AES-GCM), mesmo padrão de lib/ai-secret.ts.
//  2. Formato do handler: `export default async (req) => {...}` (Netlify) →
//     `export default { fetch(request, env) {...} }` (Cloudflare Workers).
//
// Fluxo de token (idêntico ao original):
//  1. Antes de cada chamada à API do Bling, garantimos um access_token válido
//     (renovação proativa se faltar menos de 5 min para expirar).
//  2. Se ainda assim a chamada vier com 401/400, forçamos uma renovação e
//     tentamos de novo uma vez (fallback reativo).
//  3. Cada renovação grava o NOVO access_token + o NOVO refresh_token no D1
//     (o Bling roga o refresh_token a cada uso — o antigo deixa de funcionar).
//  4. Na primeira execução (D1 vazio), semeamos a partir do secret
//     BLING_REFRESH_TOKEN (configurado uma única vez, na autorização inicial —
//     ver SETUP.md). Depois disso ele não é mais lido.
//
// Secrets necessários no Worker (nunca colados em chat — configurar via
// `wrangler secret put <NOME>`, que lê o valor localmente sem exibi-lo):
//   BLING_CLIENT_ID
//   BLING_CLIENT_SECRET
//   BLING_REFRESH_TOKEN   (apenas para a primeira execução; depois não é mais lido)
//   ENCRYPTION_KEY         (32 bytes aleatórios, base64url — só deste Worker,
//                           não precisa ser a mesma AI_ENCRYPTION_KEY da intranet)

export interface Env {
 DB: D1Database;
 BLING_CLIENT_ID?: string;
 BLING_CLIENT_SECRET?: string;
 BLING_REFRESH_TOKEN?: string;
 ENCRYPTION_KEY?: string;
 /** URL completa de redirect registrada no app Bling (ex: https://fg-mcp-bling.<conta>.workers.dev/callback) — usada só pelo fluxo /authorize e /callback. */
 BLING_REDIRECT_URI?: string;
}

const BLING_API="https://api.bling.com.br/Api/v3";
const BLING_TOKEN_URL="https://api.bling.com.br/Api/v3/oauth/token";
const BLING_AUTHORIZE_URL="https://www.bling.com.br/Api/v3/oauth/authorize";

// ---------------------------------------------------------------------------
// Criptografia dos tokens em repouso (AES-GCM, mesmo padrão de lib/ai-secret.ts)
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

// ---------------------------------------------------------------------------
// Armazenamento do token (D1, substitui o Netlify Blobs do original)
// ---------------------------------------------------------------------------

type Tokens={access_token:string;refresh_token:string;expires_at:number};

let dbReady=false;
async function initDb(env:Env){
 if(dbReady)return;
 await env.DB.prepare(
  `CREATE TABLE IF NOT EXISTS bling_mcp_tokens (
    id INTEGER PRIMARY KEY,
    encrypted_access TEXT NOT NULL,
    iv_access TEXT NOT NULL,
    encrypted_refresh TEXT NOT NULL,
    iv_refresh TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`
 ).run();
 dbReady=true;
}

async function getStoredTokens(env:Env):Promise<Tokens|null>{
 await initDb(env);
 const row=await env.DB.prepare(
  "SELECT encrypted_access,iv_access,encrypted_refresh,iv_refresh,expires_at FROM bling_mcp_tokens WHERE id=1"
 ).first<{encrypted_access:string;iv_access:string;encrypted_refresh:string;iv_refresh:string;expires_at:number}>();
 if(!row)return null;
 const access_token=await decryptStr(env,row.encrypted_access,row.iv_access);
 const refresh_token=await decryptStr(env,row.encrypted_refresh,row.iv_refresh);
 return {access_token,refresh_token,expires_at:row.expires_at};
}

async function saveTokens(env:Env,tokens:Tokens):Promise<void>{
 await initDb(env);
 const access=await encryptStr(env,tokens.access_token);
 const refresh=await encryptStr(env,tokens.refresh_token);
 await env.DB.prepare(
  `INSERT INTO bling_mcp_tokens (id,encrypted_access,iv_access,encrypted_refresh,iv_refresh,expires_at,updated_at)
   VALUES (1,?,?,?,?,?,CURRENT_TIMESTAMP)
   ON CONFLICT(id) DO UPDATE SET
     encrypted_access=excluded.encrypted_access,
     iv_access=excluded.iv_access,
     encrypted_refresh=excluded.encrypted_refresh,
     iv_refresh=excluded.iv_refresh,
     expires_at=excluded.expires_at,
     updated_at=CURRENT_TIMESTAMP`
 ).bind(access.cipher,access.iv,refresh.cipher,refresh.iv,tokens.expires_at).run();
}

// ---------------------------------------------------------------------------
// Gerenciamento de token OAuth (idêntico ao original)
// ---------------------------------------------------------------------------

async function exchangeRefreshToken(env:Env,refreshToken:string):Promise<any>{
 const clientId=env.BLING_CLIENT_ID;
 const clientSecret=env.BLING_CLIENT_SECRET;
 if(!clientId||!clientSecret){
  throw new Error("BLING_CLIENT_ID / BLING_CLIENT_SECRET não configurados nos secrets do Worker.");
 }
 const basic=btoa(`${clientId}:${clientSecret}`);
 const res=await fetch(BLING_TOKEN_URL,{
  method:"POST",
  headers:{
   "Content-Type":"application/x-www-form-urlencoded",
   Accept:"application/json",
   Authorization:`Basic ${basic}`,
   "enable-jwt":"1",
  },
  body:`grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`,
 });
 const data:any=await res.json().catch(()=>null);
 if(!res.ok||!data?.access_token){
  throw new Error(`Falha ao renovar token Bling (HTTP ${res.status}): ${JSON.stringify(data)}`);
 }
 return data;
}

async function exchangeAuthorizationCode(env:Env,code:string):Promise<any>{
 const clientId=env.BLING_CLIENT_ID;
 const clientSecret=env.BLING_CLIENT_SECRET;
 const redirectUri=env.BLING_REDIRECT_URI;
 if(!clientId||!clientSecret)throw new Error("BLING_CLIENT_ID / BLING_CLIENT_SECRET não configurados.");
 if(!redirectUri)throw new Error("BLING_REDIRECT_URI não configurada.");
 const basic=btoa(`${clientId}:${clientSecret}`);
 const res=await fetch(BLING_TOKEN_URL,{
  method:"POST",
  headers:{
   "Content-Type":"application/x-www-form-urlencoded",
   Accept:"application/json",
   Authorization:`Basic ${basic}`,
   "enable-jwt":"1",
  },
  body:`grant_type=authorization_code&code=${encodeURIComponent(code)}&redirect_uri=${encodeURIComponent(redirectUri)}`,
 });
 const data:any=await res.json().catch(()=>null);
 if(!res.ok||!data?.access_token){
  throw new Error(`Falha ao trocar código por token (HTTP ${res.status}): ${JSON.stringify(data)}`);
 }
 return data;
}

async function getValidAccessToken(env:Env):Promise<string>{
 let tokens=await getStoredTokens(env);

 if(!tokens){
  const seedRefresh=env.BLING_REFRESH_TOKEN;
  if(!seedRefresh){
   throw new Error(
    "Nenhum token Bling encontrado e BLING_REFRESH_TOKEN não está configurado. "+
    "Faça a autorização inicial — veja SETUP.md (rota GET /authorize)."
   );
  }
  const fresh=await exchangeRefreshToken(env,seedRefresh);
  tokens={access_token:fresh.access_token,refresh_token:fresh.refresh_token,expires_at:Date.now()+(fresh.expires_in??21600)*1000};
  await saveTokens(env,tokens);
  return tokens.access_token;
 }

 if(!tokens.expires_at||tokens.expires_at-Date.now()<5*60*1000){
  const fresh=await exchangeRefreshToken(env,tokens.refresh_token);
  tokens={access_token:fresh.access_token,refresh_token:fresh.refresh_token,expires_at:Date.now()+(fresh.expires_in??21600)*1000};
  await saveTokens(env,tokens);
 }

 return tokens.access_token;
}

async function forceRefreshAndGetToken(env:Env):Promise<string>{
 const tokens=await getStoredTokens(env);
 const refreshToken=tokens?.refresh_token||env.BLING_REFRESH_TOKEN;
 if(!refreshToken)throw new Error("Sem refresh_token disponível para renovação.");
 const fresh=await exchangeRefreshToken(env,refreshToken);
 const newTokens={access_token:fresh.access_token,refresh_token:fresh.refresh_token,expires_at:Date.now()+(fresh.expires_in??21600)*1000};
 await saveTokens(env,newTokens);
 return newTokens.access_token;
}

// ---------------------------------------------------------------------------
// Cliente HTTP do Bling (idêntico ao original)
// ---------------------------------------------------------------------------

async function blingFetch(env:Env,path:string,opts:{method?:string;query?:Record<string,unknown>|null;body?:unknown}={}):Promise<any>{
 const {method="GET",query=null,body=null}=opts;
 let url=`${BLING_API}${path}`;
 if(query){
  const qs=new URLSearchParams();
  for(const [k,v] of Object.entries(query)){
   if(v===undefined||v===null||v==="")continue;
   qs.set(k,String(v));
  }
  const qsStr=qs.toString();
  if(qsStr)url+=`?${qsStr}`;
 }

 const doRequest=(token:string)=>
  fetch(url,{
   method,
   headers:{
    Authorization:`Bearer ${token}`,
    Accept:"application/json",
    "enable-jwt":"1",
    ...(body?{"Content-Type":"application/json"}:{}),
   },
   body:body?JSON.stringify(body):undefined,
  });

 let token=await getValidAccessToken(env);
 let res=await doRequest(token);

 if(res.status===401||res.status===400){
  try{
   token=await forceRefreshAndGetToken(env);
   res=await doRequest(token);
  }catch{
   // mantém a resposta original se a renovação falhar
  }
 }

 const text=await res.text();
 let data:any;
 try{
  data=text?JSON.parse(text):null;
 }catch{
  data={raw:text};
 }

 if(!res.ok){
  const err:any=new Error(`Bling API erro HTTP ${res.status} em ${path}: ${JSON.stringify(data)}`);
  err.status=res.status;
  throw err;
 }
 return data;
}

function todayISO():string{
 return new Date().toISOString().slice(0,10);
}

async function resolveProdutoId(env:Env,{id,codigo}:{id?:string;codigo?:string}):Promise<string>{
 if(id)return id;
 if(codigo){
  const list=await blingFetch(env,"/produtos",{query:{codigo,limite:1}});
  const prod=list?.data?.[0];
  if(!prod)throw new Error(`Produto com código ${codigo} não encontrado.`);
  return prod.id;
 }
 throw new Error("Informe 'id' ou 'codigo'.");
}

async function listAllProdutosPages(env:Env,maxPages=5,limite=100,extraQuery:Record<string,unknown>={}):Promise<any[]>{
 let pagina=1;
 const all:any[]=[];
 while(pagina<=maxPages){
  const resp=await blingFetch(env,"/produtos",{query:{pagina,limite,...extraQuery}});
  const page=resp?.data??[];
  all.push(...page);
  if(page.length<limite)break;
  pagina++;
 }
 return all;
}

// ---------------------------------------------------------------------------
// Ferramentas de leitura — portadas 1:1 do fg-mcp-bling v2 (Netlify). Nenhuma
// ferramenta de escrita existe aqui ainda; escrita entra depois, uma área por
// vez, começando pela entrada de NF de compra (ver docs do projeto).
// ---------------------------------------------------------------------------

async function buscar_contato(env:Env,{nome,documento}:{nome?:string;documento?:string}={}){
 return await blingFetch(env,"/contatos",{query:{pagina:1,limite:20,nome,numeroDocumento:documento}});
}

async function buscar_pedido(env:Env,{id}:{id?:string}={}){
 if(!id)throw new Error("Parâmetro 'id' é obrigatório.");
 return await blingFetch(env,`/pedidos/vendas/${id}`);
}

async function buscar_produto(env:Env,{id,codigo}:{id?:string;codigo?:string}={}){
 if(id)return await blingFetch(env,`/produtos/${id}`);
 if(codigo){
  const list=await blingFetch(env,"/produtos",{query:{codigo,limite:1}});
  return list?.data?.[0]??{mensagem:`Nenhum produto encontrado com o código ${codigo}`};
 }
 throw new Error("Informe 'id' ou 'codigo'.");
}

async function consultar_estoque(env:Env,{id,codigo}:{id?:string;codigo?:string}={}){
 const produtoId=await resolveProdutoId(env,{id,codigo});
 return await blingFetch(env,"/estoques/saldos",{query:{"idsProdutos[]":produtoId}});
}

async function listar_produtos(env:Env,{nome,limite,pagina}:{nome?:string;limite?:number;pagina?:number}={}){
 return await blingFetch(env,"/produtos",{query:{nome,limite:limite??50,pagina:pagina??1}});
}

async function estoque_critico(env:Env){
 const produtos=await listAllProdutosPages(env,5,100,{situacao:"Ativo"});
 const criticos=produtos
  .map((p:any)=>({
   id:p.id,
   codigo:p.codigo,
   nome:p.nome,
   saldo:p?.estoque?.saldoVirtualTotal??p?.estoque?.saldoFisicoTotal??null,
   minimo:p?.estoque?.minimo??null,
  }))
  .filter((p:any)=>p.minimo!=null&&p.saldo!=null&&p.saldo<p.minimo);

 return {
  total_produtos_analisados:produtos.length,
  total_criticos:criticos.length,
  produtos:criticos,
  nota:"Analisa até 500 produtos ativos (5 páginas de 100). Se 'minimo'/'saldo' vierem "+
   "vazios no payload de listagem, pode ser necessário buscar via /estoques/saldos "+
   "por produto — testar e ajustar se for o caso.",
 };
}

async function itens_pedido(env:Env,{id}:{id?:string}={}){
 if(!id)throw new Error("Parâmetro 'id' é obrigatório.");
 const pedido=await blingFetch(env,`/pedidos/vendas/${id}`);
 const itens=pedido?.data?.itens??pedido?.itens??[];
 return {pedido_id:id,itens};
}

async function listar_pedidos(env:Env,{dataInicial,dataFinal,pagina,limite,idsSituacoes}:{dataInicial?:string;dataFinal?:string;pagina?:number;limite?:number;idsSituacoes?:string}={}){
 return await blingFetch(env,"/pedidos/vendas",{
  query:{dataInicial,dataFinal,pagina:pagina??1,limite:limite??100,"idsSituacoes[]":idsSituacoes},
 });
}

function isAtendido(pedido:any):boolean{
 return pedido?.situacao?.valor===1;
}

async function pedidos_hoje(env:Env){
 const hoje=todayISO();
 const resp=await blingFetch(env,"/pedidos/vendas",{query:{dataInicial:hoje,dataFinal:hoje,limite:100,pagina:1}});
 const todos=resp?.data??[];
 const pedidos=todos.filter(isAtendido);
 const faturamento=pedidos.reduce((sum:number,p:any)=>sum+(Number(p.total)||0),0);
 return {
  data:hoje,
  quantidade_pedidos:pedidos.length,
  quantidade_pedidos_total_no_dia:todos.length,
  faturamento_total:faturamento,
  pedidos,
  nota:"Conta só pedidos com situação 'Atendido' (situacao.valor===1). Pedidos em aberto/em "+
   "andamento no dia aparecem em quantidade_pedidos_total_no_dia mas não entram no faturamento.",
 };
}

async function vendas_por_produto(env:Env,{dataInicial,dataFinal}:{dataInicial?:string;dataFinal?:string}={}){
 const fim=dataFinal||todayISO();
 const inicio=dataInicial||(()=>{
  const d=new Date();
  d.setDate(d.getDate()-30);
  return d.toISOString().slice(0,10);
 })();

 let pedidos:any[]=[];
 let pagina=1;
 while(pagina<=3){
  const resp=await blingFetch(env,"/pedidos/vendas",{query:{dataInicial:inicio,dataFinal:fim,limite:100,pagina}});
  const page=resp?.data??[];
  pedidos.push(...page);
  if(page.length<100)break;
  pagina++;
 }
 pedidos=pedidos.filter(isAtendido);

 const agregado=new Map<string,any>();

 for(const pedido of pedidos){
  let itens=pedido.itens;
  if(!itens){
   try{
    const detalhe=await blingFetch(env,`/pedidos/vendas/${pedido.id}`);
    itens=detalhe?.data?.itens??[];
   }catch{
    itens=[];
   }
   // respeita o limite de 3 req/s do Bling
   await new Promise((r)=>setTimeout(r,350));
  }
  for(const item of itens||[]){
   const key=item.codigo||item.descricao;
   const atual=agregado.get(key)||{codigo:item.codigo,descricao:item.descricao,quantidade:0,valor_total:0};
   atual.quantidade+=Number(item.quantidade)||0;
   atual.valor_total+=(Number(item.valor)||0)*(Number(item.quantidade)||0);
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
  total_pedidos_analisados:pedidos.length,
  total_faturamento:totalFaturamento,
  produtos:lista,
  nota:pedidos.length>=300?"Limitado a ~300 pedidos do período para não exceder o tempo de execução do Worker.":undefined,
 };
}

async function cobertura_estoque(env:Env,{id,codigo,diasHistorico}:{id?:string;codigo?:string;diasHistorico?:number}={}){
 const produtoId=await resolveProdutoId(env,{id,codigo});
 const produtoResp=await blingFetch(env,`/produtos/${produtoId}`);
 const dadosProduto=produtoResp?.data??produtoResp;
 const saldo=dadosProduto?.estoque?.saldoVirtualTotal??dadosProduto?.estoque?.saldoFisicoTotal??null;
 const codigoProduto=dadosProduto?.codigo;

 const dias=diasHistorico??30;
 const fim=todayISO();
 const inicioDate=new Date();
 inicioDate.setDate(inicioDate.getDate()-dias);
 const inicio=inicioDate.toISOString().slice(0,10);

 const vendas=await vendas_por_produto(env,{dataInicial:inicio,dataFinal:fim});
 const produtoVendido=vendas.produtos.find((p:any)=>p.codigo===codigoProduto);
 const totalVendido=produtoVendido?.quantidade??0;
 const mediaDiaria=totalVendido/dias;

 return {
  produto:{id:produtoId,codigo:codigoProduto,nome:dadosProduto?.nome},
  saldo_atual:saldo,
  vendido_no_periodo:totalVendido,
  dias_analisados:dias,
  media_venda_diaria:Number(mediaDiaria.toFixed(2)),
  dias_de_cobertura:mediaDiaria>0?Number((saldo/mediaDiaria).toFixed(1)):saldo>0?"sem giro no período analisado":0,
 };
}

async function verificar_canais(env:Env,{id,codigo}:{id?:string;codigo?:string}={}){
 const produtoId=await resolveProdutoId(env,{id,codigo});
 try{
  const data=await blingFetch(env,`/produtos/${produtoId}/lojas`);
  return {produto_id:produtoId,canais:data?.data??data};
 }catch(e:any){
  return {
   produto_id:produtoId,
   erro:e.message,
   nota:"Endpoint de canais (produtos/{id}/lojas) não foi confirmado com 100% de certeza — "+
    "o erro real do Bling está acima para facilitar o ajuste do path correto.",
  };
 }
}

async function resumo_operacao(env:Env){
 const [hoje,criticos]=await Promise.all([pedidos_hoje(env),estoque_critico(env)]);
 return {
  data:hoje.data,
  pedidos_hoje:hoje.quantidade_pedidos,
  faturamento_hoje:hoje.faturamento_total,
  produtos_estoque_critico:criticos.total_criticos,
  detalhe_estoque_critico:criticos.produtos,
 };
}

// ---------------------------------------------------------------------------
// Definição das ferramentas (MCP tools/list) — mesmos 13 nomes/descrições/schemas
// ---------------------------------------------------------------------------

type ToolHandler=(env:Env,args:any)=>Promise<any>;
type ToolDef={description:string;inputSchema:Record<string,unknown>;handler:ToolHandler};

const TOOLS:Record<string,ToolDef>={
 resumo_operacao:{
  description:"Resumo do dia: pedidos, faturamento e estoque crítico da FG Auto Shop",
  inputSchema:{type:"object",properties:{}},
  handler:resumo_operacao,
 },
 pedidos_hoje:{
  description:"Pedidos e faturamento do dia atual",
  inputSchema:{type:"object",properties:{}},
  handler:pedidos_hoje,
 },
 listar_pedidos:{
  description:"Lista pedidos com filtro de período",
  inputSchema:{
   type:"object",
   properties:{
    dataInicial:{type:"string",description:"Data inicial (AAAA-MM-DD)"},
    dataFinal:{type:"string",description:"Data final (AAAA-MM-DD)"},
    pagina:{type:"number"},
    limite:{type:"number"},
    idsSituacoes:{type:"string",description:"IDs de situação separados por vírgula"},
   },
  },
  handler:listar_pedidos,
 },
 buscar_pedido:{
  description:"Detalhes de um pedido pelo ID",
  inputSchema:{type:"object",properties:{id:{type:"string"}},required:["id"]},
  handler:buscar_pedido,
 },
 itens_pedido:{
  description:"Retorna todos os produtos, quantidades e valores de um pedido específico",
  inputSchema:{type:"object",properties:{id:{type:"string"}},required:["id"]},
  handler:itens_pedido,
 },
 listar_produtos:{
  description:"Lista produtos do catálogo Bling com preço e estoque",
  inputSchema:{type:"object",properties:{nome:{type:"string"},limite:{type:"number"},pagina:{type:"number"}}},
  handler:listar_produtos,
 },
 buscar_produto:{
  description:"Busca detalhes completos de um produto pelo ID interno ou código (SKU) no Bling",
  inputSchema:{type:"object",properties:{id:{type:"string"},codigo:{type:"string",description:"Código/SKU do produto (ex: 2050594)"}}},
  handler:buscar_produto,
 },
 consultar_estoque:{
  description:"Consulta saldo de estoque de um produto pelo ID interno ou código (SKU)",
  inputSchema:{type:"object",properties:{id:{type:"string"},codigo:{type:"string"}}},
  handler:consultar_estoque,
 },
 estoque_critico:{
  description:"Lista produtos com estoque abaixo do mínimo configurado",
  inputSchema:{type:"object",properties:{}},
  handler:estoque_critico,
 },
 cobertura_estoque:{
  description:"Calcula quantos dias de estoque restam por produto com base no histórico de vendas",
  inputSchema:{
   type:"object",
   properties:{id:{type:"string"},codigo:{type:"string"},diasHistorico:{type:"number",description:"Padrão: 30 dias"}},
  },
  handler:cobertura_estoque,
 },
 vendas_por_produto:{
  description:"Agrega vendas por produto em um período e calcula a curva ABC (A=80% faturamento, B=95%, C=resto)",
  inputSchema:{type:"object",properties:{dataInicial:{type:"string"},dataFinal:{type:"string"}}},
  handler:vendas_por_produto,
 },
 verificar_canais:{
  description:"Verifica se os produtos estão vinculados e ativos no Mercado Livre, Shopee e Nuvemshop",
  inputSchema:{type:"object",properties:{id:{type:"string"},codigo:{type:"string"}}},
  handler:verificar_canais,
 },
 buscar_contato:{
  description:"Busca cliente por nome ou CPF/CNPJ",
  inputSchema:{type:"object",properties:{nome:{type:"string"},documento:{type:"string"}}},
  handler:buscar_contato,
 },
};

// ---------------------------------------------------------------------------
// Transporte MCP (JSON-RPC 2.0 sobre HTTP) — idêntico ao original
// ---------------------------------------------------------------------------

function jsonRpcResult(id:unknown,result:unknown){return {jsonrpc:"2.0",id,result}}
function jsonRpcError(id:unknown,code:number,message:string){return {jsonrpc:"2.0",id,error:{code,message}}}

async function handleRpc(env:Env,msg:any):Promise<any>{
 const {id,method,params}=msg||{};

 if(method==="initialize"){
  return jsonRpcResult(id,{
   protocolVersion:"2024-11-05",
   capabilities:{tools:{}},
   serverInfo:{name:"fg-auto-shop-bling",version:"3.0.0"},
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
// Fluxo de autorização OAuth (novo — substitui a página estática public/index.html
// do projeto Netlify original). GET /authorize redireciona pro consentimento do
// Bling; GET /callback troca o código por token e grava no D1. Só usar isso na
// autorização inicial (ou numa reautorização futura) — depois o Worker renova
// sozinho via refresh_token.
// ---------------------------------------------------------------------------

async function handleAuthorize(env:Env):Promise<Response>{
 if(!env.BLING_CLIENT_ID||!env.BLING_REDIRECT_URI){
  return new Response("BLING_CLIENT_ID e/ou BLING_REDIRECT_URI não configurados neste Worker.",{status:500});
 }
 const state=crypto.randomUUID();
 const url=`${BLING_AUTHORIZE_URL}?response_type=code&client_id=${encodeURIComponent(env.BLING_CLIENT_ID)}&state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(env.BLING_REDIRECT_URI)}`;
 return Response.redirect(url,302);
}

async function handleCallback(env:Env,request:Request):Promise<Response>{
 const url=new URL(request.url);
 const code=url.searchParams.get("code");
 const error=url.searchParams.get("error");
 if(error){
  return new Response(`Autorização negada pelo Bling: ${error}`,{status:400});
 }
 if(!code){
  return new Response("Parâmetro 'code' ausente na URL de callback.",{status:400});
 }
 try{
  const fresh=await exchangeAuthorizationCode(env,code);
  await saveTokens(env,{
   access_token:fresh.access_token,
   refresh_token:fresh.refresh_token,
   expires_at:Date.now()+(fresh.expires_in??21600)*1000,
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
   return new Response(JSON.stringify({status:"ok",server:"fg-auto-shop-bling-cf"}),{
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
