"use client";
// FG-CL-004 (revisão de homologação, 08/12/2026, Missão 1) — PROPOSTA VISUAL B: central
// operacional moderna, orientada à resolução de pendências. Protótipo de layout pra aprovação de
// Glauber — usa dados de EXEMPLO (lib/returns-preview-fixtures.ts), nunca os conectores reais. A
// tela em produção (app/ReturnsCenterView.tsx) não é tocada por este arquivo.
import {useMemo, useState} from "react";
import type {ReturnCase} from "../lib/returns-mapping";
import {PREVIEW_CASES, PREVIEW_COVERAGE} from "../lib/returns-preview-fixtures";

const money = (v: number, currency = "BRL") => new Intl.NumberFormat("pt-BR", {style: "currency", currency: currency || "BRL"}).format(v || 0);
const fmtDate = (iso: string | null) => iso ? new Date(iso).toLocaleString("pt-BR", {dateStyle: "short", timeStyle: "short"}) : "—";
const DAY = 86400000;
const actorLabel: Record<ReturnCase["deadlines"][number]["actor"], string> = {buyer: "comprador", seller: "vendedor", carrier: "transportadora", platform: "marketplace", unknown: "desconhecido"};
const physicalLabel: Record<ReturnCase["physical_receipt"]["status"], string> = {unknown: "Desconhecido", pending_confirmation: "Pendente", confirmed: "Confirmado", disputed: "Em disputa"};

function Card({c, now, onOpen}: {c: ReturnCase; now: number; onOpen: () => void}) {
 const next = c.deadlines.slice().sort((a, b) => a.at.localeCompare(b.at))[0] || null;
 const overdue = next && new Date(next.at).getTime() < now;
 return <button className="rb-card" onClick={onOpen}>
  <div className="rb-card-head">
   <span className={`market-badge ${c.platform === "shopee" ? "shopee" : "ml"}`}>{c.platform === "shopee" ? "S" : "ML"}</span>
   <div><strong>{c.order_ids.join(", ") || c.return_id}</strong><small>{c.return_id}</small></div>
   <span className="status-badge">{c.provider_status || "—"}</span>
  </div>
  <div className={overdue ? "rb-card-deadline overdue" : "rb-card-deadline"}>
   {next ? <>Prazo {fmtDate(next.at)} <small>· ação do {actorLabel[next.actor]}</small></> : <em>Prazo desconhecido</em>}
  </div>
  <div className="rb-card-foot">
   <span>{c.financial.refund_amount ? money(Number(c.financial.refund_amount), c.financial.currency || "BRL") : "Valor —"}</span>
   <span className={`ra-physical physical-${c.physical_receipt.status}`}>{physicalLabel[c.physical_receipt.status]}</span>
  </div>
 </button>;
}

