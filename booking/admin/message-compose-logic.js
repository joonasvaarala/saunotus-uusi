// UX-vaihe 3 / osa 9 (HALL-VIESTIT-01): viestikomponentin puhdas logiikka. Ei verkkoa, ei DOMia.
// Paikkamerkkimuodot pysyvät ennallaan: pohjat {asiakas_nimi} ym., asiakasviesti {päivämäärä} ym., tapahtumaviestissä ei paikkamerkkejä.
// Palvelin (booking.admin_message_preview) on esikatselun totuus; tämä vain nopeaan tarkistukseen kirjoittaessa. Sama säännöstö kuin SQL:ssä.
export const KINDS = ['template', 'customer', 'event'];

export const PLACEHOLDER_SETS = {
  template: ['asiakas_nimi', 'tilaus_linkki', 'tuote', 'saapumisaika', 'linkki'],
  customer: ['tuote', 'päivämäärä', 'kellonaika', 'asiakkaan nimi', 'henkilömäärä', 'tilauslinkki'],
  event: [],
};

const RE = /\{([^{}\n]{1,40})\}/g;

/** Käytetyt aaltosulkeiset merkit, ei toistoja, aakkosjärjestyksessä (kuten SQL:n distinct … order by). */
export function usedPlaceholders(...texts) {
  const set = new Set();
  for (const t of texts) for (const m of String(t ?? '').matchAll(RE)) set.add(m[1]);
  return [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const trimmed = (v) => String(v ?? '').trim();

/**
 * Nopea raportti kentistä. fields: { subject_fi, short_fi, body_fi, subject_en, short_en, body_en }.
 * unknown = merkki, joka ei kuulu viestityypin sallittuihin. only_in_* = sallittu paikkamerkki vain toisessa kieliversiossa
 * (vain kun englantia on kirjoitettu; tyhjä englanti = käytetään suomea).
 */
export function placeholderReport(kind, fields = {}) {
  const known = PLACEHOLDER_SETS[kind] || [];
  const fi = usedPlaceholders(fields.subject_fi, fields.short_fi, fields.body_fi);
  const en = usedPlaceholders(fields.subject_en, fields.short_en, fields.body_en);
  const enAny = [fields.subject_en, fields.short_en, fields.body_en].some((v) => trimmed(v) !== '');
  const unknownFi = fi.filter((x) => !known.includes(x));
  const unknownEn = en.filter((x) => !known.includes(x));
  return {
    kind, known: [...known], used: { fi, en }, unknown: { fi: unknownFi, en: unknownEn },
    only_in_fi: enAny ? fi.filter((x) => !en.includes(x) && known.includes(x)) : [],
    only_in_en: enAny ? en.filter((x) => !fi.includes(x) && known.includes(x)) : [],
    en_fallback: {
      subject: trimmed(fields.subject_en) === '' && trimmed(fields.subject_fi) !== '',
      short: trimmed(fields.short_en) === '' && trimmed(fields.short_fi) !== '',
      body: trimmed(fields.body_en) === '' && trimmed(fields.body_fi) !== '',
    },
  };
}

/** Varoitukset avaimina + muuttujina käyttöliittymän teksteille. Tyhjä lista = kaikki kunnossa. */
export function reportWarnings(report) {
  const out = [];
  if (!report) return out;
  if (report.unknown?.fi?.length) out.push({ key: 'warn_unknown', vars: { lang: 'FI', list: report.unknown.fi.map((x) => `{${x}}`).join(' ') } });
  if (report.unknown?.en?.length) out.push({ key: 'warn_unknown', vars: { lang: 'EN', list: report.unknown.en.map((x) => `{${x}}`).join(' ') } });
  if (report.only_in_fi?.length) out.push({ key: 'warn_only_fi', vars: { list: report.only_in_fi.map((x) => `{${x}}`).join(' ') } });
  if (report.only_in_en?.length) out.push({ key: 'warn_only_en', vars: { list: report.only_in_en.map((x) => `{${x}}`).join(' ') } });
  return out;
}

/** Palvelimen esikatseluvastauksen turvallinen luku: virheellinen vastaus → null. */
export function readPreview(res) {
  if (!res || res.ok !== true || !res.fi || !res.en) return null;
  const side = (s) => ({ subject: String(s.subject ?? ''), short: String(s.short ?? ''), body: String(s.body ?? '') });
  return {
    kind: res.kind, fi: side(res.fi), en: side(res.en),
    en_fallback: { subject: res.en_fallback?.subject === true, short: res.en_fallback?.short === true, body: res.en_fallback?.body === true },
    unknown: { fi: arr(res.unknown?.fi), en: arr(res.unknown?.en) }, only_in_fi: arr(res.only_in_fi), only_in_en: arr(res.only_in_en),
    used: { fi: arr(res.used?.fi), en: arr(res.used?.en) }, known: arr(res.known),
  };
}
const arr = (v) => (Array.isArray(v) ? v.map(String) : []);

/** Esikatselun RPC-parametrit kentistä. Tyhjä merkkijono → null. */
export function previewArgs(kind, f = {}) {
  const n = (v) => (trimmed(v) === '' ? null : String(v));
  return { p_kind: kind, p_subject_fi: n(f.subject_fi), p_short_fi: n(f.short_fi), p_body_fi: n(f.body_fi), p_subject_en: n(f.subject_en), p_short_en: n(f.short_en), p_body_en: n(f.body_en) };
}

/** Arkistointi: voiko viestin arkistoida (vain pois käytöstä oleva, ei jo arkistoitu). */
export function archiveState(row) {
  if (!row?.id) return 'new';
  if (row.archived_at) return 'archived';
  return row.active ? 'needs_off' : 'can_archive';
}

/** Palvelimen arkistovirhekoodit → tekstiavaimet. */
export function archiveErrorKey(err) {
  const code = String(err?.details?.details ?? err?.details ?? err?.code ?? '');
  const msg = String(err?.message ?? '');
  if (code === 'message_active' || /pois käytöstä, sitten/.test(msg)) return 'arch_err_active';
  if (code === 'message_archived' || /Arkistoitua viestiä/.test(msg)) return 'arch_err_archived';
  return null;
}
