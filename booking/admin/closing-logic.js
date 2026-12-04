// UX-vaihe 3 / osa 13: Päivän tilityksen ja johdon raportin puhdas logiikka (ei DOM:ia, ei verkkoa). Luvut tulevat palvelimelta; täällä vain luku, muotoilu ja syötteen tarkistus.
export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v, d = 0) => (v == null || v === '' || !Number.isFinite(+v) ? d : +v);
const EPS = 0.005;
export const MAX_MGMT_DAYS = 92;

/** admin_day_closing_get → näkymän malli. Virheellinen vastaus → null. */
export function readClosing(res) {
  if (!res || res.ok !== true || !res.live) return null;
  const L = res.live;
  const methods = (L.by_method || []).map((m) => ({ method: m.method, label: m.label || m.method, payments: num(m.payments), gross: num(m.gross), refunds: num(m.refunds), net: num(m.net, num(m.gross) + num(m.refunds)),
    isCard: m.is_card === true, isMoney: m.is_money !== false }));
  const s = L.sumup_suggestion || {};
  return {
    date: res.date, today: res.today, closed: res.closed === true, canClose: res.can_close === true, canReopen: res.can_reopen === true,
    methods, totals: { receipts: num(L.totals?.receipts), gross: num(L.totals?.gross), refunds: num(L.totals?.refunds), net: num(L.totals?.net), vat: num(L.totals?.vat) },
    moneyReceived: num(L.money_received), giftCardRedemptions: num(L.gift_card_redemptions), cardSystem: num(L.card_system),
    suggestion: { amount: num(s.gross), items: num(s.items), batches: Array.isArray(s.batches) ? s.batches : [], pending: num(s.payments_without_settlement) },
    closing: res.closing ? {
      id: res.closing.id, closedAt: res.closing.closed_at, closedBy: res.closing.closed_by_name || '', net: num(res.closing.net_total), card: num(res.closing.card_system),
      batch: res.closing.sumup_batch == null ? null : num(res.closing.sumup_batch), difference: res.closing.difference == null ? null : num(res.closing.difference),
      explanation: res.closing.explanation || '', changed: res.closing.changed_since_close === true,
    } : null,
    history: (res.history || []).map((x) => ({ closedAt: x.closed_at, closedBy: x.closed_by_name || '', difference: x.difference == null ? null : num(x.difference), reopenedAt: x.reopened_at, reopenedBy: x.reopened_by_name || '', reason: x.reopen_reason || '' })),
  };
}

/** Summan syöte: "1 234,50", "12.5", "-3" → luku; tyhjä → null; kelvoton → NaN. */
export function parseAmount(text) {
  const s = String(text ?? '').replace(/[\s\u00a0€]/g, '');
  if (s === '') return null;
  const norm = /^-?\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(',', '.');
  if (!/^-?\d{1,9}(\.\d{1,2})?$/.test(norm)) return NaN;
  return r2(parseFloat(norm));
}

/** Erotus = SumUp-erä − järjestelmän korttimyynti. unknown = erää ei syötetty. */
export function differenceState(cardSystem, batch) {
  if (batch == null || Number.isNaN(batch)) return { state: 'unknown', diff: null };
  const diff = r2(batch - num(cardSystem));
  return { state: Math.abs(diff) < EPS ? 'ok' : 'diff', diff };
}

/** Pitääkö selitys kirjoittaa? Sama sääntö kuin palvelimella (erotus ≠ 0 tai erä puuttuu ja korttimyyntiä on). */
export function explanationNeeded(cardSystem, batch) {
  const d = differenceState(cardSystem, batch);
  if (d.state === 'diff') return true;
  return d.state === 'unknown' && Math.abs(num(cardSystem)) >= EPS;
}

