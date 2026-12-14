/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { syncSalesRange } from "../app/api/marketplaces/bling/cmv/route";
import { syncShopeeFees } from "../app/api/marketplaces/shopee/cmv-fees/route";
import { checkMlStatus } from "../app/api/marketplaces/mercado-livre/status-check/route";
import { processPendingPublishJobs } from "../lib/shopee-publish";
import { initPublishJobs } from "../lib/publish-jobs";
import { syncAllProducts } from "../lib/products";
import { syncPurchaseHistory } from "../lib/purchase-history";
import { runStockDetection } from "../app/api/stock-intelligence/detect/route";
import { restoreBlackPrices } from "../app/api/admin/restore-black-prices/route";
import { logAudit } from "../lib/audit";
import { coverageTag } from "../lib/cmv-client";
import { SEARCH_INDEX_KEY } from "../lib/fg-search-index";
import fgSearchCoreJs from "./fg-search/search-core.js?raw";
import fgSearchWidgetJs from "./fg-search/widget.js?raw";
import fgSearchWidgetCss from "./fg-search/widget.css?raw";

interface Env {
  WATIDY_TEST_PHONE?: string;
  WATIDY_WEBHOOK_SECRET?: string;
  WATIDY_API_TOKEN?: string;
  WATIDY_TEST_SEND_ENABLED?: string;
  WATIDY_PHONE_PATH?: string;
  WATIDY_IGNORE_BUSINESS_HOURS?: string;
  ASSETS: Fetcher;
  DB: D1Database;
  BUCKET: R2Bucket;
  OPENAI_API_KEY?: string;
  AI_ENCRYPTION_KEY?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  OPENCLAW_API_KEY?: string;
  OPENCLAW_API_KEY_PANTERA?: string;
  OPENCLAW_API_KEY_SENHOR_BARRIGA?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}

function bindGlobals(env: Env) {
  (globalThis as typeof globalThis & {__WATIDY__?: Record<string,string|undefined>}).__WATIDY__ = {WATIDY_TEST_PHONE:env.WATIDY_TEST_PHONE,WATIDY_WEBHOOK_SECRET:env.WATIDY_WEBHOOK_SECRET,WATIDY_API_TOKEN:env.WATIDY_API_TOKEN,WATIDY_TEST_SEND_ENABLED:env.WATIDY_TEST_SEND_ENABLED,WATIDY_PHONE_PATH:env.WATIDY_PHONE_PATH,WATIDY_IGNORE_BUSINESS_HOURS:env.WATIDY_IGNORE_BUSINESS_HOURS};
  (globalThis as typeof globalThis & { __FG_DB__?: D1Database }).__FG_DB__ = env.DB;
  (globalThis as typeof globalThis & { __FG_BUCKET__?: R2Bucket }).__FG_BUCKET__ = env.BUCKET;
  (globalThis as typeof globalThis & { __OPENAI_API_KEY__?: string }).__OPENAI_API_KEY__ = env.OPENAI_API_KEY;
  (globalThis as typeof globalThis & { __AI_ENCRYPTION_KEY__?: string }).__AI_ENCRYPTION_KEY__ = env.AI_ENCRYPTION_KEY;
  (globalThis as typeof globalThis & { __SUPABASE_URL__?: string }).__SUPABASE_URL__ = env.SUPABASE_URL;
  (globalThis as typeof globalThis & { __SUPABASE_SERVICE_ROLE_KEY__?: string }).__SUPABASE_SERVICE_ROLE_KEY__ = env.SUPABASE_SERVICE_ROLE_KEY;
  (globalThis as typeof globalThis & { __OPENCLAW_API_KEY__?: string }).__OPENCLAW_API_KEY__ = env.OPENCLAW_API_KEY;
  // Segredos OPCIONAIS por agente (Entrega 2.1-validação) — nenhum provisionado em produção
  // nesta etapa; undefined aqui é o estado esperado até Glauber decidir emitir credenciais
  // dedicadas (ver lib/openclaw.ts's identifyOpenClawAgent).
  (globalThis as typeof globalThis & { __OPENCLAW_AGENT_KEYS__?: Record<string,string|undefined> }).__OPENCLAW_AGENT_KEYS__ = {pantera:env.OPENCLAW_API_KEY_PANTERA,senhor_barriga:env.OPENCLAW_API_KEY_SENHOR_BARRIGA};
}

