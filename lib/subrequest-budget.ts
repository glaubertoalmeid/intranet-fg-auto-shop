/** Orçamento COMPARTILHADO de sub-requisições do Worker (Cloudflare cobra até 50 por
 *  invocação no plano gratuito — D1 via binding não conta, mas toda chamada fetch(), seja pro
 *  Bling ou pro Supabase, conta: ver CLAUDE.md, "Cloudflare Workers subrequest budget").
 *
 *  Ajuste da autorização condicionada de implantação (Sprint 02, item 2): antes, cada etapa do
 *  cron de produtos (syncAllProducts, syncLastSaleDates, syncPurchaseHistory, runStockDetection)
 *  tinha seu próprio teto independente, e a SOMA teórica dos tetos já documentados passava de 50
 *  — um achado real reportado na revisão de pré-implantação, nunca corrigido até agora. Esta
 *  classe dá às quatro etapas um único cofre compartilhado: cada uma consome do mesmo saldo, na
 *  ordem em que já rodam hoje (produtos primeiro, depois compras, depois detecção) — nenhuma
 *  trava sozinha o espaço das outras, e o que sobrar pra próxima etapa reflete o que já foi
 *  realmente gasto, não um teto teórico otimista.
 *
 *  Quando usada fora do cron (ex.: botão "Sincronizar com o Bling" da UI, chamando só
 *  syncAllProducts isoladamente), cada função cria seu PRÓPRIO orçamento com o mesmo teto de
 *  antes — o parâmetro é opcional exatamente pra isso. */
export class SubrequestBudget{
 spent=0;
 constructor(readonly cap:number){}
 get ok(){return this.spent<this.cap}
 get remaining(){return Math.max(0,this.cap-this.spent)}
 use(n=1){this.spent+=n}
}

/** Teto total compartilhado entre as quatro etapas do cron de produtos (ver worker/index.ts).
 *  Abaixo do limite de 50 do Worker com margem de segurança — nunca um valor "otimizado" pra
 *  chegar exatamente em 50. */
export const PRODUCTS_CRON_SHARED_BUDGET_CAP=45;
