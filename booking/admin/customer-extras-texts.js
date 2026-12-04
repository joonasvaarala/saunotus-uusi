// UX-vaihe 3 / osa 14: Asiakastagit, no-show-huomautus ja lähetettyjen viestien lista (HALL-ASIAKKAAT-03). Tekstit vain FI;
// EN tulee Kääntäjältä (site_texts, import 216). Sama sisältö tuodaan site_texts-tauluun (content/site-texts.pending-import-216.json).
// Haku epäonnistuu tai rivi puuttuu → sanakirja. Paikkamerkit {{var:nimi}} täytetään koodissa.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const CUSTX_PREFIX = 'ui.admin.custx.';
const P = CUSTX_PREFIX;

export const CUSTX_TEXTS_FI = {
  // Tagit (rajattu lista, ei vapaata tekstiä)
  [`${P}tag_vip`]: 'VIP',
  [`${P}tag_allergy`]: 'Allergia',
  [`${P}tag_pays_on_site`]: 'Maksaa paikan päällä',
  [`${P}tag_no_show_risk`]: 'No-show-riski',
  [`${P}tags_title`]: 'Asiakastagit',
  [`${P}tags_none`]: 'Ei tageja.',
  [`${P}tags_hint`]: 'Tagit näkyvät henkilökunnalle päivänäkymässä, tilauksessa ja uutta varausta tehdessä. Tagi valitaan listasta, vapaata tekstiä ei tallenneta. Älä kirjoita terveystietoja muistiinpanoihin.',
  [`${P}tags_group`]: 'Valitse tagit',
  [`${P}tags_edit`]: 'Muokkaa',
  [`${P}tags_add`]: 'Lisää tagi',
  [`${P}tags_save`]: 'Tallenna',
  [`${P}tags_cancel`]: 'Peruuta',
  [`${P}tags_saved`]: 'Tagit tallennettu.',
  [`${P}tags_save_failed`]: 'Tagien tallennus epäonnistui: {{var:error}}',
  [`${P}tags_not_ready`]: 'Tagien tallennus tulee käyttöön, kun tietokannan päivitys on ajettu.',
  [`${P}tags_aria`]: 'Asiakkaan tagit: {{var:tags}}',
  // Yhdistäminen (esikatselu)
  [`${P}merge_tags_added`]: 'Tagit siirtyvät säilytettävälle asiakkaalle: {{var:tags}}.',
  // No-show
  [`${P}noshow_chip`]: 'No-show ×{{var:n}}',
  [`${P}noshow_banner`]: 'Huomio: asiakkaalla on aiempia no-show-merkintöjä ({{var:n}}), viimeisin {{var:when}}.',
  [`${P}noshow_banner_nowhen`]: 'Huomio: asiakkaalla on aiempia no-show-merkintöjä ({{var:n}}).',
  [`${P}nb_tags_line`]: 'Asiakkaan tagit: {{var:tags}}.',
  // Lähetetyt viestit
  [`${P}messages_title`]: 'Lähetetyt viestit',
  [`${P}messages_none`]: 'Asiakkaalle ei ole lähetetty viestejä.',
  [`${P}messages_hint`]: 'Lista näyttää viestin tyypin, ajan ja tilan. Viestin sisältöä ei näytetä.',
  [`${P}messages_loading`]: 'Haetaan viestejä…',
  [`${P}messages_more`]: 'Näytetään {{var:shown}} / {{var:total}} viestiä.',
  [`${P}messages_failed`]: 'Viestien haku epäonnistui: {{var:error}}',
  [`${P}messages_not_ready`]: 'Viestilista tulee käyttöön, kun tietokannan päivitys on ajettu.',
  [`${P}messages_order`]: 'Tilaus #{{var:no}}',
  [`${P}messages_tries`]: '{{var:n}} yritystä',
  [`${P}messages_sent_at`]: 'lähetetty {{var:when}}',
  [`${P}messages_queued_at`]: 'luotu {{var:when}}',
  // Viestityypit (booking.email_outbox.kind)
  [`${P}kind_newsletter`]: 'Uutiskirje',
  [`${P}kind_payment_link_reminder`]: 'Maksulinkin muistutus',
  [`${P}kind_event_message`]: 'Tapahtumaviesti',
  [`${P}kind_waitlist_joined`]: 'Jonoon liittyminen',
  [`${P}kind_order_confirmation`]: 'Tilausvahvistus',
  [`${P}kind_payment_link`]: 'Maksulinkki',
  [`${P}kind_receipt`]: 'Kuitti',
  [`${P}kind_refund_receipt`]: 'Hyvityskuitti',
  [`${P}kind_cancel_request_ack`]: 'Peruutuspyynnön vastaanotto',
  [`${P}kind_order_change`]: 'Tilauksen muutos',
  [`${P}kind_gift_card_buyer`]: 'Lahjakortti (ostaja)',
  [`${P}kind_gift_card_recipient`]: 'Lahjakortti (saaja)',
  [`${P}kind_voucher_claim_received`]: 'Lahjakuponkipyyntö vastaanotettu',
  [`${P}kind_voucher_claim_problem`]: 'Lahjakuponkipyynnön ongelma',
  [`${P}kind_business_quote_ack`]: 'Yritystarjouspyynnön vastaanotto',
  [`${P}kind_business_quote_notify`]: 'Yritystarjouksen ilmoitus',
  [`${P}kind_invoice_pdf`]: 'Lasku (PDF)',
  [`${P}kind_product_message`]: 'Tuoteviesti',
  [`${P}kind_waitlist_spot_freed`]: 'Jonopaikka vapautui',
  [`${P}kind_annual_card_code`]: 'Vuosikortin koodi',
  [`${P}kind_staff_shift_notice`]: 'Työvuoroilmoitus',
  [`${P}kind_unpaid_booking_cancelled`]: 'Maksamaton varaus peruttu',
  [`${P}kind_reservation_cancelled`]: 'Varauksen peruutus',
  // Viestin tila (booking.email_outbox.status)
  [`${P}status_pending`]: 'Jonossa',
  [`${P}status_sending`]: 'Lähetetään',
  [`${P}status_sent`]: 'Lähetetty',
  [`${P}status_failed`]: 'Epäonnistui, yritetään uudelleen',
  [`${P}status_dead`]: 'Epäonnistui',
  [`${P}status_skipped`]: 'Ohitettu',
  [`${P}status_dry_run`]: 'Testitila, ei lähetetty',
};

let db = new Map();
let loaded = false;

export async function loadCustxTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(CUSTX_PREFIX)) continue;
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
export function clearCustxTextCache() { clearSiteTextsCache(); db = new Map(); loaded = false; }

/** Teksti avaimella (lyhyt muoto tai koko avain). vars täyttää {{var:nimi}}; puuttuva arvo → tyhjä. Puuttuva EN → FI. */
export function custxText(key, vars = null, lang = getLang()) {
  const full = key.startsWith(CUSTX_PREFIX) ? key : CUSTX_PREFIX + key;
  const L = lang === 'en' ? 'en' : 'fi';
  let s = db.get(`${full}|${L}`) ?? db.get(`${full}|fi`) ?? CUSTX_TEXTS_FI[full] ?? key;
  if (vars) s = s.replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => (vars[n] == null ? '' : String(vars[n])));
  return s;
}