// Cinco crons distintos (ver dist do wrangler.json) pra cada um cair numa invocação
// própria do Worker, com seu próprio teto de 50 sub-requisições — rodar mais de um
// desses na MESMA invocação estouraria esse limite (cada um já usa até 42 sozinho).
const SALES_SYNC_CRON = "*/15 * * * *";
const SHOPEE_FEES_CRON = "5-59/15 * * * *";
const ML_STATUS_CRON = "10-59/15 * * * *";
const PUBLISH_JOBS_CRON = "12-59/15 * * * *";
// Estoque/custo/situação do catálogo (products.stock_physical etc.) — antes só atualizava
// via webhook do Bling (estoque.*/produto.*) ou clique manual em "Sincronizar"; sem os dois,
// o Radar/Necessidade de compra ficava comprando com base em estoque de dias atrás sem
// nenhum aviso. Duas vezes por hora é o bastante pra decisão de compra, sem pesar na API do Bling.
// Sprint 02 (Estoque Inteligente): este mesmo cron também sincroniza o histórico de compras
// (lib/purchase-history.ts) e roda a detecção de alertas de estoque (app/api/stock-
// intelligence/detect) logo em seguida — de carona, não um cron próprio (ver nota abaixo
// sobre o teto de 5 triggers do plano gratuito, já esgotado).
const PRODUCTS_SYNC_CRON = "17,47 * * * *";

// Encerramento da campanha Black Friday 2026 (01/12 00h00 America/Fortaleza = 03h00 UTC).
// Sem cron dedicado (o plano gratuito do Workers só permite 5 cron triggers, já todos
// ocupados) — em vez disso, toda invocação de qualquer um dos 5 crons acima, depois do
// corte, também checa se sobrou preço de Black Friday pra restaurar. restoreBlackPrices()
// já é barato (um SELECT só) quando não há nada pendente, e essa abordagem tenta de novo
// a cada ~15 min automaticamente se uma tentativa falhar — mais robusto que um disparo único.
const BLACK_FRIDAY_RESTORE_WINDOW_START = Date.parse("2026-12-01T03:00:00Z");
const BLACK_FRIDAY_RESTORE_WINDOW_END = Date.parse("2026-12-08T00:00:00Z");

