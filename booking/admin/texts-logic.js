// Tekstit-näkymän puhdas logiikka (UX-vaihe 3, osa 1): alueet, rivien ryhmittely, tarkistukset ja tallennuspäätös. Ei DOM:ia → node --test.
// Tarkistukset peilaavat palvelimen booking._text_validate / _text_escalation -funktioita (booking_60, _122). Palvelin on aina viimeinen sana; tämä vain
// näyttää virheen ennen tallennusta. Hinnat, ALV ja linkit: luokka locked ei ole muokattavissa (palvelin ei salli, näkymä ei tarjoa kenttää).

/** Alueet ja niiden tekstiperheet. prefixes = avainten alut (booking.admin_texts_list p_prefix). Hallinnan oma sanakirja (ui.admin.*, admin.*) ei kuulu mihinkään alueeseen. */
export const AREAS = [
  { id: 'email', families: [{ id: 'email', prefixes: ['email.'] }] },
  { id: 'shop', families: [
    { id: 'shop', prefixes: ['ui.shop.'] },
    { id: 'order', prefixes: ['ui.order.', 'ui.checkout.', 'ui.hold.'] },
    { id: 'gift', prefixes: ['ui.gift.'] },
    { id: 'treatment', prefixes: ['ui.treatment.', 'ui.option.'] },
    { id: 'payments', prefixes: ['ui.mobilepay.', 'ui.paychoice.', 'ui.paylink.', 'ui.vismapay.'] },
    { id: 'session', prefixes: ['ui.session.'] },
  ] },
  { id: 'site', families: [
    { id: 'pages', prefixes: ['page.'] },
    { id: 'seo', prefixes: ['seo.'] },
    { id: 'nav', prefixes: ['nav.'] },
    { id: 'ui', prefixes: ['ui.site.', 'ui.footer.', 'ui.card.', 'ui.alt.', 'ui.articles.', 'ui.drinks.', 'ui.public.', 'ui.reviews.', 'ui.training_banner.'] },
    { id: 'products', prefixes: ['product.', 'addon.', 'option.', 'giftpkg.', 'timeline.', 'product_voucher.', 'src.', 'shift_offer.'] },
    { id: 'info', prefixes: ['faq.', 'policy.', 'hours.', 'location.', 'business.', 'event.', 'schedule.'] },
  ] },
];
export const AREA_IDS = AREAS.map((a) => a.id);
export const areaById = (id) => AREAS.find((a) => a.id === id) || AREAS[0];
/** Perheen prefiksit; family = null/'all' → alueen kaikki perheet. */
export function prefixesFor(areaId, familyId) {
  const a = areaById(areaId);
  const fam = a.families.find((f) => f.id === familyId);
  return fam ? fam.prefixes.slice() : a.families.flatMap((f) => f.prefixes);
}
/** Mihin alueeseen avain kuuluu (null = hallinnan sisäinen tai tuntematon). */
export function areaOfKey(key) {
  const k = String(key || '');
  if (/^(ui\.admin|admin)\./.test(k)) return null;
  for (const a of AREAS) for (const f of a.families) if (f.prefixes.some((p) => k.startsWith(p))) return a.id;
  return null;
}
export function familyOfKey(key) {
  const k = String(key || '');
  for (const a of AREAS) for (const f of a.families) if (f.prefixes.some((p) => k.startsWith(p))) return f.id;
  return null;
}

/** texts-live.json (build kirjoittaa sivuston juureen) → { fi: Set, en: Set } tai null, jos tiedosto puuttuu tai on virheellinen. */
export function liveKeySets(json) {
  const k = json?.keys;
  if (!k || !Array.isArray(k.fi) || !Array.isArray(k.en)) return null;
  return { fi: new Set(k.fi), en: new Set(k.en) };
}
const CATALOG_RE = /^(product|addon|option|giftpkg|timeline|product_voucher)\./;
/**
 * Milloin muutos näkyy asiakkaalle:
 *  'email'   sähköpostit: reunafunktiot lukevat tekstit tietokannasta (välimuisti ~5 min)
 *  'live'    kauppa (lukee julkaistut tekstit selaimessa), tuoteluettelon tekstit (tuotekortit lukevat luettelon suoraan) ja ne sivuston tekstit, jotka build on merkinnyt (texts-live.json)
 *  'release' muut sivuston tekstit (hakukoneteksti, kuvien alt-tekstit, yhdistetyt kappaleet, ristiin käytetyt tekstit): päivittyvät seuraavassa julkaisussa
 *  'unknown' merkintälistaa ei saatu: ei väitetä mitään
 */
