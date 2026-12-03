// UX-vaihe 3 / osa 5 (HALL-TILAT-01/02, luonnos 03): Tarjonta › Aukiolot.
// Viikkopohja = nykyiset vuorosäännöt sellaisinaan (admin_opening_hours_overview). Poikkeuspäivät (sulku / yhden päivän paikkamäärä,
// admin_session_override_set), kertavuorot (admin_extra_session_create / _cancel) ja vuoron muutos voimassa alkaen, myös kausihinta
// hintavariantilla (admin_schedule_rule_split). Jokainen tallennus esikatsellaan ensin (p_preview = true), ja esikatselu näyttää,
// mihin päiviin ja varauksiin muutos osuu. Jo tehdyt varaukset säilyvät aina. Muokkaus vaatii rules.edit-oikeuden (esihenkilö, pääkäyttäjä).
import { rpc } from '../sb.js';
import { h, field, toast, errMsg, badge, dialog, todayHel, money, alertBox, fmtDT } from '../ui.js';
import { hoursText as T, loadHoursTexts } from '../opening-hours-texts.js';
import {
  WEEKDAY_NUMBERS, weekTemplate, sessionsOnDate, endTime, fiDate, rangeText, overrideArgs, clearOverrideArgs, splitFormOf, splitArgs,
  extraArgs, splitPreviewSummary, overridePreviewSummary, priceKey, variantsForRule, addDaysIso,
} from '../opening-hours-logic.js';

const errText = (code) => (code ? T(code) : '');

export async function render({ ctx, reload }) {
  await loadHoursTexts(rpc);
  const today = todayHel();
  const data = await rpc('admin_opening_hours_overview', { p_from: today, p_days: 120 });
  const canEdit = !!data.can_edit && ctx.can('rules.edit');
  const again = () => reload(true);
  return [
    h('h1', { text: T('title') }),
    h('p', { class: 'muted', text: T('lead') }),
    canEdit ? null : alertBox('info', h('span', { text: T('readonly') })),
    siteHoursBox(data.site_hours || []),
    weekBox(data, today, canEdit, again),
    overridesBox(data, today, canEdit, again),
    extrasBox(data, canEdit, again),
  ];
}

function siteHoursBox(rows) {
  return h('section', { class: 'box stack', 'data-testid': 'oh-site-hours' },
    h('h2', { text: T('site_title') }),
    alertBox('warn', h('span', { text: T('site_warn') })),
    rows.length ? h('ul', { class: 'plain' }, rows.map((r) => h('li', { text: [r.session_name, r.swimsuit_rule].filter(Boolean).join(' · ') })))
      : h('p', { class: 'muted', text: T('site_none') }));
}

function ruleLine(r) {
  const pk = priceKey(r.price);
  return [
    `${String(r.start_time).slice(0, 5)}–${endTime(r.start_time, r.duration_minutes)}`,
    r.label,
    T(r.mode === 'exclusive' ? 'mode_exclusive' : 'mode_shared'),
    r.max_persons ? T('max_persons', { n: r.max_persons }) : '',
    T(pk.key, pk.vars),
  ].filter(Boolean).join(' · ');
}

function weekBox(data, today, canEdit, again) {
  const tpl = weekTemplate(data.rules || [], today);
  const day = (d) => h('div', { class: 'stack', 'data-testid': `oh-week-${d}` },
    h('h3', { text: T(`wd_${d}`) }),
    tpl[d].length ? h('ul', { class: 'plain stack' }, tpl[d].map((r) => h('li', { class: 'row wrap', 'data-rule': String(r.id) },
      h('span', { class: 'grow', text: ruleLine(r) }),
      r.state === 'future' ? badge('warn', T('starts_from', { date: fiDate(r.valid_from) })) : null,
      r.valid_to ? badge('', T('ends_on', { date: fiDate(r.valid_to) })) : null,
      canEdit && r.splittable ? h('button', { type: 'button', class: 'btn sm', 'data-testid': 'oh-split', text: T('act_change'), onclick: () => splitDialog(r, data, today, again) }) : null,
      canEdit && r.splittable ? h('button', { type: 'button', class: 'btn sm ghost', 'data-testid': 'oh-extra', text: T('act_extra'), onclick: () => extraDialog(r, today, again) }) : null,
      canEdit && !r.splittable ? h('small', { class: 'muted', text: T('not_splittable') }) : null)))
      : h('p', { class: 'muted', text: T('week_empty') }));
  return h('section', { class: 'box stack', 'data-testid': 'oh-week' }, h('h2', { text: T('week_title') }), h('p', { class: 'muted', text: T('week_lead') }), WEEKDAY_NUMBERS.map(day));
}

