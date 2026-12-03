// UX-vaihe 3 / osa 7: Päivänäkymän pikatoimintojen (⋯-valikko, tuotteen vaihto) tekstit.
// Vain FI; EN tulee Kääntäjältä. Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-209.json).
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa. Hintoja tai osoitteita ei ole näissä teksteissä.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const DAYACT_PREFIX = 'ui.admin.dayact.';
const P = DAYACT_PREFIX;

export const DAYACT_TEXTS_FI = {
  [`${P}menu_label`]: 'Pikatoiminnot: {{var:name}}',
  [`${P}act_open_order`]: 'Avaa tilaus',
  [`${P}act_move`]: 'Siirrä…',
  [`${P}act_change_product`]: 'Vaihda tuote…',
  [`${P}act_call`]: 'Soita',
  [`${P}act_cancel`]: 'Peruuta varaus…',
  [`${P}cp_title`]: 'Vaihda tuote: tilaus #{{var:no}}',
  [`${P}cp_current`]: 'Nykyinen: {{var:product}}, {{var:when}}, {{var:persons}} hlö',
  [`${P}cp_date`]: 'Päivä',
  [`${P}cp_pick`]: 'Valitse uusi vuoro (toinen tuote)',
  [`${P}cp_none`]: 'Tälle päivälle ei ole vapaata vuoroa toisella tuotteella.',
  [`${P}cp_slot_free`]: '{{var:n}} vapaana',
  [`${P}cp_slot_private`]: 'vapaa',
  [`${P}cp_loading`]: 'Ladataan…',
  [`${P}cp_load_failed`]: 'Vuorojen haku epäonnistui: {{var:error}}',
  [`${P}cp_preview_title`]: 'Hinta ja maksu',
  [`${P}cp_preview_loading`]: 'Lasketaan hintaa…',
  [`${P}cp_preview_failed`]: 'Hinnan esikatselu epäonnistui: {{var:error}}',
  [`${P}cp_price_line`]: 'Tuotteen hinta: {{var:old}} → {{var:new}}',
  [`${P}cp_order_total`]: 'Tilauksen summa: {{var:old}} → {{var:new}} ({{var:diff}})',
  [`${P}cp_paid`]: 'Maksettu: {{var:amount}}',
  [`${P}cp_to_pay`]: 'Maksettavaa jää: {{var:amount}}',
  [`${P}cp_overpaid`]: 'Ylimaksu: {{var:amount}}',
  [`${P}cp_no_diff`]: 'Hinta ei muutu.',
  [`${P}cp_vat_changes`]: 'Tuotteen ALV-kanta vaihtuu ({{var:old}} % → {{var:new}} %).',
  [`${P}cp_quiet_reset`]: 'Hiljaisen ajan alennus poistuu.',
  [`${P}cp_open_link`]: 'Tilauksella on avoin maksulinkki. Vaihto korvaa sen uudella, joten maksulinkki luodaan.',
  [`${P}cp_note`]: 'Syy (tallennetaan tilauksen muistiinpanoihin)',
  [`${P}cp_note_default`]: 'Tuotteen vaihto päivänäkymästä',
  [`${P}cp_note_required`]: 'Kirjoita syy.',
  [`${P}cp_opt_title`]: 'Rahaliike ja viestit (kaikki pois päältä, ellet valitse)',
  [`${P}cp_opt_link`]: 'Luo maksulinkki lisämaksulle ({{var:amount}}). Linkkiä ei lähetetä asiakkaalle.',
  [`${P}cp_opt_link_forced`]: 'Maksulinkki luodaan (vanha avoin linkki korvataan). Linkkiä ei lähetetä asiakkaalle.',
  [`${P}cp_opt_refund`]: 'Hyvitä ylimaksu asiakkaalle (enintään {{var:amount}})',
  [`${P}cp_opt_refund_off`]: 'Ylimaksun hyvitys ei ole käytössä tai sinulla ei ole oikeutta siihen. Ylimaksu jää tilille.',
  [`${P}cp_opt_notify`]: 'Lähetä asiakkaalle viesti muutoksesta',
  [`${P}cp_opt_notify_hint`]: 'Viesti lähtee vain, jos valitset tämän. Muuten asiakkaalle ei lähde mitään.',
  [`${P}cp_confirm_title`]: 'Vahvista tuotteen vaihto',
  [`${P}cp_confirm_change`]: 'Tuote vaihdetaan: {{var:old}} → {{var:new}}, {{var:when}}.',
  [`${P}cp_confirm_price`]: 'Tilauksen summa muuttuu {{var:old}} → {{var:new}}.',
  [`${P}cp_confirm_link`]: 'Luodaan maksulinkki {{var:amount}}. Linkkiä ei lähetetä asiakkaalle.',
  [`${P}cp_confirm_refund`]: 'Asiakkaalle hyvitetään rahaa enintään {{var:amount}}.',
  [`${P}cp_confirm_notify`]: 'Asiakkaalle lähetetään viesti muutoksesta.',
  [`${P}cp_confirm_none`]: 'Asiakkaalle ei lähetetä viestiä eikä hyvitetä rahaa.',
  [`${P}cp_confirm_yes`]: 'Vaihda tuote',
  [`${P}cp_confirm_no`]: 'Takaisin',
  [`${P}cp_save`]: 'Vaihda tuote',
  [`${P}cp_cancel`]: 'Peruuta',
  [`${P}cp_done`]: 'Tuote vaihdettu',
  [`${P}cp_done_refund`]: 'Tuote vaihdettu, hyvitetty {{var:amount}}',
  [`${P}cp_done_link`]: 'Tuote vaihdettu, maksulinkki luotu ({{var:amount}})',
  [`${P}cp_refund_followup_failed`]: 'Hyvityksen käsittely jäi kesken: {{var:error}}',
  [`${P}err_not_changeable`]: 'Vain vahvistetun tilauksen vahvistetun varauksen tuotteen voi vaihtaa.',
  [`${P}err_unsupported`]: 'Tämän varauksen tuotetta ei voi vaihtaa täältä (Johku, vuosikortti, valinnat, useampiosaiset varaukset, lisäpalvelut tai koulutus). Käytä tilausnäkymää.',
  [`${P}err_order_invoiced`]: 'Tilaus on laskutettu: tuotetta ei voi vaihtaa. Tee korjaus hyvityslaskulla.',
  [`${P}err_already_checked_in`]: 'Sisäänkirjatun varauksen tuotetta ei voi vaihtaa.',
  [`${P}err_discount_code_present`]: 'Tilauksella on alennuskoodi: vaihda tuote tilausnäkymässä.',
  [`${P}err_same_product`]: 'Valitse toisen tuotteen vuoro. Saman tuotteen aikaa muutat valinnalla Siirrä.',
  [`${P}err_slot_invalid`]: 'Valittu vuoro ei kelpaa.',
  [`${P}err_slot_taken`]: 'Vuoro ehti täyttyä. Valitse toinen.',
  [`${P}err_vat_change_paid`]: 'Maksetun tilauksen ALV-kanta vaihtuisi: vaihda tuote tilausnäkymässä.',
  [`${P}err_not_in_future`]: 'Uuden vuoron pitää alkaa tulevaisuudessa.',
  [`${P}err_beyond_horizon`]: 'Uusi vuoro on liian kaukana.',
  [`${P}err_open_payment_link`]: 'Tilauksella on avoin maksulinkki: valitse maksulinkin luonti.',
  [`${P}err_partial_refunds_disabled`]: 'Osahyvitys ei ole käytössä.',
  [`${P}err_nothing_to_refund`]: 'Muutoksesta ei synny hyvitettävää ylimaksua.',
  [`${P}err_forbidden`]: 'Ei oikeutta tähän toimintoon.',
  [`${P}err_generic`]: 'Tuotteen vaihto epäonnistui: {{var:error}}',
  [`${P}cancel_load_failed`]: 'Tilausta ei saatu haettua: {{var:error}}',
};
let db = new Map();
let loaded = false;

export async function loadDayActTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(DAYACT_PREFIX)) continue;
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
export function clearDayActTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto 'act_move' = ui.admin.dayact.fill_title). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function dayActText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(DAYACT_PREFIX) ? key : DAYACT_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? DAYACT_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
