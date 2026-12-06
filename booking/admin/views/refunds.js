// Hyvityskäsittely yhdessä moduulissa (HALL-TILAUS-09): kaikki hyvitys- ja peruutusdialogit ja verkkohyvitysten jatkokäsittely.
//  * yesNo / requiredYesNo: kyllä/ei-valinnat (oletus aina "ei" tai pakollinen valinta).
//  * processOnlineRefunds: verkkomaksun hyvitysrivit (status requested) käsitellään heti Edge-funktiolla käyttäjän JWT:llä.
//  * openRefundDialog: Hyvitä-dialogi (tilausnäkymä ja yhteenveto) – admin_refund / admin_refund_order.
//  * openOverpaymentFlow, changeRefundStep, loadRefundInfo, overpaymentButton: osahyvitys (booking_282–284, vain kun lippu on päällä).
//  * openCancelFlow: varauksen / tilauksen peruutus vaiherakenteella (admin_cancel_reservation, admin_refund_order).
// Sama RPC-joukko ja samat parametrit kuin ennen siirtoa; moduuli ei kutsu muita RPC:itä (ks. tests/siivous-09.test.mjs).
import { h, dialog, toast, money } from '../ui.js';
import { t, fmt } from '../talous-i18n.js';
import { friendly, formDialog, doneToast, methodLabel } from './talous-ui.js';
import { RPC, isMissingRpc } from '../talous-api.js';
import { paymentRefundLeft } from '../refund-pending.js';
import { rcText, loadRcTexts } from '../refund-cancel-texts.js';
import { prText, loadPrTexts } from '../partial-refund-texts.js';
import { cancelFlowExtras, cancelPlan, cancelConfirmKey, paymentBox } from '../order-view-logic.js';
import { partnerCreditAutoRelease } from '../partner-credit-logic.js';
import { pcrText, loadPcrTexts } from '../partner-credit-texts.js';
import { ov } from '../order-view-texts.js';
import { overpaymentView, partialEnabled, checkAmount, allocateCancelRefund, cancelAllRefundView, syntheticCancelOptions, cancelOrderArgs, changeRefundView, changeArgs, round2, errorKey } from '../partial-refund-logic.js';


// ---- kyllä/ei-valinnat ja verkkohyvitysten jatkokäsittely ----
let seq = 0;
export function yesNo({ name, legend, no, yes, hint = null, testid, disabled = false }) {
  const id = `rc${++seq}`;
  const opt = (value, label, checked) => h('label', { class: 'check big rc-opt', 'data-testid': `${testid}-${value}` },
    h('input', { type: 'radio', name, value, checked: checked || null, disabled: disabled && value === 'yes' ? true : null }), h('span', {}, h('strong', { text: label })));
  const node = h('fieldset', { class: 'rc-choice', 'data-testid': testid, 'aria-describedby': hint ? `${id}-hint` : null },
    h('legend', { text: legend }), hint ? h('p', { class: 'muted rc-hint', id: `${id}-hint`, text: hint }) : null,
    opt('no', no, true), opt('yes', yes, false));
  return { node, value: () => node.querySelector('input:checked')?.value === 'yes' };
}

/**
 * booking_280/281: pakollinen kyllä/ei-valinta ilman oletusta (lahjakorttikoodi, peruutusviesti). value() = true | false | null (ei valittu).
 * disabledYes: "Kyllä" ei valittavissa (esim. vanhentunut lahjakortti).
 */
export function requiredYesNo({ name, legend, no, yes, hint = null, testid, disabledYes = false }) {
  const id = `rc${++seq}`;
  const opt = (value, label) => h('label', { class: 'check big rc-opt', 'data-testid': `${testid}-${value}` },
    h('input', { type: 'radio', name, value, required: true, disabled: disabledYes && value === 'yes' ? true : null }), h('span', {}, h('strong', { text: label })));
  const node = h('fieldset', { class: 'rc-choice rc-required', 'data-testid': testid, 'aria-describedby': hint ? `${id}-hint` : null },
    h('legend', { text: legend }), hint ? h('p', { class: 'muted rc-hint', id: `${id}-hint`, text: hint }) : null,
    opt('yes', yes), opt('no', no));
  const value = () => { const v = node.querySelector('input:checked')?.value; return v === 'yes' ? true : v === 'no' ? false : null; };
  node.addEventListener('change', () => node.classList.remove('rc-missing'));
  return { node, value, missing: () => { const m = value() === null; node.classList.toggle('rc-missing', m); return m; } };
}

