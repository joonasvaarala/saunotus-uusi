// Hallinnan vuosikorttien hallinnan tekstit (FI + EN): koodin arvonta, Peru- ja Poista-napit (booking_152). Avaimet: ui.admin.annual_manage.*.
// Sama mekanismi kuin annual-card-texts.js: public_get_site_texts (rpc), kieli talous-i18n (?lang= / localStorage booking.admin.lang).
// Sanakirja ANNUAL_MANAGE_TEXTS on vain varalla: rivi puuttuu, haku epäonnistuu tai paikkamerkki ei täyty. Tuonti: content/site-texts.pending-import-52.json (booking_152), pending-import-54.json (booking_154) ja pending-import-197.json (booking_354).
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const ANNUAL_MANAGE_TEXTS = {
  fi: {
    'ui.admin.annual_manage.code_label': 'Oma koodi',
    'ui.admin.annual_manage.code_label_optional': 'Oma koodi (valinnainen)',
    // booking_354: koodi = nisäkkään nimi + 2 numeroa. Uusi avain (vanha code_hint kertoi 10 merkin koodista); tuonti content/site-texts.pending-import-197.json
    'ui.admin.annual_manage.code_hint_animal': 'Tyhjä = palvelin arpoo koodin: nisäkkään nimi ja kaksi numeroa (esim. ILVES07). Sallitut merkit A–Z, 0–9 ja väliviiva.',
    'ui.admin.annual_manage.generate': 'Arvo koodi',
    'ui.admin.annual_manage.section_note': 'Vuosikortilla saa yhden maksuttoman yleisen saunavuoron kerrallaan yhdelle hengelle ilman lisäpalveluita. Peru-nappi poistaa kortin käytöstä. Poista-nappi näkyy vain käyttämättömällä hallinnasta myönnetyllä kortilla.',
    'ui.admin.annual_manage.revoke': 'Peru',
    'ui.admin.annual_manage.revoke_confirm': 'Perutaanko vuosikortti?',
    'ui.admin.annual_manage.revoke_future_confirm': 'Perutaanko myös kortin tulevat varaukset? (OK = peru, Peruuta = säilytä)',
    'ui.admin.annual_manage.revoked': 'Vuosikortti peruttu',
    'ui.admin.annual_manage.revoked_with_bookings': 'Vuosikortti peruttu, {{var:count}} varausta peruttu',
    'ui.admin.annual_manage.delete': 'Poista',
    'ui.admin.annual_manage.delete_confirm': 'Poistetaanko vuosikortti {{var:code}} pysyvästi? Korttia ei ole käytetty. Poisto kirjataan muutoslokiin.',
    'ui.admin.annual_manage.deleted': 'Vuosikortti poistettu',
    // booking_154: Myönnä-dialogin valinta ja ilmoitus sähköpostin tilasta (tuonti: content/site-texts.pending-import-54.json)
    'ui.admin.annual_manage.send_email': 'Lähetä koodi asiakkaalle',
    'ui.admin.annual_manage.send_email_hint': 'Koodi lähetetään asiakkaan sähköpostiin kerran. Kortin muokkaus tai uudelleenaktivointi ei lähetä uutta viestiä.',
    'ui.admin.annual_manage.created': 'Vuosikortti myönnetty. Koodi: {{var:code}}',
    'ui.admin.annual_manage.email_pending': 'Koodi lähetetään asiakkaan sähköpostiin.',
    'ui.admin.annual_manage.email_skipped': 'Sähköpostin lähetys on pois päältä, joten koodia ei lähetetty.',
    'ui.admin.annual_manage.email_not_requested': 'Koodia ei lähetetty asiakkaalle.',
    'ui.admin.annual_manage.email_no_email': 'Asiakkaalla ei ole sähköpostiosoitetta, joten koodia ei lähetetty.',
    'ui.admin.annual_manage.email_not_queued': 'Koodia ei lähetetty. Tarkista kortin tila.',
  },
  en: {
    'ui.admin.annual_manage.code_label': 'Own code',
    'ui.admin.annual_manage.code_label_optional': 'Own code (optional)',
    'ui.admin.annual_manage.code_hint_animal': 'Empty = the server generates a code: a mammal name and two digits (e.g. ILVES07). Allowed characters A–Z, 0–9 and hyphen.',
    'ui.admin.annual_manage.generate': 'Generate code',
    'ui.admin.annual_manage.section_note': 'An annual card gives one free public sauna session at a time for one person without extras. The Revoke button takes the card out of use. The Delete button is shown only for an unused card granted in admin.',
    'ui.admin.annual_manage.revoke': 'Revoke',
    'ui.admin.annual_manage.revoke_confirm': 'Revoke the annual card?',
    'ui.admin.annual_manage.revoke_future_confirm': 'Also cancel the card’s future bookings? (OK = cancel them, Cancel = keep them)',
    'ui.admin.annual_manage.revoked': 'Annual card revoked',
    'ui.admin.annual_manage.revoked_with_bookings': 'Annual card revoked, {{var:count}} bookings cancelled',
    'ui.admin.annual_manage.delete': 'Delete',
    'ui.admin.annual_manage.delete_confirm': 'Delete annual card {{var:code}} permanently? The card has not been used. The deletion is recorded in the audit log.',
    'ui.admin.annual_manage.deleted': 'Annual card deleted',
    'ui.admin.annual_manage.send_email': 'Send the code to the customer',
    'ui.admin.annual_manage.send_email_hint': 'The code is sent to the customer’s email once. Editing or reactivating the card does not send a new message.',
    'ui.admin.annual_manage.created': 'Annual card granted. Code: {{var:code}}',
    'ui.admin.annual_manage.email_pending': 'The code will be sent to the customer’s email.',
    'ui.admin.annual_manage.email_skipped': 'Email sending is turned off, so the code was not sent.',
    'ui.admin.annual_manage.email_not_requested': 'The code was not sent to the customer.',
    'ui.admin.annual_manage.email_no_email': 'The customer has no email address, so the code was not sent.',
    'ui.admin.annual_manage.email_not_queued': 'The code was not sent. Check the card status.',
  },
};