function overridesBox(data, today, canEdit, again) {
  const list = (data.overrides || []).map((o) => h('li', { class: 'row wrap', 'data-testid': 'oh-override' },
    h('span', { class: 'grow', text: `${fiDate(o.session_date)} ${o.start_time} · ${o.label}` }),
    badge(o.closed ? 'warn' : 'ok', o.closed ? T('ov_closed') : T('ov_cap_value', { n: o.capacity })),
    Number(o.reserved_persons) > 0 ? h('small', { text: T('ov_reserved', { n: o.reserved_persons }) }) : null,
    o.note ? h('small', { class: 'muted', text: o.note }) : null,
    canEdit ? h('button', { type: 'button', class: 'btn sm ghost', text: T('ov_remove'), onclick: async (e) => {
      e.target.disabled = true;
      try { await rpc('admin_session_override_set', clearOverrideArgs(o)); toast(T('ov_removed')); again(); } catch (err) { toast(errMsg(err), 'err'); e.target.disabled = false; }
    } }) : null));
  return h('section', { class: 'box stack', 'data-testid': 'oh-overrides' },
    h('h2', { text: T('ov_title') }),
    canEdit ? overrideForm(data, today, again) : null,
    h('h3', { text: T('ov_list_title') }),
    list.length ? h('ul', { class: 'plain stack' }, list) : h('p', { class: 'muted', text: T('ov_list_empty') }));
}

function overrideForm(data, today, again) {
  const dateIn = h('input', { type: 'date', min: today, value: addDaysIso(today, 1), 'data-testid': 'oh-ov-date' });
  const boxes = h('div', { class: 'stack', 'data-testid': 'oh-ov-sessions' });
  const capIn = h('input', { type: 'number', min: 0, max: 1000, step: 1, disabled: true, 'data-testid': 'oh-ov-cap' });
  const noteIn = h('input', { type: 'text', maxlength: 300 });
  const actClose = h('input', { type: 'radio', name: 'oh-ov-act', value: 'close', checked: true });
  const actCap = h('input', { type: 'radio', name: 'oh-ov-act', value: 'capacity' });
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  let dayRules = [];
  const draw = () => {
    dayRules = sessionsOnDate(data.rules, data.extras, dateIn.value);
    boxes.replaceChildren(...(dayRules.length ? [
      h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => boxes.querySelectorAll('input[data-rid]').forEach((c) => { c.checked = e.target.checked; }) }), ` ${T('ov_select_all')}`),
      ...dayRules.map((r) => h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-rid': String(r.id) }), ` ${ruleLine(r)}`)),
    ] : [h('p', { class: 'muted', text: T('ov_none_on_day') })]));
  };
  dateIn.addEventListener('change', draw);
  actClose.addEventListener('change', () => { capIn.disabled = true; });
  actCap.addEventListener('change', () => { capIn.disabled = false; capIn.focus(); });
  draw();
  const previewBtn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'oh-ov-preview', text: T('ov_preview'), onclick: async () => {
    err.hidden = true;
    const form = { date: dateIn.value, ruleIds: [...boxes.querySelectorAll('input[data-rid]:checked')].map((c) => c.dataset.rid), action: actCap.checked ? 'capacity' : 'close', capacity: capIn.value, note: noteIn.value };
    const { errors, args } = overrideArgs(form, dayRules);
    const first = Object.values(errors)[0];
    if (first) { err.textContent = errText(first); err.hidden = false; return; }
    previewBtn.disabled = true;
    try {
      const p = await rpc('admin_session_override_set', { ...args, p_preview: true });
      overrideConfirm(p, args, again);
    } catch (e) { err.textContent = errMsg(e); err.hidden = false; } finally { previewBtn.disabled = false; }
  } });
  return h('div', { class: 'stack' }, h('p', { class: 'muted', text: T('ov_lead') }),
    field(T('ov_date'), dateIn), h('strong', { text: T('ov_sessions') }), boxes,
    h('fieldset', { class: 'stack' }, h('legend', { text: T('ov_action') }),
      h('label', { class: 'check' }, actClose, ` ${T('ov_close')}`),
      h('label', { class: 'check' }, actCap, ` ${T('ov_capacity')}`),
      field(T('ov_capacity_label'), capIn)),
    field(T('ov_note'), noteIn), err, previewBtn);
}