const MP_KINDS = { done: 'ok', failed: 'err', retry_later: 'warn', unverified: 'warn', db_error: 'warn', none: 'warn', off: 'warn', forbidden: 'err', error: 'warn' };
const VP_KINDS = { ...MP_KINDS, awaiting_customer: 'warn', not_settled: 'err', not_configured: 'warn' };
const MO_KINDS = { done: 'ok', pending: 'warn', awaiting_settlement: 'warn', failed: 'err', retry_later: 'warn', db_error: 'warn', not_configured: 'warn', none: 'warn', off: 'warn', forbidden: 'err', error: 'warn' };
export const CX_KINDS = { done: 'ok', failed: 'err', not_supported: 'err', retry_later: 'warn', not_configured: 'warn', none: 'warn', off: 'warn', forbidden: 'err', error: 'warn' };
export const SU_KINDS = { done: 'ok', failed: 'err', not_supported: 'err', retry_later: 'warn', not_configured: 'warn', none: 'warn', off: 'warn', forbidden: 'err', error: 'warn' };
/** Verkkomaksun hyvitysrivit (status requested) käsitellään heti: api = createTalousApi(...) (mobilepayRefund / vismapayRefund / montonioRefund). */
export async function processOnlineRefunds(api, refunds = []) {
  for (const x of refunds) {
    if (x?.status !== 'requested' || !api) continue;
    if (x.provider === 'mobilepay') { const m = await api.mobilepayRefund(x.refund_id); toast(t(MP_KINDS[m.result] ? `refund.mp.${m.result}` : 'refund.mp.error'), MP_KINDS[m.result] || 'warn'); }
    if (x.provider === 'visma_pay') { const m = await api.vismapayRefund(x.refund_id); toast(t(VP_KINDS[m.result] ? `refund.vp.${m.result}` : 'refund.vp.error'), VP_KINDS[m.result] || 'warn'); }
    if (x.provider === 'montonio') { const m = await api.montonioRefund(x.refund_id); toast(t(MO_KINDS[m.result] ? `refund.mo.${m.result}` : 'refund.mo.error'), MO_KINDS[m.result] || 'warn'); }
    if (x.provider === 'sumup' && api.sumupRefund) { const m = await api.sumupRefund(x.refund_id); toast(t(SU_KINDS[m.result] ? `refund.su.${m.result}` : 'refund.su.error'), SU_KINDS[m.result] || 'warn'); }
    if (x.provider === 'checkoutx' && api.checkoutxRefund) { const m = await api.checkoutxRefund(x.refund_id); toast(t(CX_KINDS[m.result] ? `refund.cx.${m.result}` : 'refund.cx.error'), CX_KINDS[m.result] || 'warn'); }
  }
}

// ---- Hyvitä-dialogi ----
const fld = (label, ...kids) => h('label', { class: 'fld' }, h('span', { text: label }), ...kids);

/** Tilauksen maksun hyvitys (Hyvitä-dialogi). afterChange(res, orderId) päivittää kutsujan näkymän. */
export function openRefundDialog({ api, ctx, o, refundable, suggest = null, afterChange }) {
  const left = (p) => paymentRefundLeft(p);   // maksettu − hyvitetty − keskeneräiset (requested/processing); sama raja kuin admin_refund
  const initial = (p) => { const v = suggest ? suggest(p) : left(p); return v == null ? '' : v; };   // tilausnäkymä: ylisuorituksessa esitäytetään vain liikaa maksettu osuus
  const sel = h('select', { name: 'payment', onchange: () => { const p = refundable.find((x) => String(x.payment_id) === sel.value); amount.max = left(p); amount.value = initial(p); } },
    refundable.map((p) => h('option', { value: p.payment_id, text: `${methodLabel(p.method, p.method_label)} · ${fmt.money(left(p))}` })));
  const amount = h('input', { name: 'amount', type: 'number', step: '0.01', min: '0.01', max: left(refundable[0]), value: initial(refundable[0]), inputmode: 'decimal', required: true });
  // MobilePay-verkkomaksu (provider 'mobilepay'): hyvitys lähtee MobilePayhin heti (§14.4); vihje näkyy vain sille maksulle
  const mpHint = h('p', { class: 'muted tl-hint', 'data-testid': 'refund-mp-hint', text: t('refund.mobilepay') });
  const vpHint = h('p', { class: 'muted tl-hint', 'data-testid': 'refund-vp-hint', text: t('refund.visma') });
  const moHint = h('p', { class: 'muted tl-hint', 'data-testid': 'refund-mo-hint', text: t('refund.montonio') });
  const syncHint = () => {
    const prov = refundable.find((p) => String(p.payment_id) === sel.value)?.provider;
    mpHint.hidden = prov !== 'mobilepay';
    vpHint.hidden = prov !== 'visma_pay';
    moHint.hidden = prov !== 'montonio';
  };
  sel.addEventListener('change', syncHint); syncHint();
  // booking_136: perutaanko myös tilauksen varaukset? Näkyy vain, kun voimassa olevia varauksia on ja käyttäjällä on bookings.manage (palvelin tarkistaa saman). Oletus Ei.
  const active = o.reservations.filter((r) => ['pending', 'confirmed'].includes(r.status)).length;
  const cancelQ = o.is_native && active > 0 && (api.isMock('refundOrder') || ctx.can('bookings.manage'))
    ? yesNo({ name: 'cancel_reservations', testid: 'refund-cancel-res', legend: rcText('ui.admin.refund_cancel.order_question'), hint: rcText('ui.admin.refund_cancel.order_count', { count: active }),
      no: rcText('ui.admin.refund_cancel.order_no'), yes: rcText('ui.admin.refund_cancel.order_yes') }) : null;
  formDialog(t('btn.refund'), [h('p', { class: 'muted', text: api.isMock('refund') ? t('mock.note') : t('live.note') }), fld(t('refund.payment'), sel), fld(t('refund.amount'), amount),
    fld(t('refund.reason'), h('input', { name: 'reason', required: true, maxlength: 200 })), vpHint, mpHint, moHint, cancelQ ? cancelQ.node : null], t('refund.submit'),
  async (fd) => {
    const amt = +fd.get('amount'), p = refundable.find((x) => String(x.payment_id) === fd.get('payment'));
    if (!(amt > 0) || amt > left(p)) throw new Error(t('refund.badAmount'));
    if (String(fd.get('reason') || '').trim().length < 3) throw new Error(t('refund.noReason'));
    const cancelRes = fd.get('cancel_reservations') === 'yes';
    const args = { paymentId: p.payment_id, amount: amt, reason: String(fd.get('reason')).trim() };
    const res = cancelRes ? await api.refundOrder({ ...args, cancelReservations: true }) : await api.refund(args);
    doneToast(res, cancelRes ? RPC.refundOrder : RPC.refund);
    if (cancelRes && +res?.cancelled_reservations > 0) toast(rcText('ui.admin.refund_cancel.order_cancelled', { count: res.cancelled_reservations }));
    // Verkkomaksu: rivi on 'requested' → käsittely heti (käyttäjän JWT, payments.refund), tulos näkyviin
    if (res?.status === 'requested' && !res.mock) await processOnlineRefunds(api, [{ status: 'requested', provider: p.provider, refund_id: res.refund_id }]);
    afterChange(res, o.order_id);
  });
}

