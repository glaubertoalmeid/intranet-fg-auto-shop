import {test} from "node:test";
import assert from "node:assert/strict";
import {verifyOpenClawRequest,identifyOpenClawAgent,isAllowedOpenClawAgent} from "../lib/openclaw.ts";

/** FG-CL-005 Entrega 2.1-validação, item 2 — "Demonstrar que a identidade auditável do agente
 *  está vinculada à autenticação e não apenas a uma allow-list de nomes enviados pelo cliente."
 *  Estes testes demonstram as DUAS situações reais, sem provisionar nenhum segredo de verdade:
 *  1) sem segredo dedicado por agente configurado (estado de produção hoje) — identidade NÃO é
 *     garantida pela autenticação, só restringida pela allow-list; identifyOpenClawAgent sinaliza
 *     isso com viaDedicatedCredential:false e agent:null.
 *  2) com segredo dedicado configurado (preparado no código, não provisionado em produção) — a
 *     identidade vem SÓ do Bearer usado, nunca do corpo da requisição. */

const SHARED="segredo-compartilhado-openclaw-com-32-caracteres-ou-mais";
const PANTERA_KEY="segredo-so-do-pantera-com-32-caracteres-ou-mais-tambem";
const BARRIGA_KEY="segredo-so-do-senhor-barriga-com-32-caracteres-ou-mais";

function withEnv(agentKeys,fn){
 const prevShared=globalThis.__OPENCLAW_API_KEY__;
 const prevAgents=globalThis.__OPENCLAW_AGENT_KEYS__;
 globalThis.__OPENCLAW_API_KEY__=SHARED;
 globalThis.__OPENCLAW_AGENT_KEYS__=agentKeys;
 try{return fn()}finally{globalThis.__OPENCLAW_API_KEY__=prevShared;globalThis.__OPENCLAW_AGENT_KEYS__=prevAgents;}
}

function reqWithBearer(token){
 return new Request("https://example.test/x",{headers:token!=null?{authorization:`Bearer ${token}`}:{}});
}

test("identifyOpenClawAgent: SEM segredo dedicado configurado (estado de produção hoje) — Bearer compartilhado autentica, mas NÃO prova qual agente é",()=>{
 withEnv({},()=>{
  const identity=identifyOpenClawAgent(reqWithBearer(SHARED));
  assert.equal(identity.authenticated,true);
  assert.equal(identity.agent,null);
  assert.equal(identity.viaDedicatedCredential,false);
 });
});

test("identifyOpenClawAgent: COM segredo dedicado configurado — identidade vem só do Bearer, nunca do corpo",()=>{
 withEnv({pantera:PANTERA_KEY,senhor_barriga:BARRIGA_KEY},()=>{
  const identity=identifyOpenClawAgent(reqWithBearer(PANTERA_KEY));
  assert.equal(identity.authenticated,true);
  assert.equal(identity.agent,"pantera");
  assert.equal(identity.viaDedicatedCredential,true);
 });
});

test("identifyOpenClawAgent: segredo dedicado de um agente nunca autentica como outro agente",()=>{
 withEnv({pantera:PANTERA_KEY,senhor_barriga:BARRIGA_KEY},()=>{
  const identity=identifyOpenClawAgent(reqWithBearer(BARRIGA_KEY));
  assert.equal(identity.agent,"senhor_barriga");
  assert.notEqual(identity.agent,"pantera");
 });
});

test("identifyOpenClawAgent: com segredos dedicados configurados, o Bearer compartilhado ainda funciona (modo de transição) mas sem identidade garantida",()=>{
 withEnv({pantera:PANTERA_KEY,senhor_barriga:BARRIGA_KEY},()=>{
  const identity=identifyOpenClawAgent(reqWithBearer(SHARED));
  assert.equal(identity.authenticated,true);
  assert.equal(identity.viaDedicatedCredential,false);
  assert.equal(identity.agent,null);
 });
});

test("identifyOpenClawAgent: token que não bate com nenhum segredo (dedicado ou compartilhado) não autentica",()=>{
 withEnv({pantera:PANTERA_KEY},()=>{
  const identity=identifyOpenClawAgent(reqWithBearer("token-qualquer-que-ninguem-reconhece-32-caracteres"));
  assert.equal(identity.authenticated,false);
  assert.equal(identity.agent,null);
 });
});

test("identifyOpenClawAgent: sem header Authorization nenhum não autentica",()=>{
 withEnv({},()=>{
  const identity=identifyOpenClawAgent(reqWithBearer(null));
  assert.equal(identity.authenticated,false);
 });
});

test("identifyOpenClawAgent: segredo de agente curto demais (<32 caracteres) é ignorado — nunca autentica por credencial dedicada fraca",()=>{
 withEnv({pantera:"curto-demais"},()=>{
  const identity=identifyOpenClawAgent(reqWithBearer("curto-demais"));
  assert.equal(identity.authenticated,false); // nem compartilhado nem dedicado bate
 });
});

test("verifyOpenClawRequest (GET, só-leitura): continua funcionando igual, independente de segredos dedicados existirem ou não",()=>{
 withEnv({pantera:PANTERA_KEY},()=>{
  assert.equal(verifyOpenClawRequest(reqWithBearer(SHARED)),true);
  assert.equal(verifyOpenClawRequest(reqWithBearer("errado")),false);
 });
});

test("isAllowedOpenClawAgent: continua restringindo a allow-list no modo sem credencial dedicada",()=>{
 assert.equal(isAllowedOpenClawAgent("pantera"),true);
 assert.equal(isAllowedOpenClawAgent("agente_inventado"),false);
});
