// Varauksen muutos hallinnasta (Muuta / siirrä): sama voimassa oleva RPC (admin_change_booking) ja samat parametrit kuin ennen.
// Käyttäjät: koko tilausnäkymän rivitoiminto (order-view.js), päivänäkymän rivivalikko (day-actions.js, day.js). Hyvitysvaihe: ./refunds.js.
import { rpc, fn } from '../sb.js';
import { createTalousApi } from '../talous-api.js';
import { createLatestGate } from '../reservation-dialog-logic.js';
import { staffInvoiceChange } from '../addon-lock-logic.js';
import { alt } from '../addon-lock-texts.js';
import { staffPersonsMax, bookingNotices, bookingAction, isPrivateConflict, slotBookable } from '../nb-logic.js';
import { loadBookingTexts, bookingText, noticeText } from '../booking-texts.js';
import { confirmDialog } from '../confirm.js';
import { helsinkiIso } from '../ui.js';
import { stepper } from '../stepper.js';
import { h, dialog, toast, run, fmtDay, fmtTime, timeValue, money, field, empty, errMsg } from '../ui.js';
import { formatWhenRange, spansDays } from '../when-range.js';
import { prText } from '../partial-refund-texts.js';
import { errorKey } from '../partial-refund-logic.js';
import { changeRefundStep, processOnlineRefunds } from './refunds.js';

