// UX-vaihe 3 / osa 5: Aukiolot-näkymän puhtaat apufunktiot (node --test ilman DOM:ia).
// Viikkopohja muodostetaan schedule_rules-riveistä sellaisenaan (admin_opening_hours_overview.rules); mitään ei lasketa uudelleen.
// Lomakkeista rakennetaan RPC-parametrit: admin_session_override_set, admin_extra_session_create, admin_schedule_rule_split.

export const WEEKDAY_NUMBERS = [1, 2, 3, 4, 5, 6, 7];
export const SPLIT_FIELDS = ['start_time', 'duration_minutes', 'weekdays', 'min_persons', 'max_persons', 'deadline_minutes', 'label', 'price_variant_id'];

const pad = (n) => String(n).padStart(2, '0');
/** ISO-päivän viikonpäivä 1–7 (ma–su). */
export function isoDow(ds) {
  const d = new Date(`${ds}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}
export function addDaysIso(ds, n) {
  const d = new Date(`${ds}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** 'HH:MM' + minuutit → 'HH:MM' (sama vuorokausi). */
export function endTime(start, minutes) {
  const [hh, mm] = String(start).slice(0, 5).split(':').map(Number);
  const t = hh * 60 + mm + Number(minutes || 0);
  return `${pad(Math.floor(t / 60) % 24)}:${pad(t % 60)}`;
}
export const fiDate = (ds) => { if (!ds) return ''; const [y, m, d] = String(ds).slice(0, 10).split('-'); return `${+d}.${+m}.${y}`; };
export function rangeText(from, to, openEnd = '…') {
  if (!from && !to) return openEnd;
  return `${from ? fiDate(from) : ''} – ${to ? fiDate(to) : openEnd}`.trim();
}

/** Onko vuorolla sessio päivänä ds (viikonpäivä + voimassaolo + aktiivinen). */
export function ruleOnDate(r, ds) {
  if (!r || !r.active) return false;
  if (!Array.isArray(r.weekdays) || !r.weekdays.map(Number).includes(isoDow(ds))) return false;
  if (r.valid_from && ds < r.valid_from) return false;
  if (r.valid_to && ds > r.valid_to) return false;
  return true;
}
/** Päivän vuorot (viikkopohja + kertavuorot) alkamisajan mukaan. */
export function sessionsOnDate(rules, extras, ds) {
  return [...(rules || []), ...(extras || [])].filter((r) => ruleOnDate(r, ds))
    .sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)) || a.id - b.id);
}

/**
 * Viikkopohja: { 1: [rivit], …, 7: [rivit] }. Rivi = sääntö + state: 'current' (voimassa tänään), 'future' (alkaa myöhemmin).
 * Päättyneet (valid_to < today) jätetään pois; ne eivät tule overview-funktiosta muutenkaan.
 */
export function weekTemplate(rules, today) {
  const out = Object.fromEntries(WEEKDAY_NUMBERS.map((d) => [d, []]));
  for (const r of rules || []) {
    if (!r.active || (r.valid_to && r.valid_to < today)) continue;
    const state = r.valid_from && r.valid_from > today ? 'future' : 'current';
    for (const d of r.weekdays || []) if (out[Number(d)]) out[Number(d)].push({ ...r, state });
  }
  for (const d of WEEKDAY_NUMBERS) out[d].sort((a, b) => String(a.start_time).localeCompare(String(b.start_time)) || (a.state === b.state ? 0 : a.state === 'current' ? -1 : 1) || a.id - b.id);
  return out;
}

const intIn = (v, min, max) => { if (v === '' || v == null) return null; const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : NaN; };
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Poikkeuslomake → { args, errors }. form: { date, ruleIds[], action: 'close'|'capacity', capacity, note }, rules: päivän vuorot.
 */
export function overrideArgs(form, rules = []) {
  const errors = {};
  const ids = [...new Set((form.ruleIds || []).map(Number).filter(Boolean))];
  if (!ids.length) errors.rules = 'err_select';
  let capacity = null;
  if (form.action === 'capacity') {
    capacity = intIn(form.capacity, 0, 1000);
    if (capacity == null || Number.isNaN(capacity)) errors.capacity = 'err_capacity';
    const byId = new Map(rules.map((r) => [Number(r.id), r]));
    if (ids.some((id) => byId.get(id)?.mode === 'exclusive')) errors.rules = 'err_cap_shared';
  }
  const note = String(form.note || '').trim().slice(0, 300) || null;
  return { errors, args: { p_rule_ids: ids, p_date: form.date, p_closed: form.action === 'close', p_capacity: form.action === 'capacity' ? capacity : null, p_note: note } };
}
export const clearOverrideArgs = (o) => ({ p_rule_ids: [Number(o.rule_id)], p_date: o.session_date, p_closed: false, p_capacity: null, p_note: null, p_preview: false });

/** Vuoron muutoslomakkeen alkuarvot. */
export function splitFormOf(r, today) {
  return {
    from: addDaysIso(today, 1), until: '', start_time: String(r.start_time).slice(0, 5), duration_minutes: String(r.duration_minutes),
    weekdays: (r.weekdays || []).map(Number), min_persons: String(r.min_persons ?? 1), max_persons: r.max_persons == null ? '' : String(r.max_persons),
    deadline_minutes: String(r.deadline_minutes ?? 0), label: r.label || '', price_variant_id: r.price?.variant_id == null ? '' : String(r.price.variant_id),
  };
}