// ---- osahyvitys: ylisuoritus ja muutoksen hyvitysvaihe ----
export const prErr = (e) => { const k = errorKey(e); return k ? prText(k) : (e?.message || String(e)); };

/** admin_order_refund_info; puuttuva RPC (booking_283 ajamatta) tai virhe → null (ominaisuus piiloon). */
export async function loadRefundInfo(rpc, orderId) {
  try { const r = await rpc('admin_order_refund_info', { p_order_id: orderId }); return r && r.ok !== false ? r : null; }
  catch (e) { if (isMissingRpc(e)) return null; return null; }
}

const radio = (name, value, checked, label, hint, testid, disabled = false) => h('label', { class: `ov-opt${checked ? ' is-on' : ''}${disabled ? ' is-off' : ''}`, 'data-testid': testid },
  h('input', { type: 'radio', name, value, checked: checked || null, disabled: disabled || null }),
  h('span', {}, h('strong', { text: label }), hint ? h('small', { class: 'muted', text: hint }) : null));
const num = (n, text) => h('h3', { class: 'ov-cx-q' }, h('span', { class: 'ov-num', text: String(n) }), ' ', text);

/** Maksu-kortin "Hyvitä ylisuoritus…" -nappi: palauttaa solmun vain kun palvelin sallii (lippu + oikeus + ylisuoritus). Muuten null. */
export async function overpaymentButton({ model: m, ctx, rpc, api, onDone }) {
  if (!ctx.can('payments.refund')) return null;
  await loadPrTexts(rpc).catch(() => false);
  const info = await loadRefundInfo(rpc, m.order_id);
  const view = overpaymentView(info);
  if (!view.show) return null;
  return h('button', { type: 'button', class: 'btn ghost ov-wide', 'data-testid': 'ov-pay-refund-over', text: prText('over.button'),
    onclick: () => openOverpaymentFlow({ model: m, ctx, rpc, api, onDone, info }) });
}

export async function openOverpaymentFlow({ model: m, ctx, rpc, api = null, onDone, info = null }) {
  await loadPrTexts(rpc).catch(() => false);
  info = info || await loadRefundInfo(rpc, m.order_id);
  const view = overpaymentView(info);
  const body = h('div', { class: 'ov-cx', 'data-testid': 'ov-over-flow' });
  const d = dialog(prText('over.title'), body, { wide: true });
  d.classList.add('ov-cx-dlg');
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  const submit = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'ov-over-submit' });
  const back = h('button', { type: 'button', class: 'btn ghost', text: prText('confirm.back'), onclick: () => d.close() });
  if (!view.show) {
    body.append(h('p', { class: 'muted', 'data-testid': 'ov-over-why', text: prText(view.reason === 'invoice_locked' ? 'refund.invoice_locked' : view.reason === 'no_permission' ? 'refund.no_permission' : view.reason === 'disabled' ? 'errors.partial_refunds_disabled' : 'over.nothing') }), h('div', { class: 'ov-cx-foot' }, back));
    return d;
  }
  const hasEmail = !!m.customer?.email;
  const st = { amount: String(view.max).replace('.', ','), payment: '', notify: hasEmail ? null : 'no' };
  const amountIn = h('input', { name: 'over_amount', inputmode: 'decimal', value: st.amount, 'data-testid': 'ov-over-amount', 'aria-label': prText('over.amount') });
  const reason = h('input', { name: 'over_reason', maxlength: 200, value: prText('over.reason_default'), 'data-testid': 'ov-over-reason' });
  const paySel = h('select', { name: 'over_payment', 'data-testid': 'ov-over-payment' },
    h('option', { value: '', text: prText('over.payment_auto') }),
    ...view.payments.map((p) => h('option', { value: String(p.payment_id), text: `${p.method}${p.online ? ' (verkko)' : ''} · ${money(p.cap)}` })));
  const msgBox = h('div', {});
  const sumBox = h('p', { class: 'muted ov-small', 'data-testid': 'ov-over-summary' });
  function maxFor() { const p = view.payments.find((x) => String(x.payment_id) === st.payment); return p ? Math.min(view.max, p.cap) : view.max; }
  function paint() {
    const chk = checkAmount(amountIn.value, maxFor());
    msgBox.replaceChildren(hasEmail
      ? h('fieldset', { class: 'ov-cx-sec', 'data-testid': 'ov-over-message' }, h('legend', {}, num(3, prText('message.question'))),
          radio('over_notify', 'yes', st.notify === 'yes', prText('message.yes_receipt'), null, 'ov-over-notify-yes'),
          radio('over_notify', 'no', st.notify === 'no', prText('message.no'), null, 'ov-over-notify-no'))
      : h('p', { class: 'muted ov-small', text: prText('message.no_email') }));
    const online = view.payments.some((p) => p.online && (st.payment === '' || String(p.payment_id) === st.payment));
    sumBox.textContent = chk.ok ? prText('confirm.refund_overpaid', { amount: money(chk.amount) }) : prText('refund.amount_invalid', { max: money(maxFor()) });
    submit.textContent = chk.ok ? prText('confirm.refund_overpaid', { amount: money(chk.amount) }) : prText('confirm.refund_overpaid', { amount: '…' });
    submit.disabled = !chk.ok || st.notify == null;
    montNote.hidden = !online;
  }
  const montNote = h('p', { class: 'muted ov-small', text: prText('refund.montonio_note') });
  body.append(
    h('p', { class: 'muted ov-small', text: prText('over.sub', { no: m.order_no, over: money(view.overpaid ?? view.max) }) }),
    h('fieldset', { class: 'ov-cx-sec', 'data-testid': 'ov-over-refund' }, h('legend', {}, num(2, prText('steps.refund').replace(/^\d\s*/, ''))),
      h('label', { class: 'fld' }, h('span', { text: `${prText('over.amount')} (${prText('refund.max', { amount: money(view.max) })})` }), amountIn),
      h('label', { class: 'fld' }, h('span', { text: prText('over.payment') }), paySel),
      h('label', { class: 'fld' }, h('span', { text: prText('refund.reason') }), reason),
      view.nonRefundable > 0.004 ? h('p', { class: 'muted ov-small', text: prText('over.non_refundable', { amount: money(view.nonRefundable) }) }) : null, montNote),
    msgBox, h('div', { class: 'ov-cx-sec' }, num(4, prText('steps.confirm').replace(/^\d\s*/, '')), sumBox), err, h('div', { class: 'ov-cx-foot' }, back, submit));
  body.addEventListener('input', (e) => { if (e.target === amountIn) { err.hidden = true; paint(); } });
  body.addEventListener('change', (e) => {
    if (e.target === paySel) st.payment = paySel.value;
    if (e.target.name === 'over_notify') st.notify = e.target.value;
    err.hidden = true; paint();
  });
  submit.onclick = async () => {
    const chk = checkAmount(amountIn.value, maxFor());
    if (!chk.ok || st.notify == null) { err.textContent = prText('message.choose'); err.hidden = false; return; }
    submit.disabled = true;
    try {
      const res = await rpc('admin_refund_overpayment', { p_order_id: m.order_id, p_amount: chk.amount, p_payment_id: st.payment ? Number(st.payment) : null, p_reason: reason.value.trim() || prText('over.reason_default'), p_notify: st.notify === 'yes' });
      await processOnlineRefunds(api, res?.refunds);
      toast(prText('over.done', { amount: money(res?.refunded_total ?? chk.amount) }));
      d.close(); onDone?.();
    } catch (e) { err.textContent = prErr(e); err.hidden = false; submit.disabled = false; }
  };
  paint();
  return d;
}

