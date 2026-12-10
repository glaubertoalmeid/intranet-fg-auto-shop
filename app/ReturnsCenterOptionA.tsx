"use client";
// FG-CL-004 (revisão de homologação, 08/12/2026, Missão 1) — PROPOSTA VISUAL A: dashboard
// corporativo compacto. Protótipo de layout pra aprovação de Glauber — usa dados de EXEMPLO
// (lib/returns-preview-fixtures.ts), nunca os conectores reais. A tela em produção
// (app/ReturnsCenterView.tsx) não é tocada por este arquivo; se esta opção for aprovada, a
// lógica de dados já corrigida na Missão 2 é que migra pra este layout, não o contrário.
import {useMemo, useState} from "react";
import type {ReturnCase} from "../lib/returns-mapping";
import {isCaseOpen} from "../lib/returns-client";
import {PREVIEW_CASES, PREVIEW_COVERAGE} from "../lib/returns-preview-fixtures";

const money = (v: number, currency = "BRL") => new Intl.NumberFormat("pt-BR", {style: "currency", currency: currency || "BRL"}).format(v || 0);
const fmtDate = (iso: string | null) => iso ? new Date(iso).toLocaleString("pt-BR", {dateStyle: "short", timeStyle: "short"}) : "—";
const DAY = 86400000;
const actorLabel: Record<ReturnCase["deadlines"][number]["actor"], string> = {buyer: "comprador", seller: "vendedor", carrier: "transportadora", platform: "marketplace", unknown: "desconhecido"};
const physicalLabel: Record<ReturnCase["physical_receipt"]["status"], string> = {unknown: "Desconhecido", pending_confirmation: "Pendente", confirmed: "Confirmado", disputed: "Em disputa"};

