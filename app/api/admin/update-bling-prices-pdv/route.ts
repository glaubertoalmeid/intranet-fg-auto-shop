import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {blingApi,blingFetch} from "../../../../lib/bling";
import {logAudit} from "../../../../lib/audit";
import precos from "./precos-pdv.json";

type Csv={codigo:string;descricao:string;preco:number};
type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const text=(v:unknown)=>String(v??"").trim();
const num=(v:unknown)=>Number(v)||0;
const money=(v:number)=>Math.round(v*100)/100;
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));

// Mesmo padrão ler → alterar só "preco" → regravar tudo de update-bling-product-cost/price-from-nfe
// (o PUT /produtos/{id} do Bling não tem PATCH parcial — manda o objeto inteiro de volta).
async function setPrice(blingProductId:string,price:number){
 const detail=record((await blingApi(`/produtos/${blingProductId}`)).data);
 const fornecedor=record(detail.fornecedor);
 const estoque=record(detail.estoque);
 const payload:AnyRecord={
  nome:detail.nome,codigo:detail.codigo,preco:price,tipo:detail.tipo,situacao:detail.situacao,formato:detail.formato,
  descricaoCurta:detail.descricaoCurta,dataValidade:detail.dataValidade,unidade:detail.unidade,
  pesoLiquido:detail.pesoLiquido,pesoBruto:detail.pesoBruto,volumes:detail.volumes,itensPorCaixa:detail.itensPorCaixa,
  gtin:detail.gtin,gtinEmbalagem:detail.gtinEmbalagem,tipoProducao:detail.tipoProducao,condicao:detail.condicao,
  freteGratis:detail.freteGratis,marca:detail.marca,descricaoComplementar:detail.descricaoComplementar,
  linkExterno:detail.linkExterno,observacoes:detail.observacoes,categoria:detail.categoria,
  estoque:Object.keys(estoque).length?{minimo:estoque.minimo,maximo:estoque.maximo,crossdocking:estoque.crossdocking,localizacao:estoque.localizacao}:undefined,
  actionEstoque:detail.actionEstoque,dimensoes:detail.dimensoes,tributacao:detail.tributacao,linhaProduto:detail.linhaProduto,
  estrutura:detail.estrutura,camposCustomizados:detail.camposCustomizados,
  fornecedor:Object.keys(fornecedor).length?fornecedor:undefined,
  variacoes:Array.isArray(detail.variacoes)?detail.variacoes:[],
 };
 await blingApi(`/produtos/${blingProductId}`,{method:"PUT",body:JSON.stringify(payload)});
 return detail;
}

async function lookupByCodigos(codigos:string[]){
 const found=new Map<string,AnyRecord>();
 for(let i=0;i<codigos.length;i+=100){
  const batch=codigos.slice(i,i+100);
  const rows=list((await blingApi(`/produtos?${batch.map(c=>`codigos[]=${encodeURIComponent(c)}`).join("&")}&limite=100`)).data).map(record);
  for(const row of rows){
   const codigo=text(row.codigo);
   if(found.has(codigo))continue; // duplicata de código no Bling — mantém só o primeiro, preview sinaliza
   found.set(codigo,row);
  }
 }
 return found;
}

/** Atualização em massa do preço de venda (campo "preco") a partir da planilha PDV do Bling.
 *  Master-only, escreve no ERP real. 3 ações:
 *  - "preview": só leitura — casa os 484 itens do CSV com o catálogo real por código, mostra
 *    quem muda/já está igual/não foi encontrado, sem gravar nada.
 *  - "test": aplica em UM único código, devolve o produto inteiro antes/depois pra conferência
 *    manual de que nenhum outro campo mudou.
 *  - "apply": aplica em lote (máximo 15 por chamada — 2 sub-requisições por item, teto de 50
 *    do Worker), espaçando as chamadas ao Bling pra não passar de ~3/s e tentando de novo em
 *    erro 429. O chamador decide o que entra no lote (ex.: já filtrado pelo preview, pulando
 *    quem já está com o preço certo). */
