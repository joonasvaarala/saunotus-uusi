// UX-vaihe 3 / osa 14: asiakastagien, no-show-huomautuksen ja viestilistan logiikka. Ei DOM- eikä verkkoriippuvuuksia.
// Palvelin (booking_374): customers.tags (text[], rajattu lista), admin_customer_flags(bigint[]), admin_customer_emails(bigint, int).

/** Sallitut tagit samassa järjestyksessä kuin näytössä. Peilaa tietokannan rajoitetta customers_tags_allowed. */
export const TAGS = ['vip', 'allergy', 'pays_on_site', 'no_show_risk'];
/** Chipin sävy (badge-luokka). Allergia näkyy aina erottuvana. */
export const TAG_TONE = { vip: 'ok', allergy: 'err', pays_on_site: 'warn', no_show_risk: 'warn' };
export const FLAGS_MAX_IDS = 500;
export const EMAILS_LIMIT = 50;

/** Syöte (taulukko tai mikä tahansa) → vain sallitut tagit, ei tuplia, TAGS-järjestyksessä. */
export function normalizeTags(v) {
  const set = new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  return TAGS.filter((t) => set.has(t));
}
export const sameTags = (a, b) => normalizeTags(a).join('|') === normalizeTags(b).join('|');
export function toggleTag(list, tag, on) {
  const set = new Set(normalizeTags(list));
  if (!TAGS.includes(tag)) return normalizeTags(list);
  if (on === undefined ? !set.has(tag) : on) set.add(tag); else set.delete(tag);
  return normalizeTags([...set]);
}
/** admin_update_customer-kutsun p_patch tageille; null jos ei muutosta. */
export const tagsPatch = (before, after) => (sameTags(before, after) ? null : { tags: normalizeTags(after) });

/** Asiakas-id:t riveistä (customer_id), yksilölliset kokonaisluvut. */
export function customerIds(rows) {
  const out = new Set();
  for (const r of rows || []) { const n = Number(r?.customer_id ?? r?.id ?? r); if (Number.isInteger(n) && n > 0) out.add(n); }
  return [...out];
}
export function chunkIds(ids, size = FLAGS_MAX_IDS) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** admin_customer_flags-vastaus → Map(id → { tags, no_show, last_no_show }). Virheellinen vastaus → tyhjä kartta. */
export function readFlags(resp) {
  const map = new Map();
  const src = resp && resp.ok !== false && resp.flags && typeof resp.flags === 'object' ? resp.flags : null;
  if (!src) return map;
  for (const [k, v] of Object.entries(src)) {
    const id = Number(k); if (!Number.isInteger(id) || !v || typeof v !== 'object') continue;
    const tags = normalizeTags(v.tags), n = Math.max(0, Math.floor(Number(v.no_show) || 0));
    if (tags.length || n) map.set(id, { tags, no_show: n, last_no_show: v.last_no_show || null });
  }
  return map;
}
export function mergeFlagMaps(...maps) {
  const out = new Map();
  for (const m of maps) for (const [k, v] of m || []) out.set(k, v);
  return out;
}
export const flagFor = (map, id) => (map && typeof map.get === 'function' ? map.get(Number(id)) || null : null);
/** Asiakasnäkymän omista tiedoista (admin_get_customer: tags, stats.no_show, stats.last_no_show) samaan muotoon. */
export function flagFromCustomer(raw) {
  const tags = normalizeTags(raw?.tags), n = Math.max(0, Math.floor(Number(raw?.stats?.no_show) || 0));
  return tags.length || n ? { tags, no_show: n, last_no_show: raw?.stats?.last_no_show || null } : null;
}

/** Näytetäänkö no-show-huomautus: vähintään yksi merkintä. */
export function noShowWarning(flag) {
  const n = Number(flag?.no_show) || 0;
  return n >= 1 ? { show: true, n, last: flag.last_no_show || null } : { show: false, n: 0, last: null };
}

/** Viestityypin ja -tilan avain: tunnettu → kind_/status_-avain, tuntematon → null (näytetään raakana, ei kaadu). */
const KINDS = ['newsletter', 'payment_link_reminder', 'event_message', 'waitlist_joined', 'order_confirmation', 'payment_link', 'receipt', 'refund_receipt', 'cancel_request_ack', 'order_change', 'gift_card_buyer', 'gift_card_recipient', 'voucher_claim_received', 'voucher_claim_problem', 'business_quote_ack', 'business_quote_notify', 'invoice_pdf', 'product_message', 'waitlist_spot_freed', 'annual_card_code', 'staff_shift_notice', 'unpaid_booking_cancelled', 'reservation_cancelled'];
const STATUSES = ['pending', 'sending', 'sent', 'failed', 'dead', 'skipped', 'dry_run'];
export const EMAIL_KINDS = KINDS;
export const EMAIL_STATUSES = STATUSES;
export const kindKey = (k) => (KINDS.includes(k) ? `kind_${k}` : null);
export const statusKey = (s) => (STATUSES.includes(s) ? `status_${s}` : null);
export const statusTone = (s) => (s === 'sent' ? 'ok' : s === 'failed' || s === 'dead' ? 'err' : s === 'pending' || s === 'sending' ? 'warn' : 'muted');

/** admin_customer_emails-vastaus → { total, shown, items } (vain tunnetut kentät). */
export function readEmails(resp) {
  if (!resp || resp.ok === false || !Array.isArray(resp.items)) return { total: 0, shown: 0, items: [] };
  const items = resp.items.filter((x) => x && typeof x === 'object').map((x) => ({
    id: x.id ?? null, kind: String(x.kind || ''), status: String(x.status || ''), created_at: x.created_at || null, sent_at: x.sent_at || null,
    attempts: Number(x.attempts) || 0, order_no: x.order_no ?? null }));
  return { total: Number(resp.total) || items.length, shown: items.length, items };
}

/** Puuttuva funktio (migraatio ei ajettu) vs. oikea virhe. */
export function isMissingRpc(e) {
  const msg = `${e?.status || ''} ${e?.code || ''} ${e?.message || ''}`;
  return e?.status === 404 || /42883|PGRST202|could not find the function|function .* does not exist|schema cache/i.test(msg);
}