export default function ReturnsCenterOptionA() {
 const [platformFilter, setPlatformFilter] = useState<"todos" | "shopee" | "mercado_livre">("todos");
 const [deadlineFilter, setDeadlineFilter] = useState<"todos" | "vencido" | "proximo">("todos");
 const [search, setSearch] = useState("");
 const [moreFilters, setMoreFilters] = useState(false);
 const [physicalFilter, setPhysicalFilter] = useState<"todos" | ReturnCase["physical_receipt"]["status"]>("todos");
 const [detail, setDetail] = useState<ReturnCase | null>(null);

 const cases = PREVIEW_CASES, coverage = PREVIEW_COVERAGE;
 const now = Date.now(); // eslint-disable-line react-hooks/purity

 const filtered = useMemo(() => cases.filter(c => {
  if (platformFilter !== "todos" && c.platform !== platformFilter) return false;
  if (physicalFilter !== "todos" && c.physical_receipt.status !== physicalFilter) return false;
  if (search.trim()) {
   const needle = search.trim().toLowerCase();
   if (![...c.order_ids, c.return_id].join(" ").toLowerCase().includes(needle)) return false;
  }
  if (deadlineFilter !== "todos") {
   const times = c.deadlines.map(d => new Date(d.at).getTime());
   if (deadlineFilter === "vencido" && !times.some(t => t < now)) return false;
   if (deadlineFilter === "proximo" && !times.some(t => t >= now && t <= now + 3 * DAY)) return false;
  }
  return true;
 }), [cases, platformFilter, physicalFilter, search, deadlineFilter, now]);

 const kpis = useMemo(() => {
  const open = filtered.filter(isCaseOpen).length;
  const overdue = filtered.filter(c => c.deadlines.some(d => new Date(d.at).getTime() < now)).length;
  const dueSoon = filtered.filter(c => c.deadlines.some(d => {const t = new Date(d.at).getTime(); return t >= now && t <= now + 3 * DAY})).length;
  const physicalUnconfirmed = filtered.filter(c => c.physical_receipt.status !== "confirmed").length;
  const withMoney = filtered.filter(c => c.financial.refund_amount || c.financial.seller_compensation).length;
  const deadlineUnknown = filtered.filter(c => c.deadlines.length === 0).length;
  const logisticsUnknown = filtered.filter(c => !c.logistics_status).length;
  let total = 0, currency = "BRL";
  for (const c of filtered) {const amount = Number(c.financial.refund_amount); if (amount) {total += amount; currency = c.financial.currency || currency}}
  return {total: filtered.length, open, overdue, dueSoon, physicalUnconfirmed, withMoney, deadlineUnknown, logisticsUnknown, money: total, currency};
 }, [filtered, now]);

 return <div className="ra-root">
  <header className="ra-head">
   <div>
    <h1>Central de Devoluções</h1>
    <p>Mercado Livre e Shopee · leitura somente, nunca escreve nos marketplaces · <strong>exemplo para revisão visual</strong></p>
   </div>
   <div className="ra-head-right">
    <div className="ra-conn">
     {coverage.map(c => <span className={`ra-conn-chip status-${c.status}`} key={c.platform}>
      <i /> {c.platform === "shopee" ? "Shopee" : "Mercado Livre"} <small>{c.status === "complete" ? "completo" : c.status === "partial" ? "parcial" : "indisponível"}</small>
     </span>)}
    </div>
    <button className="secondary">Atualizar agora</button>
   </div>
  </header>

  <section className="ra-kpi-ribbon">
   <div className="ra-kpi-seg"><strong>{kpis.total}</strong><span>no recorte</span></div>
   <div className="ra-kpi-seg"><strong>{kpis.open}</strong><span>abertas</span></div>
   <div className="ra-kpi-seg warn"><strong>{kpis.overdue}</strong><span>vencidas</span></div>
   <div className="ra-kpi-seg"><strong>{kpis.dueSoon}</strong><span>próx. 3 dias</span></div>
   <div className="ra-kpi-seg"><strong>{kpis.physicalUnconfirmed}</strong><span>físico não confirmado</span></div>
   <div className="ra-kpi-seg"><strong>{kpis.withMoney}</strong><span>a conciliar</span></div>
   <div className="ra-kpi-seg money"><strong>{money(kpis.money, kpis.currency)}</strong><span>valor envolvido</span></div>
  </section>
  <p className="ra-kpi-note">{kpis.deadlineUnknown} prazo(s) desconhecido(s) · {kpis.logisticsUnknown} sem status logístico informado</p>

  <section className="ra-filters">
   <select value={platformFilter} onChange={e => setPlatformFilter(e.target.value as typeof platformFilter)}><option value="todos">Todos os marketplaces</option><option value="mercado_livre">Mercado Livre</option><option value="shopee">Shopee</option></select>
   <select value={deadlineFilter} onChange={e => setDeadlineFilter(e.target.value as typeof deadlineFilter)}><option value="todos">Qualquer prazo</option><option value="vencido">Vencidos</option><option value="proximo">Próximos 3 dias</option></select>
   <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar pedido ou devolução" />
   <button className="secondary ra-more-toggle" onClick={() => setMoreFilters(v => !v)}>{moreFilters ? "Menos filtros" : "Mais filtros"}</button>
   {moreFilters && <select value={physicalFilter} onChange={e => setPhysicalFilter(e.target.value as typeof physicalFilter)}><option value="todos">Recebimento físico: todos</option><option value="unknown">Desconhecido</option><option value="pending_confirmation">Pendente</option><option value="confirmed">Confirmado</option><option value="disputed">Em disputa</option></select>}
  </section>

  <section className="panel ra-table-wrap">
   <table className="ra-table">
    <thead><tr><th>Mercado</th><th>Pedido / Devolução</th><th>Status</th><th>Prazo</th><th>Valor</th><th>Físico</th></tr></thead>
    <tbody>
     {filtered.map(c => {
      const next = c.deadlines.slice().sort((a, b) => a.at.localeCompare(b.at))[0] || null;
      const overdue = next && new Date(next.at).getTime() < now;
      return <tr key={c.case_key} className={overdue ? "ra-row overdue" : "ra-row"} onClick={() => setDetail(c)}>
       <td><span className={`market-badge ${c.platform === "shopee" ? "shopee" : "ml"}`}>{c.platform === "shopee" ? "S" : "ML"}</span></td>
       <td><strong>{c.order_ids.join(", ") || "—"}</strong><small>{c.return_id}</small></td>
       <td><span className="status-badge">{c.provider_status || "—"}</span></td>
       <td className={overdue ? "ra-deadline overdue" : "ra-deadline"}>{next ? <>{fmtDate(next.at)}<small> ({actorLabel[next.actor]})</small></> : <em>Prazo desconhecido</em>}</td>
       <td>{c.financial.refund_amount ? money(Number(c.financial.refund_amount), c.financial.currency || "BRL") : "—"}</td>
       <td><span className={`ra-physical physical-${c.physical_receipt.status}`}>{physicalLabel[c.physical_receipt.status]}</span></td>
      </tr>;
     })}
    </tbody>
   </table>
  </section>

  <section className="ra-cards">
   {filtered.map(c => {
    const next = c.deadlines.slice().sort((a, b) => a.at.localeCompare(b.at))[0] || null;
    const overdue = next && new Date(next.at).getTime() < now;
    return <button className="ra-card" key={c.case_key} onClick={() => setDetail(c)}>
     <div className="ra-card-top">
      <span className={`market-badge ${c.platform === "shopee" ? "shopee" : "ml"}`}>{c.platform === "shopee" ? "S" : "ML"}</span>
      <strong>{c.order_ids.join(", ") || c.return_id}</strong>
      <span className="status-badge">{c.provider_status || "—"}</span>
     </div>
     <div className={overdue ? "ra-card-deadline overdue" : "ra-card-deadline"}>{next ? <>{fmtDate(next.at)} · {actorLabel[next.actor]}</> : "Prazo desconhecido"}</div>
     <div className="ra-card-foot">
      <span>{c.financial.refund_amount ? money(Number(c.financial.refund_amount), c.financial.currency || "BRL") : "Valor —"}</span>
      <span className={`ra-physical physical-${c.physical_receipt.status}`}>{physicalLabel[c.physical_receipt.status]}</span>
     </div>
    </button>;
   })}
  </section>

  {detail && <div className="modal-wrap" onClick={() => setDetail(null)}>
   <div className="modal modal-wide" onClick={e => e.stopPropagation()}>
    <div className="modal-head"><h2>{detail.platform === "shopee" ? "Shopee" : "Mercado Livre"} · {detail.return_id}</h2><button onClick={() => setDetail(null)}>×</button></div>
    <div className="returns-detail-grid">
     <div><span>Pedido(s)</span><strong>{detail.order_ids.join(", ") || "—"}</strong></div>
     <div><span>Status bruto</span><strong>{detail.provider_status || "—"}</strong></div>
     <div><span>Checkpoint logístico</span><strong>{detail.logistics_checkpoint.status || "—"}</strong></div>
     <div><span>Situação financeira</span><strong>{detail.financial.seller_compensation || "—"}</strong></div>
    </div>
   </div>
  </div>}
 </div>;
}
