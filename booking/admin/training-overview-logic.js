// UX-vaihe 3 / osa 10: Koulutukset-yhteenvedon puhdas logiikka (ei verkkoa, ei lähetystä).
// Lähde: admin_training_overview (booking_372, vain luku). Ilman funktiota (vanha kanta) kaikki palauttaa null ja näkymä toimii kuten ennen.

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const int = (v) => { const n = num(v); return n == null ? null : Math.trunc(n); };

/** Vastaus → { rows, byRule, totals } tai null, jos muoto ei ole odotettu (ei koskaan arvata lukuja). */
export function readOverview(resp) {
  if (!resp || resp.ok !== true || !Array.isArray(resp.rows) || !resp.totals || typeof resp.totals !== 'object') return null;
  const rows = [];
  for (const r of resp.rows) {
    if (!r || int(r.rule_id) == null) continue;
    rows.push({
      rule_id: int(r.rule_id), product_id: int(r.product_id), group_kind: r.group_kind === 'trip' ? 'trip' : 'training',
      starts_at: r.starts_at || null, session_ends_at: r.session_ends_at || null,
      max_persons: int(r.max_persons), sold_persons: int(r.sold_persons) ?? 0, seats_remaining: int(r.seats_remaining),
      fill_percent: int(r.fill_percent), participants: int(r.participants) ?? 0, persons: int(r.persons) ?? 0,
      paid_total: num(r.paid_total) ?? 0, due_total: num(r.due_total) ?? 0, open_orders: int(r.open_orders) ?? 0,
      external_orders: int(r.external_orders) ?? 0, due_external: num(r.due_external) ?? 0,
      email_recipients: int(r.email_recipients) ?? 0, no_email_orders: int(r.no_email_orders) ?? 0, waitlist_count: int(r.waitlist_count) ?? 0,
    });
  }
  const t = resp.totals;
  const totals = {
    rules: int(t.rules) ?? rows.length, participants: int(t.participants) ?? 0, sold_persons: int(t.sold_persons) ?? 0,
    fill_percent: int(t.fill_percent), paid_total: num(t.paid_total) ?? 0, due_total: num(t.due_total) ?? 0, open_orders: int(t.open_orders) ?? 0,
    external_orders: int(t.external_orders) ?? 0, due_external: num(t.due_external) ?? 0, no_email_orders: int(t.no_email_orders) ?? 0,
    capped_sold: int(t.capped_sold) ?? 0, capped_max: int(t.capped_max) ?? 0,
  };
  return { rows, byRule: new Map(rows.map((r) => [r.rule_id, r])), totals };
}

/** Täyttöaste kortille: { percent|null, sold, max, level } ; level 'full' | 'high' | 'ok' | 'low' | 'unknown' (vain värivihje, teksti näytetään aina). */
export function fillInfo(row) {
  if (!row) return { percent: null, sold: null, max: null, level: 'unknown' };
  const max = row.max_persons != null && row.max_persons > 0 ? row.max_persons : null;
  const sold = row.sold_persons ?? 0;
  if (max == null) return { percent: null, sold, max: null, level: 'unknown' };
  const percent = row.fill_percent ?? Math.round((100 * sold) / max);
  return { percent, sold, max, level: sold >= max ? 'full' : percent >= 75 ? 'high' : percent >= 25 ? 'ok' : 'low' };
}

/** Avoin saatava: summa ja kuinka suuri osa on Johku-tilauksia (niiden luku on arvio: Johku-tilauksilla ei ole kaupan maksukirjauksia). */
export function receivableInfo(row) {
  if (!row) return null;
  const due = row.due_total || 0, ext = row.due_external || 0;
  return { due, orders: row.open_orders || 0, external: ext, externalOrders: row.external_orders || 0, estimate: ext > 0.004, shop: Math.max(0, Math.round((due - ext) * 100) / 100) };
}

/** Viestin vastaanottajat: montako saa viestin, kuinka monelta puuttuu kelvollinen sähköposti, kuinka monta Johku-tilausta jää viestin ulkopuolelle. */
export function recipientInfo(row) {
  if (!row) return null;
  return { recipients: row.email_recipients || 0, noEmail: row.no_email_orders || 0, external: row.external_orders || 0 };
}

/** Yhteenvedon rivien lukumäärän tarkistus: totals.rules = rows.length (jos ei täsmää, näytetään vain rivit). */
export function totalsConsistent(ov) {
  return !!ov && ov.totals.rules === ov.rows.length;
}