function overrideConfirm(p, args, again) {
  const s = overridePreviewSummary(p);
  const lead = args.p_closed ? T('ov_confirm_lead', { date: fiDate(args.p_date), n: s.sessions }) : T('ov_confirm_cap_lead', { date: fiDate(args.p_date), cap: args.p_capacity });
  const save = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'oh-ov-save', text: T('ov_save') });
  const body = h('div', { class: 'stack', 'data-testid': 'oh-ov-confirm' }, h('p', { text: lead }),
    h('ul', { class: 'plain stack' }, (p.sessions || []).map((x) => h('li', {},
      h('strong', { text: `${x.start_time}–${endTime(x.start_time, x.duration_minutes)} ${x.label}` }),
      Number(x.reserved_persons) > 0 ? h('div', {}, h('small', { text: T('ov_reserved', { n: x.reserved_persons }) }),
        h('ul', { class: 'plain' }, (x.reservations || []).map((r) => h('li', { text: `#${r.order_no} · ${r.customer_name || ''} · ${r.persons} hlö` })))) : null))),
    s.withReservations ? alertBox('warn', h('span', { text: T('ov_has_res') })) : null, save);
  const d = dialog(T('ov_confirm_title'), body);
  save.onclick = async () => {
    save.disabled = true;
    try { await rpc('admin_session_override_set', { ...args, p_preview: false }); toast(T('ov_saved')); d.close(); again(); } catch (e) { toast(errMsg(e), 'err'); save.disabled = false; }
  };
}

function extrasBox(data, canEdit, again) {
  const rows = (data.extras || []).map((r) => h('li', { class: 'row wrap', 'data-testid': 'oh-extra-row' },
    h('span', { class: 'grow', text: `${fiDate(r.valid_from)} · ${ruleLine(r)}` }),
    (r.reservations || []).length ? h('small', { text: T('ov_reserved', { n: r.reservations.reduce((a, x) => a + Number(x.persons || 0), 0) }) }) : null,
    canEdit ? h('button', { type: 'button', class: 'btn sm ghost', text: T('ex_cancel'), onclick: async (e) => {
      if (!globalThis.confirm(T('ex_cancel_confirm', { name: r.label }))) return;
      e.target.disabled = true;
      try { await rpc('admin_extra_session_cancel', { p_id: r.id }); toast(T('ex_cancelled')); again(); } catch (err) { toast(errMsg(err), 'err'); e.target.disabled = false; }
    } }) : null));
  return h('section', { class: 'box stack', 'data-testid': 'oh-extras' }, h('h2', { text: T('ex_title') }), h('p', { class: 'muted', text: T('ex_lead') }),
    rows.length ? h('ul', { class: 'plain stack' }, rows) : h('p', { class: 'muted', text: T('ex_empty') }));
}