/**
 * Muutosdialogin hyvitysvaihe. Kutsutaan ennen admin_change_booking-kutsua. Palauttaa:
 *   { skip: true, args: {}, hint?: 'price_up'|'disabled' }   ei hyvitysvaihetta (ei ylisuoritusta, lippu pois, ei oikeutta, esikatselu puuttuu)
 *   { cancelled: true }                                         käyttäjä perui
 *   { args: { p_refund_amount?, p_refund_reason?, p_notify } } valinta
 * Esikatselua ei vaadita: puuttuva RPC → ei hyvitysvaihetta, muutos toimii kuten ennen.
 */
export async function changeRefundStep({ rpc, previewArgs, hasEmail = false }) {
  await loadPrTexts(rpc).catch(() => false);
  let prev = null;
  try { prev = await rpc('admin_change_booking_preview', previewArgs); } catch (e) { return { skip: true, args: {}, hint: isMissingRpc(e) ? null : 'preview_failed', error: e }; }
  const view = changeRefundView(prev);
  if (!view.show) return { skip: true, args: {}, hint: view.reason === 'price_up' ? 'price_up' : view.reason === 'disabled' ? 'disabled' : null, view };
  return new Promise((resolve) => {
    const st = { refund: null, amount: String(view.max).replace('.', ','), notify: hasEmail ? null : 'no' };
    const body = h('div', { class: 'ov-cx', 'data-testid': 'ov-change-refund' });
    const d = dialog(prText('change.title'), body, { wide: true });
    d.classList.add('ov-cx-dlg');
    let settled = false;
    const finish = (v) => { if (settled) return; settled = true; resolve(v); d.close(); };
    d.addEventListener('close', () => { if (!settled) { settled = true; resolve({ cancelled: true }); } });
    const err = h('p', { class: 'err', role: 'alert', hidden: true });
    const amountIn = h('input', { name: 'chg_amount', inputmode: 'decimal', value: st.amount, 'data-testid': 'ov-chg-amount', 'aria-label': prText('refund.partial_amount') });
    const reason = h('input', { name: 'chg_reason', maxlength: 200, value: '', 'data-testid': 'ov-chg-reason', 'aria-label': prText('refund.reason') });
    const submit = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'ov-chg-submit' });
    const cancel = h('button', { type: 'button', class: 'btn ghost', text: prText('confirm.back'), onclick: () => finish({ cancelled: true }) });
    const content = h('div', {});
    const nonRef = view.nonRefundable > 0.004 ? h('p', { class: 'muted ov-small', text: prText('refund.gift_excluded', { amount: money(view.max) }) }) : null;
    function paint() {
      const chk = st.refund === 'partial' ? checkAmount(amountIn.value, view.max) : { ok: true, amount: view.max };
      content.replaceChildren(
        h('p', { 'data-testid': 'ov-chg-prices' }, h('strong', { text: prText('change.new_price', { old: money(view.oldTotal), new: money(view.newTotal) }) }), ' · ', prText('change.diff', { diff: money(view.diff) })),
        h('p', { class: 'muted ov-small', text: prText('change.overpaid', { over: money(view.overpaid ?? view.max) }) }),
        h('fieldset', { class: 'ov-cx-sec', 'data-testid': 'ov-chg-refund' }, h('legend', {}, num(2, prText('refund.question'))),
          radio('chg_refund', 'diff', st.refund === 'diff', prText('change.refund_diff', { amount: money(view.max) }), null, 'ov-chg-diff'),
          radio('chg_refund', 'partial', st.refund === 'partial', prText('refund.partial'), prText('refund.max', { amount: money(view.max) }), 'ov-chg-partial'),
          st.refund === 'partial' ? h('label', { class: 'fld' }, h('span', { text: prText('refund.partial_amount') }), amountIn) : null,
          radio('chg_refund', 'none', st.refund === 'none', prText('change.keep_overpaid'), null, 'ov-chg-none'),
          st.refund === 'diff' || st.refund === 'partial' ? h('label', { class: 'fld' }, h('span', { text: prText('refund.reason') }), reason) : null,
          nonRef, h('p', { class: 'muted ov-small', text: prText('refund.montonio_note') })),
        hasEmail ? h('fieldset', { class: 'ov-cx-sec', 'data-testid': 'ov-chg-message' }, h('legend', {}, num(3, prText('message.question'))),
          radio('chg_notify', 'yes', st.notify === 'yes', prText('message.yes_change_with_receipt'), null, 'ov-chg-notify-yes'),
          radio('chg_notify', 'no', st.notify === 'no', prText('message.no'), null, 'ov-chg-notify-no')) : h('p', { class: 'muted ov-small', text: prText('message.no_email') }));
      const refunding = st.refund === 'diff' || st.refund === 'partial';
      submit.textContent = refunding && chk.ok ? prText('confirm.change_refund', { amount: money(chk.amount) }) : prText('confirm.change_only');
      submit.disabled = st.refund == null || st.notify == null || (st.refund === 'partial' && !chk.ok);
    }
    body.append(content, err, h('div', { class: 'ov-cx-foot' }, cancel, submit));
    body.addEventListener('change', (e) => {
      if (e.target.name === 'chg_refund') st.refund = e.target.value;
      if (e.target.name === 'chg_notify') st.notify = e.target.value;
      err.hidden = true; paint();
    });
    body.addEventListener('input', (e) => { if (e.target === amountIn) { st.amount = amountIn.value; paint(); } });
    submit.onclick = () => {
      const chk = st.refund === 'partial' ? checkAmount(amountIn.value, view.max) : { ok: true, amount: view.max };
      if (st.refund == null || st.notify == null || !chk.ok) { err.textContent = st.notify == null ? prText('message.choose') : prText('refund.amount_invalid', { max: money(view.max) }); err.hidden = false; return; }
      finish({ args: changeArgs({ refund: st.refund, amount: chk.amount, notify: st.notify, reason: reason.value.trim() || null }, view), view });
    };
    paint();
  });
}