export function changeDialog(r, onChange, order = null, can = () => false) {
  const isAdmin = !!can('bookings.override');
  loadBookingTexts(rpc).catch(() => {});
  const day = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
  const st = { date: day(r.starts_at), session: null, blocks: [] };
  const loads = createLatestGate();
  let open = true;
  const sessionsBox = h('div', { class: 'stack' });
  const warnBox = h('div', { class: 'nb-warn', role: 'status', hidden: true, 'data-testid': 'move-warning' });
  const pst = stepper({ label: 'Henkilömäärä', value: r.persons, min: 1, max: staffPersonsMax({ min_persons: 1 }), size: 'lg', onChange: () => paintMove() }); const persons = pst.input;
  const timeIn = h('input', { type: 'time', step: '300', value: timeValue(r.starts_at), 'data-testid': 'move-time', 'aria-label': bookingText('off_time') });
  const dateIn = h('input', { type: 'date', value: st.date, onchange: (e) => { st.date = e.target.value; st.session = null; load(); } });
  function paintMove() {
    const base = st.session || (st.slots && !st.slots.length ? { status: 'off_schedule', off_schedule: true, off_code: 'no_session', mode: r.mode, blocked: (st.blocks || []).some((b) => b.starts_at < `${st.date}T23:59` && b.ends_at > `${st.date}T00:00`) } : null);
    const notices = base ? bookingNotices(base, +persons.value || r.persons) : [];
    if (base?.off_schedule && timeIn.value && timeIn.value !== timeValue(r.starts_at)) notices.push({ kind: 'off', code: 'outside_hours' });
    const seen = new Set();
    const uniq = notices.filter((n) => { const k = n.kind + n.code; if (seen.has(k)) return false; seen.add(k); return true; });
    const shown = bookingAction(uniq, isAdmin).shown;
    warnBox.hidden = !shown.length;
    warnBox.replaceChildren(...shown.map((n) => h('p', { text: noticeText(n) })));
    return uniq;
  }
  async function load() {
    const token = loads.next();
    sessionsBox.replaceChildren(h('p', { class: 'muted', text: 'Ladataan…' }));
    let v;
    try { v = await rpc('admin_day_view', { p_date: st.date }); }
    catch (e) {
      if (open && loads.isCurrent(token)) sessionsBox.replaceChildren(h('p', { class: 'err', text: errMsg(e) }));
      return;
    }
    if (!open || !loads.isCurrent(token)) return;
    st.blocks = v.blocks || [];
    const available = (v.sessions || []).filter((x) => x.product_id === r.product_id && x.status !== 'closed');
    st.slots = available;
    sessionsBox.replaceChildren(available.length ? h('div', { class: 'slotpick', role: 'radiogroup', 'aria-label': 'Uusi vuoro' }, available.map((x) => {
      const same = x.starts_at === r.starts_at;
      const conflict = isPrivateConflict(x) && !same;
      const ok = same || slotBookable(x);
      const caption = same ? 'nykyinen vuoro' : conflict ? bookingText('slot_taken') : x.status === 'available' ? (x.mode === 'exclusive' ? 'vapaa' : `${x.remaining} vapaana`) : x.status === 'full' ? bookingText(isAdmin ? 'slot_full' : 'slot_full_staff') : bookingText('slot_closed');
      const b = h('button', { type: 'button', role: 'radio', 'aria-checked': 'false', class: `slotbtn ${x.status}${conflict ? ' private' : ''}`, 'data-state': conflict ? 'private' : (x.status || ''), disabled: !ok || null, onclick: () => { st.session = same ? null : x; sessionsBox.querySelectorAll('.slotbtn').forEach((y) => y.setAttribute('aria-checked', 'false')); b.setAttribute('aria-checked', 'true'); paintMove(); } },
        h('strong', { text: `${fmtTime(x.starts_at)}–${fmtTime(x.ends_at)}` }), h('small', { text: caption }));
      return b;
    })) : empty(bookingText('off_no_rule')));
    paintMove();
  }
  const changeUi = staffInvoiceChange(order);
  timeIn.addEventListener('input', () => paintMove());
  const f = h('form', { class: 'stack', onsubmit: (ev) => { ev.preventDefault(); run(f.querySelector('button[type=submit]'), async () => {
    const notices = paintMove();
    const custom = !st.session && timeIn.value && (st.date !== day(r.starts_at) || timeIn.value !== timeValue(r.starts_at));
    const args = { p_reservation_id: r.reservation_id, p_persons: +persons.value !== r.persons ? +persons.value : null };
    if (st.session) { args.p_rule_id = st.session.rule_id; args.p_date = st.date; }
    else if (custom && r.rule_id) {
      const start = helsinkiIso(`${st.date}T${timeIn.value}`);
      const dur = Math.max(0, new Date(r.ends_at) - new Date(r.starts_at)) || 90 * 60000;
      args.p_rule_id = r.rule_id; args.p_date = st.date; args.p_start = start; args.p_end = new Date(new Date(start).getTime() + dur).toISOString();
    }
    if (args.p_persons == null && !st.session && !custom) throw new Error(bookingText('change_need'));
    let previewNotes = [];
    try {
      const prev = await rpc('admin_preview_booking_limits', { p_kind: 'shift', p_rule_id: args.p_rule_id || r.rule_id, p_date: args.p_date || st.date, p_persons: +persons.value, p_start: args.p_start || null, p_end: args.p_end || null, p_exclude_reservation: r.reservation_id });
      previewNotes = (prev?.overbook || []).map((x) => ({ kind: 'overbook', code: x.code, used: x.used, capacity: x.capacity, persons: x.persons, max: x.max }))
        .concat((prev?.off_schedule || []).map((x) => ({ kind: 'off', code: x.code })))
        .concat((prev?.conflict || []).map((x) => ({ kind: 'conflict', code: x.code })));
    } catch { /* varoitus jää paikalliseksi, jos esikatselua ei vielä ole */ }
    const action = bookingAction([...notices, ...previewNotes], isAdmin);
    if (action.blocked.length) throw new Error(action.blocked.map(noticeText).join(' '));
    const over = action.allowOverbook;
    const off = action.allowOff || !!st.session?.blocked || !!args.p_start || (!st.slots?.length && !!args.p_date);
    if (over || off) {
      const yes = await confirmDialog({
        title: over && off ? bookingText('both_title') : over ? bookingText('over_title') : bookingText('off_title'),
        body: [...action.shown.map(noticeText), over ? bookingText('over_ask') : null, off ? bookingText('off_ask') : null],
        yes: bookingText('confirm_yes'), no: bookingText('confirm_no'), testid: 'move-confirm',
      });
      if (!yes) return;
    }
    args.p_allow_overbook = over;
    args.p_allow_off_schedule = off;
    // booking_282 (PR 3): hinta palvelimen esikatselusta + hyvitysvaihe (vain kun lippu partial_refunds_enabled on päällä ja käyttäjällä on payments.refund)
    const pr = await changeRefundStep({ rpc, previewArgs: { p_reservation_id: r.reservation_id, p_rule_id: args.p_rule_id ?? null, p_date: args.p_date ?? null, p_persons: args.p_persons ?? null, p_start: args.p_start ?? null },
      hasEmail: !!order?.customer?.email });
    if (pr.cancelled) return;
    Object.assign(args, pr.args || {});
    let res;
    try { res = await rpc('admin_change_booking', args); }
    catch (e) { const k = errorKey(e); throw k ? new Error(prText(k)) : e; }
    if (res?.refunds?.length) await processOnlineRefunds(createTalousApi({ rpc, io: { fn } }), res.refunds);
    toast(res?.refunded_total > 0 ? prText('over.done', { amount: money(res.refunded_total) }) : pr.hint === 'price_up' ? prText('change.extra_payment') : 'Varaus muutettu'); d.close(); onChange?.();
  }); } },
    h('p', { class: 'muted', text: `Nykyinen: ${spansDays(r.starts_at, r.ends_at) ? formatWhenRange(r.starts_at, r.ends_at, 'fi') : `${fmtDay(r.starts_at)}, ${fmtTime(r.starts_at)}–${fmtTime(r.ends_at)}`}, ${r.persons} hlö` }),
    changeUi.locked ? h('p', { class: 'muted', role: 'status', 'data-testid': 'invoice-change-hint', text: alt('invoiced_hint') }) : null,
    changeUi.locked ? h('p', { class: 'muted', 'data-testid': 'invoice-persons-hint', text: alt('persons_invoiced_hint') }) : null,
    h('div', { class: 'row wrap' }, field('Päivä', dateIn), field(bookingText('off_time'), timeIn), h('div', { class: 'fld' }, h('span', { class: 'fld-lab', text: 'Henkilömäärä' }), pst.node)),
    sessionsBox, warnBox,
    h('button', { class: 'btn primary', type: 'submit', text: 'Tallenna muutos' }));
  const d = dialog(`Muuta varausta #${r.order_no}`, f);
  d.addEventListener('close', () => { open = false; });
  load();
}