function extraDialog(t, today, again) {
  const f = h('form', { class: 'stack', 'data-testid': 'oh-extra-form' },
    h('p', { class: 'muted', text: T('ex_template', { name: ruleLine(t) }) }),
    field(T('ex_date'), h('input', { name: 'date', type: 'date', min: today, value: addDaysIso(today, 1), required: true })),
    h('div', { class: 'row wrap' }, field(T('ex_start'), h('input', { name: 'start_time', type: 'time', value: String(t.start_time).slice(0, 5), required: true })),
      field(T('ex_duration'), h('input', { name: 'duration_minutes', type: 'number', min: 15, max: 1440, value: t.duration_minutes })),
      field(T('sp_max'), h('input', { name: 'max_persons', type: 'number', min: 1, max: 1000, value: t.max_persons ?? '' }))),
    field(T('ex_label'), h('input', { name: 'label', value: t.label, maxlength: 200 })));
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  const out = h('div', { class: 'stack', 'data-testid': 'oh-extra-preview' });
  const prev = h('button', { type: 'button', class: 'btn', text: T('sp_preview') });
  const save = h('button', { type: 'button', class: 'btn primary', disabled: true, 'data-testid': 'oh-extra-save', text: T('ex_save') });
  const d = dialog(T('ex_dialog_title'), h('div', { class: 'stack' }, f, err, out, h('div', { class: 'row wrap' }, prev, save)));
  let args = null;
  const read = () => ({ date: f.date.value, start_time: f.start_time.value, duration_minutes: f.duration_minutes.value, max_persons: f.max_persons.value, label: f.label.value });
  f.addEventListener('input', () => { save.disabled = true; args = null; });
  prev.onclick = async () => {
    err.hidden = true;
    const r = extraArgs(t, read(), today);
    const first = Object.values(r.errors)[0];
    if (first) { err.textContent = errText(first); err.hidden = false; return; }
    prev.disabled = true;
    try {
      const p = await rpc('admin_extra_session_create', { ...r.args, p_preview: true });
      const c = [...(p.conflicts?.sessions || []), ...(p.conflicts?.blocks || [])];
      out.replaceChildren(h('p', { text: `${fmtDT(p.starts_at)} – ${endTime(r.args.p_patch.start_time || t.start_time, r.args.p_patch.duration_minutes || t.duration_minutes)}` }),
        c.length ? alertBox('warn', h('div', {}, h('p', { text: T('ex_conflicts') }), h('ul', { class: 'plain' }, c.map((x) => h('li', { text: `${fmtDT(x.starts_at)} ${x.label || x.reason || ''}` })))))
          : h('p', { class: 'muted', text: T('ex_no_conflicts') }));
      args = r.args; save.disabled = false;
    } catch (e) { err.textContent = errMsg(e); err.hidden = false; } finally { prev.disabled = false; }
  };
  save.onclick = async () => {
    if (!args) return;
    save.disabled = true;
    try { await rpc('admin_extra_session_create', { ...args, p_preview: false }); toast(T('ex_saved')); d.close(); again(); } catch (e) { toast(errMsg(e), 'err'); save.disabled = false; }
  };
}

