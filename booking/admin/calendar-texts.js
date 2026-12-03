// UX-vaihe 3 / osa 6: Kalenterin täyttöasteen ja sulkujen (lisäys, muokkaus, pikavalinnat, esikatselu) tekstit.
// Vain FI; EN tulee Kääntäjältä. Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-208.json).
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa. Hintoja tai osoitteita ei ole näissä teksteissä.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const CAL_PREFIX = 'ui.admin.cal.';
const P = CAL_PREFIX;

export const CAL_TEXTS_FI = {
  [`${P}fill_title`]: 'Täyttöaste',
  [`${P}fill_pct`]: '{{var:pct}} %',
  [`${P}fill_aria`]: 'Täyttöaste {{var:pct}} %, {{var:booked}} / {{var:capacity}} paikkaa. Avaa päivänäkymä.',
  [`${P}fill_legend`]: 'Täyttöaste = varatut paikat / vuorojen paikat. Yksityinen vuoro lasketaan täyteen, kun siihen on varaus. Hoidot eivät ole mukana. Luku avaa päivän.',
  [`${P}fill_none`]: 'Ei vuoroja',
  [`${P}fill_detail`]: '{{var:booked}} / {{var:capacity}} paikkaa varattu ({{var:pct}} %), {{var:sessions}} vuoroa',
  [`${P}fill_detail_none`]: 'Ei myytäviä vuoroja tänä päivänä.',
  [`${P}fill_failed`]: 'Täyttöastetta ei saatu haettua. Muu kalenteri näytetään.',
  [`${P}open_day`]: 'Avaa päivänäkymä',
  [`${P}blocks_title`]: 'Sulut',
  [`${P}blocks_none`]: 'Ei sulkuja tänä päivänä.',
  [`${P}blk_add`]: '+ Lisää sulku',
  [`${P}blk_edit`]: 'Muokkaa',
  [`${P}blk_delete`]: 'Poista',
  [`${P}blk_deleted`]: 'Sulku poistettu',
  [`${P}kind_calendar`]: 'Kalenterisulku',
  [`${P}kind_calendar_note`]: 'Tulee sulkukalenterista, vain luettava.',
  [`${P}kind_event`]: 'Tapahtumasulku',
  [`${P}kind_event_note`]: 'Tulee tapahtumasta, muuta tapahtuman resurssivarauksia.',
  [`${P}link_closures`]: 'Kalenterisulut',
  [`${P}dlg_add`]: 'Lisää sulku',
  [`${P}dlg_edit`]: 'Muokkaa sulkua',
  [`${P}f_target`]: 'Kohde',
  [`${P}f_target_laura`]: 'Laura (koulutus, poissaolo)',
  [`${P}f_laura_hint`]: 'Estää Lauran taitoa vaativat tuotteet (esim. hoidot, joissa saunottajaksi vaaditaan Laura). Koulutus-kalenteritapahtumat eivät sulje mitään, joten koulutus kirjataan tähän käsin.',
  [`${P}f_start`]: 'Alkaa',
  [`${P}f_end`]: 'Päättyy',
  [`${P}f_reason`]: 'Syy',
  [`${P}f_reason_ph`]: 'esim. huolto, koulutus, yksityistilaisuus',
  [`${P}preset_title`]: 'Pikavalinta',
  [`${P}preset_date`]: 'Päivä',
  [`${P}preset_last`]: 'Viimeinen päivä',
  [`${P}preset_whole`]: 'Koko päivä',
  [`${P}preset_service`]: 'Huolto (8–16)',
  [`${P}preset_holiday`]: 'Loma (useita päiviä)',
  [`${P}reason_service`]: 'Huolto',
  [`${P}reason_holiday`]: 'Loma',
  [`${P}pv_title`]: 'Mihin sulku osuu',
  [`${P}pv_loading`]: 'Tarkistetaan…',
  [`${P}pv_failed`]: 'Esikatselua ei saatu haettua. Sulku tarkistetaan vielä tallennettaessa.',
  [`${P}pv_res_none`]: 'Ajalla ei ole varauksia, joten sulun voi tallentaa.',
  [`${P}pv_res_blocked`]: 'Sulkua ei voi tallentaa: ajalla on {{var:n}} varausta. Siirrä tai peru ne ensin.',
  [`${P}pv_res_line`]: '#{{var:no}} · {{var:name}} · {{var:when}} · {{var:persons}} hlö · {{var:product}}',
  [`${P}pv_res_day`]: 'Avaa {{var:date}}',
  [`${P}pv_ses_title`]: 'Vuorot, joihin sulku vaikuttaa',
  [`${P}pv_ses_none`]: 'Ei yhtään vuoroa tällä ajalla.',
  [`${P}pv_ses_full`]: 'näkyy täytenä (jonoon)',
  [`${P}pv_ses_closed`]: 'suljetaan',
  [`${P}pv_ses_same`]: 'ennallaan',
  [`${P}pv_ses_trunc`]: 'Vuorot näytetään 90 päivältä alkaen.',
  [`${P}pv_rel_title`]: 'Vuorot, jotka avautuvat uudelleen',
  [`${P}pv_rel_note`]: 'Jonossa olevat saavat ilmoituksen kuten sulkua poistettaessa.',
  [`${P}pv_ovl_title`]: 'Päällekkäiset sulut',
  [`${P}pv_ovl_line`]: '{{var:when}} · {{var:reason}}',
  [`${P}pv_ovl_none`]: 'ei syytä',
  [`${P}save_add`]: 'Lisää sulku',
  [`${P}save_edit`]: 'Tallenna muutokset',
  [`${P}saved_add`]: 'Sulku lisätty',
  [`${P}saved_edit`]: 'Sulku päivitetty',
  [`${P}saved_same`]: 'Ei muutoksia',
  [`${P}cancel`]: 'Peruuta',
  [`${P}err_dates`]: 'Valitse alkamis- ja päättymisaika.',
  [`${P}err_range`]: 'Päättymisajan on oltava alkamisajan jälkeen.',
};

let db = new Map();
let loaded = false;

export async function loadCalTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(CAL_PREFIX)) continue;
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
export function clearCalTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto 'fill_title' = ui.admin.cal.fill_title). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function calText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(CAL_PREFIX) ? key : CAL_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? CAL_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
