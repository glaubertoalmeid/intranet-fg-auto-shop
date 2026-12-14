// Backup lógico das tabelas do Supabase de produção (fg-auto-shop), via REST (service role).
// Lê .dev.vars na raiz do projeto (mesmas credenciais do dev local — não é um segredo novo)
// e nunca imprime a chave em stdout. Grava um dump JSON por tabela + um MANIFEST.json com
// contagem de linhas e sha256 de cada um, pra permitir verificar o backup sem reabrir os
// dados sensíveis.
//
// Uso: node scripts/backup-supabase.mjs
// Saída: backups/supabase-<timestamp>/ (pasta já no .gitignore — nunca comitar)
import {readFileSync, writeFileSync, mkdirSync} from "node:fs";
import {createHash} from "node:crypto";

const projectRoot = process.cwd();
const devVars = readFileSync(`${projectRoot}/.dev.vars`, "utf8");
const env = Object.fromEntries(
  devVars.split("\n").map(l=>l.trim()).filter(l=>l && !l.startsWith("#"))
    .map(l=>{const i=l.indexOf("=");return [l.slice(0,i),l.slice(i+1).replace(/^"|"$/g,"")]})
);
const SUPABASE_URL = env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if(!SUPABASE_URL||!SUPABASE_SERVICE_ROLE_KEY) throw new Error("SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY não encontrados em .dev.vars");

// Atualize esta lista se criar uma tabela nova no Supabase (ver CLAUDE.md > "Two databases, mid-migration").
// purchase_history/stock_intelligence_config adicionadas na Sprint 02 (autorização condicionada
// de implantação, item 6: "incluir as novas tabelas no procedimento de backup") — só existem em
// produção depois que a migração 20261214000000_sprint02_estoque_inteligente.sql for aplicada;
// até lá, o loop abaixo pula uma tabela ausente (404) em vez de abortar o backup inteiro.
const tables = ["cmv_sales","suppliers","products","purchase_orders","purchase_order_items","cmv_margin_config","product_settings","ad_spend","competitor_listings","action_plan","bling_expenses","cmv_occurrences","purchase_history","stock_intelligence_config"];

const stamp = new Date().toISOString().replace(/[:.]/g,"-");
const outDir = `${projectRoot}/backups/supabase-${stamp}`;
mkdirSync(outDir, {recursive:true});

const manifest = {generated_at:new Date().toISOString(), tables:{}};

async function fetchAll(table){
  const pageSize=1000;
  let offset=0, all=[];
  while(true){
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=*`, {
      headers:{
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        Range: `${offset}-${offset+pageSize-1}`,
        Prefer: "count=exact",
      },
    });
    if(!r.ok && r.status!==206) throw new Error(`${table}: HTTP ${r.status} ${await r.text()}`);
    const rows = await r.json();
    all = all.concat(rows);
    if(rows.length < pageSize) break;
    offset += pageSize;
  }
  return all;
}

for(const table of tables){
  let rows;
  try{
    rows = await fetchAll(table);
  }catch(error){
    // Tabela ainda não existe em produção (ex.: purchase_history/stock_intelligence_config
    // antes da migração Sprint 02 ser aplicada) — registra no manifest e segue pras demais,
    // em vez de abortar o backup inteiro por causa de UMA tabela ausente.
    manifest.tables[table] = {error: error instanceof Error ? error.message : String(error)};
    console.log(`${table}: FALHOU (${manifest.tables[table].error}) — pulando.`);
    continue;
  }
  const json = JSON.stringify(rows, null, 0);
  writeFileSync(`${outDir}/${table}.json`, json, "utf8");
  const sha256 = createHash("sha256").update(json).digest("hex");
  manifest.tables[table] = {rows: rows.length, bytes: Buffer.byteLength(json), sha256, file: `${table}.json`};
  console.log(`${table}: ${rows.length} linha(s), ${Buffer.byteLength(json)} bytes, sha256=${sha256.slice(0,16)}...`);
}

writeFileSync(`${outDir}/MANIFEST.json`, JSON.stringify(manifest, null, 2), "utf8");
console.log(`\nBackup completo em: ${outDir}`);
