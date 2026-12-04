// UX-vaihe 3 / osa 15: päivän resurssiaikajana ja siirto vetämällä (HALL-KALENTERI-02). Tekstit vain FI;
// EN tulee Kääntäjältä (site_texts, import 217). Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-217.json).
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const DTL_PREFIX = 'ui.admin.dtl.';
const P = DTL_PREFIX;

export const DTL_TEXTS_FI = {
  // Näkymän valinta
  [`${P}view_group`]: 'Päivänäkymän tapa',
  [`${P}view_list`]: 'Lista',
  [`${P}view_timeline`]: 'Aikajana',
  // Aikajana
  [`${P}title`]: 'Päivän aikajana',
  [`${P}hint`]: 'Siirrä varaus vetämällä sen kahvasta. Näppäimistöllä: valitse kahva, siirrä nuolinäppäimillä ja vahvista Enterillä. Jokainen siirto kysyy vahvistuksen eikä lähetä asiakkaalle viestiä.',
  [`${P}empty`]: 'Ei varauksia tälle päivälle.',
  [`${P}col_time`]: 'Aika',
  [`${P}col_person`]: 'Saunottaja',
  [`${P}tile_label`]: '{{var:name}}, {{var:persons}} hlö, {{var:time}}, tila {{var:space}}',
  [`${P}tile_persons`]: '{{var:n}} hlö',
  [`${P}tile_open`]: 'Avaa tilaus #{{var:order}}',
  [`${P}tile_therapist`]: 'Saunottaja',
  [`${P}grip_label`]: 'Siirrä varaus: {{var:name}}',
  [`${P}grip_locked`]: 'Ei siirrettävissä vetämällä: {{var:why}}',
  [`${P}session_fill`]: '{{var:booked}}/{{var:max}} hlö',
  [`${P}session_free`]: 'vapaana {{var:n}}',
  [`${P}session_full`]: 'täynnä',
  [`${P}block_label`]: 'Suljettu',
  [`${P}conflict_badge`]: 'Päällekkäinen',
  [`${P}now_label`]: 'Nyt',
  [`${P}events_title`]: 'Tapahtumat',
  [`${P}moving`]: 'Uusi paikka: {{var:space}} · {{var:time}}',
  [`${P}moving_no`]: 'Ei sallittu tähän',
  // Syyt, miksi vetämällä ei voi siirtää
  [`${P}rs_locked_status`]: 'vain vahvistettua varausta voi siirtää',
  [`${P}rs_locked_permission`]: 'ei oikeutta siirtää varauksia',
  [`${P}rs_locked_multi`]: 'usean tilan varausta ei voi siirtää vetämällä, avaa tilaus',
  [`${P}rs_locked_therapist`]: 'saunottajan osuus siirtyy varauksen mukana',
  [`${P}rs_locked_unknown`]: 'siirto ei ole käytettävissä',
  [`${P}rs_shift_space_fixed`]: 'Vuoron tila määräytyy vuorosta, joten sitä ei voi vaihtaa vetämällä.',
  [`${P}rs_resource_time_fixed`]: 'Hoito- ja tilavarauksen aikaa ei voi vaihtaa vetämällä. Tilan voi vaihtaa sarakkeesta toiseen.',
  [`${P}rs_space_not_allowed`]: 'Varausta ei voi siirtää tähän tilaan.',
  [`${P}rs_not_a_space`]: 'Varausta ei voi siirtää saunottajan sarakkeeseen.',
  [`${P}rs_no_change`]: 'Ei muutosta.',
  [`${P}rs_no_target`]: 'Pudota varaus sarakkeen sisälle.',
  // Vahvistusikkuna
  [`${P}confirm_title`]: 'Siirrä varaus #{{var:order}}',
  [`${P}confirm_who`]: '{{var:name}} · {{var:persons}} hlö',
  [`${P}confirm_from`]: 'Nyt: {{var:what}}',
  [`${P}confirm_to`]: 'Uusi: {{var:what}}',
  [`${P}confirm_what`]: '{{var:space}} · {{var:time}}',
  [`${P}confirm_session`]: 'Siirto toiseen vuoroon: {{var:label}}.',
  [`${P}confirm_time`]: 'Oma kellonaika: aika ei ole vuoron säännön mukainen.',
  [`${P}confirm_loading`]: 'Tarkistetaan siirtoa…',
  [`${P}confirm_reason`]: 'Syy (valinnainen, tallentuu varauksen muistiinpanoon)',
  [`${P}confirm_no_message`]: 'Asiakkaalle ei lähetetä viestiä. Kerro muutoksesta asiakkaalle tarvittaessa itse.',
  [`${P}confirm_yes`]: 'Vahvista siirto',
  [`${P}confirm_no`]: 'Peruuta',
  [`${P}confirm_close`]: 'Sulje',
  [`${P}confirm_blocked`]: 'Siirtoa ei voi tehdä.',
  [`${P}confirm_space_clash`]: 'Kohdetilassa on jo varaus samaan aikaan, joten siirtoa ei tehdä.',
  [`${P}confirm_price_changes`]: 'Siirto muuttaisi tilauksen hintaa ({{var:old}} → {{var:new}}). Käytä Muuta varausta -toimintoa, jossa hinta, hyvitys ja viesti käsitellään erikseen.',
  [`${P}confirm_price_unknown`]: 'Hintaa ei voitu tarkistaa, joten siirtoa ei tehdä vetämällä. Käytä Muuta varausta -toimintoa.',
  [`${P}confirm_open_change`]: 'Avaa Muuta varausta',
  [`${P}toast_done`]: 'Varaus siirretty',
  [`${P}toast_done_space`]: 'Varaus siirretty tilaan {{var:space}}',
  [`${P}err_generic`]: 'Siirto epäonnistui: {{var:error}}',
  [`${P}err_preview`]: 'Siirron tarkistus epäonnistui: {{var:error}}',
};

let db = new Map();
let loaded = false;

export async function loadDtlTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(DTL_PREFIX)) continue;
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
export function clearDtlTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto tai koko avain). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function dtlText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(DTL_PREFIX) ? key : DTL_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? DTL_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
