// UX-vaihe 3 / osa 9: Käyttäjät-näkymän (kutsun tila, roolien kuvaukset, roolinvaihdon vahvistus, nimen muokkaus) tekstit.
// Vain FI; EN tulee Kääntäjältä. Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-212.json).
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const USRX_PREFIX = 'ui.admin.usrx.';
const P = USRX_PREFIX;

export const USRX_TEXTS_FI = {
  [`${P}status_invited`]: 'Kutsuttu, ei ole vielä kirjautunut',
  [`${P}status_active`]: 'Aktiivinen',
  [`${P}status_blocked`]: 'Estetty',
  [`${P}status_inactive`]: 'Ei aktiivinen',
  [`${P}status_no_auth`]: 'Ei kirjautumistunnusta',
  [`${P}last_login`]: 'Viimeksi kirjautunut {{var:when}}',
  [`${P}invited_on`]: 'Kutsuttu {{var:when}}',
  [`${P}never_login`]: 'Ei ole vielä kirjautunut',
  [`${P}invite_note`]: 'Kutsulinkkiä ei ole vielä käytetty. Kutsun uudelleenlähetys ei ole vielä käytettävissä: jos kutsu ei mennyt perille, ota yhteyttä ylläpitoon.',
  [`${P}roles_title`]: 'Roolit ja niiden oikeudet',
  [`${P}roles_help`]: 'Rooli määrää, mitä käyttäjä voi hallinnassa tehdä. Muutos tulee voimaan heti.',
  [`${P}role_perms_show`]: 'Näytä oikeudet',
  [`${P}role_perms_count`]: '{{var:n}} oikeutta',
  [`${P}role_confirm_title`]: 'Vaihdetaanko käyttäjän rooli?',
  [`${P}role_confirm_body`]: 'Käyttäjän {{var:name}} rooli vaihtuu: {{var:from}} → {{var:to}}.',
  [`${P}role_confirm_new`]: 'Uusi rooli: {{var:desc}}',
  [`${P}role_confirm_up`]: 'Käyttäjä saa lisää oikeuksia.',
  [`${P}role_confirm_down`]: 'Käyttäjä menettää oikeuksia.',
  [`${P}role_confirm_admin`]: 'Pääkäyttäjä voi hallita käyttäjiä ja rooleja.',
  [`${P}role_confirm_yes`]: 'Vaihda rooli',
  [`${P}role_confirm_no`]: 'Peruuta',
  [`${P}role_changed`]: 'Rooli päivitetty',
  [`${P}name_edit`]: 'Muokkaa nimeä',
  [`${P}name_edit_for`]: 'Muokkaa nimeä: {{var:name}}',
  [`${P}name_title`]: 'Muokkaa käyttäjän nimeä',
  [`${P}name_label`]: 'Nimi',
  [`${P}name_hint`]: 'Nimi näkyy hallinnassa ja työvuoroissa. Sähköpostiosoite ja rooli eivät muutu.',
  [`${P}name_save`]: 'Tallenna nimi',
  [`${P}name_cancel`]: 'Peruuta',
  [`${P}name_saved`]: 'Nimi tallennettu',
  [`${P}name_unchanged`]: 'Nimi ei muuttunut',
  [`${P}name_err_invalid`]: 'Anna nimelle 1–100 merkkiä. Kulmasulkeet eivät kelpaa.',
  [`${P}err_generic`]: 'Käyttäjän päivitys epäonnistui: {{var:error}}',
};
let db = new Map();
let loaded = false;

export async function loadUsrxTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(USRX_PREFIX)) continue;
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
export function clearUsrxTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto tai koko avain). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function usrxText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(USRX_PREFIX) ? key : USRX_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? USRX_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
