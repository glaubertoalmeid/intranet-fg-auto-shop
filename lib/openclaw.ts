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

/** Verifica "Authorization: Bearer <segredo>". Exige segredo configurado com pelo menos
 *  32 caracteres (mesmo piso usado pelo webhook da Watidy) — nunca autentica contra um
 *  segredo vazio/curto, mesmo que o header também venha vazio por acidente. */
export function verifyOpenClawRequest(request:Request):boolean{
 const secret=openClawConfig();
 if(!secret||secret.length<32)return false;
 const header=request.headers.get("authorization")||"";
 const prefix="Bearer ";
 if(!header.startsWith(prefix))return false;
 return header.slice(prefix.length)===secret;
}

/** FG-CL-005 Entrega 2.1 — lista de agentes autorizados, fixa no código (não um segredo —
 *  não provisionado via wrangler secret). Antes desta etapa, o campo `agent` do corpo da
 *  requisição era aceito como texto livre e só usado para rotular o histórico — qualquer
 *  chamador com o Bearer válido podia se identificar como qualquer nome. Agora a identidade
 *  é vinculada à autenticação: o Bearer só prova "é um chamador autorizado do contrato
 *  OpenClaw", a allow-list abaixo é quem decide quais identidades esse chamador pode assumir.
 *  Adicionar um novo agente exige mudança de código revisada, não um campo de formulário. */
const ALLOWED_OPENCLAW_AGENTS=["pantera","senhor_barriga"];
export function isAllowedOpenClawAgent(agent:string):boolean{
 return ALLOWED_OPENCLAW_AGENTS.includes(agent.trim().toLowerCase());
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
