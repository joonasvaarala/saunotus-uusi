// UX-vaihe 3 / osa 6: Kalenterin täyttöaste ja sulkujen muokkaus (booking_368). Puhtaita funktioita: ei importteja, ei DOMia, ei verkkoa.
// Täyttöaste tulee palvelimelta (admin_capacity_range, sama laskenta kuin admin_day_view); tässä vain esitystapa, pikavalinnat ja lomakkeen arvot.
const TZ = 'Europe/Helsinki';
export const FILL_BANDS = ['none', 'low', 'mid', 'high', 'full'];
export const BLOCK_PRESETS = ['whole_day', 'service', 'holiday'];

const pad = (n) => String(n).padStart(2, '0');
export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
export function addDaysIso(ds, n) { const d = new Date(`${ds}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
/** Päivänäkymän osoite (sama kuin muualla hallinnassa). */
export const dayHref = (ds) => `#/?d=${ds}`;

/** Täyttöasteen väriluokka: none = ei vuoroja / ei kapasiteettia, full = 100 %. */
export function fillBand(pct) {
  if (pct == null || !Number.isFinite(Number(pct))) return 'none';
  const p = Number(pct);
  if (p >= 100) return 'full';
  if (p >= 67) return 'high';
  if (p >= 34) return 'mid';
  return 'low';
}
/** admin_capacity_range-vastaus → Map päivä → rivi. Virheellinen vastaus → tyhjä Map. */
export function fillByDay(payload) {
  const m = new Map();
  for (const d of Array.isArray(payload?.days) ? payload.days : []) if (d && isDate(d.date)) m.set(d.date, d);
  return m;
}
/** Sulun id → laji (manual / calendar / event). */
export function blockKinds(payload) {
  const m = new Map();
  for (const b of Array.isArray(payload?.blocks) ? payload.blocks : []) if (b && b.id != null) m.set(Number(b.id), b.kind);
  return m;
}
/** Voiko sulun muokata hallinnassa: vain käsin tehty (manual); jos lajia ei tiedetä, ei. */
export const blockEditable = (kind) => kind === 'manual';

/** ISO-aikaleima → 'YYYY-MM-DDTHH:MM' Helsingin ajassa (datetime-local). */
export function toLocalInput(iso) {
  if (!iso) return '';
  const p = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const g = (t) => p.find((x) => x.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
}

/** Pikavalinta → { s, e, reasonKey } (paikalliset datetime-local-arvot). whole_day = koko päivä, service = huolto päiväaikaan, holiday = useita päiviä. */
export function presetRange(id, date, endDate = null) {
  if (!isDate(date)) return null;
  if (id === 'whole_day') return { s: `${date}T00:00`, e: `${addDaysIso(date, 1)}T00:00`, reasonKey: null };
  if (id === 'service') return { s: `${date}T08:00`, e: `${date}T16:00`, reasonKey: 'reason_service' };
  if (id === 'holiday') {
    const last = isDate(endDate) && endDate >= date ? endDate : date;
    return { s: `${date}T00:00`, e: `${addDaysIso(last, 1)}T00:00`, reasonKey: 'reason_holiday' };
  }
  return null;
}

/** Lomakkeen arvot → virhekoodi tai null. Palvelin tarkistaa uudelleen. */
export function blockFormError(f) {
  if (!f || !f.s || !f.e) return 'err_dates';
  if (!(f.e > f.s)) return 'err_range';
  return null;
}

/** admin_preview_block-vastaus → lyhyt yhteenveto käyttöliittymälle. */
export function previewSummary(pv) {
  const res = Array.isArray(pv?.reservations) ? pv.reservations : [];
  const ses = Array.isArray(pv?.sessions) ? pv.sessions : [];
  const rel = Array.isArray(pv?.sessions_released) ? pv.sessions_released : [];
  const ovl = Array.isArray(pv?.overlapping_blocks) ? pv.overlapping_blocks : [];
  return {
    canSave: pv?.can_save === true,
    reservations: res.length,
    persons: res.reduce((a, r) => a + (Number(r.persons) || 0), 0),
    sessions: ses.length,
    changed: ses.filter((s) => s.status_now !== s.status_after).length,
    released: rel.length,
    overlaps: ovl.length,
    truncated: pv?.sessions_truncated === true,
    days: [...new Set(res.map((r) => String(r.starts_at || '').slice(0, 10)))].length,
  };
}
/** Estävien varausten päivät Helsingin ajassa (linkit päivänäkymään), järjestyksessä. */
export function conflictDays(pv, dayOf) {
  const out = [];
  for (const r of Array.isArray(pv?.reservations) ? pv.reservations : []) { const d = dayOf(r.starts_at || r.claim_start); if (d && !out.includes(d)) out.push(d); }
  return out.sort();
}
