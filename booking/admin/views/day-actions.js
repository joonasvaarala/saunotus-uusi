// UX-vaihe 3 / osa 7: päivänäkymän rivin ⋯-pikatoiminnot (Avaa tilaus, Siirrä, Vaihda tuote, Soita, Peruuta).
// Käyttää olemassa olevia polkuja: Siirrä = changeDialog (hinta ja hyvitysvaihe vahvistuksineen), Peruuta = tilausnäkymän peruutusvirta (vaiheet + hyvitys- ja
// viestikysymykset), Ei saapunut = nykyinen valikkorivi. Uusi on vain tuotteen vaihto (admin_change_product_preview / admin_change_product).
// Mikään tässä ei lähetä asiakasviestiä, luo maksulinkkiä tai hyvitä rahaa itsestään: ne ovat oletuksena pois, vaativat nimetyn valinnan ja vahvistuksen.
import { rpc as sbRpc, fn as sbFn, select as dbSelect, functionUrl, fnBlob } from '../sb.js';
import { h, dialog, toast, money, fmtDay, fmtTime, field, errMsg, empty } from '../ui.js';
import { confirmDialog } from '../confirm.js';
import { createTalousApi } from '../talous-api.js';
import { telHref } from '../reservation-dialog-logic.js';
import { openOrderView } from '../order-open.js';
import { changeDialog } from './order-card.js';
import { openCancelFlow } from './order-cancel-flow.js';
import { processOnlineRefunds } from './refund-cancel.js';
import { orderModel } from '../order-view-logic.js';
import { loadOvTexts } from '../order-view-texts.js';
import { loadOrderTexts } from '../orders-texts.js';
import { loadRcTexts } from '../refund-cancel-texts.js';
import { loadPrTexts } from '../partial-refund-texts.js';
import { dayActText as T, loadDayActTexts } from '../day-actions-texts.js';
import { rowActionKeys, productSlots, quoteView, optionChoices, noteError, changeArgs, confirmLines, errorKey, NOTE_MAX } from '../day-actions-logic.js';
import { clearDayBundles as clearDayBundleCache } from '../day-bundle-cache.js';

const hdate = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
const apiFor = (rpc) => createTalousApi({ rpc, io: { select: dbSelect, functionUrl, fnBlob, fn: sbFn } });
const whenText = (s, e) => `${fmtDay(s)} ${fmtTime(s)}–${fmtTime(e)}`;
const failText = (e) => { const k = errorKey(e); return k ? T(k) : T('err_generic', { error: errMsg(e) }); };

/** ⋯-valikon lisärivit päivänäkymän varausriville. Palauttaa [[key, label, onclick]]. */
export function dayRowItems(r, { merged = (x) => x, info = null, ctx, refs, rpc = sbRpc, reload }) {
  const keys = rowActionKeys(r, { info, can: ctx.can });
  const done = () => { clearDayBundleCache(); reload?.(); };
  const label = { openOrder: T('act_open_order'), move: T('act_move'), changeProduct: T('act_change_product'), call: T('act_call'), cancel: T('act_cancel') };
  const run = {
    openOrder: () => { if (!openOrderView(r.order_no)) location.hash = `#/tilaukset?order=${encodeURIComponent(r.order_no)}`; },
    move: () => changeDialog(merged(r), done, null, ctx.can),
    changeProduct: () => openProductChange(r, { ctx, refs, rpc, info, onDone: done }),
    call: () => { const t = telHref(r.customer_phone); if (t) location.href = t; },
    cancel: () => openRowCancel(r, { ctx, rpc, onDone: done }),
  };
  return keys.map((k) => [k, label[k], run[k]]);
}

async function openRowCancel(r, { ctx, rpc, onDone }) {
  try {
    await Promise.all([loadOvTexts(rpc), loadOrderTexts(rpc).catch(() => {}), loadRcTexts(rpc).catch(() => {}), loadPrTexts(rpc).catch(() => {})]);
    const raw = await rpc('admin_get_order', { p_order_id: r.order_id });
    openCancelFlow({ model: orderModel(raw), reservationId: r.reservation_id, ctx, rpc, api: apiFor(rpc), onDone });
  } catch (e) { toast(T('cancel_load_failed', { error: errMsg(e) }), 'err'); }
}

