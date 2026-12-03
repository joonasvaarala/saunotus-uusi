// UX-vaihe 3 / osa 4 (HALL-TUOTTEET-04): tuotteen kesto, puskuri ja hintavariantit. Puhdas logiikka, ei DOM:ia eikä verkkoa (node --test).
// Palvelin tarkistaa samat rajat (booking_366). Tämä antaa käyttäjälle virheen heti lomakkeella.

export const DUR_MIN = 5, DUR_MAX = 1440, BUF_MIN = 0, BUF_MAX = 240;
export const WEEKDAY_NUMBERS = [1, 2, 3, 4, 5, 6, 7];
/** Hinnan yläraja ja desimaalit kuten palvelimella (admin_create_price_variant). */
export const PRICE_MAX = 100000;

/** Syöte → kokonaisluku. Tyhjä → null, virheellinen tai murtoluku → NaN. */
export const intOrNull = (v) => {
  if (v == null) return null;
  const s = String(v).trim();
  if (s === '') return null;
  return /^-?\d+$/.test(s) ? Number(s) : NaN;
};
/** Syöte → euromäärä (pilkku kelpaa). Tyhjä → null, virheellinen → NaN. */
export const moneyOrNull = (v) => {
  if (v == null) return null;
  const s = String(v).trim().replace(',', '.');
  if (s === '') return null;
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
};
const twoDecimals = (n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
const isMoney = (n, max) => n != null && !Number.isNaN(n) && n >= 0 && n <= max && twoDecimals(n);

/**
 * Keston ja puskurin tarkistus editorin tilakuvasta. cfg = cur.config, base = base.config.
 * Kenttä tarkistetaan vain, jos se on kuvassa (vanhassa tuoterivissä kenttä voi puuttua). Kestoa ei saa tyhjentää, jos sillä oli arvo.
 * Palauttaa [{ tab: 'myynti', field, key }].
 */
export function validateDurationBuffer(cfg, base = null) {
  const errs = [];
  if (!cfg) return errs;
  if ('duration_minutes' in cfg) {
    const d = cfg.duration_minutes;
    const bad = Number.isNaN(d) || (d == null ? base?.duration_minutes != null : !Number.isInteger(d) || d < DUR_MIN || d > DUR_MAX);
    if (bad) errs.push({ tab: 'myynti', field: 'duration_minutes', key: 'err_duration' });
  }
  if ('buffer_after_min' in cfg) {
    const b = cfg.buffer_after_min;
    if (b == null || Number.isNaN(b) || !Number.isInteger(b) || b < BUF_MIN || b > BUF_MAX) errs.push({ tab: 'myynti', field: 'buffer_after_min', key: 'err_buffer' });
  }
  return errs;
}

// ---------------------------------------------------------------------------------------------------------------------
// Hintavariantit
// ---------------------------------------------------------------------------------------------------------------------
/** Kentät, joita palvelin hyväksyy variantin muokkauksessa tässä ikkunassa (hinta muokataan rivin kentässä). */
export const VARIANT_FIELDS = ['label', 'notes', 'active', 'included_persons', 'extra_person_price', 'duration_minutes', 'weekdays', 'time_start', 'time_end', 'persons_min', 'persons_max', 'valid_from', 'valid_to'];
/** Vuoroon liitetyltä variantilta lukitut kentät (vuorosääntö määrää ne). */
export const SHAPE_FIELDS = ['weekdays', 'time_start', 'time_end', 'duration_minutes', 'persons_min', 'persons_max'];
const VALIDITY_FIELDS = ['valid_from', 'valid_to'];

const hhmm = (t) => (t == null || t === '' ? '' : String(t).slice(0, 5));
const strOrEmpty = (v) => (v == null ? '' : String(v));

/** Tallennettu variantti → lomakkeen merkkijonot. */
export function variantFormOf(v = {}) {
  return {
    label: strOrEmpty(v.label), price: strOrEmpty(v.price), notes: strOrEmpty(v.notes), active: v.active !== false,
    included_persons: strOrEmpty(v.included_persons), extra_person_price: strOrEmpty(v.extra_person_price),
    duration_minutes: strOrEmpty(v.duration_minutes), weekdays: Array.isArray(v.weekdays) ? [...v.weekdays].map(Number).sort((a, b) => a - b) : [],
    time_start: hhmm(v.time_start), time_end: hhmm(v.time_end), persons_min: strOrEmpty(v.persons_min), persons_max: strOrEmpty(v.persons_max),
    valid_from: strOrEmpty(v.valid_from), valid_to: strOrEmpty(v.valid_to),
  };
}

const validDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const validTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

/** Lomakkeen arvot → normalisoidut arvot (null = tyhjä) + virheet. */
function normalizeForm(f) {
  const errors = [];
  const out = {};
  const label = String(f.label ?? '').trim();
  if (!label || label.length > 200) errors.push({ field: 'label', key: 'err_label' });
  out.label = label;
  const notes = String(f.notes ?? '').trim();
  if (notes.length > 1000) errors.push({ field: 'notes', key: 'err_notes' });
  out.notes = notes === '' ? null : notes;
  out.active = f.active !== false;
  const ints = [['included_persons', 0, 100], ['persons_min', 1, 100], ['persons_max', 1, 100], ['duration_minutes', DUR_MIN, DUR_MAX]];
  for (const [k, lo, hi] of ints) {
    const n = intOrNull(f[k]);
    if (n != null && (Number.isNaN(n) || n < lo || n > hi)) errors.push({ field: k, key: k === 'duration_minutes' ? 'err_duration' : 'err_int' });
    out[k] = Number.isNaN(n) ? null : n;
  }
  const extra = moneyOrNull(f.extra_person_price);
  if (extra != null && !isMoney(extra, PRICE_MAX)) errors.push({ field: 'extra_person_price', key: 'err_money' });
  out.extra_person_price = Number.isNaN(extra) ? null : extra;
  for (const k of VALIDITY_FIELDS) {
    const s = String(f[k] ?? '').trim();
    if (s !== '' && !validDate(s)) errors.push({ field: k, key: 'err_date' });
    out[k] = s === '' ? null : s;
  }
  for (const k of ['time_start', 'time_end']) {
    const s = String(f[k] ?? '').trim();
    if (s !== '' && !validTime(s)) errors.push({ field: k, key: 'err_time' });
    out[k] = s === '' ? null : s;
  }
  const wd = [...new Set((f.weekdays || []).map(Number))].filter((d) => WEEKDAY_NUMBERS.includes(d)).sort((a, b) => a - b);
  out.weekdays = wd.length ? wd : null;
  if (out.valid_from && out.valid_to && validDate(out.valid_from) && validDate(out.valid_to) && out.valid_to < out.valid_from) errors.push({ field: 'valid_to', key: 'err_range_dates' });
  if (out.time_start && out.time_end && validTime(out.time_start) && validTime(out.time_end) && out.time_end <= out.time_start) errors.push({ field: 'time_end', key: 'err_range_times' });
  if (out.persons_min != null && out.persons_max != null && out.persons_max < out.persons_min) errors.push({ field: 'persons_max', key: 'err_range_persons' });
  return { out, errors };
}

const sameVal = (a, b) => (Array.isArray(a) || Array.isArray(b) ? JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  : (a == null && b == null) || (a != null && b != null && String(a) === String(b)));

/**
 * Lomake → RPC-data. mode 'create': koko data (nimi + hinta pakollisia). mode 'update': vain muuttuneet kentät (existing = tallennettu variantti).
 * Hintaa ei muokata päivityksessä tästä ikkunasta. Palauttaa { data, errors, changed: [kentät] }.
 */
export function parseVariantForm(form, { mode = 'create', existing = null } = {}) {
  const { out, errors } = normalizeForm(form);
  if (mode === 'create') {
    const price = moneyOrNull(form.price);
    if (!isMoney(price, PRICE_MAX)) errors.push({ field: 'price', key: 'err_price' });
    const data = { label: out.label, price: Number.isNaN(price) ? null : price, active: out.active };
    for (const k of VARIANT_FIELDS) if (k !== 'label' && k !== 'active' && out[k] != null) data[k] = out[k];
    return { data, errors, changed: Object.keys(data) };
  }
  const before = normalizeForm(variantFormOf(existing || {})).out;
  const data = {};
  for (const k of VARIANT_FIELDS) if (!sameVal(out[k], before[k])) data[k] = out[k];
  return { data, errors, changed: Object.keys(data) };
}

/** Variantin käyttö vuorosäännöissä: { kind: 'none' | 'active' | 'inactive', n }. */
export function variantUsage(v) {
  const active = Number(v?.rules_active ?? 0), all = Number(v?.rules_all ?? 0);
  if (active > 0) return { kind: 'active', n: active };
  if (all > 0) return { kind: 'inactive', n: all };
  return { kind: 'none', n: 0 };
}
/** Käyttötieto puuttuu (lista ei latautunut): ei tiedetä. */
export const usageKnown = (v) => v != null && v.rules_all != null;

/** Voimassaolon tila päivälle today (VVVV-KK-PP): always | upcoming | current | ended. */
export function validityStatus(v, today) {
  const from = v?.valid_from || null, to = v?.valid_to || null;
  if (!from && !to) return 'always';
  if (from && today < from) return 'upcoming';
  if (to && today > to) return 'ended';
  return 'current';
}

/** Muotokentät lukitaan, kun variantti on liitetty yhteenkin vuorosääntöön (myös ei-aktiiviseen). */
export const shapeLocked = (v) => Number(v?.rules_all ?? 0) > 0;
/** Voimassaolon muutos käytössä (aktiivinen vuorosääntö) olevalle variantille vaatii vahvistuksen. */
export const needsValidityConfirm = (v, data) => Number(v?.rules_active ?? 0) > 0 && VALIDITY_FIELDS.some((k) => k in (data || {}));

/** Lisää editorin lähtökuvaan uudet variantit (hinta = tallennettu hinta), jotta uusi rivi ei näytä tallentamattomalta muutokselta. */
export function syncVariantBaseline(baseVariants, variants) {
  const next = { ...(baseVariants || {}) };
  for (const v of variants || []) if (!(String(v.id) in next)) next[String(v.id)] = moneyOrNull(v.price);
  return next;
}

export const WEEKDAY_SHORT = ['Ma', 'Ti', 'Ke', 'To', 'Pe', 'La', 'Su'];
/** Viikonpäivät tekstinä: null/tyhjä = kaikki päivät (avain 'all'), muuten "Ma–Pe" tai "La, Su". */
export function weekdaysText(wd, allText = 'Kaikki päivät') {
  if (!Array.isArray(wd) || !wd.length || wd.length === 7) return allText;
  const s = [...wd].map(Number).sort((a, b) => a - b);
  const run = s.length > 2 && s.every((d, i) => i === 0 || d === s[i - 1] + 1);
  return run ? `${WEEKDAY_SHORT[s[0] - 1]}–${WEEKDAY_SHORT[s[s.length - 1] - 1]}` : s.map((d) => WEEKDAY_SHORT[d - 1]).join(', ');
}
/** Päivämäärä VVVV-KK-PP → "1.6.2027". */
export const fiDate = (s) => (validDate(String(s || '')) ? `${Number(s.slice(8, 10))}.${Number(s.slice(5, 7))}.${s.slice(0, 4)}` : '');
export function validityText(v, fromWord = 'alkaen', toWord = 'asti') {
  const f = fiDate(v?.valid_from), t = fiDate(v?.valid_to);
  if (f && t) return `${f}–${t}`;
  if (f) return `${f} ${fromWord}`;
  if (t) return `${t} ${toWord}`;
  return '';
}
