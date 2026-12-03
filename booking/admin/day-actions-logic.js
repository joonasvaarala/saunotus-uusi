// UX-vaihe 3 / osa 7: päivänäkymän rivin pikatoiminnot. Puhdasta logiikkaa (ei DOM:ia), jotta se voidaan testata solmussa.
// Mitään ei lähetetä eikä makseta tässä: asiakasviesti, maksulinkki ja hyvitys ovat oletuksena pois ja vaativat nimetyn valinnan + vahvistuksen.
import { telHref } from './reservation-dialog-logic.js';

export const ROW_ACTIONS = ['openOrder', 'move', 'changeProduct', 'call', 'cancel'];
export const BLOCK_CODES = ['not_changeable', 'unsupported', 'order_invoiced', 'already_checked_in', 'discount_code_present'];
export const NOTE_MAX = 300;

const toNum = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
export const round2 = (x) => Math.round(toNum(x) * 100) / 100;

/** admin_day_row_actions-vastaus → Map reservation_id → rivi. Virheellinen vastaus → tyhjä. */
export function rowInfoMap(payload) {
  const m = new Map();
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.rows)) return { map: m, can_manage: false, can_refund: false, can_link: false, partial_refunds_enabled: false };
  for (const r of payload.rows) if (r && r.reservation_id != null) m.set(String(r.reservation_id), r);
  return { map: m, can_manage: !!payload.can_manage, can_refund: !!payload.can_refund, can_link: !!payload.can_link, partial_refunds_enabled: !!payload.partial_refunds_enabled };
}

/** Mitkä pikatoiminnot rivillä näytetään (järjestys = valikon järjestys). Ei disabled-toimintoja. */
export function rowActionKeys(r, { info = null, can = () => false, now = new Date() } = {}) {
  if (!r || r.reservation_id == null) return [];
  const out = [];
  const manage = !!can('bookings.manage');
  const open = ['pending', 'confirmed'].includes(r.status);
  if (r.order_no != null) out.push('openOrder');
  if (manage && open) out.push('move');
  const row = info?.map?.get(String(r.reservation_id));
  const future = r.starts_at && new Date(r.starts_at).getTime() > now.getTime();
  if (manage && info?.can_manage && r.status === 'confirmed' && future && row && row.change_product === true) out.push('changeProduct');
  if (telHref(r.customer_phone)) out.push('call');
  if (manage && open) out.push('cancel');
  return out;
}

/** Uuden tuotteen vuorovaihtoehdot päivän admin_day_view-vuoroista: toinen tuote, tulevaisuudessa, mahtuu. */
export function productSlots(sessions, r, now = new Date()) {
  const persons = toNum(r?.persons) || 1;
  const rows = (Array.isArray(sessions) ? sessions : []).filter((s) => {
    if (!s || s.product_id == null || s.rule_id == null) return false;
    if (String(s.product_id) === String(r?.product_id)) return false;
    if (s.status !== 'available') return false;
    if (new Date(s.starts_at).getTime() <= now.getTime()) return false;
    if (s.mode === 'exclusive') return true;
    return s.remaining == null || toNum(s.remaining) >= persons;
  });
  return rows.sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)) || toNum(a.rule_id) - toNum(b.rule_id))
    .map((s) => ({ rule_id: s.rule_id, product_id: s.product_id, starts_at: s.starts_at, ends_at: s.ends_at, mode: s.mode, remaining: s.remaining ?? null }));
}