// ---- peruutusdialogi ----
const resLine = (r) => `${r.product_name || ''} ${fmt.dt(r.starts_at)} · ${ov('order_view.persons', { n: r.persons })} · ${money(r.item_total + (r.addons || []).reduce((s, a) => s + (+a.line_total || 0), 0))}`;

export async function openCancelFlow({ model: m, reservationId = null, ctx, rpc, api = null, onDone }) {
  const can = ctx.can;
  const body = h('div', { class: 'ov-cx', 'data-testid': 'ov-cancel-flow' });
  const multi = (m.active || []).length > 1;
  const d = dialog(ov('order_cancel.title'), body, { wide: true });
  d.classList.add('ov-cx-dlg');
  const st = { scope: multi ? (reservationId ? 'one' : null) : 'one', target: reservationId || (m.active[0]?.id ?? null), refund: 'none', preview: null, previewFor: null, opts: new Map(), optsMissing: false, gift: null, notify: null, info: null, partialAmt: '' };
  const reason = h('input', { name: 'refund_reason', maxlength: 200, 'data-testid': 'ov-cx-reason' });
  const partialIn = h('input', { name: 'refund_partial_amount', inputmode: 'decimal', 'data-testid': 'ov-cx-partial-amount', 'aria-label': prText('refund.partial_amount') });
  const submit = h('button', { type: 'button', class: 'btn danger', 'data-testid': 'ov-cx-submit' });
  const back = h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'ov-cx-back', text: ov('order_cancel.back'), onclick: () => d.close() });
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  const sub = h('p', { class: 'muted ov-small', text: ov('order_cancel.sub', { no: m.order_no, name: m.customer?.name || '', count: ov('order_view.meta_count', { n: m.reservations.length }) }) });
  const steps = h('ol', { class: 'ov-steps', 'aria-hidden': 'true' });
  const content = h('div', { class: 'ov-cx-body' });
  body.append(sub, steps, content, err, h('div', { class: 'ov-cx-foot' }, back, submit));

  // booking_280: peruutuksen valinnat varauskohtaisesti (välimuisti). Puuttuva RPC → vanha toiminta.
  async function ensureOptions(ids) {
    if (st.pcAuto === undefined) { st.pcAuto = await partnerCreditAutoRelease(rpc); if (st.pcAuto) await loadPcrTexts(rpc).catch(() => {}); }   // booking_385
    if (st.optsMissing) return;
    for (const id of ids) {
      if (st.opts.has(String(id))) continue;
      try { const o = await rpc('admin_reservation_cancel_options', { p_reservation_id: id }); st.opts.set(String(id), o && o.ok !== false ? o : null); }
      catch (e) { if (isMissingRpc(e)) { st.optsMissing = true; st.opts.clear(); return; } st.opts.set(String(id), null); }
    }
  }
  async function ensurePreview() {
    if (st.scope !== 'one' || !st.target || !can('payments.refund') || m.locked) return;
    if (st.previewFor === st.target) return;
    st.previewFor = st.target; st.preview = null;
    try { st.preview = await rpc('admin_reservation_refund_preview', { p_reservation_id: st.target }); } catch { st.preview = null; }
  }
  const radio = (name, value, checked, label, hint, testid, disabled = false) => h('label', { class: `ov-opt${checked ? ' is-on' : ''}${disabled ? ' is-off' : ''}`, 'data-testid': testid },
    h('input', { type: 'radio', name, value, checked: checked || null, disabled: disabled || null }),
    h('span', {}, h('strong', { text: label }), hint ? h('small', { class: 'muted', text: hint }) : null));
  const num = (n, text, off = false) => h('h3', { class: `ov-cx-q${off ? ' is-off' : ''}` }, h('span', { class: 'ov-num', text: String(n) }), ' ', text);

  async function paint() {
    await ensurePreview();
    const planIds = cancelPlan(m, { reservationId: st.target, scope: st.scope, can, preview: st.preview }).targets.map((r) => r.id);
    await ensureOptions(planIds);
    if (!d.open) return;
    // booking_283 (PR 3): lippu päällä → koko tilauksen peruutus on atominen (admin_cancel_order) ja "Hyvitä osa" on käytössä
    const atomic = st.scope === 'all' && partialEnabled(st.info) && !st.info.gift_card_sale;
    const optsFor = atomic ? [syntheticCancelOptions(st.info, { firstReservationId: planIds[0], hasEmail: !!m.customer?.email })]
      : (st.optsMissing ? null : planIds.map((id) => st.opts.get(String(id)) ?? null));
    const ex = cancelFlowExtras({ scope: atomic ? 'one' : st.scope, locked: !!m.locked, options: optsFor, gift: st.gift, notify: st.notify, refunding: st.refund !== 'none', partnerCredit: st.pcAuto === true });
    // Rahahyvitys yhdelle varaukselle = money_share (lahjakortti- ja kumppaniosuus eivät ole rahahyvitystä, booking_280)
    const preview = ex.moneyShare != null && st.preview ? { ...st.preview, total: ex.moneyShare } : st.preview;
    const plan = cancelPlan(m, { reservationId: st.target, scope: st.scope, can, preview });
    // Koko tilaus + lahjakorttivalinta: admin_refund_order ei tunne lahjakorttivalintaa → peruutus ilman rahahyvitystä, raha erikseen.
    if (atomic) {
      const used = (m.reservations || []).some((r) => ['completed', 'no_show'].includes(r.status) || (r.checkin_at && r.status !== 'cancelled'));
      const av = cancelAllRefundView(st.info, { used });
      plan.refund = av.show ? { show: true, reason: null, options: ['full', 'partial', 'none'], amount: av.max } : { show: false, reason: ['invoice_locked', 'no_permission', 'partly_used'].includes(av.reason) ? av.reason : 'nothing', options: [], amount: 0 };
    } else if (plan.scope === 'all' && ex.gift.show && plan.refund.show) plan.refund = { show: false, reason: null, rcReason: 'all_gift_refund_separately', options: [], amount: 0 };
    else if (plan.scope === 'one' && plan.refund.show && partialEnabled(st.info)) plan.refund.options = ['full', 'partial', 'none'];
    plan.steps = plan.steps.map((s) => (s.key === 'message' ? { ...s, shown: ex.notify.show } : s));
    if (!plan.refund.show) st.refund = 'none';
    st.refundMax = plan.refund.amount;
    const box = paymentBox(m, { can });
    const offline = (st.preview?.payments || []).some((p) => p.online_off);
    steps.replaceChildren(...plan.steps.map((s, i) => h('li', { class: `${s.shown ? '' : 'is-off'}`, text: `${i + 1} ${ov(`order_cancel.step.${s.key}`)}` })));
    const parts = [];
    // 1 Mitä
    if (plan.multi) {
      const others = (m.active || []).filter((r) => String(r.id) !== String(st.target));
      parts.push(h('fieldset', { class: 'ov-cx-sec', 'data-testid': 'ov-cx-what' }, h('legend', {}, num(1, ov('order_cancel.q_what'))),
        ...(m.active || []).map((r) => radio('what', `one:${r.id}`, st.scope === 'one' && String(st.target) === String(r.id),
          ov('order_cancel.opt_one', { i: r.index, n: r.count, what: resLine(r) }),
          others.length && st.scope === 'one' && String(st.target) === String(r.id) ? ov('order_cancel.opt_one_rest') : null, `ov-cx-one-${r.id}`)),
        radio('what', 'all', st.scope === 'all', ov('order_cancel.opt_all', { no: m.order_no, count: ov('order_view.meta_count', { n: (m.active || []).length }), amount: money(m.balance.total) }), null, 'ov-cx-all')));
    } else {
      const r = plan.target;
      parts.push(h('div', { class: 'ov-cx-sec' }, num(1, ov('order_cancel.q_what')), r ? h('p', { class: 'ov-opt is-on' }, h('strong', { text: ov('order_cancel.opt_one', { i: r.index, n: r.count, what: resLine(r) }) })) : null));
    }
    // 2 Hyvitys
    const refundSec = h('fieldset', { class: 'ov-cx-sec', 'data-testid': 'ov-cx-refund' }, h('legend', {}, num(2, ov('order_cancel.q_refund'), !plan.refund.show)));
    if (plan.refund.show) {
      const label = plan.scope === 'all' ? ov('order_cancel.refund_full_order', { amount: money(plan.refund.amount) }) : ov('order_cancel.refund_full', { amount: money(plan.refund.amount) });
      refundSec.append(radio('refund', 'full', st.refund === 'full', label, null, 'ov-cx-refund-full', offline),
        ...(plan.refund.options.includes('partial') ? [radio('refund', 'partial', st.refund === 'partial', prText('refund.partial'), prText('refund.max', { amount: money(plan.refund.amount) }), 'ov-cx-refund-partial', offline)] : []),
        radio('refund', 'none', st.refund === 'none', ov('order_cancel.refund_none'), null, 'ov-cx-refund-none'));
      if (st.refund === 'partial') refundSec.append(h('label', { class: 'fld' }, h('span', { text: prText('refund.partial_amount') }), partialIn));
      if (offline) refundSec.append(h('p', { class: 'muted ov-small', text: ov('order_cancel.refund_online_off') }));
      if (plan.refund.unallocated) refundSec.append(h('p', { class: 'muted ov-small', text: ov('order_cancel.refund_unallocated') }));
      if (st.refund === 'full' || st.refund === 'partial') refundSec.append(h('label', { class: 'fld' }, h('span', { text: ov('order_cancel.refund_reason') }), reason));
      if (atomic) refundSec.append(h('p', { class: 'muted ov-small', 'data-testid': 'ov-cx-atomic', text: prText('cancel.atomic_note') }));
      if (box.giftCard > 0.004 && !ex.active) refundSec.append(h('p', { class: 'muted ov-small', text: ov('order_cancel.gift_note') }));
    } else if (plan.refund.rcReason) {
      refundSec.append(h('p', { class: 'muted ov-small', 'data-testid': 'ov-cx-refund-why', text: rcText(`ui.admin.refund_cancel.${plan.refund.rcReason}`) }));
    } else if (plan.refund.reason) {
      refundSec.append(h('p', { class: 'muted ov-small', 'data-testid': 'ov-cx-refund-why', text: ov(`order_cancel.refund_hidden.${plan.refund.reason}`) }));
    }
    if (box.partner > 0.004 && !ex.partnerNotes.length) refundSec.append(h('p', { class: 'muted ov-small', text: ov('order_cancel.partner_note') }));
    // booking_280: lahjakorttikoodi voimaan? (pakollinen, ei oletusta; vanhentuneelle vain "Ei")
    if (ex.gift.show) {
      refundSec.append(h('div', { class: 'ov-cx-sub', 'data-testid': 'ov-cx-gift' },
        h('p', {}, h('strong', { text: rcText('ui.admin.refund_cancel.gift_card_question') })),
        ...ex.gift.cards.map((g) => h('p', { class: 'muted ov-small', text: rcText('ui.admin.refund_cancel.gift_card_share', { amount: money(g.amount), code: g.code_last4 || '', date: g.valid_to ? fmt.date(g.valid_to) : '–' }) })),
        ex.gift.expired ? h('p', { class: 'muted ov-small', text: rcText('ui.admin.refund_cancel.gift_card_expired') }) : null,
        radio('gift', 'keep', st.gift === 'keep', rcText('ui.admin.refund_cancel.gift_card_keep', { amount: money(ex.gift.total) }), null, 'ov-cx-gift-keep', ex.gift.expired),
        radio('gift', 'forfeit', st.gift === 'forfeit', rcText('ui.admin.refund_cancel.gift_card_forfeit'), null, 'ov-cx-gift-forfeit')));
    }
    for (const k of ex.partnerNotes) refundSec.append(h('p', { class: 'tl-note ov-small', 'data-testid': 'ov-cx-partner', text: k.key === 'partner_share_credit' ? pcrText('cancel_partner_share', { amount: money(k.vars.amount) }) : rcText(`ui.admin.refund_cancel.${k.key}`, k.vars ? { amount: money(k.vars.amount) } : undefined) }));   // booking_385
    parts.push(refundSec);
    // 3 Viesti (booking_281): yksi peruutusviesti heti; hyvitysteksti tilan mukaan, ei hyvitystä → ei mainintaa
    if (ex.notify.show) {
      parts.push(h('fieldset', { class: 'ov-cx-sec', 'data-testid': 'ov-cx-message' }, h('legend', {}, num(3, rcText('ui.admin.refund_cancel.notify_question'))),
        h('p', { class: 'muted ov-small', 'data-testid': 'ov-cx-notify-hint', text: rcText(`ui.admin.refund_cancel.${ex.notify.hintKey}`) }),
        radio('notify', 'yes', st.notify === 'yes', rcText('ui.admin.refund_cancel.notify_yes'), null, 'ov-cx-notify-yes'),
        radio('notify', 'no', st.notify === 'no', rcText('ui.admin.refund_cancel.notify_no'), null, 'ov-cx-notify-no')));
    } else {
      const why = ex.notify.reason ? rcText(`ui.admin.refund_cancel.${ex.notify.reason}`) : ov('order_cancel.message_later');
      parts.push(h('div', { class: 'ov-cx-sec is-off', 'data-testid': 'ov-cx-message' }, num(3, ov('order_cancel.step.message'), true), h('p', { class: 'muted ov-small', text: why })));
    }
    // 4 Yhteenveto
    const refunding = plan.refund.show && st.refund !== 'none';
    const refundAmt = st.refund === 'partial' ? round2(String(partialIn.value).replace(',', '.')) : plan.refund.amount;
    const what = plan.scope === 'all' ? ov('order_cancel.sum_all', { count: ov('order_view.meta_count', { n: plan.targets.length }) })
      : plan.target ? ov('order_view.res_index', { i: plan.target.index, n: plan.target.count }) + ` · ${plan.target.product_name || ''} ${fmt.date(plan.target.starts_at)}` : '–';
    parts.push(h('div', { class: 'ov-cx-sec' }, num(4, ov('order_cancel.q_summary')),
      h('dl', { class: 'ov-kv ov-cx-sum', 'data-testid': 'ov-cx-summary' },
        h('dt', { text: ov('order_cancel.sum_what') }), h('dd', { text: what }),
        h('dt', { text: ov('order_cancel.sum_total') }), h('dd', { text: `${money(plan.totalBefore)} → ${money(plan.totalAfter)}` }),
        h('dt', { text: ov('order_cancel.sum_refund') }), h('dd', { text: refunding ? money(refundAmt) : ov('order_cancel.sum_refund_none') }))));
    content.replaceChildren(...parts);
    submit.textContent = st.refund === 'partial' && plan.refund.show ? prText(plan.scope === 'all' ? 'confirm.cancel_all_refund_partial' : 'confirm.cancel_refund_partial', { amount: money(refundAmt) })
      : ov(`order_cancel.${cancelConfirmKey(plan, st.refund)}`, { amount: money(plan.refund.amount) });
    submit.disabled = !plan.ready;
    submit.onclick = () => go(plan, ex);
  }
  content.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'what') { if (t.value === 'all') st.scope = 'all'; else { st.scope = 'one'; st.target = Number(t.value.slice(4)); } st.refund = 'none'; paint(); }
    if (t.name === 'refund') { st.refund = t.value; if (t.value === 'partial' && !partialIn.value) partialIn.value = String(round2(st.refundMax || 0)).replace('.', ','); paint(); }
    if (t.name === 'gift' || t.name === 'notify') { st[t.name] = t.value; err.hidden = true; paint(); }
  });

  content.addEventListener('input', (e) => { if (e.target === partialIn) { err.hidden = true; paint(); } });

  async function go(plan, ex) {
    err.hidden = true;
    if (ex.missing.length) { err.textContent = rcText('ui.admin.refund_cancel.choose_required'); err.hidden = false; return; }
    const refunding = plan.refund.show && st.refund !== 'none';
    const partialChk = st.refund === 'partial' && plan.refund.show ? checkAmount(partialIn.value, plan.refund.amount) : null;
    if (partialChk && !partialChk.ok) { err.textContent = prText('refund.amount_invalid', { max: money(plan.refund.amount) }); err.hidden = false; return; }
    const atomicGo = plan.scope === 'all' && partialEnabled(st.info) && !st.info.gift_card_sale;
    if (refunding && plan.scope === 'all' && reason.value.trim().length < 3) { err.textContent = ov('order_cancel.need_reason'); err.hidden = false; return; }
    submit.disabled = true;
    try {
      if (atomicGo) {
        // booking_283: yksi atominen kutsu (yksi hyvitys / maksu, lahjakorttivalinta, yksi viesti); ks. admin_cancel_order
        const alloc = allocateCancelRefund(st.info, st.refund === 'full' ? 'full' : st.refund === 'partial' ? 'partial' : 'none', partialChk?.amount || 0);
        if (refunding && !alloc.length) { err.textContent = prText('refund.amount_invalid', { max: money(plan.refund.amount) }); err.hidden = false; submit.disabled = false; return; }
        const res = await rpc('admin_cancel_order', cancelOrderArgs({ orderId: m.order_id, reason: refunding ? reason.value.trim() : null, refund: alloc,
          notify: ex.notify.show ? st.notify === 'yes' : null, giftKeep: ex.gift.show ? st.gift === 'keep' : null }));
        await processOnlineRefunds(api, res?.refunds);
        toast(+res?.refunded_total > 0 ? ov('order_cancel.done_refunded', { amount: money(res.refunded_total) }) : ov('order_cancel.done'));
      } else if (plan.scope === 'one') {
        const res = await rpc('admin_cancel_reservation', { p_reservation_id: plan.target.id, p_reason: 'henkilökunta', p_refund: st.refund === 'full', p_refund_reason: refunding ? (reason.value.trim() || null) : null, ...(partialChk ? { p_refund_amount: partialChk.amount } : {}), ...ex.argsFor(plan.target.id) });
        await processOnlineRefunds(api, res?.refunds);
        toast(+res?.refunded_total > 0 ? ov('order_cancel.done_refunded', { amount: money(res.refunded_total) }) : ov('order_cancel.done'));
      } else if (refunding) {
        const res = await api.refundOrder({ paymentId: plan.refund.payment_id, amount: plan.refund.amount, reason: reason.value.trim(), cancelReservations: true });
        if (res?.status === 'requested') await processOnlineRefunds(api, [{ status: 'requested', provider: plan.refund.provider, refund_id: res.refund_id }]);
        toast(ov('order_cancel.done_refunded', { amount: money(plan.refund.amount) }));
      } else {
        let n = 0;
        for (const r of plan.targets) {
          try { await rpc('admin_cancel_reservation', { p_reservation_id: r.id, p_reason: 'henkilökunta', p_refund: false, p_refund_reason: null, ...ex.argsFor(r.id) }); n += 1; }
          catch (e) {
            // Ei atominen (PR 1): tulos jää näkyviin dialogiin (ei vain ohimenevä ilmoitus), uusi yritys estetään ja näkymä päivitetään.
            const msg = ov('order_cancel.partial_fail', { done: n, total: plan.targets.length, error: friendly(e) });
            err.textContent = msg; err.hidden = false; err.dataset.testid = 'ov-cx-partial';
            submit.hidden = true; back.textContent = ov('order_cancel.close'); toast(msg, 'err'); onDone?.(); return;
          }
        }
        toast(ov('order_cancel.done'));
      }
      d.close(); onDone?.();
    } catch (e) { const k = errorKey(e); err.textContent = k ? prText(k) : friendly(e); err.hidden = false; submit.disabled = false; }
  }
  await Promise.all([loadRcTexts(rpc).catch(() => false), loadPrTexts(rpc).catch(() => false)]);
  st.info = await loadRefundInfo(rpc, m.order_id);   // null (RPC puuttuu / virhe) → PR 1–2 -toiminta ennallaan
  await paint();
  return d;
}
