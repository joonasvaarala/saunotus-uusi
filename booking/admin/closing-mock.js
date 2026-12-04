// UX-vaihe 3 / osa 13: mock Päivän tilitykselle ja johdon raportille (?mock=1). Vastaa palvelimen RPC-nimiä ja vastausrakennetta (booking_373).
// Luvut ovat kuvitteellisia. Sulkeminen ja uudelleenavaus toimivat muistissa (ei tallennu mihinkään).
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const iso = (d) => d.toISOString().slice(0, 10);
const todayHel = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
const addDays = (ds, n) => { const d = new Date(`${ds}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const err = (code, message) => Object.assign(new Error(message), { code, status: 400 });

// päivän luvut: vaihtelevat päivän mukaan (deterministinen), jotta eri päivät näyttävät erilaisilta
function liveFor(date, n = 0) {
  const seed = [...date].reduce((s, c) => s + c.charCodeAt(0), 0);
  if (seed % 7 === 3) {   // kokonaan hiljainen päivä
    return { date, by_method: [], totals: { receipts: 0, refund_receipts: 0, gross: 0, refunds: 0, net: 0, vat: 0 }, money_received: 0, gift_card_redemptions: 0, gift_card_sales: 0, invoiced: 0, methods_difference: 0, card_system: 0,
      sumup_suggestion: { gross: 0, items: 0, batches: [], payments_without_settlement: 0 } };
  }
  const k = 1 + (seed % 5), extra = n * 5;
  const m = [
    { method: 'cash', label: 'Käteinen', payments: 2 + k, gross: 100 + 10 * k + extra, refunds: 0 },
    { method: 'sumup', label: 'SumUp', payments: 3 + k, gross: 160 + 20 * k, refunds: -10 },
    { method: 'card_terminal', label: 'Korttipääte', payments: 1, gross: 40, refunds: 0 },
    { method: 'montonio', label: 'Montonio', payments: 4 + k, gross: 210 + 15 * k, refunds: 0 },
    { method: 'gift_card', label: 'Lahjakortti', payments: 1, gross: 20, refunds: 0 },
  ].map((x) => ({ ...x, net: r2(x.gross + x.refunds), is_card: x.method === 'sumup' || x.method === 'card_terminal', is_money: x.method !== 'gift_card' }));
  const net = r2(m.reduce((s, x) => s + x.net, 0)), gross = r2(m.reduce((s, x) => s + x.gross, 0)), refunds = r2(m.reduce((s, x) => s + x.refunds, 0));
  const card = r2(m.filter((x) => x.is_card).reduce((s, x) => s + x.net, 0));
  const settled = seed % 2 === 0;
  return { date, by_method: m, totals: { receipts: m.reduce((s, x) => s + x.payments, 0), refund_receipts: 1, gross, refunds, net, vat: r2(net * 0.2031) },
    money_received: r2(net - 20), gift_card_redemptions: 20, gift_card_sales: 0, invoiced: 0, methods_difference: 0, card_system: card,
    sumup_suggestion: settled ? { gross: card, items: 4 + k, batches: [`SU-${date.replace(/-/g, '')}`], payments_without_settlement: 0 } : { gross: 0, items: 0, batches: [], payments_without_settlement: 3 } };
}

export function createClosingMock() {
  const closings = new Map();   // date → aktiivinen rivi
  const history = new Map();    // date → uudelleenavatut rivit
  const extra = new Map();      // date → "sulkemisen jälkeinen kuitti" (ei käytössä oletuksena)
  let id = 0;
  const today = todayHel();
  const can = { close: true, reopen: true };
  const rowJson = (r) => ({ id: r.id, date: r.date, closed_at: r.closed_at, closed_by_name: r.closed_by_name, net_total: r.net_total, card_system: r.card_system, sumup_batch: r.sumup_batch, difference: r.difference,
    explanation: r.explanation, reopened_at: r.reopened_at ?? null, reopened_by_name: r.reopened_by_name ?? null, reopen_reason: r.reopen_reason ?? null });
  function get(date) {
    const d = date || today;
    if (d > today || d < '2020-01-01') throw err('invalid_date', 'Päivä ei kelpaa');
    const live = liveFor(d, extra.get(d) || 0), c = closings.get(d);
    const closing = c ? { ...rowJson(c), snapshot: c.snapshot, changed_since_close: c.snapshot.totals.net !== live.totals.net } : null;
    return { ok: true, date: d, today, closed: !!c, live, closing, history: (history.get(d) || []).map(rowJson), can_close: can.close && !c, can_reopen: can.reopen && !!c };
  }
  const rpc = async (name, a = {}) => {
    await new Promise((r) => setTimeout(r, 40));
    if (name === 'admin_day_closing_get') return get(a.p_date);
    if (name === 'admin_day_closing_close') {
      const d = a.p_date;
      if (!d || d > today) throw err('invalid_date', 'Päivä ei kelpaa');
      if (closings.has(d)) throw err('day_already_closed', 'Päivä on jo suljettu');
      const live = liveFor(d, extra.get(d) || 0), card = live.card_system, batch = a.p_sumup_batch == null ? null : r2(a.p_sumup_batch);
      const diff = batch == null ? null : r2(batch - card), expl = (a.p_explanation || '').trim() || null;
      if ((batch == null && Math.abs(card) >= 0.005 && !expl)) throw err('explanation_required', 'SumUp-erä puuttuu: kirjoita selitys tai syötä erän summa');
      if (diff != null && Math.abs(diff) >= 0.005 && !expl) throw err('explanation_required', 'Erotus ei ole nolla: kirjoita selitys');
      closings.set(d, { id: ++id, date: d, closed_at: new Date().toISOString(), closed_by_name: 'Mock Käyttäjä', net_total: live.totals.net, card_system: card, sumup_batch: batch, difference: diff, explanation: expl, snapshot: live });
      return get(d);
    }
    if (name === 'admin_day_closing_reopen') {
      const c = closings.get(a.p_date);
      if (!c) throw err('not_closed', 'Päivää ei ole suljettu');
      if (!(a.p_reason || '').trim() || a.p_reason.trim().length < 3) throw err('reason_required', 'Kirjoita syy uudelleenavaamiselle');
      closings.delete(a.p_date);
      history.set(a.p_date, [...(history.get(a.p_date) || []), { ...c, reopened_at: new Date().toISOString(), reopened_by_name: 'Mock Esihenkilö', reopen_reason: a.p_reason.trim() }]);
      return get(a.p_date);
    }
    if (name === 'admin_day_closing_list') {
      const rows = [];
      for (let d = a.p_to; d >= a.p_from; d = addDays(d, -1)) rows.push(d);
      const open_days = rows.filter((d) => !closings.has(d) && liveFor(d).totals.receipts > 0).map((d) => ({ date: d, receipts: liveFor(d).totals.receipts }));
      return { ok: true, from: a.p_from, to: a.p_to, closed: [...closings.values()].filter((c) => c.date >= a.p_from && c.date <= a.p_to).sort((x, y) => (x.date < y.date ? 1 : -1)).map(rowJson), open_days };
    }
    if (name === 'admin_management_report') {
      if (!a.p_from || !a.p_to || a.p_to < a.p_from) throw err('invalid_date', 'Aikaväli ei kelpaa (enintään 92 päivää)');
      const days = Math.round((new Date(`${a.p_to}T12:00:00Z`) - new Date(`${a.p_from}T12:00:00Z`)) / 86400000) + 1;
      if (days > 92) throw err('invalid_date', 'Aikaväli ei kelpaa (enintään 92 päivää)');
      const blk = (from, to, f) => {
        const net = r2(days * 420 * f), johku = f < 1 ? r2(days * 310) : 0, cap = days * 36, booked = Math.round(cap * 0.62 * f);
        const addon = r2(net * 0.083), prods = [['Yleisövuoro', 0.55], ['Yksityissauna 2 h', 0.22], ['Lisäpalvelut', 0.083], ['Lahjakortin käyttö', 0.05], ['Hieronta', 0.047], ['Muut', 0.05]];
        return { period: { from, to }, shop: { receipts: Math.round(days * 14 * f), refund_receipts: 2, gross: net + 30, refunds: -30, net, vat: r2(net * 0.2031), net_ex_vat: r2(net * 0.7969) },
          johku: { orders: Math.round(days * 6 * (1 - f) * 5), gross: johku }, combined_gross: r2(net + johku),
          occupancy: { sessions: days * 3, capacity: cap, booked, fill_pct: Math.round((100 * booked) / cap) },
          upsell: { addon_gross: addon, addon_quantity: Math.round(days * 3 * f), product_gross: net, share_pct: r2(Math.round((1000 * addon) / net) / 10) },
          customers: { total: Math.round(days * 9 * f), new: Math.round(days * 5 * f), returning: Math.round(days * 4 * f), orders_without_customer: 3 },
          products_total_gross: net, products: prods.map(([product, share]) => ({ product, quantity: Math.round(days * share * 20 * f), gross: r2(net * share), net: r2(net * share * 0.8) })) };
      };
      const cur = blk(a.p_from, a.p_to, 1);
      const pf = `${+a.p_from.slice(0, 4) - 1}${a.p_from.slice(4)}`, pt = `${+a.p_to.slice(0, 4) - 1}${a.p_to.slice(4)}`;
      const prev = blk(pf, pt, 0.8);
      const cmpOf = (path) => {
        const get = (o) => path.reduce((x, k) => (x == null ? x : x[k]), o);
        const c = get(cur), p = get(prev);
        return { current: c, previous: p, delta: c == null || p == null ? null : r2(c - p), delta_pct: p ? Math.round((1000 * (c - p)) / Math.abs(p)) / 10 : null };
      };
      const comparison = { shop_net: cmpOf(['shop', 'net']), johku_gross: cmpOf(['johku', 'gross']), combined_gross: cmpOf(['combined_gross']), receipts: cmpOf(['shop', 'receipts']), fill_pct: cmpOf(['occupancy', 'fill_pct']),
        booked: cmpOf(['occupancy', 'booked']), upsell_share_pct: cmpOf(['upsell', 'share_pct']), upsell_gross: cmpOf(['upsell', 'addon_gross']), customers_total: cmpOf(['customers', 'total']),
        customers_new: cmpOf(['customers', 'new']), customers_returning: cmpOf(['customers', 'returning']) };
      return { ok: true, generated_at: new Date().toISOString(), current: cur, previous: prev, comparison, previous_period: { from: pf, to: pt }, weekly_email: { enabled: false, recipients: 0 } };
    }
    throw Object.assign(new Error(`Mock: tuntematon RPC ${name}`), { status: 404, code: 'PGRST202' });
  };
  return { rpc, state: { closings, history, extra, can } };
}