function splitDialog(r, data, today, again) {
  const v0 = splitFormOf(r, today);
  const variants = variantsForRule(data.variants, r);
  const wdBoxes = WEEKDAY_NUMBERS.map((d) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'wd', value: String(d), checked: v0.weekdays.includes(d) }), ` ${T(`wd_${d}`).slice(0, 2)}`));
  const sel = h('select', { name: 'price_variant_id' }, h('option', { value: '', text: T('sp_variant_base') }),
    variants.map((v) => h('option', { value: String(v.id), text: `${v.label} · ${money(v.price)} · ${rangeText(v.valid_from, v.valid_to)}` })));
  sel.value = v0.price_variant_id;
  const f = h('form', { class: 'stack', 'data-testid': 'oh-split-form' },
    h('p', { class: 'muted', text: ruleLine(r) }),
    h('p', { class: 'muted', text: T('sp_lead') }),
    h('div', { class: 'row wrap' }, field(T('sp_from'), h('input', { name: 'from', type: 'date', min: addDaysIso(today, 1), value: v0.from, required: true })),
      field(T('sp_until'), h('input', { name: 'until', type: 'date', min: addDaysIso(today, 1), value: '' }), T('sp_until_hint'))),
    h('div', { class: 'row wrap' }, field(T('field_start_time'), h('input', { name: 'start_time', type: 'time', value: v0.start_time })),
      field(T('ex_duration'), h('input', { name: 'duration_minutes', type: 'number', min: 15, max: 1440, value: v0.duration_minutes }))),
    h('fieldset', { class: 'row wrap' }, h('legend', { text: T('sp_weekdays') }), wdBoxes),
    h('div', { class: 'row wrap' }, field(T('sp_min'), h('input', { name: 'min_persons', type: 'number', min: 1, value: v0.min_persons })),
      field(T('sp_max'), h('input', { name: 'max_persons', type: 'number', min: 1, value: v0.max_persons })),
      field(T('sp_deadline'), h('input', { name: 'deadline_minutes', type: 'number', min: 0, value: v0.deadline_minutes }))),
    field(T('ex_label'), h('input', { name: 'label', value: v0.label, maxlength: 200 })),
    field(T('sp_variant'), sel));
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  const out = h('div', { class: 'stack', 'data-testid': 'oh-split-preview' });
  const prev = h('button', { type: 'button', class: 'btn', 'data-testid': 'oh-split-preview-btn', text: T('sp_preview') });
  const save = h('button', { type: 'button', class: 'btn primary', disabled: true, 'data-testid': 'oh-split-save', text: T('sp_save'), title: T('sp_need_preview') });
  const d = dialog(T('sp_title'), h('div', { class: 'stack' }, f, err, out, h('div', { class: 'row wrap' }, prev, save)), { wide: true });
  let args = null;
  const read = () => ({ from: f.from.value, until: f.until.value, start_time: f.start_time.value, duration_minutes: f.duration_minutes.value,
    weekdays: [...f.querySelectorAll('input[name=wd]:checked')].map((c) => Number(c.value)), min_persons: f.min_persons.value, max_persons: f.max_persons.value,
    deadline_minutes: f.deadline_minutes.value, label: f.label.value, price_variant_id: sel.value });
  f.addEventListener('input', () => { save.disabled = true; args = null; });
  f.addEventListener('change', () => { save.disabled = true; args = null; });
  prev.onclick = async () => {
    err.hidden = true; out.replaceChildren();
    const s = splitArgs(r, read(), today);
    const first = Object.values(s.errors)[0];
    if (first) { err.textContent = errText(first); err.hidden = false; return; }
    prev.disabled = true;
    try {
      const p = await rpc('admin_schedule_rule_split', { ...s.args, p_preview: true });
      const sum = splitPreviewSummary(p);
      const segText = (g) => T(g.kind === 'old' ? 'sp_seg_old' : g.kind === 'new' ? 'sp_seg_new' : 'sp_seg_tail', { range: rangeText(g.valid_from, g.valid_to) });
      out.replaceChildren(
        h('strong', { text: T('sp_changes') }), h('ul', { class: 'plain' }, sum.changes.map((k) => h('li', { text: T(`field_${k}`) }))),
        h('strong', { text: T('sp_segments') }), h('ul', { class: 'plain' }, sum.segments.map((g) => h('li', { text: segText(g) }))),
        sum.priceChanged ? h('p', { text: T('sp_price', { before: money(p.price_before?.price), after: money(p.price_after?.price) }) }) : null,
        h('p', { text: T('sp_dates', { n: sum.dates }) }),
        h('p', { text: sum.move || sum.keep ? T('sp_res_move', { n: sum.move }) : T('sp_res_none') }),
        sum.keep ? alertBox('warn', h('div', {}, h('p', { text: T('sp_res_keep', { n: sum.keep }) }),
          h('ul', { class: 'plain' }, sum.keepRows.map((x) => h('li', { text: `#${x.order_no} · ${fmtDT(x.starts_at)} · ${x.persons} hlö` }))))) : null,
        sum.waitlist ? h('p', { class: 'muted', text: T('sp_waitlist', { n: sum.waitlist }) }) : null);
      args = s.args; save.disabled = false;
    } catch (e) { err.textContent = errMsg(e); err.hidden = false; } finally { prev.disabled = false; }
  };
  save.onclick = async () => {
    if (!args) return;
    save.disabled = true;
    try { await rpc('admin_schedule_rule_split', { ...args, p_preview: false }); toast(T('sp_saved')); d.close(); again(); } catch (e) { toast(errMsg(e), 'err'); save.disabled = false; }
  };
}