const PREFIX = 'ui.admin.annual_manage.';
let db = new Map();
let loaded = false;

export function fillAmText(text, vars) {
  return String(text ?? '').replace(/\{\{var:([a-z0-9_]+)\}\}/g, (_, k) => (vars && vars[k] != null ? String(vars[k]) : ''));
}

/** Täyttää {{var:nimi}}. Tuntematon paikkamerkki tai puuttuva arvo → null (kutsuja käyttää sanakirjaa). */
function applyLive(raw, vars) {
  for (const m of String(raw).matchAll(/\{\{([^{}]*)\}\}/g)) {
    const name = /^var:([a-z0-9_]+)$/.exec(m[1]);
    if (!name || vars?.[name[1]] == null) return null;
  }
  const out = fillAmText(raw, vars);
  return /\{\{|\}\}/.test(out) ? null : out;
}

export function primeAmTexts(rows) {
  if (!Array.isArray(rows)) return false;
  const next = new Map();
  for (const r of rows) {
    if (!r || typeof r.key !== 'string' || !r.key.startsWith(PREFIX)) continue;
    if (r.lang !== 'fi' && r.lang !== 'en') continue;
    if (typeof r.text !== 'string' || !r.text.trim()) continue;
    next.set(`${r.key}|${r.lang}`, r.text);
  }
  db = next;
  loaded = true;
  return true;
}

/** Hakee ui.admin.annual_manage.*-rivit kerran sivulatauksessa. Virhe ei kaada näkymää: amText käyttää sanakirjaa. */
export async function loadAmTexts(rpcFn, rows = null) {
  if (primeAmTexts(rows)) return true;
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    return primeAmTexts(t.texts);
  } catch {
    return false;
  }
}

export function clearAmTextCache() {
  db = new Map();
  loaded = false;
  clearSiteTextsCache();
}

export function amText(key, vars, lang = getLang()) {
  const live = db.get(`${key}|${lang}`);
  const filled = live != null ? applyLive(live, vars) : null;
  if (filled != null) return filled;
  const raw = ANNUAL_MANAGE_TEXTS[lang]?.[key] ?? ANNUAL_MANAGE_TEXTS.fi[key] ?? key;
  return vars ? fillAmText(raw, vars) : raw;
}

/** booking_154: myönnön ilmoitus. r = admin_create_annual_card-vastaus ({code, email: {status}}). */
export function amCreatedMessage(r) {
  const base = amText('ui.admin.annual_manage.created', { code: r?.code ?? '' });
  const st = r?.email?.status;
  const key = { pending: 'email_pending', dry_run: 'email_pending', skipped: 'email_skipped', not_requested: 'email_not_requested', no_email: 'email_no_email', not_queued: 'email_not_queued' }[st];
  return key ? `${base}. ${amText('ui.admin.annual_manage.' + key)}` : base;
}
