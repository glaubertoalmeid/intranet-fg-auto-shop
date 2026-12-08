import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {syncSearchIndex} from "../../../../lib/fg-search-index";

/** Gatilho manual da sincronização do índice da FG Busca Inteligente (loja.fgauto.com.br).
 *  O plano gratuito do Cloudflare Workers tem teto de 5 cron triggers/conta, já todos em uso
 *  pelas sincronizações existentes (Bling/Shopee/ML/fila de publicação) — por decisão do
 *  usuário, a atualização do catálogo de busca roda manualmente por enquanto, acionada
 *  colando um fetch(...) no console (mesmo padrão dos outros endpoints admin), em vez de
 *  automática por cron. Master-only. */
export async function GET() {
  const user = await requirePermission("produtos");
  if (user.role !== "master") return NextResponse.json({error: "Só o usuário Master pode rodar este diagnóstico."}, {status: 403});
  const result = await syncSearchIndex();
  return NextResponse.json(result);
}