async function runScheduledSync(cron: string) {
  const today = new Date().toISOString().slice(0, 10);
  try {
    if (cron === SALES_SYNC_CRON) {
      // Janela curta: o próprio syncSalesRange pula quem já está sincronizado, então uma
      // janela de poucos dias é suficiente pra pegar pedidos novos a cada 15 minutos.
      const from = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
      try {
        const result = await syncSalesRange(from, today);
        // Loga sempre (não só quando há venda nova/falha) — a Central de Rentabilidade usa
        // este registro como "última execução bem-sucedida" por fonte; gatear o log fazia
        // a maioria das execuções de 15 em 15 min (sem nada novo) parecer "nunca rodou".
        // coverageTag (lib/cmv-client.ts) conta registros que falharam, não só truncamento —
        // uma execução com falhas nunca é marcada como cobertura completa.
        const coverage = coverageTag({ truncated: result.truncated, failedCount: result.failed.length });
        await logAudit({ user: "Automático (cron)", action: "cmv.sync", target: `${from}..${today}`, detail: `${result.newSales} venda(s) nova(s), ${result.items} item(ns)${result.failed.length ? ` · falhou: ${result.failed.map(f => f.saleId).join(", ")}` : ""} ${coverage}` });
      } catch (error) {
        await logAudit({ user: "Automático (cron)", action: "cmv.sync_error", target: "bling", detail: error instanceof Error ? error.message : "erro desconhecido" });
      }
    } else if (cron === SHOPEE_FEES_CRON) {
      // Janela mais larga: a Shopee só fecha a comissão/repasse dias depois da venda (após
      // a entrega e a janela de devolução), então isso reprocessa pendentes até resolver.
      // Também é aqui que cancelamento/devolução na Shopee é detectado (o Bling não reflete).
      const from = new Date(Date.now() - 31 * 86400000).toISOString().slice(0, 10);
      try {
        const result = await syncShopeeFees(from, today);
        const coverage = coverageTag({ truncated: result.truncated, failedCount: result.failed.length });
        await logAudit({ user: "Automático (cron)", action: "cmv.shopee_fees_sync", target: `${from}..${today}`, detail: `${result.updated} pedido(s) atualizados${result.cancelled ? ` · ${result.cancelled} cancelado(s) na Shopee` : ""}${result.failed.length ? ` · falhou: ${result.failed.map(f => f.orderSn).join(", ")}` : ""} ${coverage}` });
      } catch (error) {
        await logAudit({ user: "Automático (cron)", action: "cmv.sync_error", target: "shopee", detail: error instanceof Error ? error.message : "erro desconhecido" });
      }
    } else if (cron === ML_STATUS_CRON) {
      // Confere status real no Mercado Livre (o Bling também não reflete cancelamento
      // feito do lado do ML) — só roda uma vez por pedido (status_checked).
      const from = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
      try {
        const result = await checkMlStatus(from, today);
        const coverage = coverageTag({ truncated: result.truncated, failedCount: result.failed.length });
        await logAudit({ user: "Automático (cron)", action: "cmv.ml_status_check", target: `${from}..${today}`, detail: `${result.checked} pedido(s) verificados${result.cancelled ? ` · ${result.cancelled} cancelado(s) no Mercado Livre` : ""}${result.failed.length ? ` · falhou: ${result.failed.map(f => f.orderId).join(", ")}` : ""} ${coverage}` });
      } catch (error) {
        await logAudit({ user: "Automático (cron)", action: "cmv.sync_error", target: "mercado_livre", detail: error instanceof Error ? error.message : "erro desconhecido" });
      }
    } else if (cron === PUBLISH_JOBS_CRON) {
      // Fila persistente do agente de publicação (Shopee) — continua processando mesmo
      // que ninguém esteja com a tela de Catálogo de Anúncios aberta.
      await initPublishJobs();
      const processed = await processPendingPublishJobs(3);
      if (processed > 0) await logAudit({ user: "Automático (cron)", action: "agent.publish_jobs_tick", target: "shopee", detail: `${processed} job(s) processado(s)` });
    } else if (cron === PRODUCTS_SYNC_CRON) {
      try {
        const result = await syncAllProducts();
        await logAudit({ user: "Automático (cron)", action: "products.sync", detail: `${result.imported} produto(s)${result.truncated ? " · truncado (catálogo maior que o teto de sub-requisições de uma execução)" : ""}` });
      } catch (error) {
        await logAudit({ user: "Automático (cron)", action: "products.sync_error", detail: error instanceof Error ? error.message : "erro desconhecido" });
      }
      // De carona no mesmo cron (Sprint 02, item 2) — nenhum dos dois cabe num cron próprio:
      // o plano gratuito do Workers só permite 5 triggers, já todos ocupados (ver comentário
      // acima). Orçamento combinado revalidado na revisão de pré-implantação (item 4): o "42"
      // de syncAllProducts cobre só o laço de páginas — syncLastSaleDates (chamado por dentro
      // dela) soma MAIS até ~5 chamadas ao Supabase (paginação de cmv_sales + 1 RPC), não
      // incluídas nesse número; e runStockDetection (abaixo) TAMBÉM conta — toda chamada ao
      // Supabase pesa no teto do Worker, não só chamada ao Bling (ver CLAUDE.md, "Cloudflare
      // Workers subrequest budget"). Teto teórico combinado se tudo bater o pior caso ao mesmo
      // tempo: ~47 (produtos, com syncLastSaleDates) + 6 (compras) + 10 (detecção, com teto
      // próprio desde este ajuste) = 63, acima do limite de 50 do Worker — MAS hoje, com o
      // catálogo e volume de vendas reais (centenas de produtos, poucos milhares de vendas),
      // o total realista fica bem abaixo disso (~15-20); cada etapa já tem try/catch e log de
      // erro próprios, então se o teto estourar primeiro numa etapa anterior, as seguintes
      // falham de forma visível (log de erro) e tentam de novo no próximo tick, sem corromper
      // dado nenhum — não é silencioso, mas também não é uma garantia formal de nunca estourar
      // à medida que o catálogo/base de vendas crescer. Ver docs/FG-GESTAO-SUPRIMENTOS-
      // SPRINT02.md (seção de orçamento de sub-requisições) pra números reais e recomendação
      // de endurecer isso com um orçamento único compartilhado entre as três etapas, se/quando
      // o volume justificar.
      try {
        const result = await syncPurchaseHistory();
        const bf = result.backfill;
        const bfDetail = bf.complete
          ? "histórico retroativo completo (ou piso de busca alcançado)"
          : bf.windowFrom
          ? `retroativo ${bf.windowFrom}..${bf.windowTo}: ${bf.imported} linha(s)${bf.truncated ? " · truncado, retenta a mesma janela" : ""}`
          : "retroativo aguardando (ver purchase_backfill_complete)";
        await logAudit({ user: "Automático (cron)", action: "products.purchase_history_sync", detail: `${result.imported} linha(s) de compra (recente) · ${result.notesChecked} NF-e(s) verificada(s)${result.truncated ? " · truncado neste ciclo" : ""} · ${bfDetail}` });
      } catch (error) {
        await logAudit({ user: "Automático (cron)", action: "products.purchase_history_sync_error", detail: error instanceof Error ? error.message : "erro desconhecido" });
      }
      // Detecção de alertas de estoque (Sprint 02, item 5) — lê products/cmv_sales (já
      // sincronizados acima) e escreve em action_plan; não chama o Bling, mas CADA chamada ao
      // Supabase também pesa no teto do Worker (ver nota acima) — por isso tem teto de
      // escrita próprio (WRITE_SUBREQUEST_BUDGET em app/api/stock-intelligence/detect/route.ts).
      try {
        const result = await runStockDetection("Automático (cron)");
        await logAudit({ user: "Automático (cron)", action: "stock_intelligence.detect", detail: `${result.created} nova(s) · ${result.updated} atualizada(s) · ${result.reopened} reaberta(s) · ${result.resolved} resolvida(s) automaticamente · ${result.candidates} candidato(s) no total${result.truncated ? " · truncado neste ciclo (sobra pro próximo)" : ""}${result.errors ? ` · ${result.errors} erro(s) de escrita` : ""}` });
      } catch (error) {
        await logAudit({ user: "Automático (cron)", action: "stock_intelligence.detect_error", detail: error instanceof Error ? error.message : "erro desconhecido" });
      }
    }
  } catch (error) {
    await logAudit({ user: "Automático (cron)", action: "cmv.sync_error", target: cron, detail: error instanceof Error ? error.message : "erro desconhecido" });
  }

  const now = Date.now();
  if (now >= BLACK_FRIDAY_RESTORE_WINDOW_START && now < BLACK_FRIDAY_RESTORE_WINDOW_END) {
    try {
      await restoreBlackPrices();
    } catch (error) {
      await logAudit({ user: "Automático (cron)", action: "nuvemshop.restore_black_prices_error", target: cron, detail: error instanceof Error ? error.message : "erro desconhecido" });
    }
  }
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const FG_SEARCH_ALLOWED_ORIGIN = "https://loja.fgauto.com.br";

async function handleFgSearchAsset(url: URL, env: Env): Promise<Response> {
  const name = url.pathname.slice("/fg-search/".length);
  if (name === "search-core.js" || name === "widget.js") {
    return new Response(name === "search-core.js" ? fgSearchCoreJs : fgSearchWidgetJs, {
      headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=86400" },
    });
  }
  if (name === "widget.css") {
    return new Response(fgSearchWidgetCss, {
      headers: { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=86400" },
    });
  }
  if (name === "catalog.json") {
    const object = await env.BUCKET.get(SEARCH_INDEX_KEY);
    if (!object) return new Response(JSON.stringify({ version: 1, demo: false, generatedAt: new Date(0).toISOString(), source: "none", products: [] }), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": FG_SEARCH_ALLOWED_ORIGIN },
    });
    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set("content-type", "application/json");
    headers.set("etag", object.httpEtag);
    headers.set("cache-control", "public, max-age=300");
    headers.set("access-control-allow-origin", FG_SEARCH_ALLOWED_ORIGIN);
    return new Response(object.body, { headers });
  }
  return new Response("Não encontrado", { status: 404 });
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    bindGlobals(env);
    const url = new URL(request.url);

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    // Arquivos públicos da FG Busca Inteligente (loja.fgauto.com.br): servidos direto do
    // Worker, fora do app Next.js, porque todas as rotas de API do Next aqui são protegidas
    // por requirePermission() — estes são propositalmente públicos (só dado comercial já
    // visível na loja) e nunca passam token nenhum pro navegador.
    if (url.pathname.startsWith("/fg-search/")) return handleFgSearchAsset(url, env);

    return handler.fetch(request, env, ctx);
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    bindGlobals(env);
    ctx.waitUntil(runScheduledSync(event.cron));
  },
};

export default worker;
