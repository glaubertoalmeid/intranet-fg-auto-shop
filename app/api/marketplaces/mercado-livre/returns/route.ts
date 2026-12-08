import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {getMercadoLivreConfig,mercadoLivreFetch} from "../../../../../lib/mercado-livre";
import {mapMlClaimReturn,isMlClaimAReturn} from "../../../../../lib/returns-mapping";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const list=(v:unknown)=>Array.isArray(v)?v:[];
const text=(v:unknown)=>String(v??"").trim();
const num=(v:unknown)=>Number(v)||0;

class Budget{spent=0;constructor(private cap:number){}get ok(){return this.spent<this.cap}use(){this.spent++}}

// DEV-01 (FG-CL-004, Missão 2) — leitura de reclamações/devoluções do Mercado Livre.
//
// CORREÇÃO (revisão ChatGPT Work, 08/12/2026): a entrega anterior desta rota concluiu que não
// havia endpoint de busca de claims por vendedor na documentação do ML. Essa conclusão estava
// ERRADA — o GPT Work apontou corretamente GET /post-purchase/v1/claims/search, confirmado aqui
// via leitura direta da doc oficial (developers.mercadolivre.com.br/pt_br/produto-consulta-de-
// usuarios/gerenciar-reclamacoes, seção "Buscar reclamações"). Endpoints usados agora:
// - GET /post-purchase/v1/claims/search?players.user_id=...&players.role=respondent&status=...
//   (descoberta automática, paginada via offset/limit, total real em paging.total)
// - GET /post-purchase/v1/claims/{claim_id}      (consulta por id conhecido, preservada)
// - GET /post-purchase/v2/claims/{claim_id}/returns (detalhe da devolução associada a um claim)
//
// Regras de validação da doc (violá-las dá HTTP 400 no provedor, não neste código):
// offset+limit deve ser < 10000; limit máximo 100 (default 30); status aceita "opened"/"closed".
// O feed de notificações (tópico "claims") continua como mecanismo COMPLEMENTAR para latência
// menor entre a abertura do claim e sua descoberta — não processado aqui (webhook
// app/api/marketplaces/mercado-livre/notifications/route.ts continua stub, fora de escopo: mudar
// o comportamento desse endpoint afeta produção e merece homologação própria).
//
// CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 1) — dois problemas na entrega anterior:
// 1. paging.total de claims/search SEM filtro de tipo contava QUALQUER reclamação (mediations,
//    fulfillment, ml_case, cancel_sale, cancel_purchase, change, service — não só devoluções),
//    e esse total era exposto como "open_returns_total". Agora a busca usa o filtro oficial
//    documentado type=return (campo "type" de claims/search), então paging.total passa a contar
//    só reclamações tipificadas como devolução pela própria API — não mais "reclamações de
//    qualquer natureza". Limitação conhecida e documentada abaixo: um claim do tipo "mediations"
//    que tenha uma devolução associada via related_entities, mas não esteja tipificado como
//    "return", não é capturado por esse filtro — não há como evitar isso sem escanear todo tipo
//    de claim, o que custaria o orçamento de sub-requisições sem necessidade na maioria dos casos.
// 2. coverage.status="complete" ignorava falhas de resolução por-claim (array `failed`) — agora
//    só é "complete" quando TODAS as páginas da busca foram cobertas E não houve nenhuma falha
//    de orçamento/resolução nem no caminho de descoberta nem no caminho de claimIds explícitos.
export async function GET(request:Request){
 try{
  await requirePermission("devolucoes");
  const url=new URL(request.url);
  const config=await getMercadoLivreConfig();
  if(!config.mlUserId)return NextResponse.json({ok:false,error:"Mercado Livre não conectado."},{status:400});

  const expectedSellerId=url.searchParams.get("expectedSellerId");
  if(expectedSellerId&&expectedSellerId!==config.mlUserId){
   return NextResponse.json({ok:false,error:"Identidade do vendedor não confere com o esperado.",identityMismatch:[`sellerId esperado=${expectedSellerId}, conectado=${config.mlUserId}`]},{status:409});
  }

  const status=url.searchParams.get("status")||"opened";
  const limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit"))||30));
  const offset=Math.max(0,Math.min(9999,Number(url.searchParams.get("offset"))||0));
  if(offset+limit>=10000)return NextResponse.json({ok:false,error:"offset+limit deve ser menor que 10000 (limite do Mercado Livre)."},{status:400});
  const dateFrom=url.searchParams.get("dateFrom");
  const dateTo=url.searchParams.get("dateTo");
  const explicitClaimIds=(url.searchParams.get("claimIds")||"").split(",").map(s=>s.trim()).filter(Boolean);

  const budget=new Budget(35);
  const byCaseKey=new Map<string,AnyRecord>();
  const failed:{claimId:string;error:string}[]=[];
  let discoveryTotal:number|null=null;
  let discoveryError:string|null=null;
  let discoveryIncomplete=false; // orçamento esgotou no meio da descoberta (search ok, mas nem todo claim resolvido)
  let claimsWithoutReturnSkipped=0;

  async function resolveClaim(claimId:string){
   if(byCaseKey.has(`mercado_livre:${config.mlUserId}:${claimId}`))return;
   if(!budget.ok)return;
   try{
    budget.use();
    const claimResponse=await mercadoLivreFetch(`/post-purchase/v1/claims/${claimId}`);
    const claim=record(await claimResponse.json().catch(()=>({})));
    if(!claimResponse.ok)throw new Error(text(claim.message)||`claim ${claimId}: HTTP ${claimResponse.status}`);

    // CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 10) — claimIds explícitos (query string)
    // não passam pelo filtro players.user_id+role=respondent da busca automática, então sem essa
    // checagem qualquer claimId (de outro vendedor, inclusive) seria aceito e exibido. Confirma
    // titularidade: o vendedor conectado precisa aparecer em players[] como role="respondent".
    const claimPlayers=list(claim.players).map(record);
    const ownsClaim=claimPlayers.some(p=>text(p.user_id)===config.mlUserId&&text(p.role)==="respondent");
    if(!ownsClaim){failed.push({claimId,error:`claim ${claimId} não pertence ao vendedor conectado (titularidade não confirmada).`});return}

    // Diferencia reclamação de devolução efetiva: um claim sem devolução associada não entra na
    // Central de Devoluções (ela mostra devoluções, não reclamações de qualquer natureza).
    if(!isMlClaimAReturn(claim)){claimsWithoutReturnSkipped++;return}

    let ret:AnyRecord={};
    if(budget.ok){
     budget.use();
     const returnResponse=await mercadoLivreFetch(`/post-purchase/v2/claims/${claimId}/returns`);
     if(returnResponse.ok)ret=record(await returnResponse.json().catch(()=>({})));
     else throw new Error(`devolução do claim ${claimId}: HTTP ${returnResponse.status}`);
    }else{
     discoveryIncomplete=true;
    }

    const mapped=mapMlClaimReturn(claim,ret,config.mlUserId,claimId);
    byCaseKey.set(mapped.case_key,mapped as unknown as AnyRecord);
   }catch(error){failed.push({claimId,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  // Descoberta automática via claims/search — acotada ao vendedor conectado (players.user_id +
  // players.role=respondent) e ao tipo "return" documentado (campo type de claims/search),
  // conforme a própria doc do ML recomenda para evitar consultas custosas/não acotadas
  // (status=opened sozinho é documentado como ineficiente). Com type=return, paging.total passa
  // a contar reclamações tipificadas como devolução, não reclamações de qualquer natureza — ver
  // nota no topo do arquivo sobre a limitação conhecida (mediations com related_entities=return).
  if(budget.ok){
   try{
    budget.use();
    const searchParams=new URLSearchParams({
     "players.user_id":config.mlUserId,
     "players.role":"respondent",
     type:"return",
     status,
     limit:String(limit),
     offset:String(offset),
     sort:"last_updated:desc",
    });
    if(dateFrom&&dateTo)searchParams.set("range",`last_updated:after:${dateFrom},before:${dateTo}`);
    const searchResponse=await mercadoLivreFetch(`/post-purchase/v1/claims/search?${searchParams.toString()}`);
    const searchBody=record(await searchResponse.json().catch(()=>({})));
    if(!searchResponse.ok)throw new Error(text(searchBody.message)||`HTTP ${searchResponse.status}`);
    const paging=record(searchBody.paging);
    discoveryTotal=num(paging.total);
    const claims=list(searchBody.data).map(record);
    for(const claim of claims){
     const claimId=text(claim.id);
     if(!claimId)continue;
     if(!budget.ok){discoveryIncomplete=true;continue}
     // Com o filtro type=return já aplicado no servidor, isMlClaimAReturn é só uma segunda
     // confirmação defensiva (não deveria nunca ser falsa aqui) — mantida pra nunca inflar a
     // lista de devoluções com algo que a própria mapeadora não reconheceria como devolução.
     if(!isMlClaimAReturn(claim)){claimsWithoutReturnSkipped++;continue}
     let ret:AnyRecord={};
     if(budget.ok){
      budget.use();
      const returnResponse=await mercadoLivreFetch(`/post-purchase/v2/claims/${claimId}/returns`);
      if(returnResponse.ok)ret=record(await returnResponse.json().catch(()=>({})));
      else{failed.push({claimId,error:`devolução do claim ${claimId}: HTTP ${returnResponse.status}`});continue}
     }else{discoveryIncomplete=true;continue}
     const mapped=mapMlClaimReturn(claim,ret,config.mlUserId,claimId);
     byCaseKey.set(mapped.case_key,mapped as unknown as AnyRecord);
    }
   }catch(error){discoveryError=error instanceof Error?error.message:"erro desconhecido na busca de reclamações"}
  }

  // claimIds explícitos continuam suportados — complementam a descoberta, nunca a substituem,
  // caso o chamador já tenha um id vindo do painel do ML ou de uma notificação ainda não
  // coberta pela janela de busca acima.
  for(const claimId of explicitClaimIds)await resolveClaim(claimId);

  const fetchedCount=byCaseKey.size;
  // "complete" exige: busca sem erro, todas as páginas cobertas (offset+limit>=total) e ZERO
  // lacunas — nem falhas de resolução por-claim (failed), nem truncamento por orçamento
  // (discoveryIncomplete). Antes, a conclusão de "completo" ignorava falhas em `failed`.
  const coverageStatus=discoveryError
   ?(fetchedCount>0?"partial":"unavailable")
   :(!discoveryIncomplete&&failed.length===0&&discoveryTotal!==null&&offset+limit>=discoveryTotal?"complete":"partial");

  const limitations:string[]=[];
  if(discoveryError)limitations.push(`Busca automática (claims/search) falhou: ${discoveryError}. Resultado abaixo é só o que veio de claimIds explícitos, se houver.`);
  if(discoveryIncomplete)limitations.push("Orçamento de sub-requisições desta execução esgotado antes de resolver todas as reclamações retornadas pela busca — resultado parcial.");
  if(failed.length)limitations.push(`${failed.length} reclamação(ões)/devolução(ões) não puderam ser confirmadas por erro de consulta — ver "failed". Não contam como cobertura completa.`);
  if(discoveryTotal!==null&&offset+limit<discoveryTotal)limitations.push(`Há mais devoluções do que esta página cobre (total=${discoveryTotal}, offset=${offset}, limit=${limit}) — pagine com offset maior.`);
  if(claimsWithoutReturnSkipped>0)limitations.push(`${claimsWithoutReturnSkipped} reclamação(ões) consultada(s) não eram devolução efetiva (outro tipo de reclamação) e foram excluídas desta lista.`);
  limitations.push("Filtro type=return não captura reclamações do tipo mediations que tenham uma devolução associada via related_entities sem estarem tipificadas como return — limitação conhecida da API, não deste código.");
  limitations.push("Feed de notificações (tópico claims) ainda não processado pelo webhook existente — pode haver atraso entre a abertura de um claim novo e sua aparição aqui, mitigado pela busca periódica via claims/search.");

  return NextResponse.json({
   ok:true,
   coverage:{
    platform:"mercado_livre",account_id:config.mlUserId,
    status:coverageStatus,
    open_returns_total:discoveryTotal,
    source:"post-purchase/v1/claims/search(type=return) + v1/claims/{id} + v2/claims/{id}/returns",
    window:dateFrom&&dateTo?{field:"last_updated",from:dateFrom,to:dateTo}:null,
    limitations,
   },
   cases:Array.from(byCaseKey.values()),
   failed,
   claims_without_return_skipped:claimsWithoutReturnSkipped,
   paging:{offset,limit,total:discoveryTotal},
  });
 }catch(error){
  // CORREÇÃO (revisão ChatGPT Work, 08/12/2026, item 7) — requirePermission lança um Response
  // (401/403) quando a sessão não está autenticada/autorizada; converter isso genericamente pra
  // 500 escondia a causa real (quirk documentado no CLAUDE.md para o app como um todo, mas aqui a
  // revisão pediu correção explícita e acotada a esta rota). Repassa o Response original intacto.
  if(error instanceof Response)return error;
  return NextResponse.json({ok:false,error:error instanceof Error?error.message:"Não foi possível consultar reclamações no Mercado Livre."},{status:500});
 }
}
