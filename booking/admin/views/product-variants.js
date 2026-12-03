// UX-vaihe 3 / osa 4 (HALL-TUOTTEET-04): tuote-editorin Hinnat-välilehden hintavarianttiosio.
// Rivillä: nimi, voimassaolo, käyttö vuorosäännöissä ja hintakenttä (hinta tallentuu editorin Tallenna muutokset -palkista kuten ennen).
// Muut kentät (voimassaolo, viikonpäivät, ajat, kesto, henkilömäärät, huomautus, käytössä) muokataan Muokkaa-ikkunassa, joka tallentaa heti
// (admin_update_price_variant). Lisää hintavariantti -ikkuna luo uuden variantin (admin_create_price_variant). Variantti ei vaikuta myyntiin,
// ennen kuin vuorosääntö on liitetty siihen; osio kertoo sen. Vuoroon liitetyn variantin muoto on lukittu (vuorosääntö määrää sen).
import { h, field, toast, errMsg, badge, dialog, todayHel } from '../ui.js';
import { pricingText as T } from '../product-pricing-texts.js';
import {
  variantFormOf, parseVariantForm, variantUsage, usageKnown, validityStatus, shapeLocked, needsValidityConfirm, weekdaysText, validityText,
  WEEKDAY_NUMBERS, SHAPE_FIELDS,
} from '../product-pricing-logic.js';

const PRICE_MAX_ATTR = { type: 'number', step: '0.01', min: '0' };

/**
 * deps: { p, dis, canEdit, variantInputs (Map id → input, editori lukee hinnat sieltä), errFor(name), rpc, onChanged({ id, created }) }.
 * Palauttaa { node, rebuild(variants), loadUsage() }.
 */
