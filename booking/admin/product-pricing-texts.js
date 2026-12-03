// UX-vaihe 3 / osa 4: tuotteen keston, puskurin ja hintavarianttien hallintatekstit (vain FI; EN tulee Kääntäjältä).
// Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-206.json). Sanakirja on varalla, kunnes tuonti on ajettu.
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa. Hintoja, ALV-arvoja tai osoitteita ei ole näissä teksteissä.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const PRICING_PREFIX = 'ui.admin.pricing.';
const P = PRICING_PREFIX;

export const PRICING_TEXTS_FI = {
  [`${P}dur_title`]: 'Kesto ja puskuri',
  [`${P}dur_lead`]: 'Kesto on varauksen oletuskesto minuutteina. Puskuri on varauksen jälkeinen valmisteluaika: sinä aikana samaa huonetta tai hoitajaa ei voi varata seuraavalle asiakkaalle.',
  [`${P}dur_label`]: 'Kesto (min)',
  [`${P}dur_hint`]: 'Sallittu 5–1440 minuuttia.',
  [`${P}buf_label`]: 'Puskuri varauksen jälkeen (min)',
  [`${P}buf_hint`]: 'Sallittu 0–240 minuuttia. 0 = ei puskuria.',
  [`${P}dur_shifts_note`]: 'Vuorojen (esim. saunavuorot) kesto määräytyy vuorosäännöstä, ei tästä kentästä.',
  [`${P}dur_changed_note`]: 'Muutos koskee uusia varauksia ja vapaita aikoja. Jo tehdyt varaukset säilyvät ennallaan.',
  [`${P}err_duration`]: 'Anna kesto kokonaislukuna 5–1440 minuuttia.',
  [`${P}err_buffer`]: 'Anna puskuri kokonaislukuna 0–240 minuuttia.',
  [`${P}step_config`]: 'Kesto ja puskuri',
  [`${P}var_title`]: 'Hintavariantit',
  [`${P}var_lead`]: 'Hintavariantti on tuotteen yksi hinta, esimerkiksi kausihinta. Hinta muokataan rivillä ja tallennetaan alapalkin Tallenna muutokset -painikkeella. Muut tiedot tallentuvat omassa ikkunassaan heti.',
  [`${P}var_season_note`]: 'Uusi hintavariantti ei vaikuta myyntiin eikä hintoihin ennen kuin vuorosääntö liitetään siihen. Voimassaoloaika rajaa, milloin liitetty hinta on käytössä.',
  [`${P}var_none`]: 'Tuotteella ei ole hintavarianttia.',
  [`${P}var_add`]: 'Lisää hintavariantti',
  [`${P}var_edit`]: 'Muokkaa',
  [`${P}var_price_aria`]: 'Hinta: {{var:name}}',
  [`${P}var_use_none`]: 'Ei liitetty vuorosääntöön: ei vaikutusta myyntiin',
  [`${P}var_use_active`]: 'Käytössä {{var:n}} aktiivisessa vuorosäännössä',
  [`${P}var_use_inactive`]: 'Vain ei-aktiivisissa vuorosäännöissä',
  [`${P}var_use_unknown`]: 'Käyttötietoa ei saatu ladattua',
  [`${P}var_status_always`]: 'Aina voimassa',
  [`${P}var_status_current`]: 'Voimassa nyt',
  [`${P}var_status_upcoming`]: 'Alkaa myöhemmin',
  [`${P}var_status_ended`]: 'Päättynyt',
  [`${P}var_inactive`]: 'Ei käytössä',
  [`${P}var_included`]: 'sis. {{var:n}} hlö',
  [`${P}var_extra`]: 'lisähenkilö {{var:price}} euroa',
  [`${P}var_all_days`]: 'Kaikki päivät',
  [`${P}dlg_add_title`]: 'Uusi hintavariantti',
  [`${P}dlg_edit_title`]: 'Muokkaa hintavarianttia',
  [`${P}dlg_price_note`]: 'Hinta muokataan rivin hintakentässä ja tallennetaan alapalkista.',
  [`${P}dlg_locked_note`]: 'Tähän hintaan on liitetty vuorosääntö. Viikonpäivät, kellonajat, kesto ja henkilömäärät määräytyvät vuorosäännöstä, joten niitä ei voi muuttaa tässä.',
  [`${P}dlg_season_hint`]: 'Kausihinta: aseta voimassaoloaika. Hinta tulee käyttöön vasta, kun vuorosääntö liitetään tähän hintavarianttiin.',
  [`${P}dlg_confirm_use`]: 'Vahvistan voimassaolon muutoksen. Hinta on käytössä vuoroissa, ja muutos vaikuttaa siihen, milloin vuorot näkyvät ja millä hinnalla ne myydään.',
  [`${P}dlg_confirm_needed`]: 'Vahvista voimassaolon muutos valitsemalla ruutu.',
  [`${P}dlg_no_changes`]: 'Ei muutoksia tallennettavaksi.',
  [`${P}f_label`]: 'Nimi',
  [`${P}f_price`]: 'Hinta euroina (sis. alv)',
  [`${P}f_valid_from`]: 'Voimassa alkaen',
  [`${P}f_valid_to`]: 'Voimassa asti',
  [`${P}f_weekdays`]: 'Viikonpäivät',
  [`${P}f_weekdays_hint`]: 'Ei valintaa = kaikki päivät.',
  [`${P}f_time_start`]: 'Alkaa klo',
  [`${P}f_time_end`]: 'Päättyy klo',
  [`${P}f_duration`]: 'Kesto (min)',
  [`${P}f_persons_min`]: 'Henkilöitä vähintään',
  [`${P}f_persons_max`]: 'Henkilöitä enintään',
  [`${P}f_included`]: 'Hintaan sisältyvät henkilöt',
  [`${P}f_extra`]: 'Lisähenkilön hinta euroina',
  [`${P}f_notes`]: 'Huomautus (sisäinen)',
  [`${P}f_active`]: 'Käytössä',
  [`${P}btn_create`]: 'Luo hintavariantti',
  [`${P}btn_save`]: 'Tallenna',
  [`${P}btn_cancel`]: 'Peruuta',
  [`${P}saved`]: 'Hintavariantti tallennettu',
  [`${P}created`]: 'Hintavariantti luotu',
  [`${P}err_label`]: 'Anna nimi.',
  [`${P}err_notes`]: 'Huomautus saa olla enintään 1000 merkkiä.',
  [`${P}err_price`]: 'Anna hinta euroina (0–100000, enintään kaksi desimaalia).',
  [`${P}err_money`]: 'Anna euromäärä, enintään kaksi desimaalia.',
  [`${P}err_int`]: 'Anna kokonaisluku sallitulla välillä.',
  [`${P}err_date`]: 'Anna päivämäärä muodossa VVVV-KK-PP.',
  [`${P}err_time`]: 'Anna kellonaika muodossa TT:MM.',
  [`${P}err_range_dates`]: 'Voimassaolo ei saa päättyä ennen alkamista.',
  [`${P}err_range_times`]: 'Päättymisajan on oltava alkamisajan jälkeen.',
  [`${P}err_range_persons`]: 'Enimmäismäärä ei saa olla pienempi kuin vähimmäismäärä.',
  [`${P}wd_1`]: 'Ma', [`${P}wd_2`]: 'Ti', [`${P}wd_3`]: 'Ke', [`${P}wd_4`]: 'To', [`${P}wd_5`]: 'Pe', [`${P}wd_6`]: 'La', [`${P}wd_7`]: 'Su',
};
export const PRICING_TEXTS = { fi: PRICING_TEXTS_FI };

let db = new Map();
let loaded = false;

export async function loadPricingTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(PRICING_PREFIX)) continue;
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
export function clearPricingTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto 'dur_title' = ui.admin.pricing.dur_title). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function pricingText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(PRICING_PREFIX) ? key : PRICING_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? PRICING_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
