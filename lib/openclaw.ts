/** FG-CL-005 Entrega 2 — contrato de integração com o OpenClaw (agentes Pantera e Senhor
 *  Barriga). Autenticação por segredo compartilhado em header Authorization, no mesmo
 *  espírito do webhook da Watidy (lib/watidy/pilot.ts `config()`), mas em header em vez de
 *  query string — o contrato aqui é novo, então usamos a convenção mais segura (query
 *  string vaza em log de acesso/proxy) em vez de replicar a Watidy por replicar.
 *
 *  Esta etapa só PREPARA o contrato: nenhum agente foi modificado na VPS, e o acesso só
 *  permite leitura de ocorrências e escrita de notas auditáveis (diagnóstico/sugestão) —
 *  nunca mudança de status comercial (ver app/api/integrations/openclaw/occurrences/route.ts). */
export function openClawConfig(){
 return (globalThis as typeof globalThis&{__OPENCLAW_API_KEY__?:string}).__OPENCLAW_API_KEY__||"";
}

function verifyOpenClawRequestToken(token:string):boolean{
 const secret=openClawConfig();
 if(!secret||secret.length<32)return false;
 return token===secret;
}

/** Verifica "Authorization: Bearer <segredo>". Exige segredo configurado com pelo menos
 *  32 caracteres (mesmo piso usado pelo webhook da Watidy) — nunca autentica contra um
 *  segredo vazio/curto, mesmo que o header também venha vazio por acidente. Usada por rotas
 *  só-leitura (GET), onde não importa QUAL agente está chamando — ver identifyOpenClawAgent
 *  para rotas que escrevem e precisam de identidade vinculada à autenticação. */
export function verifyOpenClawRequest(request:Request):boolean{
 const header=request.headers.get("authorization")||"";
 const prefix="Bearer ";
 if(!header.startsWith(prefix))return false;
 return verifyOpenClawRequestToken(header.slice(prefix.length));
}

/** FG-CL-005 Entrega 2.1 — lista de agentes autorizados, fixa no código (não um segredo —
 *  não provisionado via wrangler secret). Antes desta etapa, o campo `agent` do corpo da
 *  requisição era aceito como texto livre e só usado para rotular o histórico — qualquer
 *  chamador com o Bearer válido podia se identificar como qualquer nome. Adicionar um novo
 *  agente exige mudança de código revisada, não um campo de formulário. */
const ALLOWED_OPENCLAW_AGENTS=["pantera","senhor_barriga"];
export function isAllowedOpenClawAgent(agent:string):boolean{
 return ALLOWED_OPENCLAW_AGENTS.includes(agent.trim().toLowerCase());
}

/** FG-CL-005 Entrega 2.1-validação — segredos OPCIONAIS, um por agente
 *  (OPENCLAW_API_KEY_PANTERA, OPENCLAW_API_KEY_SENHOR_BARRIGA). Nenhum foi provisionado em
 *  produção nesta etapa (proibido pela OS: "não provisionar credenciais") — a função só lê o
 *  que já estiver configurado. Enquanto nenhum estiver configurado, o retorno é sempre {} e
 *  identifyOpenClawAgent cai no modo "segredo compartilhado + allow-list" de antes. */
function openClawAgentSecrets():Record<string,string>{
 const g=globalThis as typeof globalThis&{__OPENCLAW_AGENT_KEYS__?:Record<string,string|undefined>};
 const keys=g.__OPENCLAW_AGENT_KEYS__||{};
 const out:Record<string,string>={};
 for(const agent of ALLOWED_OPENCLAW_AGENTS){
  const key=keys[agent];
  if(key&&key.length>=32)out[agent]=key;
 }
 return out;
}

export interface OpenClawIdentity{authenticated:boolean;agent:string|null;viaDedicatedCredential:boolean}

/** Resolve quem está chamando A PARTIR SÓ DA AUTENTICAÇÃO — nunca do corpo da requisição.
 *  Usar esta função (não verifyOpenClawRequest + o campo `agent` do body) em qualquer rota que
 *  ESCREVE, pra que a identidade gravada no histórico/audit_log venha de uma prova real, não de
 *  um campo que o próprio chamador preenche.
 *
 *  - Se existir um segredo dedicado pra algum agente (OPENCLAW_API_KEY_<AGENTE>, ver
 *    openClawAgentSecrets) e o Bearer bater com ele, a identidade vem DAÍ —
 *    viaDedicatedCredential:true. Esse é o único modo em que a identidade está de fato
 *    vinculada à autenticação.
 *  - Caso contrário, cai no segredo compartilhado (OPENCLAW_API_KEY): autentica "é um chamador
 *    autorizado deste contrato", mas NÃO prova qual agente — viaDedicatedCredential:false e
 *    agent:null. Quem chama precisa então aceitar o `agent` do corpo, restrito à allow-list
 *    (isAllowedOpenClawAgent) — modo transitório, documentado como tal no CONTRATO-OPENCLAW.md
 *    e no relatório de fechamento, não apresentado como identidade vinculada à autenticação. */
export function identifyOpenClawAgent(request:Request):OpenClawIdentity{
 const header=request.headers.get("authorization")||"";
 const prefix="Bearer ";
 if(!header.startsWith(prefix))return {authenticated:false,agent:null,viaDedicatedCredential:false};
 const token=header.slice(prefix.length);
 for(const [agent,secret] of Object.entries(openClawAgentSecrets())){
  if(token===secret)return {authenticated:true,agent,viaDedicatedCredential:true};
 }
 if(verifyOpenClawRequestToken(token))return {authenticated:true,agent:null,viaDedicatedCredential:false};
 return {authenticated:false,agent:null,viaDedicatedCredential:false};
}

/** Protege contra duplicidade: o mesmo agente reenviando a nota idêntica mais recente
 *  (reentrega de fila, retry de rede etc.) não deve virar uma segunda entrada no histórico.
 *  Só compara com a ÚLTIMA entrada — notas antigas iguais (ex.: recorrência real, dias depois)
 *  continuam sendo registradas normalmente. */
export function isDuplicateOpenClawNote(history:unknown,agent:string,noteText:string):boolean{
 const entries=Array.isArray(history)?history as {by?:unknown;note?:unknown}[]:[];
 const last=entries[entries.length-1];
 if(!last)return false;
 return last.by===`openclaw:${agent}`&&last.note===noteText;
}