/** Sulkemisen esitarkistus: { ok, code }. code: batch_invalid | explanation_required | closed | not_allowed */
export function closeCheck({ model, batchText, explanation }) {
  if (!model || model.closed) return { ok: false, code: 'closed' };
  if (!model.canClose) return { ok: false, code: 'not_allowed' };
  const batch = parseAmount(batchText);
  if (Number.isNaN(batch)) return { ok: false, code: 'batch_invalid' };
  if (explanationNeeded(model.cardSystem, batch) && String(explanation || '').trim().length < 3) return { ok: false, code: 'explanation_required' };
  return { ok: true, code: null, batch };
}

/** Muutosprosentti-teksti: +12,5 % / −3 % / null (ei vertailulukua). */
export function signed(n, digits = 1) {
  if (n == null || !Number.isFinite(+n)) return null;
  const v = Math.round(+n * 10 ** digits) / 10 ** digits;
  const s = new Intl.NumberFormat('fi-FI', { maximumFractionDigits: digits }).format(Math.abs(v));
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${s}`;
}

const ROWS = [['shop_net', 'money'], ['johku_gross', 'money'], ['combined_gross', 'money'], ['receipts', 'int'], ['fill_pct', 'pct'], ['upsell_share_pct', 'pct'], ['customers_total', 'int'], ['customers_new', 'int'], ['customers_returning', 'int']];
/** admin_management_report → näkymän malli. */
export function readManagement(res) {
  if (!res || res.ok !== true || !res.current) return null;
  const c = res.current, p = res.previous || {};
  const cmp = res.comparison || {};
  const pick = (k) => ({ now: cmp[k]?.current ?? null, prev: cmp[k]?.previous ?? null, delta: cmp[k]?.delta ?? null, deltaPct: cmp[k]?.delta_pct ?? null });
  return {
    period: c.period, prevPeriod: res.previous_period,
    shopNet: num(c.shop?.net), johkuGross: num(c.johku?.gross), combined: num(c.combined_gross), receipts: num(c.shop?.receipts),
    fill: { pct: c.occupancy?.fill_pct ?? null, booked: num(c.occupancy?.booked), capacity: num(c.occupancy?.capacity) },
    upsell: { pct: c.upsell?.share_pct ?? null, addon: num(c.upsell?.addon_gross), product: num(c.upsell?.product_gross) },
    customers: { total: num(c.customers?.total), new: num(c.customers?.new), returning: num(c.customers?.returning), noCustomer: num(c.customers?.orders_without_customer) },
    products: (c.products || []).map((x) => ({ product: x.product, quantity: num(x.quantity), gross: num(x.gross), net: num(x.net) })), productsTotal: num(c.products_total_gross),
    rows: ROWS.map(([key, kind]) => ({ key, kind, ...pick(key) })),
    prevEmpty: !num(p.shop?.receipts) && !num(p.johku?.orders) && !num(p.customers?.total),
    weekly: { enabled: res.weekly_email?.enabled === true, recipients: num(res.weekly_email?.recipients) },
  };
}

/** Tuoterivin osuus tuotemyynnistä (%), yksi desimaali. */
export function shareOf(gross, total) { return total > 0 ? Math.round((1000 * num(gross)) / total) / 10 : null; }

const addDaysIso = (ds, n) => { const d = new Date(`${ds}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const monthStart = (ds) => `${ds.slice(0, 7)}-01`;
/** Pikavalinta → { from, to } (today = YYYY-MM-DD, Helsingin päivä). */
export function periodPreset(kind, today) {
  if (kind === 'p7') return { from: addDaysIso(today, -6), to: today };
  if (kind === 'month') return { from: monthStart(today), to: today };
  if (kind === 'last_month') { const lastDayPrev = addDaysIso(monthStart(today), -1); return { from: monthStart(lastDayPrev), to: lastDayPrev }; }
  return null;
}
/** Jakson tarkistus: null = kunnossa; 'order' | 'long' | 'invalid'. */
export function periodError(from, to) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  if (!ok(from) || !ok(to)) return 'invalid';
  if (to < from) return 'order';
  const days = Math.round((new Date(`${to}T12:00:00Z`) - new Date(`${from}T12:00:00Z`)) / 86400000);
  return days > MAX_MGMT_DAYS - 1 ? 'long' : null;
}
