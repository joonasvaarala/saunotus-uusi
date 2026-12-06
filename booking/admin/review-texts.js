// Tarkista-näkymän sulkukonfliktin kuittaus (FI + EN). Avaimet: ui.admin.review.* (§18).
// Sama mekanismi kuin päivänäkymä: public_get_site_texts, kieli talous-i18n.
// Sanakirja on vain varalla. Tuonti: content/site-texts.pending-import-6.json.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

export const REVIEW_TEXTS = {
  fi: {
    "ui.admin.review.late_title": "Maksu poistetulle tilaukselle",
    "ui.admin.review.late_hint": "Tilaus poistettiin maksamattomana, mutta maksu saapui sen jälkeen. Tarkista maksu ja tarvittaessa hyvitä tilauksen maksutyökalulla. Kuittaa vasta käsittelyn jälkeen.",
    "ui.admin.review.late_note_label": "Käsittelyselite",
    "ui.admin.review.late_note_placeholder": "Miten maksu käsiteltiin? ({{var:min}}–{{var:max}} merkkiä)",
    "ui.admin.review.late_confirm": "Vahvista käsittelykuittaus. Tämä ei palauta rahaa, muuta varausta tai lähetä viestiä.",
    "ui.admin.review.late_button": "Merkitse käsitellyksi",
    "ui.admin.review.late_confirm_button": "Vahvista käsittelykuittaus",
    "ui.admin.review.late_note_required": "Kirjoita käsittelyselite ({{var:min}}–{{var:max}} merkkiä).",
    "ui.admin.review.late_done": "Maksun käsittely kuitattu.",
    "ui.admin.review.late_order": "tilaus #{{var:no}}",

    'ui.admin.review.block_hint': 'Varaus osuu myöhemmin lisättyyn sulkuun. Siirrä tai peru varaus, tai kuittaa konflikti, jos sulku ei ole todellinen (esimerkiksi käsin tehty sulku Johkussa). Kuittaus ei muuta saatavuutta.',
    'ui.admin.review.block_reason': 'Sulku: {{var:reason}}',
    'ui.admin.review.ack_button': 'Kuittaa (ei todellinen)',
    'ui.admin.review.ack_note_label': 'Perustelu',
    'ui.admin.review.ack_note_default': 'Sulku tehty käsin Johkussa',
    'ui.admin.review.ack_label_label': 'Kuittaaja (valinnainen)',
    'ui.admin.review.ack_label_placeholder': 'Esim. Joonas (päätös)',
    'ui.admin.review.ack_confirm': 'Kuitataanko sulkukonflikti ei-todelliseksi? Varaus ja sulku jäävät ennalleen, eikä saatavuus muutu.',
    'ui.admin.review.ack_confirm_button': 'Vahvista kuittaus',
    'ui.admin.review.ack_cancel': 'Peruuta',
    'ui.admin.review.ack_done': 'Sulku kuitattu ei-todelliseksi. Saatavuus ei muuttunut.',
    'ui.admin.review.ack_already': 'Konflikti oli jo kuitattu.',
    'ui.admin.review.ack_note_required': 'Anna perustelu (vähintään kolme merkkiä).',
    'ui.admin.review.acked_title': 'Kuitatut sulkukonfliktit',
    'ui.admin.review.acked_hint': 'Nämä sulkukonfliktit on kuitattu ei-todellisiksi. Saatavuus ei ole muuttunut. Kuittauksen voi purkaa.',
    'ui.admin.review.acked_meta': 'Kuitattu{{var:by}}: {{var:reason}}',
    'ui.admin.review.acked_empty': 'Ei kuitattuja sulkukonflikteja.',
    'ui.admin.review.unack_button': 'Pura kuittaus',
    'ui.admin.review.unack_confirm': 'Puretaanko kuittaus? Konflikti palaa Sulkukonfliktit-listalle. Saatavuus ei muutu.',
    'ui.admin.review.unack_confirm_button': 'Vahvista purku',
    'ui.admin.review.unack_done': 'Kuittaus purettu.',
    'ui.admin.review.cancel_too_late_title': 'Myöhästynyt peruutusyritys',
    'ui.admin.review.cancel_too_late_hint': 'Asiakas yritti perua varausta alle muutosajan ennen vuoron alkua. Ota yhteyttä puhelimitse tarvittaessa. Tämä ilmoitus tulee myös Asiakaspalvelulle.',
    'ui.admin.review.cancel_too_late_meta': 'Yrityksiä: {{var:attempts}}. Viimeisin: {{var:when}}.',
    'ui.admin.review.cancel_requests_title': 'Peruutuspyynnöt',
    'ui.admin.review.cancel_requests_hint': 'Asiakkaan peruutuspyyntö, jota automaatti ei hoitanut. Syy näkyy rivillä (auto_fallback).',
    'ui.admin.review.auto_fallback': 'Ei automaattia: {{var:reason}}',
    'ui.admin.review.auto_fallback.private_late_fee': 'Yksityisvuoro viikko–kaksi ennen (puolet maksusta, käsin)',
    'ui.admin.review.auto_fallback.moved_reservation': 'Siirretty varaus (käsin)',
    'ui.admin.review.auto_fallback.not_classified': 'Tuotteella ei peruutusehtoluokkaa',
    'ui.admin.review.auto_fallback.unsupported_payment': 'Maksutapa ei tue automaattihyvitystä (tilisiirto, MobilePay, SumUp tms.)',
    'ui.admin.review.auto_fallback.online_refund_off': 'Maksupalvelun hyvitys ei ole käytössä',
    'ui.admin.review.auto_fallback.partner_credit_unavailable': 'Kumppanikortin saldo ei vapautunut automaattisesti',
    'ui.admin.review.auto_fallback.partner_credit_failed': 'Kumppanikortin saldon vapautus epäonnistui',
    'ui.admin.review.auto_fallback.gift_card_expired': 'Lahjakortti vanhentunut',
    'ui.admin.review.auto_fallback.payment_unallocated': 'Maksua ei ole kohdistettu riveille',
    'ui.admin.review.auto_fallback.partial_refunds_disabled': 'Osahyvitykset pois päältä',
    'ui.admin.review.auto_fallback.order_invoiced': 'Tilaus on laskutettu',
    'ui.admin.review.auto_fallback.payment_in_progress': 'Maksu on kesken',
    'ui.admin.review.auto_fallback.open_payment': 'Avoin maksu',
    'ui.admin.review.auto_fallback.refund_in_progress': 'Hyvitys on kesken',
    'ui.admin.review.auto_fallback.voucher_claim_in_progress': 'Kumppanikoodin lunastus on kesken',
    'ui.admin.review.auto_fallback.training': 'Kurssitilaus',
    'ui.admin.review.auto_fallback.gift_card_sale_order': 'Lahjakortin myyntitilaus',
    'ui.admin.review.auto_fallback.auto_failed': 'Tekninen virhe (mitään ei muutettu)',
    'ui.admin.review.auto_fallback.unknown': 'Tuntematon syy',
    'ui.admin.review.auto_fallback.disabled': 'Automaattinen peruutus ei ole käytössä',
    'ui.admin.review.auto_fallback.not_supported': 'Tilaustyyppi ei sovi automaattiin',
  },
  en: {
    "ui.admin.review.late_title": "Payment for a deleted order",
    "ui.admin.review.late_hint": "The order was deleted as unpaid, but payment arrived afterwards. Check the payment and refund it with the order payment tools if necessary. Acknowledge only after handling it.",
    "ui.admin.review.late_note_label": "Handling note",
    "ui.admin.review.late_note_placeholder": "How was the payment handled? ({{var:min}}–{{var:max}} characters)",
    "ui.admin.review.late_confirm": "Confirm the handling acknowledgement. This does not refund money, change the booking or send a message.",
    "ui.admin.review.late_button": "Mark as handled",
    "ui.admin.review.late_confirm_button": "Confirm handling acknowledgement",
    "ui.admin.review.late_note_required": "Enter a handling note ({{var:min}}–{{var:max}} characters).",
    "ui.admin.review.late_done": "Payment handling acknowledged.",
    "ui.admin.review.late_order": "order #{{var:no}}",

    'ui.admin.review.block_hint': 'The booking overlaps a closure added later. Move or cancel the booking, or acknowledge the conflict if the closure is not real (for example a block added manually in Johku). Acknowledging does not change availability.',
    'ui.admin.review.block_reason': 'Closure: {{var:reason}}',
    'ui.admin.review.ack_button': 'Acknowledge (not real)',
    'ui.admin.review.ack_note_label': 'Reason',
    'ui.admin.review.ack_note_default': 'Closure added manually in Johku',
    'ui.admin.review.ack_label_label': 'Acknowledged by (optional)',
    'ui.admin.review.ack_label_placeholder': 'E.g. Joonas (decision)',
    'ui.admin.review.ack_confirm': 'Acknowledge this closure conflict as not real? The booking and the closure stay as they are, and availability does not change.',
    'ui.admin.review.ack_confirm_button': 'Confirm acknowledgement',
    'ui.admin.review.ack_cancel': 'Cancel',
    'ui.admin.review.ack_done': 'Closure conflict acknowledged as not real. Availability did not change.',
    'ui.admin.review.ack_already': 'This conflict was already acknowledged.',
    'ui.admin.review.ack_note_required': 'Enter a reason (at least three characters).',
    'ui.admin.review.acked_title': 'Acknowledged closure conflicts',
    'ui.admin.review.acked_hint': 'These closure conflicts were acknowledged as not real. Availability has not changed. An acknowledgement can be revoked.',
    'ui.admin.review.acked_meta': 'Acknowledged{{var:by}}: {{var:reason}}',
    'ui.admin.review.acked_empty': 'No acknowledged closure conflicts.',
    'ui.admin.review.unack_button': 'Revoke acknowledgement',
    'ui.admin.review.unack_confirm': 'Revoke the acknowledgement? The conflict returns to the closure-conflict list. Availability does not change.',
    'ui.admin.review.unack_confirm_button': 'Confirm revoke',
    'ui.admin.review.unack_done': 'Acknowledgement revoked.',
    'ui.admin.review.cancel_too_late_title': 'Late cancellation attempt',
    'ui.admin.review.cancel_too_late_hint': 'The customer tried to cancel after the cancellation deadline. Call them if needed. Customer service is also notified.',
    'ui.admin.review.cancel_too_late_meta': 'Attempts: {{var:attempts}}. Latest: {{var:when}}.',
    'ui.admin.review.cancel_requests_title': 'Cancellation requests',
    'ui.admin.review.cancel_requests_hint': 'A customer cancellation request that automatic refund could not handle. The reason is shown on the row (auto_fallback).',
    'ui.admin.review.auto_fallback': 'Not automatic: {{var:reason}}',
    'ui.admin.review.auto_fallback.private_late_fee': 'Private session one to two weeks ahead (half fee, handle manually)',
    'ui.admin.review.auto_fallback.moved_reservation': 'Moved booking (handle manually)',
    'ui.admin.review.auto_fallback.not_classified': 'Product has no cancellation class',
    'ui.admin.review.auto_fallback.unsupported_payment': 'Payment method does not support automatic refund (bank transfer, MobilePay, SumUp, etc.)',
    'ui.admin.review.auto_fallback.online_refund_off': 'Payment-provider refunds are not enabled',
    'ui.admin.review.auto_fallback.partner_credit_unavailable': 'Partner card credit was not released automatically',
    'ui.admin.review.auto_fallback.partner_credit_failed': 'Partner card credit release failed',
    'ui.admin.review.auto_fallback.gift_card_expired': 'Gift card has expired',
    'ui.admin.review.auto_fallback.payment_unallocated': 'Payment is not allocated to lines',
    'ui.admin.review.auto_fallback.partial_refunds_disabled': 'Partial refunds are disabled',
    'ui.admin.review.auto_fallback.order_invoiced': 'Order is invoiced',
    'ui.admin.review.auto_fallback.payment_in_progress': 'Payment is in progress',
    'ui.admin.review.auto_fallback.open_payment': 'Open payment',
    'ui.admin.review.auto_fallback.refund_in_progress': 'A refund is already in progress',
    'ui.admin.review.auto_fallback.voucher_claim_in_progress': 'Partner code claim is in progress',
    'ui.admin.review.auto_fallback.training': 'Training booking',
    'ui.admin.review.auto_fallback.gift_card_sale_order': 'Gift card sale order',
    'ui.admin.review.auto_fallback.auto_failed': 'Technical error (nothing was changed)',
    'ui.admin.review.auto_fallback.unknown': 'Unknown reason',
    'ui.admin.review.auto_fallback.disabled': 'Automatic cancellation is not enabled',
    'ui.admin.review.auto_fallback.not_supported': 'Order type is not eligible for automatic cancellation',
  },
};