export default function ReturnsCenterOptionB() {
 const [quick, setQuick] = useState<"todos" | "vencido" | "proximo" | "mercado_livre" | "shopee">("todos");
 const [moreFilters, setMoreFilters] = useState(false);
 const [search, setSearch] = useState("");
 const [status, setStatus] = useState("");
 const [detail, setDetail] = useState<ReturnCase | null>(null);
 const cases = PREVIEW_CASES, coverage = PREVIEW_COVERAGE;
 const now = Date.now(); // eslint-disable-line react-hooks/purity

 const filtered = useMemo(() => cases.filter(c => {
  if ((quick === "mercado_livre" || quick === "shopee") && c.platform !== quick) return false;
  if (search.trim() && ![...c.order_ids, c.return_id].join(" ").toLowerCase().includes(search.trim().toLowerCase())) return false;
  if (status.trim() && c.provider_status.toLowerCase() !== status.trim().toLowerCase()) return false;
  if (quick === "vencido" && !c.deadlines.some(d => new Date(d.at).getTime() < now)) return false;
  if (quick === "proximo" && !c.deadlines.some(d => {const t = new Date(d.at).getTime(); return t >= now && t <= now + 3 * DAY})) return false;
  return true;
 }), [cases, quick, search, status, now]);

 const groups = useMemo(() => {
  const overdue: ReturnCase[] = [], soon: ReturnCase[] = [], ok: ReturnCase[] = [];
  for (const c of filtered) {
   const times = c.deadlines.map(d => new Date(d.at).getTime());
   if (times.some(t => t < now)) overdue.push(c);
   else if (times.some(t => t <= now + 3 * DAY)) soon.push(c);
   else ok.push(c);
  }
  return {overdue, soon, ok};
 }, [filtered, now]);

 const headline = groups.overdue.length + groups.soon.length;
 const physicalUnconfirmed = filtered.filter(c => c.physical_receipt.status !== "confirmed").length;
 const withMoney = filtered.filter(c => c.financial.refund_amount || c.financial.seller_compensation).length;

 return <div className="rb-root">
  <header className="rb-band">
   <div className="rb-band-top">
    <div><p className="rb-band-title">Central de Devoluções</p><small>Mercado Livre e Shopee · leitura somente · <strong>exemplo para revisão visual</strong></small></div>
    <div className="rb-conn">
     {coverage.map(c => <span className={`rb-conn-chip status-${c.status}`} key={c.platform}>{c.platform === "shopee" ? "Shopee" : "ML"} <i /></span>)}
     <button className="rb-refresh">Atualizar</button>
    </div>
   </div>
   <div className="rb-headline"><strong>{headline}</strong><span>caso(s) pedem ação agora — vencidos ou vencendo em até 3 dias</span></div>
  </header>

  <section className="rb-kpis">
   <div className="rb-kpi"><strong>{groups.overdue.length}</strong><span>vencidos</span></div>
   <div className="rb-kpi"><strong>{groups.soon.length}</strong><span>vencem em breve</span></div>
   <div className="rb-kpi"><strong>{physicalUnconfirmed}</strong><span>físico não confirmado</span></div>
   <div className="rb-kpi"><strong>{withMoney}</strong><span>a conciliar</span></div>
  </section>

  <section className="rb-quickfilters">
   {([["todos", "Todos"], ["vencido", "Vencidos"], ["proximo", "Próx. 3 dias"], ["mercado_livre", "Mercado Livre"], ["shopee", "Shopee"]] as const).map(([value, label]) =>
    <button key={value} className={quick === value ? "rb-chip active" : "rb-chip"} onClick={() => setQuick(value)}>{label}</button>)}
   <button className="rb-chip ghost" onClick={() => setMoreFilters(v => !v)}>{moreFilters ? "Menos filtros" : "Mais filtros"}</button>
  </section>
  {moreFilters && <section className="rb-more-filters">
   <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar pedido ou devolução" />
   <input value={status} onChange={e => setStatus(e.target.value)} placeholder="Status bruto (ex.: opened, CANCELLED)" />
  </section>}

  <div className="rb-groups">
   {groups.overdue.length > 0 && <section className="rb-group"><div className="rb-group-head"><span className="rb-dot red" />Vencidos<em>{groups.overdue.length}</em></div><div className="rb-grid">{groups.overdue.map(c => <Card c={c} now={now} key={c.case_key} onOpen={() => setDetail(c)} />)}</div></section>}
   {groups.soon.length > 0 && <section className="rb-group"><div className="rb-group-head"><span className="rb-dot amber" />Vencem em breve<em>{groups.soon.length}</em></div><div className="rb-grid">{groups.soon.map(c => <Card c={c} now={now} key={c.case_key} onOpen={() => setDetail(c)} />)}</div></section>}
   {groups.ok.length > 0 && <section className="rb-group"><div className="rb-group-head"><span className="rb-dot green" />Em acompanhamento<em>{groups.ok.length}</em></div><div className="rb-grid">{groups.ok.map(c => <Card c={c} now={now} key={c.case_key} onOpen={() => setDetail(c)} />)}</div></section>}
   {filtered.length === 0 && <div className="cmv-empty"><span>↩</span><strong>Nenhum caso neste filtro</strong><p>Ajuste os filtros acima para ver outros casos do exemplo.</p></div>}
  </div>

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
