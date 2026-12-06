// booking_385: kumppanilahjakortin saldo hallinnassa. Puhdas logiikka (node --test) + ohut RPC-kerros.
// Palvelin on totuus: oikeudet (is_staff / payments.manage), summat, voimassaolo ja varoitukset tulevat RPC:iltä.
// RPC:t: admin_list_partner_credits, admin_get_partner_credit (koko koodi + audit REVEAL), admin_partner_credit_release (esikatselu → vahvistus),
// admin_partner_credit_apply. Virheet nousevat ApiErrorina (code = palvelimen virhekoodi, esim. reservation_used).

export const PCR_RPC = { list: 'admin_list_partner_credits', get: 'admin_get_partner_credit', release: 'admin_partner_credit_release', apply: 'admin_partner_credit_apply' };
export const PCR_STATUSES = ['has_balance', 'active', 'used', 'expired', 'cancelled'];
export const PCR_LEDGER_REASONS = ['release', 'redemption', 'return', 'forfeit', 'adjust', 'cancel'];
export const PCR_NOTE_MAX = 500;
export const PCR_PAGE = 50;
// Myyjien nimet vain varalle: palvelin palauttaa source_label (_vc_source_label)
export const PCR_SOURCE_LABELS = { elamyslahjat: 'Elämyslahjat', kokemuskauppa: 'Kokemuskauppa', offerilla: 'Offerilla' };
const PARTNER_METHOD = /^partner_voucher(_|$)/;

const num = (v, d = 0) => (v == null || v === '' || !Number.isFinite(+v) ? d : +v);
const r2 = (n) => Math.round((+n + Number.EPSILON) * 100) / 100;
const compact = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));
export const normCode = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const sourceOfMethod = (m) => { const x = /^partner_voucher_([a-z]+)$/.exec(String(m || '')); return x ? x[1] : null; };
export const sourceLabel = (source, serverLabel) => serverLabel || PCR_SOURCE_LABELS[source] || source || '';

// ---------- lista / tiedot ----------
export function normCredit(r) {
  if (!r) return null;
  return { id: r.id, code: r.code || null, code_masked: r.code_masked || '', source: r.source || null, source_label: sourceLabel(r.source, r.source_label),
    payment_method: r.payment_method || null, status: PCR_STATUSES.includes(r.status) ? r.status : (r.status || 'active'), balance: num(r.balance), released_total: num(r.released_total),
    valid_to: r.valid_to || null, claim_id: r.claim_id ?? null, origin_order_id: r.origin_order_id ?? null, origin_order_no: r.origin_order_no ?? null,
    customer: r.customer ? { id: r.customer.id ?? null, name: r.customer.name || '', email: r.customer.email || '' } : null,
    created_at: r.created_at || null, last_used_at: r.last_used_at || null };
}
export const normLedger = (rows) => (Array.isArray(rows) ? rows : []).map((l) => ({ id: l.id, at: l.at || null, reason: l.reason || '', delta: num(l.delta), balance_after: num(l.balance_after),
  order_no: l.order_no ?? null, payment_id: l.payment_id ?? null, refund_id: l.refund_id ?? null, note: l.note || '', actor: l.actor || '' }));
export function normList(res) {
  const s = res?.settings || {};
  return { total: num(res?.total), rows: (res?.rows || []).map(normCredit),
    settings: { enabled: s.enabled !== false, valid_months: s.valid_months == null ? null : num(s.valid_months), partial_use: s.partial_use !== false, auto_release_on_cancel: s.auto_release_on_cancel !== false } };
}
// Hakuehto palvelimelle: koodin loppuosa vasta ≥ 4 merkistä (palvelin tekee saman rajauksen); tyhjä → ei hakua
export const searchArg = (s) => { const v = String(s ?? '').trim(); return v ? v.slice(0, 100) : undefined; };
export const statusTone = (st) => ({ active: 'pay-paid', has_balance: 'pay-paid', used: 'muted', expired: 'pay-refunded', cancelled: 'err' }[st] || 'muted');