export async function POST(request:Request){
 try{
  const user=await requirePermission("produtos");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master pode alterar preço no Bling."},{status:403});

  const body=await request.json().catch(()=>({})) as {action?:string;codigo?:string;items?:{blingProductId:string;codigo:string;preco:number}[];offset?:number;limit?:number};
  const rows=precos as Csv[];

  if(body.action==="preview"){
   const codigos=rows.map(r=>r.codigo);
   const foundMap=await lookupByCodigos(codigos);
   const result=rows.map(r=>{
    const p=foundMap.get(r.codigo);
    if(!p)return {codigo:r.codigo,descricao:r.descricao,status:"nao_encontrado" as const};
    const atual=num(p.preco);
    const status=Math.abs(atual-r.preco)<0.005?"ja_igual" as const:"vai_mudar" as const;
    return {codigo:r.codigo,descricao:r.descricao,blingProductId:text(p.id),nomeNoBling:text(p.nome),precoAtual:atual,precoNovo:r.preco,status};
   });
   const resumo={
    total:result.length,
    naoEncontrados:result.filter(r=>r.status==="nao_encontrado").length,
    jaIguais:result.filter(r=>r.status==="ja_igual").length,
    vaiMudar:result.filter(r=>r.status==="vai_mudar").length,
   };
   return NextResponse.json({ok:true,resumo,itens:result});
  }

  if(body.action==="test"){
   const codigo=text(body.codigo);
   if(!codigo)return NextResponse.json({error:"Informe o código para testar."},{status:400});
   const row=rows.find(r=>r.codigo===codigo);
   if(!row)return NextResponse.json({error:"Código não está na planilha."},{status:400});
   const foundMap=await lookupByCodigos([codigo]);
   const product=foundMap.get(codigo);
   if(!product)return NextResponse.json({error:"Código não encontrado no Bling."},{status:404});
   const before=record((await blingApi(`/produtos/${text(product.id)}`)).data);
   const after=await setPrice(text(product.id),row.preco);
   const reread=record((await blingApi(`/produtos/${text(product.id)}`)).data);
   await logAudit({user:user.name,action:"products.update_bling_prices_pdv_test",detail:`teste ${codigo}: ${before.preco} → ${reread.preco}`});
   return NextResponse.json({ok:true,before,afterWrite:after,reread});
  }

  if(body.action==="apply"){
   const items=Array.isArray(body.items)?body.items:[];
   if(!items.length)return NextResponse.json({error:"Informe os itens (já resolvidos pelo preview)."},{status:400});
   if(items.length>15)return NextResponse.json({error:"Máximo de 15 itens por chamada (limite de sub-requisições do Worker)."},{status:400});

   const updated:{codigo:string;precoAntes:number;precoDepois:number}[]=[];
   const failed:{codigo:string;error:string}[]=[];
   for(const item of items){
    const id=text(item.blingProductId),codigo=text(item.codigo),preco=money(num(item.preco));
    if(!id||!codigo||!(preco>0)){failed.push({codigo,error:"Dados incompletos."});continue}
    let tentativas=0,ok=false,lastError="";
    while(tentativas<3&&!ok){
     tentativas++;
     try{
      const before=await setPrice(id,preco);
      if(text(before.codigo)!==codigo){failed.push({codigo,error:`SKU do produto no Bling é "${text(before.codigo)}" — preço já gravado, confira manualmente.`});ok=true;break}
      updated.push({codigo,precoAntes:num(before.preco),precoDepois:preco});
      ok=true;
     }catch(error){
      lastError=error instanceof Error?error.message:"erro desconhecido";
      if(/429|limite de requisi/i.test(lastError))await sleep(1500*tentativas);
      else break;
     }
    }
    if(!ok&&tentativas>=3)failed.push({codigo,error:lastError||"falhou após 3 tentativas"});
    await sleep(350); // ~3 req/s pro Bling
   }

   await logAudit({user:user.name,action:"products.update_bling_prices_pdv_apply",detail:`${updated.length} atualizado(s)${failed.length?` · falhou: ${failed.map(f=>`${f.codigo} (${f.error})`).join(", ")}`:""}`});
   return NextResponse.json({ok:true,updated,failed});
  }

  if(body.action==="applyReal"){
   // Mesma lógica do "apply", mas pros 48 "não encontrados" do preview cujo código real no Bling
   // tem zeros à esquerda (ou, em 1 caso, é "10-3001" — "out/01" era autoformatação de data do
   // Excel) que a planilha não tinha. Resolve o blingProductId pelo código REAL antes de gravar.
   const items2=Array.isArray(body.items)?body.items as {codigoOriginal:string;codigoReal:string;precoNovo:number}[]:[];
   if(!items2.length)return NextResponse.json({error:"Informe os itens com codigoReal."},{status:400});
   if(items2.length>(body.resolveOnly?100:15))return NextResponse.json({error:`Máximo de ${body.resolveOnly?100:15} itens por chamada.`},{status:400});

   const foundMap=await lookupByCodigos(items2.map(i=>i.codigoReal));
   if(body.resolveOnly){
    return NextResponse.json({ok:true,resolved:items2.map(i=>{const p=foundMap.get(i.codigoReal);return{codigoOriginal:i.codigoOriginal,codigoReal:i.codigoReal,productId:p?text(p.id):"",precoAtual:p?num(p.preco):0}})});
   }
   const updated2:{codigoOriginal:string;codigoReal:string;precoAntes:number;precoDepois:number}[]=[];
   const failed2:{codigoOriginal:string;error:string}[]=[];
   for(const item of items2){
    const product=foundMap.get(item.codigoReal);
    const preco=money(num(item.precoNovo));
    if(!product||!(preco>0)){failed2.push({codigoOriginal:item.codigoOriginal,error:product?"Preço inválido.":"Código real não encontrado no Bling."});continue}
    let tentativas=0,ok=false,lastError="";
    while(tentativas<3&&!ok){
     tentativas++;
     try{
      const before=await setPrice(text(product.id),preco);
      updated2.push({codigoOriginal:item.codigoOriginal,codigoReal:item.codigoReal,precoAntes:num(before.preco),precoDepois:preco});
      ok=true;
     }catch(error){
      lastError=error instanceof Error?error.message:"erro desconhecido";
      if(/429|limite de requisi/i.test(lastError))await sleep(1500*tentativas);
      else break;
     }
    }
    if(!ok&&tentativas>=3)failed2.push({codigoOriginal:item.codigoOriginal,error:lastError||"falhou após 3 tentativas"});
    await sleep(350);
   }

   await logAudit({user:user.name,action:"products.update_bling_prices_pdv_apply_real",detail:`${updated2.length} atualizado(s) por código real${failed2.length?` · falhou: ${failed2.map(f=>`${f.codigoOriginal} (${f.error})`).join(", ")}`:""}`});
   return NextResponse.json({ok:true,updated:updated2,failed:failed2});
  }

  if(body.action==="matchall"){
   // Investigativo, só leitura: o Bling não tem busca por texto parcial em /produtos (testado:
   // "pesquisa"/"criterio" são ignorados, "nome" exige igualdade exata) — então pagina o catálogo
   // inteiro uma vez e casa os "não encontrados" do preview por sobreposição de palavras com a
   // descrição da planilha, devolvendo os 3 melhores candidatos de cada um pra conferência manual.
   const norm=(s:string)=>s.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/[^A-Z0-9 ]/g," ");
   const stop=new Set(["DE","DA","DO","E","PARA","COM","1","5L","500ML","1","240ML","1L","240G"]);
   const tokens=(s:string)=>[...new Set(norm(s).split(/\s+/).filter(t=>t.length>=3&&!stop.has(t)))];

   const catalog:AnyRecord[]=[];
   for(let page=1;page<=40;page++){
    const batch=list((await blingApi(`/produtos?pagina=${page}&limite=100`)).data).map(record);
    catalog.push(...batch);
    if(batch.length<100)break;
   }
   const catalogTokens=catalog.map(p=>({id:text(p.id),codigo:text(p.codigo),nome:text(p.nome),preco:num(p.preco),tokens:tokens(text(p.nome))}));

   const alvos=rows.filter(r=>list(body.codigos).length?list(body.codigos).map(text).includes(r.codigo):true);
   const resultado=alvos.map(r=>{
    const wanted=tokens(r.descricao);
    const scored=catalogTokens.map(c=>({...c,score:c.tokens.filter(t=>wanted.includes(t)).length})).filter(c=>c.score>0);
    scored.sort((a,b)=>b.score-a.score);
    return {codigo:r.codigo,descricao:r.descricao,candidatos:scored.slice(0,3).map(c=>({codigo:c.codigo,nome:c.nome,preco:c.preco,score:c.score}))};
   });
   return NextResponse.json({ok:true,totalCatalogo:catalog.length,resultado});
  }

  if(body.action==="storeSync"){
   // "bling-precos-pdv.csv" é o preço da Loja PDV — um vínculo /produtos/lojas separado do campo
   // "preco" base do produto (já corrigido pelas outras ações), e some desatualizado mesmo depois
   // de corrigir o base. apply:false só lê e compara; apply:true grava só quando já existe vínculo
   // (nunca cria — criar um vínculo novo poderia publicar o produto na loja, mesmo risco já
   // documentado em price-from-nfe).
   const PDV_LOJA_ID="205094285";
   const items3=Array.isArray(body.items)?body.items as {codigo:string;productId:string;precoNovo:number}[]:[];
   if(!items3.length)return NextResponse.json({error:"Informe os itens (codigo, productId, precoNovo)."},{status:400});
   const apply=!!body.apply;
   const maxItems=apply?20:30; // apply custa 2 sub-requisições por item (GET + PUT), preview só 1
   if(items3.length>maxItems)return NextResponse.json({error:`Máximo de ${maxItems} itens por chamada.`},{status:400});

   const resultado:{codigo:string;status:string;precoAntes?:number;precoDepois?:number;error?:string}[]=[];
   for(const item of items3){
    const codigo=text(item.codigo),productId=text(item.productId),precoNovo=money(num(item.precoNovo));
    if(!codigo||!productId||!(precoNovo>0)){resultado.push({codigo,status:"erro",error:"Dados incompletos."});continue}
    let tentativas=0,ok=false,lastError="";
    while(tentativas<3&&!ok){
     tentativas++;
     try{
      const links=list((await blingApi(`/produtos/lojas?idProduto=${productId}&idLoja=${PDV_LOJA_ID}`)).data).map(record);
      const existing=links.find(l=>text(record(l.loja).id)===PDV_LOJA_ID);
      if(!existing){resultado.push({codigo,status:"sem_vinculo"});ok=true;break}
      const atual=num(existing.preco);
      if(Math.abs(atual-precoNovo)<0.005){resultado.push({codigo,status:"ja_igual",precoAntes:atual});ok=true;break}
      if(!apply){resultado.push({codigo,status:"vai_mudar",precoAntes:atual,precoDepois:precoNovo});ok=true;break}
      await blingApi(`/produtos/lojas/${text(existing.id)}`,{method:"PUT",body:JSON.stringify({idProdutoLoja:text(existing.id),codigo:text(existing.codigo)||codigo,preco:precoNovo,precoPromocional:num(existing.precoPromocional),produto:{id:Number(productId)},loja:{id:Number(PDV_LOJA_ID)}})});
      resultado.push({codigo,status:"atualizado",precoAntes:atual,precoDepois:precoNovo});
      ok=true;
     }catch(error){
      lastError=error instanceof Error?error.message:"erro desconhecido";
      if(/429|limite de requisi/i.test(lastError))await sleep(1500*tentativas);
      else break;
     }
    }
    if(!ok&&tentativas>=3)resultado.push({codigo,status:"erro",error:lastError||"falhou após 3 tentativas"});
    await sleep(350);
   }
   if(apply)await logAudit({user:user.name,action:"products.update_bling_prices_pdv_store_sync",detail:`${resultado.filter(r=>r.status==="atualizado").length} atualizado(s) na Loja PDV`});
   return NextResponse.json({ok:true,resultado});
  }

  if(body.action==="storeDebug"){
   // Investigativo: PUT em /produtos/lojas/{id} está voltando "erro ao validar os dados
   // recebidos" pra maioria dos itens — inspeciona o vínculo cru e a resposta completa do
   // Bling (não só a mensagem resumida que blingApi joga fora) pra achar o campo problemático.
   const PDV_LOJA_ID="205094285";
   const productId=text(body.productId);
   const links=list((await blingApi(`/produtos/lojas?idProduto=${productId}&idLoja=${PDV_LOJA_ID}`)).data).map(record);
   const existing=links.find(l=>text(record(l.loja).id)===PDV_LOJA_ID);
   if(!existing)return NextResponse.json({ok:true,links,existing:null});
   const payload={idProdutoLoja:text(existing.id),codigo:text(existing.codigo)||text(body.codigo),preco:money(num(body.precoNovo)),precoPromocional:num(existing.precoPromocional),produto:{id:Number(productId)},loja:{id:Number(PDV_LOJA_ID)}};
   const response=await blingFetch(`/produtos/lojas/${text(existing.id)}`,{method:"PUT",body:JSON.stringify(payload)});
   const rawBody=await response.json().catch(()=>({}));
   return NextResponse.json({ok:true,existing,payload,status:response.status,rawBody});
  }

  if(body.action==="canais"){
   // Investigativo, só leitura: lista os canais de venda cadastrados no Bling pra achar o id
   // da "Loja PDV" — o preço exibido ali é um vínculo /produtos/lojas separado do campo "preco"
   // base do produto, e fica desatualizado mesmo depois de corrigir o preço base.
   const canais=list((await blingApi("/canais-venda?pagina=1&limite=100")).data).map(record).map(c=>({id:text(c.id),descricao:text(c.descricao),tipo:text(c.tipo)}));
   return NextResponse.json({ok:true,canais});
  }

  return NextResponse.json({error:"Use action \"preview\", \"test\", \"search\" ou \"apply\"."},{status:400});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Não foi possível atualizar os preços no Bling."},{status:500})}
}