/** Tuotteen vaihto: valitse päivä ja toisen tuotteen vuoro → palvelimen esikatselu (hinta, maksu) → valinnat → vahvistus → admin_change_product. */
export async function openProductChange(r, { ctx, refs, rpc = sbRpc, info, onDone }) {
  await loadDayActTexts(rpc);
  const st = { date: hdate(r.starts_at), slot: null, view: null, picks: { link: false, refund: false, notify: false }, token: 0 };
  const prodName = (id) => refs?.productById?.get?.(id)?.name || '';
  const slotBox = h('div', { class: 'stack', 'data-testid': 'cp-slots' });
  const pvBox = h('section', { class: 'blk-preview', 'aria-live': 'polite', 'data-testid': 'cp-preview' });
  const optBox = h('fieldset', { class: 'blk-presets', 'data-testid': 'cp-options', hidden: true });
  const err = h('p', { class: 'err', role: 'alert', hidden: true, 'data-testid': 'cp-error' });
  const noteIn = h('input', { type: 'text', maxlength: NOTE_MAX, value: T('cp_note_default'), 'data-testid': 'cp-note', 'aria-label': T('cp_note') });
  const submit = h('button', { class: 'btn primary', type: 'submit', disabled: true, 'data-testid': 'cp-save', text: T('cp_save') });
  const dateIn = h('input', { type: 'date', value: st.date, 'data-testid': 'cp-date', onchange: (e) => { if (e.target.value) { st.date = e.target.value; st.slot = null; st.view = null; paintPreview(); paintOptions(); loadSlots(); } } });
  const setErr = (t) => { err.hidden = !t; err.textContent = t || ''; };

  async function loadSlots() {
    const token = ++st.token;
    slotBox.replaceChildren(h('p', { class: 'muted', text: T('cp_loading') }));
    let v;
    try { v = await rpc('admin_day_view', { p_date: st.date }); }
    catch (e) { if (token === st.token) slotBox.replaceChildren(h('p', { class: 'err', text: T('cp_load_failed', { error: errMsg(e) }) })); return; }
    if (token !== st.token) return;
    const slots = productSlots(v?.sessions, r);
    if (!slots.length) { slotBox.replaceChildren(empty(T('cp_none'))); return; }
    slotBox.replaceChildren(h('div', { class: 'slotpick', role: 'radiogroup', 'aria-label': T('cp_pick') }, slots.map((s) => {
      const caption = s.mode === 'exclusive' ? T('cp_slot_private') : T('cp_slot_free', { n: s.remaining ?? '' });
      const b = h('button', { type: 'button', role: 'radio', 'aria-checked': 'false', class: 'slotbtn available', 'data-testid': 'cp-slot', 'data-rule': String(s.rule_id),
        onclick: () => { slotBox.querySelectorAll('.slotbtn').forEach((x) => x.setAttribute('aria-checked', String(x === b))); pick(s); } },
      h('strong', { text: `${fmtTime(s.starts_at)}–${fmtTime(s.ends_at)}` }), h('small', { text: `${prodName(s.product_id)} · ${caption}` }));
      return b;
    })));
  }
  async function pick(s) {
    st.slot = s; st.view = null; st.picks = { link: false, refund: false, notify: false }; setErr(null);
    paintPreview('loading'); paintOptions();
    const token = ++st.token;
    let res;
    try { res = await rpc('admin_change_product_preview', { p_reservation_id: r.reservation_id, p_rule_id: s.rule_id, p_date: st.date }); }
    catch (e) { if (token === st.token) paintPreview('failed', failText(e)); return; }
    if (token !== st.token) return;
    if (res?.ok === false) { paintPreview('failed', errorKey({ code: res.error_code }) ? T(errorKey({ code: res.error_code })) : (res.message || T('err_generic', { error: res.error_code || '' }))); return; }
    st.view = quoteView(res);
    paintPreview(); paintOptions();
  }
  function paintPreview(mode, text) {
    submit.disabled = !st.view;
    if (!st.slot) { pvBox.replaceChildren(); return; }
    if (mode === 'loading') { pvBox.replaceChildren(h('p', { class: 'muted', text: T('cp_preview_loading') })); return; }
    if (mode === 'failed') { pvBox.replaceChildren(h('p', { class: 'err', role: 'alert', 'data-testid': 'cp-preview-failed', text: T('cp_preview_failed', { error: text }) })); return; }
    const v = st.view; if (!v) { pvBox.replaceChildren(); return; }
    const sgn = v.diff > 0 ? '+' : '';
    pvBox.replaceChildren(...[h('h3', { text: T('cp_preview_title') }),
      h('p', { 'data-testid': 'cp-price', text: T('cp_price_line', { old: money(v.oldItem), new: money(v.newItem) }) }),
      v.diff === 0 ? h('p', { class: 'muted', text: T('cp_no_diff') })
        : h('p', { 'data-testid': 'cp-total', text: T('cp_order_total', { old: money(v.oldTotal), new: money(v.newTotal), diff: `${sgn}${money(v.diff)}` }) }),
      v.netPaid > 0 ? h('p', { class: 'muted', text: T('cp_paid', { amount: money(v.netPaid) }) }) : null,
      v.toPay > 0 ? h('p', { 'data-testid': 'cp-to-pay', text: T('cp_to_pay', { amount: money(v.toPay) }) }) : null,
      v.overpaid > 0 ? h('p', { 'data-testid': 'cp-overpaid', text: T('cp_overpaid', { amount: money(v.overpaid) }) }) : null,
      v.vatChanges ? h('p', { class: 'muted', text: T('cp_vat_changes', { old: v.oldVat, new: v.newVat }) }) : null,
      v.quietReset ? h('p', { class: 'muted', text: T('cp_quiet_reset') }) : null,
      v.openLink ? h('p', { class: 'muted', text: T('cp_open_link') }) : null].filter(Boolean));
  }
  function paintOptions() {
    const v = st.view; const ch = optionChoices(v, info);
    optBox.hidden = !v;
    if (!v) { optBox.replaceChildren(); return; }
    const box = (key, text, disabled = false, checked = false, testid) => {
      const cb = h('input', { type: 'checkbox', name: key, disabled: disabled || null, checked: checked || null, 'data-testid': testid, onchange: (e) => { st.picks[key] = e.target.checked; } });
      return h('label', { class: 'ov-opt' }, cb, ' ', text);
    };
    optBox.replaceChildren(...[h('legend', { text: T('cp_opt_title') }),
      ch.link ? (ch.linkForced ? box('link', T('cp_opt_link_forced'), true, true, 'cp-opt-link') : box('link', T('cp_opt_link', { amount: money(v.toPay) }), false, false, 'cp-opt-link')) : null,
      ch.refund ? box('refund', T('cp_opt_refund', { amount: money(v.refundable) }), false, false, 'cp-opt-refund') : (ch.refundOff ? h('p', { class: 'muted', 'data-testid': 'cp-opt-refund-off', text: T('cp_opt_refund_off') }) : null),
      box('notify', T('cp_opt_notify'), false, false, 'cp-opt-notify'), h('p', { class: 'muted ov-small', text: T('cp_opt_notify_hint') })].filter(Boolean));
  }
  const form = h('form', { class: 'stack', 'data-testid': 'cp-form', onsubmit: async (ev) => {
    ev.preventDefault(); setErr(null);
    if (!st.view || !st.slot) return;
    if (noteError(noteIn.value)) { setErr(T('cp_note_required')); return; }
    const args = changeArgs({ reservationId: r.reservation_id, ruleId: st.slot.rule_id, date: st.date, note: noteIn.value, view: st.view, info, picks: st.picks });
    const body = confirmLines(st.view, args).map((l) => T(l.key, { ...l.vars, old: l.vars.money ? money(l.vars.old) : (l.vars.old ?? ''), new: l.vars.money ? money(l.vars.new) : (l.vars.new ?? ''),
      amount: l.vars.money ? money(l.vars.amount) : (l.vars.amount ?? ''), when: whenText(st.view.startsAt, st.view.endsAt) }));
    const yes = await confirmDialog({ title: T('cp_confirm_title'), body, yes: T('cp_confirm_yes'), no: T('cp_confirm_no'), testid: 'cp-confirm' });
    if (!yes) return;
    submit.disabled = true;
    try {
      const res = await rpc('admin_change_product', args);
      if (res?.refunds?.length) {
        try { await processOnlineRefunds(apiFor(rpc), res.refunds); } catch (e) { toast(T('cp_refund_followup_failed', { error: errMsg(e) }), 'warn'); }
      }
      toast(res?.refunded_total > 0 ? T('cp_done_refund', { amount: money(res.refunded_total) }) : res?.payment ? T('cp_done_link', { amount: money(res.payment.amount) }) : T('cp_done'));
      d.close(); onDone?.();
    } catch (e) { setErr(failText(e)); submit.disabled = false; }
  } },
  h('p', { class: 'muted', 'data-testid': 'cp-current', text: T('cp_current', { product: r.product_name || prodName(r.product_id), when: whenText(r.starts_at, r.ends_at), persons: r.persons }) }),
  field(T('cp_date'), dateIn), h('div', { class: 'fld' }, h('span', { class: 'fld-lab', text: T('cp_pick') }), slotBox), pvBox, optBox,
  field(T('cp_note'), noteIn), err,
  h('div', { class: 'row wrap' }, submit, h('button', { type: 'button', class: 'btn ghost', text: T('cp_cancel'), onclick: () => d.close() })));
  const d = dialog(T('cp_title', { no: r.order_no }), form);
  loadSlots();
  return d;
}