/** Muutoslomake → { args, errors, changed[] }. Patch sisältää vain muuttuneet kentät. */
export function splitArgs(r, form, today) {
  const errors = {};
  const tomorrow = addDaysIso(today, 1);
  if (!form.from || form.from < tomorrow) errors.from = 'err_from';
  if (form.until && form.from && form.until < form.from) errors.until = 'err_until';
  const patch = {};
  const st = String(form.start_time || '').slice(0, 5);
  if (!TIME_RE.test(st)) errors.start_time = 'err_time';
  else if (st !== String(r.start_time).slice(0, 5)) patch.start_time = st;
  const dur = intIn(form.duration_minutes, 15, 1440);
  if (dur == null || Number.isNaN(dur)) errors.duration_minutes = 'err_duration';
  else if (TIME_RE.test(st)) {
    const [hh, mm] = st.split(':').map(Number);
    if (hh * 60 + mm + dur > 1440) errors.duration_minutes = 'err_duration';
    else if (dur !== Number(r.duration_minutes)) patch.duration_minutes = dur;
  }
  const wd = [...new Set((form.weekdays || []).map(Number))].filter((d) => d >= 1 && d <= 7).sort((a, b) => a - b);
  if (!wd.length) errors.weekdays = 'err_weekdays';
  else if (wd.join(',') !== (r.weekdays || []).map(Number).sort((a, b) => a - b).join(',')) patch.weekdays = wd;
  const min = intIn(form.min_persons, 1, 1000); const max = form.max_persons === '' ? null : intIn(form.max_persons, 1, 1000);
  if (min == null || Number.isNaN(min) || Number.isNaN(max) || (max != null && max < min)) errors.persons = 'err_persons';
  else {
    if (min !== Number(r.min_persons)) patch.min_persons = min;
    if ((max ?? null) !== (r.max_persons ?? null)) patch.max_persons = max;
  }
  const dl = intIn(form.deadline_minutes, 0, 10080);
  if (dl == null || Number.isNaN(dl)) errors.deadline_minutes = 'err_deadline';
  else if (dl !== Number(r.deadline_minutes ?? 0)) patch.deadline_minutes = dl;
  const label = String(form.label || '').trim();
  if (!label) errors.label = 'err_label';
  else if (label !== r.label) patch.label = label;
  const pv = form.price_variant_id === '' || form.price_variant_id == null ? null : Number(form.price_variant_id);
  if (pv !== (r.price?.variant_id ?? null)) patch.price_variant_id = pv;
  const changed = Object.keys(patch);
  if (!Object.keys(errors).length && !changed.length) errors.form = 'err_no_change';
  return { errors, changed, args: { p_id: r.id, p_from: form.from, p_until: form.until || null, p_patch: patch } };
}

/** Kertavuorolomake → { args, errors }. Patch vain muuttuneista kentistä (pohjan arvot jäävät). */
export function extraArgs(t, form, today) {
  const errors = {};
  if (!form.date || form.date < today) errors.date = 'err_from';
  const patch = {};
  const st = String(form.start_time || '').slice(0, 5);
  if (!TIME_RE.test(st)) errors.start_time = 'err_time';
  else if (st !== String(t.start_time).slice(0, 5)) patch.start_time = st;
  const dur = intIn(form.duration_minutes, 15, 1440);
  if (dur == null || Number.isNaN(dur)) errors.duration_minutes = 'err_duration';
  else if (TIME_RE.test(st)) {
    const [hh, mm] = st.split(':').map(Number);
    if (hh * 60 + mm + dur > 1440) errors.duration_minutes = 'err_duration';
    else if (dur !== Number(t.duration_minutes)) patch.duration_minutes = dur;
  }
  if (form.max_persons !== undefined && form.max_persons !== '') {
    const max = intIn(form.max_persons, 1, 1000);
    if (max == null || Number.isNaN(max) || max < Number(t.min_persons || 1)) errors.persons = 'err_persons';
    else if (max !== (t.max_persons ?? null)) patch.max_persons = max;
  }
  const label = String(form.label ?? t.label).trim();
  if (!label) errors.label = 'err_label';
  else if (label !== t.label) patch.label = label;
  return { errors, args: { p_template_rule_id: t.id, p_date: form.date, p_patch: patch } };
}

/** Esikatselun yhteenveto näkymään. */
export function splitPreviewSummary(p) {
  const res = Array.isArray(p?.reservations) ? p.reservations : [];
  return {
    move: res.filter((x) => x.action === 'move').length,
    keep: res.filter((x) => x.action === 'keep').length,
    keepRows: res.filter((x) => x.action === 'keep'),
    dates: Number(p?.dates_affected || 0),
    waitlist: Number(p?.waitlist_count || 0),
    priceChanged: (p?.price_before?.price ?? null) !== (p?.price_after?.price ?? null) || (p?.price_before?.variant_id ?? null) !== (p?.price_after?.variant_id ?? null),
    segments: Array.isArray(p?.segments) ? p.segments : [],
    changes: p?.changes && typeof p.changes === 'object' ? Object.keys(p.changes) : [],
  };
}
export function overridePreviewSummary(p) {
  const s = Array.isArray(p?.sessions) ? p.sessions : [];
  return { sessions: s.length, withReservations: s.filter((x) => Number(x.reserved_persons) > 0).length, persons: s.reduce((a, x) => a + Number(x.reserved_persons || 0), 0) };
}
/** Hinnan näyttöteksti (perushinta / variantti); hinta-arvot tulevat kannasta sellaisenaan. */
export function priceKey(price) {
  return price?.variant_id ? { key: 'price_variant', vars: { name: price.variant_label || `#${price.variant_id}` } } : { key: 'price_base', vars: null };
}
/** Variantit, jotka voi liittää vuoroon (sama tuote). */
export const variantsForRule = (variants, r) => (variants || []).filter((v) => Number(v.product_id) === Number(r.product_id));
