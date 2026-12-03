// UX-vaihe 3 / osa 9: Viestikomponentin (paikkamerkit, esikatselu, arkistointi) tekstit.
// Vain FI; EN tulee Kääntäjältä. Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-212.json).
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa. Viestien omia paikkamerkkejä ({tuote} ym.) ei kirjoiteta teksteihin, ne tulevat koodista.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const MSGX_PREFIX = 'ui.admin.msgx.';
const P = MSGX_PREFIX;

export const MSGX_TEXTS_FI = {
  [`${P}ph_title`]: 'Paikkamerkit',
  [`${P}ph_help`]: 'Napsauta paikkamerkkiä, niin se lisätään kenttään, jossa kohdistin oli viimeksi. Asiakkaan kohdalla paikkamerkin tilalle tulee oikea tieto.',
  [`${P}ph_insert`]: 'Lisää paikkamerkki {{var:name}}',
  [`${P}ph_none`]: 'Tässä viestityypissä ei ole paikkamerkkejä.',
  [`${P}ph_consistent`]: 'Suomen- ja englanninkielisissä teksteissä on samat paikkamerkit.',
  [`${P}warn_unknown`]: 'Tuntematon paikkamerkki ({{var:lang}}): {{var:list}}. Se jää viestiin sellaisenaan.',
  [`${P}warn_only_fi`]: 'Englanninkielisestä tekstistä puuttuu: {{var:list}}.',
  [`${P}warn_only_en`]: 'Suomenkielisestä tekstistä puuttuu: {{var:list}}.',
  [`${P}warn_en_fallback`]: 'Englanninkielinen teksti puuttuu. Englanninkieliselle asiakkaalle käytetään silloin suomea.',
  [`${P}pv_title`]: 'Esikatselu',
  [`${P}pv_help`]: 'Esimerkkiarvoilla (ei oikean asiakkaan tietoja). Esikatselu ei lähetä mitään.',
  [`${P}pv_tab_fi`]: 'Suomi',
  [`${P}pv_tab_en`]: 'English',
  [`${P}pv_tabs`]: 'Esikatselun kieli',
  [`${P}pv_subject`]: 'Aihe',
  [`${P}pv_short`]: 'Lyhyt ohje',
  [`${P}pv_body`]: 'Teksti',
  [`${P}pv_empty`]: '(tyhjä)',
  [`${P}pv_refresh`]: 'Päivitä esikatselu',
  [`${P}pv_loading`]: 'Ladataan esikatselua…',
  [`${P}pv_failed`]: 'Esikatselu epäonnistui: {{var:error}}',
  [`${P}pv_en_fallback`]: 'Englanninkielistä tekstiä ei ole, joten tässä näkyy suomenkielinen.',
  [`${P}arch_button`]: 'Arkistoi viesti',
  [`${P}arch_restore`]: 'Palauta arkistosta',
  [`${P}arch_confirm_title`]: 'Arkistoidaanko viesti?',
  [`${P}arch_confirm_body`]: 'Viesti {{var:name}} piilotetaan listasta. Sisältö säilyy ja voit palauttaa viestin milloin tahansa. Asiakkaille ei lähde mitään.',
  [`${P}arch_confirm_yes`]: 'Arkistoi',
  [`${P}arch_confirm_no`]: 'Peruuta',
  [`${P}arch_done`]: 'Viesti arkistoitu',
  [`${P}arch_restored`]: 'Viesti palautettu arkistosta',
  [`${P}arch_show`]: 'Näytä arkistoidut ({{var:n}})',
  [`${P}arch_hide`]: 'Piilota arkistoidut',
  [`${P}arch_badge`]: 'Arkistoitu',
  [`${P}arch_need_off`]: 'Ota viesti ensin pois käytöstä, sitten voit arkistoida sen.',
  [`${P}arch_notice`]: 'Viesti on arkistoitu. Palauta se arkistosta, ennen kuin otat sen käyttöön.',
  [`${P}arch_err_active`]: 'Ota viesti ensin pois käytöstä, sitten voit arkistoida sen.',
  [`${P}arch_err_archived`]: 'Arkistoitua viestiä ei voi ottaa käyttöön. Palauta se arkistosta ensin.',
  [`${P}arch_err_generic`]: 'Arkistointi epäonnistui: {{var:error}}',
  [`${P}arch_list_empty`]: 'Ei arkistoituja viestejä.',
};
let db = new Map();
let loaded = false;

export async function loadMsgxTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(MSGX_PREFIX)) continue;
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
export function clearMsgxTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto tai koko avain). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function msgxText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(MSGX_PREFIX) ? key : MSGX_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? MSGX_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
