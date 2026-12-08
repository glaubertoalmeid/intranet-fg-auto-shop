import {nuvemshopFetch} from "./nuvemshop";
import {getRuntimeBucket} from "../db/runtime";

/** Índice público para o widget "FG Busca Inteligente" (ver docs/FG-BUSCA-INTELIGENTE.md).
 *  Porta a lógica de apiProduct()/main() do pacote fg-busca-inteligente/scripts/sync.cjs pro
 *  Worker, usando nuvemshopApi() (token já salvo, nunca sai do servidor) em vez de implementar
 *  OAuth/token de novo. Grava em R2 com substituição atômica (chave .new depois rename) pra
 *  nunca publicar índice parcial — mesma garantia que o protótipo original tinha em disco. */

export const SEARCH_INDEX_KEY = "fg-search/catalog.json";
const PAGE_SIZE = 200;
const MAX_PAGES = 30; // teto de segurança: 30*200 = 6000 produtos, bem acima do catálogo real

type Variant = {
  sku?: string;
  price?: string | number;
  promotional_price?: string | number;
  stock_management?: boolean;
  stock?: string | number;
};
type ApiProduct = {
  id: number | string;
  published?: boolean;
  visibility?: string;
  canonical_url?: string;
  handle?: Record<string, string> | string;
  name?: Record<string, string> | string;
  brand?: string;
  tags?: string;
  images?: {src?: string}[];
  variants?: Variant[];
};

export type SearchIndexProduct = {
  id: string;
  name: string;
  url: string;
  brand: string;
  tags: string;
  sku: string;
  price: number | null;
  image: string | null;
  available: boolean | null;
};

const pt = (v: unknown): string =>
  typeof v === "string" ? v : v && typeof v === "object" ? String((v as Record<string, string>).pt ?? Object.values(v as Record<string, string>)[0] ?? "") : "";

export function productURL(raw: string): string {
  const u = new URL(raw, "https://loja.fgauto.com.br");
  if (u.origin !== "https://loja.fgauto.com.br" || !u.pathname.startsWith("/produtos/")) throw new Error("URL de produto inválida: " + raw);
  return u.href;
}

export function apiProduct(p: ApiProduct): SearchIndexProduct | null {
  // Campo real da API é "visibility" (string: "visible"/"hidden"), não um booleano "visible" —
  // confirmado em PESQUISA.md e no teste original do protótipo. Ausência do campo é tratada
  // como visível (só "hidden"/outro valor explícito exclui); published!==true sempre exclui.
  if (p.published !== true) return null;
  if (p.visibility && p.visibility !== "visible") return null;
  const variants = p.variants || [];
  const prices = variants
    .map((v) => Number(v.promotional_price || v.price))
    .filter((n) => Number.isFinite(n) && n > 0);
  const handle = pt(p.handle);
  const url = p.canonical_url ? productURL(p.canonical_url) : productURL("/produtos/" + handle + "/");
  return {
    id: String(p.id),
    name: pt(p.name),
    url,
    brand: p.brand || "",
    tags: p.tags || "",
    sku: variants.map((v) => v.sku || "").filter(Boolean).join(" "),
    price: prices.length ? Math.min(...prices) : null,
    image: p.images?.[0]?.src || null,
    available: variants.length ? variants.some((v) => v.stock_management === false || Number(v.stock) > 0) : null,
  };
}

export type SyncResult =
  | {ok: true; count: number; truncated: boolean}
  | {ok: false; reason: string};

/** Pagina /products via nuvemshopApi(), filtra visíveis/publicados, grava catalog.json no R2
 *  com rename atômico. Em qualquer falha (escopo negado, resposta inesperada, contagem
 *  divergente), NÃO toca no arquivo publicado — só registra o motivo pro chamador decidir. */
export async function syncSearchIndex(): Promise<SyncResult> {
  const bucket = getRuntimeBucket();
  const products: SearchIndexProduct[] = [];
  let page = 1;
  let truncated = false;
  let totalFromHeader: number | null = null;

  for (; page <= MAX_PAGES; page++) {
    let response: Response;
    try {
      response = await nuvemshopFetch(`/products?published=true&per_page=${PAGE_SIZE}&page=${page}`);
    } catch (error) {
      return {ok: false, reason: error instanceof Error ? error.message : "Falha de rede consultando a NuvemShop."};
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null) as {message?: string} | null;
      if (response.status === 401 || response.status === 403) {
        return {ok: false, reason: "A NuvemShop recusou a consulta de produtos (permissão read_products ausente ou revogada no app conectado)."};
      }
      return {ok: false, reason: body?.message || `A NuvemShop recusou a consulta (${response.status}).`};
    }
    const totalHeader = response.headers.get("x-total-count");
    if (totalHeader && totalFromHeader === null) totalFromHeader = Number(totalHeader);
    const rows = await response.json().catch(() => null);
    if (!Array.isArray(rows)) return {ok: false, reason: "Resposta inesperada da NuvemShop (não é uma lista de produtos)."};
    for (const raw of rows) {
      try {
        const mapped = apiProduct(raw as ApiProduct);
        if (mapped && mapped.name) products.push(mapped);
      } catch {
        // uma URL malformada em um produto não derruba a sincronização inteira
      }
    }
    if (rows.length < PAGE_SIZE) break;
    if (page === MAX_PAGES) truncated = true;
  }

  if (!products.length) return {ok: false, reason: "Catálogo vazio retornado pela NuvemShop; índice anterior preservado."};
  if (totalFromHeader !== null && !truncated && Math.abs(totalFromHeader - products.length) > products.length * 0.05) {
    // tolerância pequena: produtos publicados mas sem variante visível podem divergir um pouco
    // do total bruto da API; divergência grande indica paginação quebrada — não publicar.
    return {ok: false, reason: `Contagem divergente da NuvemShop (API informou ${totalFromHeader}, coletados ${products.length}); índice anterior preservado.`};
  }

  const unique = [...new Map(products.map((p) => [p.url, p])).values()];
  const payload = JSON.stringify({
    version: 1,
    demo: false,
    generatedAt: new Date().toISOString(),
    source: "nuvemshop-api",
    products: unique,
  });

  // Um put() do R2 é uma operação atômica por objeto (leitores nunca veem um objeto parcial);
  // a garantia de "não publicar índice incompleto" já está nas validações acima, que acontecem
  // ANTES deste put — não há necessidade de um arquivo de staging como no protótipo original
  // em disco local, onde um processo interrompido podia deixar um arquivo truncado visível.
  await bucket.put(SEARCH_INDEX_KEY, new Blob([payload]).stream());

  return {ok: true, count: unique.length, truncated};
}
