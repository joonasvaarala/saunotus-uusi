// UX-vaihe 3 / osa 10: Koulutukset-yhteenvedon tekstit. Vain FI; EN tulee Kääntäjältä.
// Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-213.json). Haku epäonnistuu tai rivi puuttuu → sanakirja.
// Paikkamerkit {{var:nimi}} täytetään koodissa.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const TRNX_PREFIX = 'ui.admin.trnx.';
const P = TRNX_PREFIX;

export const TRNX_TEXTS_FI = {
  [`${P}ov_title`]: 'Yhteenveto',
  [`${P}ov_sessions`]: 'Jaksoja',
  [`${P}ov_fill`]: 'Täyttöaste',
  [`${P}ov_participants`]: 'Osallistujia',
  [`${P}ov_receivable`]: 'Avoin saatava',
  [`${P}ov_no_email`]: 'Ilman sähköpostia',
  [`${P}ov_unavailable`]: 'Yhteenvetoa ei voitu hakea. Jaksot näkyvät silti alla.',
  [`${P}ov_unique_note`]: 'Sama tilaus lasketaan yhteenvedossa vain kerran, vaikka se näkyisi usealla jaksolla.',
  [`${P}fill_value`]: '{{var:percent}} % ({{var:sold}} / {{var:max}})',
  [`${P}fill_label`]: 'Täyttöaste {{var:percent}} % ({{var:sold}} / {{var:max}})',
  [`${P}fill_nolimit`]: 'Myyty {{var:sold}}, ei paikkarajaa',
  [`${P}fill_full`]: 'Täynnä',
  [`${P}due_label`]: 'Avoin saatava',
  [`${P}due_none`]: 'Ei avoimia maksuja',
  [`${P}due_orders`]: '{{var:amount}} ({{var:n}} tilausta)',
  [`${P}due_external`]: 'Tästä Johku-tilauksia {{var:amount}}. Johku-tilauksilla ei ole kaupan maksukirjauksia, joten niiden summa on arvio.',
  [`${P}paid_label`]: 'Maksettu',
  [`${P}recipients_info`]: 'Viesti menee {{var:n}} vastaanottajalle.',
  [`${P}recipients_no_email`]: '{{var:n}} osallistujalta puuttuu kelvollinen sähköposti, joten heille viesti ei mene.',
  [`${P}recipients_external`]: 'Johku-tuotujen tilausten osallistujille ({{var:n}}) viestiä ei lähetetä tästä.',
  [`${P}space_ok`]: 'Varattu',
  [`${P}space_missing`]: 'Puuttuvat',
  [`${P}edit_sessions`]: 'Muokkaa kertoja ja tekstejä',
};
let db = new Map();
let loaded = false;

export async function loadTrnxTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(TRNX_PREFIX)) continue;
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
export function clearTrnxTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto tai koko avain). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function trnxText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(TRNX_PREFIX) ? key : TRNX_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? TRNX_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
