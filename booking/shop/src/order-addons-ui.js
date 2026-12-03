// UX-vaihe 3 / osa 11 (#55): "Lisää tilaukseen" pikkukortteina (radiopainikkeet: näppäimistö ja ruudunlukija toimivat valmiiksi) + määrän +/- ja yhteissumma.
// Ei kutsu verkkoa itse: onSubmit(item) palauttaa lupauksen, jonka ratkettua lomake on valmis. Tekstit tulevat t:stä (order-texts.js, FI/EN).
import { addonChoices, clampQty, lineTotal, targetReservations, addItem } from './order-addons-logic.js';

export function addonPicker({ h, t, L, addons, reservations, money, when, onSubmit }) {
  const choices = addonChoices(addons);
  const targets = targetReservations(reservations);
  const nm = (x) => (L === 'en' && x.name_en) || x.name;
  const fill = (s, vars) => String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] == null ? m : String(vars[k])));
  const st = { code: null, qty: 1, reservation: targets[0]?.reservation_id ?? null };
  const cur = () => choices.find((x) => x.code === st.code) || null;

  const summary = h('p', { class: 'ord-add-summary', 'aria-live': 'polite', 'data-testid': 'add-summary' });
  const qtyIn = h('input', { id: 'ord-qty', type: 'number', min: 1, max: 20, value: 1, inputmode: 'numeric', 'data-testid': 'add-qty' });
  const dec = h('button', { type: 'button', class: 'bk-step', 'data-testid': 'add-qty-dec', text: '−' });
  const inc = h('button', { type: 'button', class: 'bk-step', 'data-testid': 'add-qty-inc', text: '+' });
  const stepper = h('div', { class: 'ord-add-qty', hidden: true, 'data-testid': 'add-qty-box' },
    h('label', { for: 'ord-qty', text: t.addQty }), h('div', { class: 'bk-stepper' }, dec, qtyIn, inc));
  const btn = h('button', { type: 'submit', class: 'btn ord-btn', disabled: true, 'data-testid': 'add-submit', text: t.addSubmit });

  function sync() {
    const a = cur();
    stepper.hidden = !a;
    btn.disabled = !a;
    if (!a) { summary.textContent = ''; return; }
    st.qty = clampQty(st.qty, a.max);
    qtyIn.max = a.max; qtyIn.value = st.qty;
    dec.disabled = st.qty <= 1; inc.disabled = st.qty >= a.max;
    dec.setAttribute('aria-label', fill(t.addQtyLess, { name: nm(a) }));
    inc.setAttribute('aria-label', fill(t.addQtyMore, { name: nm(a) }));
    summary.textContent = fill(t.addChosen, { qty: st.qty, name: nm(a), total: money(lineTotal(a.price, st.qty)) });
  }
  dec.addEventListener('click', () => { st.qty -= 1; sync(); });
  inc.addEventListener('click', () => { st.qty += 1; sync(); });
  qtyIn.addEventListener('change', () => { st.qty = Number(qtyIn.value); sync(); });

  const radio = (name, value, checked, testid, onPick, ...body) => {
    const input = h('input', { type: 'radio', name, value: String(value), checked: checked ? true : null, 'data-testid': testid });
    input.addEventListener('change', () => onPick(value));
    return h('label', { class: 'ord-chip' }, input, h('span', { class: 'ord-chip-body' }, ...body));
  };
  const addonGroup = h('fieldset', { class: 'ord-chips', 'data-testid': 'add-chips' }, h('legend', { text: t.addAddon }),
    choices.map((a) => radio('ord-addon', a.code, false, `add-chip-${a.code}`, (v) => { st.code = v; st.qty = 1; sync(); },
      h('strong', { text: nm(a) }), h('span', { class: 'ord-chip-price', text: money(a.price) }))));
  const resGroup = targets.length > 1 ? h('fieldset', { class: 'ord-chips ord-chips-res', 'data-testid': 'add-reservation' }, h('legend', { text: t.addReservation }),
    targets.map((r, i) => radio('ord-res', r.reservation_id, i === 0, `add-reservation-${r.reservation_id}`, (v) => { st.reservation = v; },
      h('strong', { text: r.product_name || '' }), h('span', { class: 'ord-chip-price', text: when(r.starts_at) })))) : null;

  const form = h('form', { class: 'ord-form ord-add', 'data-testid': 'add-form', onsubmit: async (ev) => {
    ev.preventDefault();
    const a = cur(); if (!a || btn.disabled) return;
    btn.disabled = true;
    try { await onSubmit(addItem({ addon: a, qty: st.qty, reservationId: st.reservation })); }
    finally { btn.disabled = !cur(); }
  } }, h('p', { class: 'bk-note', text: t.addLead }), resGroup, addonGroup, stepper, summary, btn);
  return { node: form, state: st, empty: choices.length === 0 };
}
