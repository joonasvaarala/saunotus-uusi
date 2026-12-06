// booking_385: kumppanilahjakortin saldo hallinnassa (Lahjakortit › Kumppanisaldot, tilausnäkymän Siirrä saldoksi / Käytä kumppanisaldo).
// Tekstit vain FI; EN tulee Kääntäjältä (site_texts, tuonti 218). Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-218.json).
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa. Voimassaolo (kk) ja osakäyttö tulevat palvelimelta
// (admin_list_partner_credits.settings / esikatselun valid_months), joten Joonaksen päätös ei vaadi koodimuutosta.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const PCR_PREFIX = 'ui.admin.pcr.';
const P = PCR_PREFIX;

export const PCR_TEXTS_FI = {
  // Lahjakortit › Kumppanisaldot
  [`${P}lead`]: 'Kumppanilahjakorttien (Elämyslahjat, Kokemuskauppa, Offerilla) käyttämätön arvo, joka on jäänyt asiakkaalle saldoksi samalle koodille. Saldoa ei makseta rahana. Asiakas käyttää sen syöttämällä koodin lahjakorttikenttään.',
  [`${P}settings_line`]: 'Saldo on voimassa {{var:months}} kk siirrosta. Osakäyttö: {{var:partial}}. Peruutus siirtää kumppaniosuuden saldoksi: {{var:auto}}.',
  [`${P}yes`]: 'kyllä',
  [`${P}no`]: 'ei',
  [`${P}disabled`]: 'Kumppanisaldot eivät ole käytössä.',
  [`${P}search_placeholder`]: 'Koodin loppu (väh. 4 merkkiä), asiakas tai tilausnumero',
  [`${P}status_label`]: 'Tila',
  [`${P}st.has_balance`]: 'Saldoa jäljellä',
  [`${P}st.active`]: 'Voimassa',
  [`${P}st.used`]: 'Käytetty',
  [`${P}st.expired`]: 'Vanhentunut',
  [`${P}st.cancelled`]: 'Mitätöity',
  [`${P}col.code`]: 'Koodi',
  [`${P}col.source`]: 'Myyjä',
  [`${P}col.customer`]: 'Asiakas',
  [`${P}col.balance`]: 'Saldo',
  [`${P}col.released`]: 'Siirretty yhteensä',
  [`${P}col.valid_to`]: 'Voimassa',
  [`${P}col.status`]: 'Tila',
  [`${P}col.origin`]: 'Alkuperäinen tilaus',
  [`${P}col.last_used`]: 'Viimeksi käytetty',
  [`${P}count`]: 'Saldoja: {{var:count}}',
  [`${P}empty`]: 'Ei kumppanisaldoja.',
  [`${P}load_failed`]: 'Kumppanisaldojen haku epäonnistui: {{var:error}}',
  [`${P}show`]: 'Näytä tiedot',
  [`${P}detail_title`]: 'Kumppanisaldo {{var:code}}',
  [`${P}code_full`]: 'Koko koodi',
  [`${P}reveal_note`]: 'Koodin näyttäminen kirjataan lokiin.',
  [`${P}ledger_title`]: 'Tapahtumat',
  [`${P}ledger_empty`]: 'Ei tapahtumia.',
  [`${P}ledger.release`]: 'Siirto saldoksi',
  [`${P}ledger.redemption`]: 'Käyttö',
  [`${P}ledger.return`]: 'Palautus saldoon',
  [`${P}ledger.forfeit`]: 'Menetetty (osakäyttö ei käytössä)',
  [`${P}ledger.adjust`]: 'Korjaus',
  [`${P}ledger.cancel`]: 'Mitätöinti',
  [`${P}col.at`]: 'Aika',
  [`${P}col.event`]: 'Tapahtuma',
  [`${P}col.delta`]: 'Muutos',
  [`${P}col.balance_after`]: 'Saldo jälkeen',
  [`${P}col.order`]: 'Tilaus',
  [`${P}col.note`]: 'Selite',
  [`${P}open_order`]: 'Avaa tilaus {{var:order_no}}',
  // Peruutusdialogi (kun peruutus siirtää kumppaniosuuden saldoksi; korvaa tekstin ui.admin.refund_cancel.partner_share)
  [`${P}cancel_partner_share`]: 'Varaus on maksettu kumppanikoodilla ({{var:amount}}). Kumppanin osuutta ei hyvitetä rahana: se jää asiakkaalle saldoksi samalle koodille seuraavaa varausta varten.',
  // Tilausnäkymä: maksut
  [`${P}kept_label`]: 'Siirretty saldoksi',
  [`${P}kept_item`]: 'Siirretty saldoksi – {{var:source}} {{var:amount}}',
  [`${P}credit_method`]: '{{var:method}} (saldo)',
  [`${P}tl.paid`]: 'Kumppanikoodi (saldo) {{var:amount}}',
  [`${P}tl.credit_kept`]: 'Siirretty saldoksi {{var:amount}}',
  // Tilausnäkymä: Siirrä saldoksi
  [`${P}act.release`]: 'Siirrä saldoksi',
  [`${P}release_title`]: 'Siirrä kumppanikortin arvo saldoksi',
  [`${P}release_lead`]: 'Kumppanilahjakorttia ei hyvitetä rahana. Käyttämätön arvo jää asiakkaalle saldoksi samalle koodille, ja asiakas voi käyttää sen seuraavalla varauksella syöttämällä koodin lahjakorttikenttään. Asiakkaalle ei lähde viestiä.',
  [`${P}preview_loading`]: 'Lasketaan siirrettävää arvoa…',
  [`${P}preview_total`]: 'Siirretään saldoksi: {{var:amount}}',
  [`${P}preview_row`]: '{{var:source}} {{var:code}}: {{var:amount}} → saldo {{var:balance}}, voimassa {{var:date}} asti',
  [`${P}warn.reservation_checked_in`]: 'Varaukselle on merkitty käynti.',
  [`${P}warn.reservation_not_cancelled`]: 'Varausta ei ole peruttu.',
  [`${P}used_hint`]: 'Varaukselle on merkitty käynti, joten arvoa ei siirretä saldoksi. Jos asiakas ei oikeasti käyttänyt vuoroa, valitse alta "Asiakas ei käyttänyt vuoroa".',
  [`${P}allow_checked_in`]: 'Asiakas ei käyttänyt vuoroa',
  [`${P}used_continue`]: 'Jatka',
  [`${P}note_label`]: 'Syy (pakollinen)',
  [`${P}note_hint`]: 'Näkyy tilauksen historiassa ja hyvityskuitissa.',
  [`${P}confirm_release`]: 'Siirrä saldoksi',
  [`${P}release_done`]: 'Saldoksi siirretty {{var:amount}}. Kerro asiakkaalle itse, jos tarpeen.',
  // Tilausnäkymä: Käytä kumppanisaldo
  [`${P}act.apply`]: 'Käytä kumppanisaldo',
  [`${P}apply_title`]: 'Käytä kumppanisaldo',
  [`${P}apply_lead`]: 'Syötä asiakkaan kumppanilahjakortin koodi. Saldo kirjataan tilauksen maksuksi kortin myyjän maksutavalla.',
  [`${P}code_label`]: 'Koodi',
  [`${P}amount_label`]: 'Summa (valinnainen)',
  [`${P}amount_hint`]: 'Tyhjä = saldo tai maksamaton osuus, kumpi on pienempi.',
  [`${P}apply_note_label`]: 'Muistiinpano (valinnainen)',
  [`${P}confirm_apply`]: 'Käytä saldo',
  [`${P}apply_done`]: '{{var:source}}-saldolla maksettu {{var:amount}}. Saldoa jäi {{var:balance}}.',
  // Virheet (palvelimen koodit)
  [`${P}err.reservation_active`]: 'Varaus on vielä voimassa. Peru varaus ensin, niin kumppaniosuus siirtyy saldoksi automaattisesti.',
  [`${P}err.reservation_used`]: 'Varaukselle on merkitty käynti, joten arvoa ei siirretä saldoksi.',
  [`${P}err.nothing_to_release`]: 'Tilauksella ei ole siirrettävää kumppanikortin arvoa. Se on ehkä jo siirretty saldoksi.',
  [`${P}err.order_invoiced`]: 'Tilaus on laskutettu. Tee korjaus hyvityslaskulla.',
  [`${P}err.order_not_editable`]: 'Tätä tilausta ei voi muuttaa.',
  [`${P}err.amount_needs_claim`]: 'Tilauksella on useampi kumppanikortti. Jätä summa tyhjäksi, niin koko käyttämätön arvo siirretään.',
  [`${P}err.amount_exceeds_free`]: 'Summa on suurempi kuin siirrettävissä oleva arvo.',
  [`${P}err.claim_not_found`]: 'Lunastuspyyntöä ei löytynyt tältä tilaukselta.',
  [`${P}err.claim_not_redeemed`]: 'Lunastuspyyntöä ei ole vielä lunastettu.',
  [`${P}err.note_required`]: 'Anna syy.',
  [`${P}err.note_too_long`]: 'Syy saa olla enintään 500 merkkiä.',
  [`${P}err.partner_credit_disabled`]: 'Kumppanisaldot eivät ole käytössä.',
  [`${P}err.forbidden`]: 'Ei oikeutta. Toiminto vaatii maksujen hallinnan oikeuden.',
  [`${P}err.credit_not_found`]: 'Koodilla ei ole kumppanisaldoa.',
  [`${P}err.gift_card_empty`]: 'Saldo on käytetty.',
  [`${P}err.gift_card_expired`]: 'Saldon voimassaolo on päättynyt.',
  [`${P}err.gift_card_inactive`]: 'Saldo ei ole käytettävissä.',
  [`${P}err.insufficient_balance`]: 'Saldo ei riitä annettuun summaan.',
  [`${P}err.amount_exceeds_unpaid`]: 'Summa on suurempi kuin tilauksen maksamaton osuus.',
  [`${P}err.nothing_to_pay`]: 'Tilauksella ei ole maksettavaa.',
  [`${P}err.redeem_disabled`]: 'Lahjakorttien käyttö ei ole päällä.',
  [`${P}err.gift_card_not_allowed`]: 'Lahjakortilla ei voi maksaa lahjakorttia.',
  [`${P}err.invalid_amount`]: 'Tarkista summa.',
  [`${P}err.invalid_code`]: 'Tarkista koodi.',
  [`${P}err.generic`]: 'Toiminto epäonnistui: {{var:error}}',
};

let db = new Map();
let loaded = false;

export async function loadPcrTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(PCR_PREFIX)) continue;
      if (r.lang !== 'fi' && r.lang !== 'en') continue;
      if (typeof r.text !== 'string' || !r.text.trim()) continue;
      next.set(`${r.key}|${r.lang}`, r.text);
    }
    db = next;
    loaded = true;
    return true;
  } catch {
    return false;
  }
}
export function clearPcrTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }
export const hasPcr = (key) => PCR_TEXTS_FI[key.startsWith(PCR_PREFIX) ? key : PCR_PREFIX + key] != null;

/** Teksti avaimella (lyhyt muoto tai koko avain). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function pcrText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(PCR_PREFIX) ? key : PCR_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? PCR_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