/** Palvelimen quote → näkymä. Kaikki summat pyöristetty senttiin. */
export function quoteView(res) {
  if (!res || res.ok === false) return null;
  const q = res.quote || res;
  if (!q || !q.new || !q.old) return null;
  const diff = round2(q.diff);
  return {
    orderNo: q.order_no ?? null,
    oldProduct: q.old.product_name || '', newProduct: q.new.product_name || '',
    oldItem: round2(q.old.item_total), newItem: round2(q.new.item_total),
    oldTotal: round2(q.old_total), newTotal: round2(q.new_total), diff,
    netPaid: round2(q.net_paid), toPay: round2(q.to_pay_after), overpaid: round2(q.overpaid_after), refundable: round2(q.refundable_after),
    oldVat: q.old.vat_rate ?? null, newVat: q.new.vat_rate ?? null, vatChanges: !!q.vat_changes,
    openLink: !!q.open_payment_link, quietReset: !!q.quiet_discount_reset, paidAny: !!q.paid_any,
    startsAt: q.new.starts_at, endsAt: q.new.ends_at, ruleId: q.new.rule_id,
  };
}

/** Mitkä valinnat (rahaliike / viesti) näytetään. Kaikki oletuksena pois; avoin maksulinkki pakottaa linkin luonnin (palvelin vaatii). */
export function optionChoices(view, info) {
  if (!view) return { link: false, linkForced: false, refund: false, refundOff: false, notify: false };
  const linkForced = !!view.openLink && !!info?.can_link;
  const link = (view.toPay > 0 || view.openLink) && !!info?.can_link;
  const refundWanted = view.overpaid > 0;
  const refund = refundWanted && !!info?.partial_refunds_enabled && !!info?.can_refund && view.refundable > 0;
  return { link, linkForced, refund, refundOff: refundWanted && !refund, notify: true };
}

export function noteError(note) {
  const t = String(note ?? '').trim();
  if (!t) return 'note_required';
  if (t.length > NOTE_MAX) return 'note_too_long';
  return null;
}

/** admin_change_product-argumentit. Valinnat ovat true vain jos käyttäjä on ne erikseen valinnut ja ne ovat sallittuja. */
export function changeArgs({ reservationId, ruleId, date, note, view, info, picks = {} }) {
  const ch = optionChoices(view, info);
  return {
    p_reservation_id: Number(reservationId), p_rule_id: Number(ruleId), p_date: date, p_note: String(note ?? '').trim(),
    p_create_link: ch.linkForced ? true : !!(ch.link && picks.link),
    p_refund_overpaid: !!(ch.refund && picks.refund),
    p_refund_reason: null,
    p_notify: !!picks.notify,
  };
}

/** Vahvistusikkunan rivit (avaimet + muuttujat); UI muotoilee ne teksteiksi. */
export function confirmLines(view, args) {
  const lines = [{ key: 'cp_confirm_change', vars: { old: view.oldProduct, new: view.newProduct } }];
  if (view.diff !== 0) lines.push({ key: 'cp_confirm_price', vars: { old: view.oldTotal, new: view.newTotal, money: true } });
  if (args.p_create_link) lines.push({ key: 'cp_confirm_link', vars: { amount: view.toPay, money: true } });
  if (args.p_refund_overpaid) lines.push({ key: 'cp_confirm_refund', vars: { amount: view.refundable, money: true } });
  if (args.p_notify) lines.push({ key: 'cp_confirm_notify', vars: {} });
  if (!args.p_refund_overpaid && !args.p_notify) lines.push({ key: 'cp_confirm_none', vars: {} });
  return lines;
}

/** Virhe → tekstiavain. Tunnettu palvelinkoodi → err_<koodi>, muuten null (UI näyttää err_generic + viestin). */
export function errorKey(e) {
  const code = String(e?.code || e?.details?.details || e?.details?.code || e?.error_code || '').trim();
  const known = ['not_changeable', 'unsupported', 'order_invoiced', 'already_checked_in', 'discount_code_present', 'same_product', 'slot_invalid', 'slot_taken',
    'vat_change_paid', 'not_in_future', 'beyond_horizon', 'open_payment_link', 'partial_refunds_disabled', 'nothing_to_refund'];
  if (known.includes(code)) return `err_${code}`;
  if (/forbidden|Ei oikeu/i.test(`${code} ${e?.message || ''}`)) return 'err_forbidden';
  return null;
}