// ---------- tilausnäkymä ----------
// Saldolla maksettu maksu: payments.partner_credit_id / raw.partner_credit_id (jos palvelin antaa), muuten muistiinpanon merkintä "(saldo #<id>)" (_pvc_redeem).
export function creditIdOfPayment(p) {
  const v = p?.partner_credit_id ?? p?.raw?.partner_credit_id;
  if (v != null && v !== '') return +v;
  const m = /\(saldo #(\d+)\)/.exec(String(p?.note || ''));
  return m ? +m[1] : null;
}
export const isCreditPayment = (p) => PARTNER_METHOD.test(String(p?.method || '')) && creditIdOfPayment(p) != null;
// Kumppanimaksun hyvitysrivi, joka on siirto saldoksi (refunds.provider_status = 'partner_credit_keep'). admin_get_order ei vielä palauta
// provider_statusta: silloin kumppanimaksun valmis hyvitys tulkitaan siirroksi (kumppanikortteja ei hyvitetä rahana, Joonas 6.12.2026).
export function isCreditKeepRefund(f, p) {
  if (!f || f.status !== 'done') return false;
  if (f.provider_status != null) return f.provider_status === 'partner_credit_keep';
  return PARTNER_METHOD.test(String(p?.method || ''));
}
/** Siirrot saldoksi maksuittain: [{ payment_id, source, source_label, amount }] ja yhteissumma. payments = admin_get_order.payments (refunds sisäkkäin). */
export function creditKeptRows(payments) {
  const rows = [];
  for (const p of payments || []) {
    const amt = r2((p.refunds || []).filter((f) => isCreditKeepRefund(f, p)).reduce((s, f) => s + num(f.amount), 0));
    if (amt > 0.004) { const src = sourceOfMethod(p.method); rows.push({ payment_id: p.id ?? p.payment_id, source: src, source_label: sourceLabel(src), amount: amt }); }
  }
  return { rows, total: r2(rows.reduce((s, x) => s + x.amount, 0)) };
}
// Siirrä saldoksi -napin näkyvyys: maksujen hallinta, ei laskutuslukkoa, tilauksella maksettu kumppanimaksu, jossa on vielä siirrettävää
// (lunastettu pyyntö tai saldolla maksettu). Palvelin päättää lopullisesti esikatselussa (esim. reservation_active).
export function canReleaseCredit(m, can) {
  if (!m || m.locked || m.is_native === false || !can?.('payments.manage')) return false;
  const redeemedPay = new Set((m.voucher_claims || []).filter((c) => c.status === 'redeemed' && c.payment_id != null).map((c) => String(c.payment_id)));
  return (m.payments || []).some((p) => PARTNER_METHOD.test(String(p.method || '')) && ['paid', 'partially_refunded'].includes(p.status)
    && num(p.amount) - num(p.refunded_amount) > 0.004 && (isCreditPayment(p) || redeemedPay.has(String(p.id ?? p.payment_id))));
}
export const canApplyCredit = (m, can) => !!(m && !m.locked && m.is_native !== false && can?.('payments.manage') && num(m.open) > 0.004
  && !['cancelled', 'expired', 'draft'].includes(m.status) && !(m.items || []).some((i) => i.kind === 'gift_card'));

// Esikatselun yhteenveto dialogiin
export function releasePreview(res) {
  const payments = (res?.payments || []).map((x) => ({ source: x.source || null, source_label: sourceLabel(x.source, x.source_label), code_masked: x.code_masked || '', amount: num(x.amount),
    balance_after: num(x.balance_after), valid_to_after: x.valid_to_after || null, new_credit: x.new_credit === true }));
  const warnings = (res?.warnings || []).map((w) => ({ code: w.code, reservation_id: w.reservation_id ?? null, status: w.status ?? null }));
  return { total: num(res?.total), payments, warnings, checkedIn: warnings.some((w) => w.code === 'reservation_checked_in'), valid_months: res?.valid_months ?? null };
}
export function validateNote(note, required) {
  const s = String(note ?? '').trim();
  if (required && !s) return 'note_required';
  if (s.length > PCR_NOTE_MAX) return 'note_too_long';
  return null;
}
// Summa: tyhjä = palvelin päättää; muuten > 0, enintään kaksi desimaalia (pilkku tai piste)
export function parseAmount(v) {
  const s = String(v ?? '').trim().replace(',', '.');
  if (!s) return { value: null };
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(s) || !(+s > 0)) return { error: 'invalid_amount' };
  return { value: r2(+s) };
}
export const errKey = (code, has) => (code && has(`err.${code}`) ? `err.${code}` : 'err.generic');

// ---------- RPC ----------
// Peruutusdialogi: siirtyykö kumppaniosuus peruutuksessa automaattisesti saldoksi (partner_credit.enabled + auto_release_on_cancel).
// Asetukset luetaan admin_list_partner_credits-vastauksesta (1 rivi). Puuttuva RPC (ennen booking_385:tä) tai virhe → false = vanha teksti.
export async function partnerCreditAutoRelease(rpc) {
  try { const r = await rpc(PCR_RPC.list, { p_limit: 1, p_offset: 0 }); const s = r?.settings || {}; return s.enabled === true && s.auto_release_on_cancel !== false; }
  catch { return false; }
}
export function createPartnerCreditApi(rpc) {
  return {
    list: ({ search, status, limit = PCR_PAGE, offset = 0 } = {}) => rpc(PCR_RPC.list, compact({ p_search: searchArg(search), p_status: PCR_STATUSES.includes(status) ? status : undefined, p_limit: limit, p_offset: Math.max(0, Math.trunc(+offset) || 0) })).then(normList),
    get: ({ id, code } = {}) => rpc(PCR_RPC.get, compact({ p_id: id, p_code: code ? normCode(code) : undefined })).then((r) => ({ credit: normCredit(r?.credit), ledger: normLedger(r?.ledger) })),
    // p_preview true = esikatselu (ei muutoksia). Kirjoitus vaatii syyn (palvelin tarkistaa myös).
    release: ({ orderId, claimId, note, preview = true, amount, allowCheckedIn = false }) => rpc(PCR_RPC.release, compact({ p_order_id: orderId, p_claim_id: claimId, p_note: note ? String(note).trim() : undefined,
      p_preview: preview === true, p_amount: amount, p_allow_checked_in: allowCheckedIn === true })),
    apply: ({ orderId, code, amount, note }) => rpc(PCR_RPC.apply, compact({ p_order_id: orderId, p_code: normCode(code), p_amount: amount, p_note: note ? String(note).trim() : undefined })),
  };
}