export function variantsBox({ p, dis, canEdit, variantInputs, errFor, rpc, onChanged }) {
  let variants = [...(p.variants || [])];
  let usage = new Map();   // id → { rules_active, rules_all, persons_min, persons_max }; tyhjä = ei tietoa
  const list = h('div', { class: 'stack', 'data-testid': 'product-variants-list' });
  const addBtn = canEdit ? h('button', { type: 'button', class: 'btn sm', 'data-testid': 'variant-add', text: T('var_add'), onclick: () => openDialog(null) }) : null;
  const node = h('div', { class: 'box stack', 'data-testid': 'product-variants' },
    h('h3', { text: T('var_title') }),
    h('p', { class: 'muted', text: T('var_lead') }),
    list,
    canEdit ? h('p', { class: 'muted', 'data-testid': 'variant-season-note', text: T('var_season_note') }) : null,
    addBtn);

  const merged = (v) => ({ ...v, ...(usage.get(v.id) || {}) });

  function row(v0) {
    const v = merged(v0);
    const old = variantInputs.get(String(v.id));
    const i = h('input', { ...PRICE_MAX_ATTR, value: old ? old.value : v.price, disabled: dis, 'aria-label': T('var_price_aria', { name: v.label }), name: `variant_${v.id}` });
    variantInputs.set(String(v.id), i);
    const info = [validityText(v), v.weekdays ? weekdaysText(v.weekdays, T('var_all_days')) : '', v.time_start ? `${String(v.time_start).slice(0, 5)}${v.time_end ? '–' + String(v.time_end).slice(0, 5) : ''}` : '',
      v.included_persons ? T('var_included', { n: v.included_persons }) : '', v.extra_person_price ? T('var_extra', { price: v.extra_person_price }) : ''].filter(Boolean).join(' · ');
    const st = validityStatus(v, todayHel());
    const u = variantUsage(v);
    const useText = !usageKnown(v) ? T('var_use_unknown') : u.kind === 'active' ? T('var_use_active', { n: u.n }) : u.kind === 'inactive' ? T('var_use_inactive') : T('var_use_none');
    return h('div', { class: 'stack varrow-wrap', 'data-testid': `variant-${v.id}` },
      h('div', { class: 'row wrap varrow' },
        h('span', { class: 'grow' }, h('strong', { text: v.label }), info ? h('small', { text: ` ${info}` }) : null),
        v.active === false ? badge('muted', T('var_inactive')) : null,
        st === 'always' ? null : badge(st === 'current' ? 'ok' : 'muted', T(`var_status_${st}`)),
        i, errFor(`variant:${v.id}`),
        canEdit ? h('button', { type: 'button', class: 'btn sm ghost', 'data-testid': `variant-edit-${v.id}`, text: T('var_edit'), onclick: () => openDialog(v) }) : null),
      h('small', { class: 'muted', 'data-testid': `variant-usage-${v.id}`, 'data-usage': usageKnown(v) ? u.kind : 'unknown', text: useText }));
  }

  function draw() {
    for (const k of [...variantInputs.keys()]) if (!variants.some((v) => String(v.id) === k)) variantInputs.delete(k);
    list.replaceChildren(...(variants.length ? variants.map(row) : [h('p', { class: 'muted', 'data-testid': 'variants-none', text: T('var_none') })]));
  }

  async function loadUsage() {
    try {
      const r = await rpc('admin_price_variants_list', { p_product_id: p.id });
      if (Array.isArray(r?.variants)) {
        usage = new Map(r.variants.map((v) => [v.id, { rules_active: v.rules_active, rules_all: v.rules_all, persons_min: v.persons_min, persons_max: v.persons_max }]));
        draw();
      }
    } catch (e) { console.warn(e); }
  }
  function rebuild(next) { variants = [...(next || [])]; draw(); return loadUsage(); }

  // ---- Lisää / Muokkaa -ikkuna ----
  function openDialog(existing) {
    const creating = !existing;
    const ex = existing ? merged(existing) : null;
    const f = variantFormOf(ex || { active: true });
    const locked = !creating && shapeLocked(ex);
    const errEls = new Map();
    const ctl = {};
    const fe = (name) => { const e = h('small', { class: 'err', role: 'alert', hidden: true, 'data-err-for': `var-${name}` }); errEls.set(name, e); return e; };
    const inp = (name, attrs = {}) => (ctl[name] = h('input', { name, value: f[name] ?? '', ...attrs }));
    const fld = (name, label, input, hint) => { const x = field(label, input, hint); x.append(fe(name)); return x; };
    const num = (name, extra = {}) => inp(name, { type: 'number', step: '1', inputmode: 'numeric', 'data-testid': `variant-f-${name}`, ...extra });
    const dayBoxes = WEEKDAY_NUMBERS.map((d) => {
      const c = h('input', { type: 'checkbox', name: `weekday_${d}`, value: String(d), disabled: locked || null, 'data-testid': `variant-f-wd-${d}` });
      c.checked = f.weekdays.includes(d);
      return h('label', { class: 'check' }, c, ' ' + T(`wd_${d}`));
    });
    const activeBox = h('input', { type: 'checkbox', name: 'active', 'data-testid': 'variant-f-active' });
    activeBox.checked = f.active !== false;
    const confirmBox = h('input', { type: 'checkbox', name: 'confirm_in_use', 'data-testid': 'variant-f-confirm' });
    const confirmRow = h('label', { class: 'check', hidden: true, 'data-testid': 'variant-confirm-row' }, confirmBox, ' ' + T('dlg_confirm_use'));
    const confirmErr = fe('confirm');
    const formErr = h('p', { class: 'err', role: 'alert', hidden: true, 'data-testid': 'variant-form-error' });
    const lockAttr = locked ? { disabled: true } : {};
    const form = h('form', { class: 'stack', 'data-testid': 'variant-form', novalidate: true },
      fld('label', T('f_label'), inp('label', { required: true, maxlength: 200, 'data-testid': 'variant-f-label' })),
      creating ? fld('price', T('f_price'), inp('price', { ...PRICE_MAX_ATTR, inputmode: 'decimal', 'data-testid': 'variant-f-price' })) : h('p', { class: 'muted', text: T('dlg_price_note') }),
      h('p', { class: 'muted', 'data-testid': 'variant-season-hint', text: T('dlg_season_hint') }),
      h('div', { class: 'row wrap' }, fld('valid_from', T('f_valid_from'), inp('valid_from', { type: 'date', 'data-testid': 'variant-f-valid_from' })), fld('valid_to', T('f_valid_to'), inp('valid_to', { type: 'date', 'data-testid': 'variant-f-valid_to' }))),
      locked ? h('p', { class: 'muted', 'data-testid': 'variant-locked-note', text: T('dlg_locked_note') }) : null,
      h('fieldset', { class: 'stack', disabled: locked || null }, h('legend', { text: T('f_weekdays') }), h('div', { class: 'row wrap' }, dayBoxes), h('small', { class: 'muted', text: T('f_weekdays_hint') }), fe('weekdays')),
      h('div', { class: 'row wrap' }, fld('time_start', T('f_time_start'), inp('time_start', { type: 'time', 'data-testid': 'variant-f-time_start', ...lockAttr })), fld('time_end', T('f_time_end'), inp('time_end', { type: 'time', 'data-testid': 'variant-f-time_end', ...lockAttr })), fld('duration_minutes', T('f_duration'), num('duration_minutes', { min: '5', max: '1440', ...lockAttr }))),
      h('div', { class: 'row wrap' }, fld('persons_min', T('f_persons_min'), num('persons_min', { min: '1', max: '100', ...lockAttr })), fld('persons_max', T('f_persons_max'), num('persons_max', { min: '1', max: '100', ...lockAttr }))),
      h('div', { class: 'row wrap' }, fld('included_persons', T('f_included'), num('included_persons', { min: '0', max: '100' })), fld('extra_person_price', T('f_extra'), inp('extra_person_price', { ...PRICE_MAX_ATTR, inputmode: 'decimal', 'data-testid': 'variant-f-extra_person_price' }))),
      fld('notes', T('f_notes'), inp('notes', { maxlength: 1000, 'data-testid': 'variant-f-notes' })),
      h('label', { class: 'check' }, activeBox, ' ' + T('f_active')),
      confirmRow, confirmErr, formErr);
    const submit = h('button', { type: 'submit', class: 'btn primary', 'data-testid': 'variant-save', text: creating ? T('btn_create') : T('btn_save') });
    const cancel = h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'variant-cancel', text: T('btn_cancel') });
    form.append(h('div', { class: 'row wrap' }, submit, cancel));
    const d = dialog(creating ? T('dlg_add_title') : T('dlg_edit_title'), form, { wide: true });
    cancel.addEventListener('click', () => d.close());

    const read = () => ({
      label: ctl.label.value, price: ctl.price?.value ?? '', notes: ctl.notes.value, active: activeBox.checked,
      included_persons: ctl.included_persons.value, extra_person_price: ctl.extra_person_price.value, duration_minutes: ctl.duration_minutes.value,
      weekdays: dayBoxes.map((l) => l.querySelector('input')).filter((c) => c.checked).map((c) => Number(c.value)),
      time_start: ctl.time_start.value, time_end: ctl.time_end.value, persons_min: ctl.persons_min.value, persons_max: ctl.persons_max.value,
      valid_from: ctl.valid_from.value, valid_to: ctl.valid_to.value,
    });
    const showErrs = (list) => {
      for (const e of errEls.values()) { e.hidden = true; e.textContent = ''; }
      for (const e of list) { const el = errEls.get(e.field); if (el) { el.hidden = false; el.textContent = T(e.key); } ctl[e.field]?.setAttribute?.('aria-invalid', 'true'); }
      if (list.length) (ctl[list[0].field] || form.querySelector('[aria-invalid="true"]'))?.focus?.();
    };
    // Vahvistusruutu näkyy vain, kun käytössä olevan variantin voimassaoloa muutetaan
    const syncConfirm = () => {
      if (creating) return;
      const { data } = parseVariantForm(read(), { mode: 'update', existing: ex });
      confirmRow.hidden = !needsValidityConfirm(ex, data);
      if (confirmRow.hidden) confirmBox.checked = false;
    };
    form.addEventListener('input', syncConfirm);
    form.addEventListener('change', syncConfirm);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      formErr.hidden = true;
      const parsed = parseVariantForm(read(), creating ? { mode: 'create' } : { mode: 'update', existing: ex });
      const errors = [...parsed.errors];
      const data = { ...parsed.data };
      if (!creating && SHAPE_FIELDS.some((k) => k in data) && locked) { for (const k of SHAPE_FIELDS) delete data[k]; }
      if (!creating && needsValidityConfirm(ex, data)) {
        if (!confirmBox.checked) errors.push({ field: 'confirm', key: 'dlg_confirm_needed' }); else data.confirm_in_use = true;
      }
      showErrs(errors);
      if (errors.length) return;
      if (!creating && !Object.keys(data).length) { formErr.hidden = false; formErr.textContent = T('dlg_no_changes'); return; }
      submit.disabled = true;
      try {
        const r = creating
          ? await rpc('admin_create_price_variant', { p_product_id: p.id, p_data: data })
          : await rpc('admin_update_price_variant', { p_variant_id: ex.id, p_patch: data });
        d.close();
        toast(T(creating ? 'created' : 'saved'));
        await onChanged?.({ id: r?.id ?? ex?.id, created: creating });
      } catch (e) {
        formErr.hidden = false; formErr.textContent = errMsg(e);
        submit.disabled = false;
      }
    });
    queueMicrotask(() => ctl.label.focus());
    return d;
  }

  draw();
  return { node, rebuild, loadUsage, openDialog };
}
