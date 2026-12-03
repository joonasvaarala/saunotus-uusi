// UX-vaihe 3 / osa 13: Päivän tilitys ja Johdon raportti. Tekstit vain FI; EN tulee Kääntäjältä (site_texts, import 215).
// Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-215.json). Haku epäonnistuu tai rivi puuttuu → sanakirja.
// Paikkamerkit {{var:nimi}} täytetään koodissa.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const CLOSING_PREFIX = 'ui.admin.closing.';
const P = CLOSING_PREFIX;

export const CLOSING_TEXTS_FI = {
  // Välilehdet
  [`${P}tab_closing`]: 'Päivän tilitys',
  [`${P}tab_management`]: 'Johdon raportti',
  // Päivän tilitys
  [`${P}title`]: 'Päivän tilitys',
  [`${P}date`]: 'Päivä',
  [`${P}today`]: 'Tänään',
  [`${P}prev_day`]: 'Edellinen päivä',
  [`${P}next_day`]: 'Seuraava päivä',
  [`${P}status_open`]: 'Päivää ei ole vielä suljettu.',
  [`${P}status_closed`]: 'Päivä suljettu {{var:when}}, {{var:who}}.',
  [`${P}status_changed`]: 'Päivän lukuja on muutettu sulkemisen jälkeen: uusi kuitti tai hyvitys. Alla ovat nykyiset luvut. Suljettu kuva on tallessa.',
  [`${P}sec_methods`]: 'Myynti maksutavoittain',
  [`${P}col_method`]: 'Maksutapa',
  [`${P}col_payments`]: 'Maksuja',
  [`${P}col_gross`]: 'Brutto',
  [`${P}col_refunds`]: 'Hyvitykset',
  [`${P}col_net`]: 'Netto',
  [`${P}row_total`]: 'Yhteensä',
  [`${P}methods_none`]: 'Päivältä ei ole kuitteja.',
  [`${P}money_received`]: 'Rahana saatu (ilman lahjakorttia)',
  [`${P}methods_note`]: 'Luvut ovat samat kuin Raportit › Maksutavat. Lahjakortilla maksettu ei ole rahaa.',
  [`${P}sec_sumup`]: 'SumUp-erä',
  [`${P}card_system`]: 'Korttimyynti järjestelmässä (SumUp ja korttipääte)',
  [`${P}batch_label`]: 'SumUp-erän summa (€)',
  [`${P}batch_help`]: 'Syötä summa SumUpin päätteeltä tai sovelluksesta. Jätä tyhjäksi, jos erää ei ole.',
  [`${P}batch_invalid`]: 'Summa ei kelpaa. Kirjoita luku, esim. 123,45.',
  [`${P}suggestion`]: 'Tuoduista tilityksistä löytyi {{var:amount}} ({{var:items}} riviä, erä {{var:batches}}).',
  [`${P}suggestion_use`]: 'Käytä ehdotusta',
  [`${P}suggestion_none`]: 'Tälle päivälle ei ole tuotuja SumUp-tilityksiä.',
  [`${P}pending_settlement`]: '{{var:n}} korttimaksua ei ole vielä tilitysrivillä.',
  [`${P}difference`]: 'Erotus (SumUp-erä − järjestelmä)',
  [`${P}diff_ok`]: 'Ei erotusta',
  [`${P}diff_nonzero`]: 'Erotus {{var:amount}}',
  [`${P}diff_unknown`]: 'Erotusta ei voi laskea ilman erän summaa.',
  [`${P}explanation`]: 'Selitys',
  [`${P}explanation_help`]: 'Kirjoita, mistä erotus johtuu (esim. yksi maksu jäi erästä pois).',
  [`${P}explanation_required`]: 'Kirjoita selitys ennen sulkemista.',
  [`${P}explanation_optional`]: 'Selitys (vapaaehtoinen)',
  [`${P}close_day`]: 'Sulje päivä',
  [`${P}close_confirm_title`]: 'Suljetaanko {{var:date}}?',
  [`${P}close_confirm_body`]: 'Päivän luvut tallennetaan. Sulkemista ei voi muokata, mutta esihenkilö voi avata päivän uudelleen.',
  [`${P}close_confirm_yes`]: 'Sulje päivä',
  [`${P}cancel`]: 'Peruuta',
  [`${P}closed_toast`]: 'Päivä suljettu.',
  [`${P}reopen`]: 'Avaa uudelleen',
  [`${P}reopen_title`]: 'Avataanko {{var:date}} uudelleen?',
  [`${P}reopen_reason`]: 'Syy',
  [`${P}reopen_reason_help`]: 'Syy tallennetaan historiaan.',
  [`${P}reopen_yes`]: 'Avaa uudelleen',
  [`${P}reopened_toast`]: 'Päivä avattu uudelleen.',
  [`${P}pdf`]: 'Tulosta / PDF',
  [`${P}history_title`]: 'Aiemmat sulkemiset',
  [`${P}history_row`]: '{{var:when}}: {{var:who}} sulki, erotus {{var:diff}}. Avattu uudelleen {{var:rwhen}} ({{var:rwho}}): {{var:reason}}',
  [`${P}list_title`]: 'Avoimet ja suljetut päivät',
  [`${P}open_days`]: 'Päivät ilman sulkemista',
  [`${P}open_days_none`]: 'Kaikki päivät on suljettu.',
  [`${P}open_day_row`]: '{{var:date}} · {{var:n}} kuittia',
  [`${P}closed_days`]: 'Viimeksi suljetut',
  [`${P}closed_days_none`]: 'Jaksolla ei ole suljettuja päiviä.',
  [`${P}col_date`]: 'Päivä',
  [`${P}col_closed_by`]: 'Sulkija',
  [`${P}col_card`]: 'Kortti',
  [`${P}col_batch`]: 'SumUp-erä',
  [`${P}col_diff`]: 'Erotus',
  [`${P}open_btn`]: 'Avaa',
  [`${P}not_ready`]: 'Päivän tilitys tulee käyttöön, kun tietokannan päivitys on ajettu.',
  [`${P}no_perm_close`]: 'Sulkeminen vaatii maksujen hallinnan oikeuden.',
  [`${P}load_failed`]: 'Tietoja ei voitu hakea.',
  [`${P}retry`]: 'Yritä uudelleen',
  [`${P}none`]: '–',
  // Johdon raportti
  [`${P}mgmt_title`]: 'Johdon raportti',
  [`${P}mgmt_period`]: 'Jakso',
  [`${P}mgmt_from`]: 'Alkaen',
  [`${P}mgmt_to`]: 'Päättyen',
  [`${P}mgmt_p7`]: 'Viimeiset 7 päivää',
  [`${P}mgmt_pmonth`]: 'Tämä kuukausi',
  [`${P}mgmt_plast`]: 'Edellinen kuukausi',
  [`${P}mgmt_pcustom`]: 'Oma jakso',
  [`${P}mgmt_err_order`]: 'Päättymispäivä ei voi olla ennen alkamispäivää.',
  [`${P}mgmt_err_long`]: 'Jakso on enintään 92 päivää.',
  [`${P}mgmt_kpi_sales`]: 'Myynti (kauppa, netto)',
  [`${P}mgmt_kpi_johku`]: 'Johku-myynti',
  [`${P}mgmt_kpi_combined`]: 'Yhteensä',
  [`${P}mgmt_kpi_fill`]: 'Täyttöaste',
  [`${P}mgmt_kpi_upsell`]: 'Lisämyynnin osuus',
  [`${P}mgmt_kpi_customers`]: 'Asiakkaat',
  [`${P}mgmt_customers_split`]: '{{var:new}} uutta, {{var:returning}} palaavaa',
  [`${P}mgmt_fill_detail`]: '{{var:booked}} / {{var:capacity}} paikkaa',
  [`${P}mgmt_fill_none`]: 'Ei kapasiteettia jaksolla',
  [`${P}mgmt_upsell_detail`]: 'Lisäpalvelut {{var:addon}} / tuotemyynti {{var:product}}',
  [`${P}mgmt_upsell_none`]: 'Ei tuotemyyntiä jaksolla',
  [`${P}mgmt_cmp_title`]: 'Vertailu edelliseen vuoteen ({{var:from}} – {{var:to}})',
  [`${P}mgmt_col_metric`]: 'Mittari',
  [`${P}mgmt_col_now`]: 'Nyt',
  [`${P}mgmt_col_prev`]: 'Vuotta aiemmin',
  [`${P}mgmt_col_delta`]: 'Muutos',
  [`${P}mgmt_m_shop_net`]: 'Kauppa, netto',
  [`${P}mgmt_m_johku_gross`]: 'Johku',
  [`${P}mgmt_m_combined_gross`]: 'Yhteensä',
  [`${P}mgmt_m_receipts`]: 'Kuitteja',
  [`${P}mgmt_m_fill_pct`]: 'Täyttöaste',
  [`${P}mgmt_m_upsell_share_pct`]: 'Lisämyynnin osuus',
  [`${P}mgmt_m_customers_total`]: 'Asiakkaita',
  [`${P}mgmt_m_customers_new`]: 'Uusia asiakkaita',
  [`${P}mgmt_m_customers_returning`]: 'Palaavia asiakkaita',
  [`${P}mgmt_delta_new`]: 'ei vertailulukua',
  [`${P}mgmt_pp`]: '%-yks.',
  [`${P}mgmt_products`]: 'Myynti tuotteittain',
  [`${P}mgmt_col_product`]: 'Tuote',
  [`${P}mgmt_col_qty`]: 'Kpl',
  [`${P}mgmt_col_share`]: 'Osuus',
  [`${P}mgmt_products_none`]: 'Jaksolla ei ole tuotemyyntiä.',
  [`${P}mgmt_show_all`]: 'Näytä kaikki {{var:n}} tuotetta',
  [`${P}mgmt_show_top`]: 'Näytä 15 suurinta',
  [`${P}mgmt_note_johku`]: 'Johku-myynti ei kuulu kirjanpitoon. Se näytetään erikseen, jotta vuosivertailu on mahdollinen.',
  [`${P}mgmt_note_customers`]: 'Uusi asiakas: ensimmäinen maksu (kauppa tai Johku) osuu jaksoon. Palaava asiakas on maksanut aiemmin.',
  [`${P}mgmt_note_nocust`]: '{{var:n}} tilausta ilman asiakastietoa ei ole mukana asiakasluvuissa.',
  [`${P}mgmt_weekly_off`]: 'Viikkoraportti sähköpostilla: ei käytössä (kytkin pois päältä).',
  [`${P}mgmt_weekly_on`]: 'Viikkoraportin kytkin on päällä, vastaanottajia {{var:n}}.',
  [`${P}mgmt_print`]: 'Tulosta / PDF',
  [`${P}mgmt_not_ready`]: 'Johdon raportti tulee käyttöön, kun tietokannan päivitys on ajettu.',
  [`${P}mgmt_no_perm`]: 'Johdon raportti vaatii raporttien katseluoikeuden.',
};
let db = new Map();
let loaded = false;

export async function loadClosingTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(CLOSING_PREFIX)) continue;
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
export function clearClosingTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto tai koko avain). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function closingText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(CLOSING_PREFIX) ? key : CLOSING_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? CLOSING_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