const PREFIX = 'ui.admin.review.';
let db = new Map();
let loaded = false;

export function fillReviewText(text, vars) {
  return String(text ?? '').replace(/\{\{var:([a-z0-9_]+)\}\}/g, (_, k) => (vars && vars[k] != null ? String(vars[k]) : ''));
}

function applyLive(raw, vars) {
  const tokens = [...String(raw).matchAll(/\{\{([^{}]*)\}\}/g)];
  for (const m of tokens) {
    const name = /^var:([a-z0-9_]+)$/.exec(m[1]);
    if (!name || vars?.[name[1]] == null) return null;
  }
  if (/\{\{|\}\}/.test(fillReviewText(raw, vars))) return null;
  return fillReviewText(raw, vars);
}

/** Lukee ui.admin.review.*-rivit. Virhe ei kaada näkymää: reviewText käyttää sanakirjaa. */
export async function loadReviewTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(PREFIX)) continue;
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

export function clearReviewTextCache() {
  clearSiteTextsCache();
  db = new Map();
  loaded = false;
}

export function reviewText(key, vars, lang = getLang()) {
  const live = db.get(`${key}|${lang}`);
  const filled = live != null ? applyLive(live, vars) : null;
  if (filled != null) return filled;
  const raw = REVIEW_TEXTS[lang]?.[key] ?? REVIEW_TEXTS.fi[key] ?? key;
  return vars ? fillReviewText(raw, vars) : raw;
}
