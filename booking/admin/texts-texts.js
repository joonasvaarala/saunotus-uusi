// Hallinnan Tekstit-näkymän tekstit (FI; EN tulee tietokannasta, kunnes Kääntäjä on tuonut käännökset, ja puuttuessaan näytetään suomi). Avaimet: ui.admin.texts.*.
// public_get_site_texts / admin_ui_texts peittää sanakirjan. Haku epäonnistuu, rivi puuttuu tai paikkamerkki ei täyty → TEXTS_FI.
// Tuonti: content/site-texts.pending-import-203.json (vain suomi; englanti: Kääntäjä).
import { getSiteTexts } from './site-texts-cache.js';

export const PREFIX = 'ui.admin.texts.';

export const TEXTS_FI = {
    'ui.admin.texts.title': 'Tekstit',
    'ui.admin.texts.intro': 'Sähköpostien, kaupan ja sivuston tekstit suomeksi ja englanniksi. Hinnat, ALV ja linkkien osoitteet ovat lukittuja eikä niitä voi muuttaa täältä.',
    'ui.admin.texts.no_access': 'Sinulla ei ole oikeutta tekstien hallintaan.',
    'ui.admin.texts.loading': 'Ladataan tekstejä…',
    'ui.admin.texts.load_failed': 'Tekstien lataus epäonnistui: {{var:error}}',
    'ui.admin.texts.retry': 'Yritä uudelleen',
    'ui.admin.texts.more': 'Näytä lisää',
    'ui.admin.texts.count': 'Näytetään {{var:shown}} tekstiä (yhteensä {{var:total}} hakuehdoilla)',
    'ui.admin.texts.empty': 'Tässä osiossa ei ole tekstejä.',
    'ui.admin.texts.empty_filtered': 'Hakuehdoilla ei löytynyt tekstejä.',
    'ui.admin.texts.list_label': 'Tekstit',
    'ui.admin.texts.areas_label': 'Tekstialueet',
    'ui.admin.texts.area_email': 'Sähköpostit',
    'ui.admin.texts.area_shop': 'Kauppa',
    'ui.admin.texts.area_site': 'Sivusto',
    'ui.admin.texts.family_label': 'Osio',
    'ui.admin.texts.family_all': 'Kaikki osiot',
    'ui.admin.texts.family_email': 'Sähköpostit',
    'ui.admin.texts.family_shop': 'Kauppa',
    'ui.admin.texts.family_order': 'Tilaus ja maksu',
    'ui.admin.texts.family_gift': 'Lahjakortit',
    'ui.admin.texts.family_treatment': 'Hoidot ja lisät',
    'ui.admin.texts.family_payments': 'Maksutavat',
    'ui.admin.texts.family_session': 'Istunto',
    'ui.admin.texts.family_pages': 'Sivut',
    'ui.admin.texts.family_seo': 'Hakukonetekstit',
    'ui.admin.texts.family_nav': 'Valikko',
    'ui.admin.texts.family_ui': 'Yleiset tekstit ja kortit',
    'ui.admin.texts.family_products': 'Tuotteet ja lisät',
    'ui.admin.texts.family_info': 'Tiedot ja ehdot',
    'ui.admin.texts.filter_label': 'Näytä',
    'ui.admin.texts.filter_all': 'Kaikki',
    'ui.admin.texts.filter_pending': 'Odottaa hyväksyntää',
    'ui.admin.texts.filter_review': 'Tarkistettavat',
    'ui.admin.texts.filter_en_stale': 'Englanti vanhentunut',
    'ui.admin.texts.filter_missing': 'Tyhjät',
    'ui.admin.texts.search_label': 'Haku',
    'ui.admin.texts.search_ph': 'Hae avaimesta tai tekstistä',
    'ui.admin.texts.flag_locked': 'Lukittu',
    'ui.admin.texts.flag_protected': 'Suojattu',
    'ui.admin.texts.flag_pending': 'Odottaa hyväksyntää',
    'ui.admin.texts.flag_en_stale': 'EN vanhentunut',
    'ui.admin.texts.flag_review': 'Tarkistettava',
    'ui.admin.texts.flag_missing': 'Tyhjä',
    'ui.admin.texts.en_missing': '(englanti puuttuu)',
    'ui.admin.texts.lang_fi': 'Suomi',
    'ui.admin.texts.lang_en': 'English',
    'ui.admin.texts.lang_missing': 'Tällä kielellä ei ole tekstiriviä.',
    'ui.admin.texts.version_n': 'versio {{var:n}}',
    'ui.admin.texts.en_stale_note': 'Suomenkielinen teksti on muuttunut tämän käännöksen jälkeen. Tarkista englanti tai pyydä uusi käännös.',
    'ui.admin.texts.locked_note': 'Tämä teksti on lukittu (hinta, ALV, linkki tai vastaava). Sitä ei voi muuttaa täältä.',
    'ui.admin.texts.protected_note': 'Suojattu teksti: muutoksen hyväksyy pääkäyttäjä.',
    'ui.admin.texts.shown_email': 'Näkyy asiakkaan sähköpostissa. Muutos on käytössä noin 5 minuutin kuluessa.',
    'ui.admin.texts.shown_live': 'Näkyy verkkosivulla. Muutos on käytössä heti hetken kuluessa, uutta julkaisua ei tarvita.',
    'ui.admin.texts.shown_release': 'Näkyy verkkosivulla. Tämä teksti päivittyy sivulle seuraavassa julkaisussa.',
    'ui.admin.texts.shown_unknown': 'Näkyy verkkosivulla.',
    'ui.admin.texts.ph_label': 'Paikkamerkit',
    'ui.admin.texts.ph_hint': 'Paikkamerkit täyttyvät automaattisesti (hinta, kesto, määrä). Napauta lisätäksesi kohdistimen kohtaan.',
    'ui.admin.texts.preview': 'Esikatselu',
    'ui.admin.texts.reason_label': 'Syy muutokseen (valinnainen)',
    'ui.admin.texts.btn_publish': 'Hyväksy ja julkaise',
    'ui.admin.texts.btn_propose': 'Tallenna ehdotuksena',
    'ui.admin.texts.btn_reject': 'Hylkää',
    'ui.admin.texts.btn_rollback': 'Palauta',
    'ui.admin.texts.btn_reviewed': 'Merkitse tarkistetuksi',
    'ui.admin.texts.btn_close': 'Sulje',
    'ui.admin.texts.btn_cancel': 'Peruuta',
    'ui.admin.texts.plan_self_approval': 'Omaa ehdotusta ei voi hyväksyä itse: tallenna ehdotuksena, niin toinen hyväksyjä julkaisee sen.',
    'ui.admin.texts.plan_no_approve': 'Sinulla ei ole hyväksymisoikeutta: tallenna ehdotuksena.',
    'ui.admin.texts.plan_needs_admin': 'Tämä muutos vaatii pääkäyttäjän hyväksynnän: tallenna ehdotuksena.',
    'ui.admin.texts.plan_no_propose': 'Sinulla ei ole oikeutta ehdottaa tekstejä.',
    'ui.admin.texts.plan_locked': 'Lukittua tekstiä ei voi muuttaa.',
    'ui.admin.texts.esc_note': 'Muutos koskee kohtia: {{var:what}}. Se vaatii pääkäyttäjän hyväksynnän.',
    'ui.admin.texts.esc_numbers': 'numerot',
    'ui.admin.texts.esc_currency': 'hinta tai valuutta',
    'ui.admin.texts.esc_percent': 'prosentit',
    'ui.admin.texts.esc_time': 'kellonajat',
    'ui.admin.texts.esc_phone': 'puhelinnumero',
    'ui.admin.texts.esc_email': 'sähköpostiosoite',
    'ui.admin.texts.esc_link': 'linkki',
    'ui.admin.texts.err_empty': 'Teksti ei voi olla tyhjä.',
    'ui.admin.texts.err_too_long': 'Teksti on liian pitkä ({{var:n}} / {{var:max}} merkkiä).',
    'ui.admin.texts.err_control': 'Tekstissä on kiellettyjä ohjausmerkkejä.',
    'ui.admin.texts.err_html': 'HTML ja skriptit eivät ole sallittuja, vain tekstiä.',
    'ui.admin.texts.err_markup': 'Linkkimerkintä ei ole sallittu tässä tekstissä.',
    'ui.admin.texts.err_placeholder_invalid': 'Virheellinen paikkamerkki: {{var:tokens}}',
    'ui.admin.texts.err_placeholder_mismatch': 'Paikkamerkkien pitää vastata sallittuja. Puuttuu: {{var:missing}}. Ylimääräiset: {{var:extra}}.',
    'ui.admin.texts.saved_email': 'Julkaistu. Sähköpostit käyttävät uutta tekstiä noin 5 minuutin kuluessa.',
    'ui.admin.texts.saved_live': 'Julkaistu. Muutos näkyy asiakkaille hetken kuluessa.',
    'ui.admin.texts.saved_release': 'Julkaistu. Tämä teksti päivittyy sivulle seuraavassa julkaisussa.',
    'ui.admin.texts.saved_unknown': 'Julkaistu.',
    'ui.admin.texts.saved_proposed': 'Ehdotus tallennettu. Hyväksyjä julkaisee sen.',
    'ui.admin.texts.rejected_ok': 'Ehdotus hylätty.',
    'ui.admin.texts.reviewed_ok': 'Merkitty tarkistetuksi.',
    'ui.admin.texts.stale': 'Teksti on muuttunut tallennuksen aikana. Tiedot päivitettiin, tarkista muutos ja tallenna uudelleen.',
    'ui.admin.texts.hist_title': 'Historia ({{var:n}})',
    'ui.admin.texts.hist_empty': 'Ei aiempia versioita.',
    'ui.admin.texts.vs_current': 'Voimassa',
    'ui.admin.texts.vs_published': 'Julkaistu',
    'ui.admin.texts.vs_superseded': 'Korvattu',
    'ui.admin.texts.vs_proposed': 'Ehdotettu',
    'ui.admin.texts.vs_draft': 'Luonnos',
    'ui.admin.texts.vs_approved': 'Hyväksytty',
    'ui.admin.texts.vs_rejected': 'Hylätty',
    'ui.admin.texts.vs_stale': 'Vanhentunut',
    'ui.admin.texts.rollback_title': 'Palauta aiempi versio',
    'ui.admin.texts.pencil_start': 'Muokkaa sivun tekstejä',
    'ui.admin.texts.pencil_stop': 'Lopeta tekstien muokkaus',
    'ui.admin.texts.pencil_hint': 'Muokkaustila on päällä. Napsauta korostettua tekstiä. Linkit ja hinnat eivät muutu.',
    'ui.admin.texts.pencil_count': 'Sivulla on {{var:n}} muokattavaa kohtaa.',
    'ui.admin.texts.pencil_none': 'Tällä sivulla ei ole suoraan muokattavia tekstejä. Käytä Tekstit-näkymää.',
    'ui.admin.texts.pencil_title': 'Muokkaa tekstiä',
    'ui.admin.texts.pencil_attr': 'Kenttä: {{var:attr}}',
    'ui.admin.texts.pencil_loading': 'Haetaan tekstin tietoja…',
    'ui.admin.texts.pencil_unavailable': 'Tekstin tietoja ei saatu. Voit silti ehdottaa muutosta: palvelin tarkistaa sen.',
    'ui.admin.texts.pencil_no_perm': 'Sinulla ei ole oikeutta tähän toimintoon.',
    'ui.admin.texts.pencil_open_texts': 'Avaa Tekstit-näkymässä',
    'ui.admin.texts.pencil_other_lang': 'Toisen kielen versio muokataan Tekstit-näkymässä, ja siellä näkyy myös historia.',
    // muokkaustila koko sivustolle (8.12.2026, tuonti 224)
    'ui.admin.texts.pencil_pick_key': 'Sama teksti on käytössä useassa kohdassa. Valitse muokattava teksti:',
    'ui.admin.texts.pencil_saved_later': 'Julkaistu. Tämä kohta päivittyy sivulle, kun lataat sivun uudelleen (osa kohdista vasta seuraavan julkaisun jälkeen).',
    'ui.admin.texts.rollback_body': 'Versio {{var:n}} julkaistaan uudelleen nykyisen tilalle. Muutos näkyy asiakkaille samalla tavalla kuin tavallinen julkaisu.',
};
export const TEXTS_EN = {};

