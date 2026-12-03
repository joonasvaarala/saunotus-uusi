// UX-vaihe 3 / osa 5: Aukiolot-näkymän (viikkopohja, poikkeuspäivät, kertavuorot, vuoron muutos voimassa alkaen) ja Resurssit-sivun tekstit.
// Vain FI; EN tulee Kääntäjältä. Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-207.json).
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa. Hintoja tai osoitteita ei ole näissä teksteissä.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const HOURS_PREFIX = 'ui.admin.hours.';
const P = HOURS_PREFIX;

export const HOURS_TEXTS_FI = {
  [`${P}title`]: 'Aukiolot',
  [`${P}lead`]: 'Viikkopohja näyttää vuorot sellaisina kuin ne ovat nyt myynnissä. Täältä voit sulkea yksittäisen päivän vuoron, muuttaa yhden päivän kapasiteettia, lisätä kertavuoron ja muuttaa vuoroa tietystä päivästä alkaen.',
  [`${P}readonly`]: 'Sinulla on lukuoikeus. Muutokset tekee esihenkilö tai pääkäyttäjä.',
  [`${P}site_title`]: 'Sivuston aukiolotekstit',
  [`${P}site_warn`]: 'Sivuston alatunnisteen aukiolo ja viikko-ohjelman tekstit eivät päivity tästä näkymästä. Jos muutat vuoroja pysyvästi, tarkista myös nämä tekstit (Asetukset › Tekstit).',
  [`${P}site_none`]: 'Sivustolla ei ole erillisiä aukiolotekstejä.',
  [`${P}week_title`]: 'Viikkopohja',
  [`${P}week_lead`]: 'Vuorot viikonpäivittäin. Yleiseen vuoroon voi tulla useita asiakkaita, yksityisvuoro varataan koko tilalle.',
  [`${P}week_empty`]: 'Ei vuoroja tälle päivälle.',
  [`${P}wd_1`]: 'Maanantai',
  [`${P}wd_2`]: 'Tiistai',
  [`${P}wd_3`]: 'Keskiviikko',
  [`${P}wd_4`]: 'Torstai',
  [`${P}wd_5`]: 'Perjantai',
  [`${P}wd_6`]: 'Lauantai',
  [`${P}wd_7`]: 'Sunnuntai',
  [`${P}mode_shared`]: 'yleinen',
  [`${P}mode_exclusive`]: 'yksityinen',
  [`${P}max_persons`]: 'enintään {{var:n}} hlö',
  [`${P}starts_from`]: 'alkaa {{var:date}}',
  [`${P}ends_on`]: 'päättyy {{var:date}}',
  [`${P}price_base`]: 'perushinta',
  [`${P}price_variant`]: 'hinta: {{var:name}}',
  [`${P}act_change`]: 'Muuta alkaen…',
  [`${P}act_extra`]: 'Lisää kertavuoro…',
  [`${P}not_splittable`]: 'Tätä vuoroa muutetaan tapahtuma- tai koulutusnäkymässä.',
  [`${P}ov_title`]: 'Poikkeuspäivät',
  [`${P}ov_lead`]: 'Valitse päivä ja vuorot. Voit sulkea vuorot siltä päivältä tai rajata yleisen vuoron paikkamäärää. Jo tehdyt varaukset säilyvät, ja näet ne ennen tallennusta.',
  [`${P}ov_date`]: 'Päivä',
  [`${P}ov_sessions`]: 'Vuorot tänä päivänä',
  [`${P}ov_none_on_day`]: 'Tälle päivälle ei ole vuoroja.',
  [`${P}ov_select_all`]: 'Valitse kaikki',
  [`${P}ov_action`]: 'Toimenpide',
  [`${P}ov_close`]: 'Sulje valitut vuorot tältä päivältä',
  [`${P}ov_capacity`]: 'Rajaa paikkamäärä (vain yleiset vuorot)',
  [`${P}ov_capacity_label`]: 'Paikkoja enintään (hlö)',
  [`${P}ov_note`]: 'Syy henkilökunnalle (ei näy asiakkaalle)',
  [`${P}ov_preview`]: 'Esikatsele',
  [`${P}ov_list_title`]: 'Tulevat poikkeukset',
  [`${P}ov_list_empty`]: 'Ei tulevia poikkeuksia.',
  [`${P}ov_closed`]: 'suljettu',
  [`${P}ov_cap_value`]: 'paikkoja {{var:n}}',
  [`${P}ov_reserved`]: 'varattuna {{var:n}} hlö',
  [`${P}ov_remove`]: 'Poista poikkeus',
  [`${P}ov_removed`]: 'Poikkeus poistettu',
  [`${P}ov_saved`]: 'Poikkeus tallennettu',
  [`${P}ov_confirm_title`]: 'Vahvista poikkeus',
  [`${P}ov_confirm_lead`]: '{{var:date}}: {{var:n}} vuoroa. Asiakas ei voi enää varata näitä vuoroja tältä päivältä.',
  [`${P}ov_confirm_cap_lead`]: '{{var:date}}: paikkoja enintään {{var:cap}} henkilölle vuoroa kohden.',
  [`${P}ov_has_res`]: 'Vuorossa on jo varauksia. Ne säilyvät. Ota tarvittaessa yhteyttä asiakkaisiin itse.',
  [`${P}ov_save`]: 'Tallenna poikkeus',
  [`${P}err_select`]: 'Valitse vähintään yksi vuoro.',
  [`${P}err_capacity`]: 'Anna paikkamäärä kokonaislukuna 0–1000.',
  [`${P}err_cap_shared`]: 'Paikkamäärää voi rajata vain yleiselle vuorolle.',
  [`${P}ex_title`]: 'Kertavuorot',
  [`${P}ex_lead`]: 'Kertavuoro on yhden päivän lisävuoro. Se kopioi pohjavuoron tuotteen, tilan, hinnoittelun ja kapasiteetin.',
  [`${P}ex_empty`]: 'Ei tulevia kertavuoroja.',
  [`${P}ex_dialog_title`]: 'Lisää kertavuoro',
  [`${P}ex_template`]: 'Pohjavuoro: {{var:name}}',
  [`${P}ex_date`]: 'Päivä',
  [`${P}ex_start`]: 'Alkaa (HH:MM)',
  [`${P}ex_duration`]: 'Kesto (min)',
  [`${P}ex_label`]: 'Nimi',
  [`${P}ex_conflicts`]: 'Samassa tilassa on samaan aikaan muita vuoroja tai sulkuja:',
  [`${P}ex_no_conflicts`]: 'Samassa tilassa ei ole päällekkäisiä vuoroja eikä sulkuja.',
  [`${P}ex_save`]: 'Lisää kertavuoro',
  [`${P}ex_saved`]: 'Kertavuoro lisätty',
  [`${P}ex_cancel`]: 'Peru kertavuoro',
  [`${P}ex_cancel_confirm`]: 'Perutaanko kertavuoro {{var:name}}? Vuoro poistuu myynnistä.',
  [`${P}ex_cancelled`]: 'Kertavuoro peruttu',
  [`${P}sp_title`]: 'Muuta vuoroa alkaen',
  [`${P}sp_lead`]: 'Vanha vuoro päättyy alkupäivää edeltävänä päivänä ja muutettu vuoro alkaa. Jos annat loppupäivän, vuoro palaa sen jälkeen ennalleen. Näin teet myös kausihinnan: valitse hintavariantti ja kauden alku- ja loppupäivä.',
  [`${P}sp_from`]: 'Voimassa alkaen',
  [`${P}sp_until`]: 'Voimassa asti (valinnainen)',
  [`${P}sp_until_hint`]: 'Tyhjä = muutos jää voimaan toistaiseksi.',
  [`${P}sp_weekdays`]: 'Viikonpäivät',
  [`${P}sp_min`]: 'Vähintään (hlö)',
  [`${P}sp_max`]: 'Enintään (hlö)',
  [`${P}sp_deadline`]: 'Myynti päättyy (min ennen alkua)',
  [`${P}sp_variant`]: 'Hinta',
  [`${P}sp_variant_base`]: 'Perushinta (ei hintavarianttia)',
  [`${P}sp_preview`]: 'Esikatsele muutos',
  [`${P}sp_changes`]: 'Muutokset',
  [`${P}sp_segments`]: 'Jaksot',
  [`${P}sp_seg_old`]: 'Nykyinen vuoro voimassa {{var:range}}',
  [`${P}sp_seg_new`]: 'Muutettu vuoro voimassa {{var:range}}',
  [`${P}sp_seg_tail`]: 'Palaa ennalleen {{var:range}}',
  [`${P}sp_dates`]: 'Muutos koskee {{var:n}} päivää (enintään vuoden ajalta).',
  [`${P}sp_res_none`]: 'Muutosjaksolla ei ole varauksia.',
  [`${P}sp_res_move`]: '{{var:n}} varausta siirtyy muutettuun vuoroon ennallaan (aika ja hinta säilyvät).',
  [`${P}sp_res_keep`]: '{{var:n}} varausta jää varattuun aikaansa, koska vuoron aika tai päivä muuttuu. Siirrä ne tarvittaessa itse.',
  [`${P}sp_price`]: 'Hinta: {{var:before}} → {{var:after}}',
  [`${P}sp_waitlist`]: 'Jonossa {{var:n}} henkilöä (siirtyvät samaan aikaan olevaan vuoroon).',
  [`${P}sp_save`]: 'Tallenna muutos',
  [`${P}sp_saved`]: 'Vuoron muutos tallennettu',
  [`${P}sp_need_preview`]: 'Esikatsele muutos ennen tallennusta.',
  [`${P}err_from`]: 'Valitse alkupäivä (aikaisintaan huomenna).',
  [`${P}err_until`]: 'Loppupäivän on oltava alkupäivän jälkeen.',
  [`${P}err_time`]: 'Anna alkamisaika muodossa HH:MM.',
  [`${P}err_duration`]: 'Anna kesto kokonaislukuna 15–1440 minuuttia.',
  [`${P}err_weekdays`]: 'Valitse vähintään yksi viikonpäivä.',
  [`${P}err_persons`]: 'Tarkista henkilömäärät (vähintään 1, enintään vähintään yhtä suuri).',
  [`${P}err_deadline`]: 'Anna myynnin päättyminen kokonaislukuna 0–10080 minuuttia.',
  [`${P}err_label`]: 'Nimi ei voi olla tyhjä.',
  [`${P}err_no_change`]: 'Et muuttanut mitään.',
  [`${P}field_start_time`]: 'Alkamisaika',
  [`${P}field_duration_minutes`]: 'Kesto',
  [`${P}field_weekdays`]: 'Viikonpäivät',
  [`${P}field_min_persons`]: 'Vähintään',
  [`${P}field_max_persons`]: 'Enintään',
  [`${P}field_deadline_minutes`]: 'Myynnin päättyminen',
  [`${P}field_label`]: 'Nimi',
  [`${P}field_price_variant_id`]: 'Hinta',
  [`${P}res_title`]: 'Resurssit',
  [`${P}res_lead`]: 'Tilat ovat saunoja ja huoneita. Kapasiteettipooli kertoo, montako henkilöä yleisille vuoroille mahtuu samaan aikaan.',
  [`${P}res_space`]: 'tila',
  [`${P}res_pool`]: 'kapasiteettipooli',
  [`${P}res_pool_cap`]: 'Henkilöä yhtä aikaa',
  [`${P}res_rules_title`]: 'Vuorot',
  [`${P}res_rules_lead`]: 'Kaikki vuorot ja niiden perustiedot. Voit muuttaa nimen, myynnissä-tilan, henkilömäärät, myynnin päättymisen ja voimassaolon. Kellonajat, viikonpäivät, kertavuorot, poikkeuspäivät ja kausihinnat muutetaan Aukiolot-näkymässä.',
  [`${P}res_open_hours`]: 'Avaa Aukiolot',
  [`${P}res_blocks_title`]: 'Sulut',
};

let db = new Map();
let loaded = false;

export async function loadHoursTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(HOURS_PREFIX)) continue;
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
export function clearHoursTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto 'title' = ui.admin.hours.title). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function hoursText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(HOURS_PREFIX) ? key : HOURS_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? HOURS_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
