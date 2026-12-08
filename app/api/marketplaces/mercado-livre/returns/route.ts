import {NextResponse} from "next/server";
import {requirePermission} from "../../../../../lib/auth";
import {getMercadoLivreConfig,mercadoLivreFetch} from "../../../../../lib/mercado-livre";
import {mapMlClaimReturn,isMlClaimAReturn} from "../../../../../lib/returns-mapping";

type AnyRecord=Record<string,unknown>;
const record=(v:unknown):AnyRecord=>v&&typeof v==="object"&&!Array.isArray(v)?v as AnyRecord:{};
const text=(v:unknown)=>String(v??"").trim();

class Budget{spent=0;constructor(private cap:number){}get ok(){return this.spent<this.cap}use(){this.spent++}}

// DEV-01 (FG-CL-004, Missão 2) — leitura de reclamações/devoluções do Mercado Livre.
// Endpoints confirmados na documentação oficial (developers.mercadolivre.com.br, não um
// palpite): GET /post-purchase/v1/claims/{claim_id} (detalhe da reclamação) e
// GET /post-purchase/v2/claims/{claim_id}/returns (detalhe da devolução associada).
//
// Limitação real, não contornável por este código: a documentação atual do Mercado Livre NÃO
// expõe nenhum endpoint de BUSCA de claims por vendedor (o antigo /v1/claims/search aparece só
// em referências de terceiros/legado, não na doc atual). O caminho oficial recomendado pelo
// próprio ML pra descobrir reclamações novas é o feed de notificações (tópico "claims"), e a
// rota de webhook já existente (app/api/marketplaces/mercado-livre/notifications/route.ts) hoje
// só confirma recebimento (200) sem processar nada — não foi alterada aqui (fora do escopo
// "sem escrita" desta missão; processar webhook é mudança de comportamento em produção que
// merece sua própria homologação). Por isso esta rota só resolve claim_id's já conhecidos
// (vindos de um canal externo, ex. painel do ML, até o feed ser processado) — não há como
// listar "todas as devoluções abertas do vendedor" hoje sem isso.
export async function GET(request:Request){
 try{
  await requirePermission("relatorios_cmv");
  const url=new URL(request.url);
  const config=await getMercadoLivreConfig();
  if(!config.mlUserId)return NextResponse.json({ok:false,error:"Mercado Livre não conectado."},{status:400});

  const expectedSellerId=url.searchParams.get("expectedSellerId");
  if(expectedSellerId&&expectedSellerId!==config.mlUserId){
   return NextResponse.json({ok:false,error:"Identidade do vendedor não confere com o esperado.",identityMismatch:[`sellerId esperado=${expectedSellerId}, conectado=${config.mlUserId}`]},{status:409});
  }

  const claimIds=(url.searchParams.get("claimIds")||"").split(",").map(s=>s.trim()).filter(Boolean);
  if(!claimIds.length){
   return NextResponse.json({
    ok:true,
    coverage:{
     platform:"mercado_livre",account_id:config.mlUserId,status:"unavailable",open_returns_total:null,
     source:"post-purchase/v1/claims/{id} + v2/claims/{id}/returns",window:null,
     limitations:["Nenhum claimId informado. Não existe, na documentação atual do Mercado Livre, um endpoint de busca de claims por vendedor — passe claimIds=<id1,id2,...> vindos do feed de notificações ou do painel do ML."],
    },
    cases:[],
   });
  }

  const budget=new Budget(Math.min(30,claimIds.length*2));
  const cases:AnyRecord[]=[];const failed:{claimId:string;error:string}[]=[];
  for(const claimId of claimIds){
   if(!budget.ok)break;
   try{
    budget.use();
    const claimResponse=await mercadoLivreFetch(`/post-purchase/v1/claims/${claimId}`);
    const claim=record(await claimResponse.json().catch(()=>({})));
    if(!claimResponse.ok)throw new Error(text(claim.message)||`claim ${claimId}: HTTP ${claimResponse.status}`);

    let ret:AnyRecord={};
    if(isMlClaimAReturn(claim)&&budget.ok){
     budget.use();
     const returnResponse=await mercadoLivreFetch(`/post-purchase/v2/claims/${claimId}/returns`);
     if(returnResponse.ok)ret=record(await returnResponse.json().catch(()=>({})));
    }

    cases.push(mapMlClaimReturn(claim,ret,config.mlUserId,claimId));
   }catch(error){failed.push({claimId,error:error instanceof Error?error.message:"erro desconhecido"})}
  }

  return NextResponse.json({
   ok:true,
   coverage:{
    platform:"mercado_livre",account_id:config.mlUserId,
    status:"partial", // nunca "complete" aqui: é busca por ID conhecido, não varredura do vendedor inteiro
    open_returns_total:null,
    source:"post-purchase/v1/claims/{id} + v2/claims/{id}/returns",
    window:null,
    limitations:[
     "Consulta por claim_id conhecido, não varredura do vendedor — não há endpoint de busca por vendedor confirmado na documentação atual do Mercado Livre.",
     "Descoberta de novos claims depende do feed de notificações (tópico claims), ainda não processado pelo webhook existente.",
    ],
   },
   cases,
   failed,
  });
 }catch(error){return NextResponse.json({ok:false,error:error instanceof Error?error.message:"Não foi possível consultar reclamações no Mercado Livre."},{status:500})}
}