let db = new Map();
let loaded = false;
const lang = () => (typeof document !== 'undefined' && document.documentElement?.lang === 'en' ? 'en' : 'fi');

export function fillText(text, vars) {
  return String(text ?? '').replace(/\{\{var:([a-z0-9_]+)\}\}/g, (_, k) => (vars && vars[k] != null ? String(vars[k]) : ''));
}
function applyLive(raw, vars) {
  for (const m of String(raw).matchAll(/\{\{([^{}]*)\}\}/g)) {
    const name = /^var:([a-z0-9_]+)$/.exec(m[1]);
    if (!name || vars?.[name[1]] == null) return null;
  }
  const out = fillText(raw, vars);
  return /\{\{|\}\}/.test(out) ? null : out;
}
/** Ottaa käyttöön ui.admin.texts.*-rivit (muut avaimet ohitetaan). */
export function primeTextsTexts(rows) {
  if (!Array.isArray(rows)) return false;
  const next = new Map();
  for (const r of rows) {
    if (!r || typeof r.key !== 'string' || !r.key.startsWith(PREFIX)) continue;
    if (r.lang !== 'fi' && r.lang !== 'en') continue;
    if (typeof r.text !== 'string' || !r.text.trim()) continue;
    next.set(`${r.key}|${r.lang}`, r.text);
  }
  db = next; loaded = true;
  return true;
}
export async function loadTextsTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    return primeTextsTexts(t.texts);
  } catch { return false; }
}
/** tt('title') → teksti; tt('count', { shown: 3, total: 9 }) täyttää {{var:…}}. Puuttuva avain palauttaa avaimen lyhyen osan (ei raakaa ui.admin.-polkua). */
export function tt(short, vars, l = lang()) {
  const key = PREFIX + short;
  const live = db.get(`${key}|${l}`);
  const filled = live != null ? applyLive(live, vars) : null;
  if (filled != null) return filled;
  const raw = (l === 'en' ? TEXTS_EN[key] : null) ?? TEXTS_FI[key];
  return raw == null ? short : fillText(raw, vars);
}