export function whereShown(key, lang = 'fi', live = null) {
  const k = String(key || '');
  if (k.startsWith('email.')) return 'email';
  if (CATALOG_RE.test(k) || areaOfKey(k) === 'shop') return 'live';
  if (!live) return 'unknown';
  return (live[lang === 'en' ? 'en' : 'fi'] || new Set()).has(k) ? 'live' : 'release';
}

export const KEY_RE = /^[a-z0-9_]+(\.[a-z0-9_-]+)+$/;

/** admin_texts_list-rivit → [{ key, fi, en, family }] avainjärjestyksessä; sama avain eri sivuilta yhdistyy. */
export function groupRows(rows) {
  const m = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r.key !== 'string' || (r.lang !== 'fi' && r.lang !== 'en')) continue;
    const e = m.get(r.key) || { key: r.key, fi: null, en: null, family: familyOfKey(r.key) };
    e[r.lang] = r;
    m.set(r.key, e);
  }
  return [...m.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Rivin tilamerkit (järjestys = näyttöjärjestys). */
export function flagsOf(entry) {
  const fl = [];
  const rows = [entry?.fi, entry?.en].filter(Boolean);
  if (rows.some((r) => r.class === 'locked')) fl.push('locked');
  else if (rows.some((r) => r.class === 'protected')) fl.push('protected');
  if (rows.some((r) => (r.pending_count || 0) > 0)) fl.push('pending');
  if (entry?.en?.needs_translation) fl.push('en_stale');
  if (rows.some((r) => r.needs_review)) fl.push('review');
  if (rows.some((r) => r.class !== 'locked' && !String(r.text || '').trim())) fl.push('missing');
  return fl;
}
export function matchesFilter(entry, filter) {
  if (!filter || filter === 'all') return true;
  return flagsOf(entry).includes(filter);
}

export const tokensOf = (text) => [...new Set(String(text ?? '').match(/\{\{[^{}]*\}\}/g) || [])];
const sortedUniq = (a) => [...new Set(a)].sort();
const TOKEN_RE = /^\{\{[a-z_]+(:[A-Za-z0-9_]+)?\}\}$/;

/**
 * Palvelimen _text_validate-sääntöjen peili. Palauttaa { ok, errors: [{ code, ... }] }; koodit ovat tekstiavainten loppuosia (ui.admin.texts.err_<code>).
 * text = ehdotettu teksti; row = { kind, max_len, placeholders }.
 */
export function validateText(text, row) {
  const errors = [];
  const t = String(text ?? '');
  const kind = row?.kind || 'plain';
  const max = Number(row?.max_len) || 0;
  if (!t.trim()) errors.push({ code: 'empty' });
  if (max && t.length > max) errors.push({ code: 'too_long', n: t.length, max });
  if (/[\x01-\x08\x0B\x0C\x0E-\x1F]/.test(t)) errors.push({ code: 'control' });
  if (kind !== 'rich' && (/<\s*\/?\s*[A-Za-z!?]/.test(t) || /javascript:/i.test(t) || /\bon[a-z]+\s*=\s*["']/i.test(t))) errors.push({ code: 'html' });
  if (kind === 'plain' && /\]\(/.test(t)) errors.push({ code: 'markup' });
  const toks = tokensOf(t);
  const bad = toks.filter((x) => !TOKEN_RE.test(x));
  const stray = t.replace(/\{\{[^{}]*\}\}/g, '');
  if (bad.length || /\{\{|\}\}/.test(stray)) errors.push({ code: 'placeholder_invalid', tokens: bad });
  else {
    const allowed = sortedUniq(row?.placeholders || []);
    const used = sortedUniq(toks);
    const missing = allowed.filter((x) => !used.includes(x));
    const extra = used.filter((x) => !allowed.includes(x));
    if (missing.length || extra.length) errors.push({ code: 'placeholder_mismatch', missing, extra });
  }
  return { ok: errors.length === 0, errors };
}

const ESC_RES = [
  ['numbers', /(\d+(?:[.,]\d+)?)/g], ['currency', /(€|\beur\b|\beuroa\b)/gi], ['percent', /(%)/g], ['time', /(\d{1,2}[:.]\d{2})/g],
  ['phone', /(\+?\d[\d ]{6,}\d)/g], ['email', /([^\s@]+@[^\s@]+\.[^\s@]+)/g], ['link', /(https?:\/\/\S+|www\.\S+|\]\([^)]*\))/gi],
];
/** Mitkä "tosiasiat" (numerot, hinnat, ajat, puhelin, sähköposti, linkit) muuttuvat → muutos vaatii pääkäyttäjän hyväksynnän (kuten palvelimen _text_escalation). */
export function escalation(oldText, newText) {
  const toks = (s, re) => [...String(s ?? '').matchAll(re)].map((m) => m[1].toLowerCase()).sort().join('\u0001');
  return ESC_RES.filter(([, re]) => toks(oldText, re) !== toks(newText, re)).map(([k]) => k);
}

/** Esikatseluosiin: tavallinen teksti ja paikkamerkit erikseen (näytetään merkkeinä, ei arvoina). */
export function previewParts(text) {
  const out = []; let i = 0;
  for (const m of String(text ?? '').matchAll(/\{\{[^{}]*\}\}/g)) {
    if (m.index > i) out.push({ t: 'text', v: text.slice(i, m.index) });
    out.push({ t: 'ph', v: m[0] }); i = m.index + m[0].length;
  }
  if (i < String(text ?? '').length) out.push({ t: 'text', v: String(text).slice(i) });
  return out;
}

/** Lisää paikkamerkin kohdistimen kohtaan: palauttaa { text, caret }. */
export function insertAt(text, token, start, end = start) {
  const s = Math.max(0, Math.min(start ?? text.length, text.length)), e = Math.max(s, Math.min(end ?? s, text.length));
  return { text: text.slice(0, s) + token + text.slice(e), caret: s + token.length };
}

/**
 * Mitä "Hyväksy ja julkaise" tekee: 'publish' (ehdota + hyväksy + julkaise) vai vain 'propose' (ehdotus jää hyväksyjälle).
 * Palvelin tarkistaa kaiken uudelleen (oikeudet, itsehyväksyntäesto, suojatut). can(perm) = ctx.can.
 */
export function savePlan({ can, cls, esc = [] }) {
  const protectedChange = cls === 'protected' || esc.length > 0;
  if (cls === 'locked') return { mode: 'none', reason: 'locked' };
  if (!can('texts.propose')) return { mode: 'none', reason: 'no_propose' };
  const mayApprove = protectedChange ? can('texts.approve_protected') : (can('texts.approve') || can('texts.approve_protected'));
  if (!mayApprove) return { mode: 'propose', reason: protectedChange ? 'needs_admin' : 'no_approve', protectedChange };
  // oman ehdotuksen hyväksyntä: vain approve_protected tai approve_own sallii (palvelin: self_approval)
  const own = can('texts.approve_protected') || can('texts.approve_own');
  return { mode: own ? 'publish' : 'propose', reason: own ? 'ok' : 'self_approval', protectedChange };
}

/** Versioriville sallitut toiminnot. */
export function versionActions(v, { can, cls }) {
  const a = [];
  if (!v || cls === 'locked') return a;
  const approver = can('texts.approve') || can('texts.approve_protected');
  if (v.status === 'proposed' && approver && (!v.protected || can('texts.approve_protected'))) a.push('approve');
  if ((v.status === 'proposed' || v.status === 'draft') && approver) a.push('reject');
  if (v.can_rollback && approver) a.push('rollback');
  return a;
}

export const STATUS_KIND = { published: 'ok', superseded: 'muted', proposed: 'warn', draft: 'muted', approved: 'warn', rejected: 'err', stale: 'muted' };

/** Palvelinvirheen koodi: errMsg-tekstit tulevat ui.js:stä; täältä vain koodin poiminta. */
export function errCode(e) {
  const m = String(e?.code || e?.message || '');
  const c = /\b(forbidden|text_locked|stale_base|self_approval|no_change|too_long|html_not_allowed|placeholder_mismatch|placeholder_invalid|text_empty|rate_limited|bad_state|not_found|markup_not_allowed|invalid_text)\b/.exec(m);
  return c ? c[1] : null;
}
