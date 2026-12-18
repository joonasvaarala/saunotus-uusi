// Kumppaniportaalin lahjakorttien ostosivun ja tilaussivun puhdas logiikka (booking_415/416, KOO-49).
// Senttilaskenta vastaa 100 % PostgreSQL numeric round(v_full * (1 - discount_percent / 100), 2) -kaavaa (puolikas poispäin nollasta).

export const PARTNER_ERROR_MESSAGES = {
  portal_not_found: 'Ostosivua ei löydy tai linkki ei ole enää käytössä. Tarkista saamasi linkki tai ota yhteyttä asiakaspalveluun.',
  invalid_quantity: 'Tarkista määrä.',
  invalid_email: 'Tarkista toimitussähköpostiosoite.',
  invalid_reference: 'Laskun viite saa olla enintään 100 merkkiä.',
  duplicate_order: 'Sama tilaus tehtiin juuri hetki sitten. Odota minuutti ennen uuden samanlaisen tilauksen tekemistä.',
  rate_limited: 'Liian monta tilausta lyhyessä ajassa. Yritä hetken kuluttua uudelleen.',
  einvoice_incomplete: 'Laskutusasiakkaan verkkolaskutiedot ovat puutteelliset. Ota yhteyttä asiakaspalveluun.',
  invalid_package: 'Lahjakorttituote ei ole tällä hetkellä tilattavissa. Ota yhteyttä asiakaspalveluun.',
  invoice_customer_missing: 'Laskutusasiakastietoja ei löytynyt. Ota yhteyttä asiakaspalveluun.',
};

export function partnerErrorMessage(res, { minQty = 1, maxQty = 100 } = {}) {
  const code = res?.code || '';
  if (code === 'invalid_quantity') return `Tarkista määrä (${minQty}–${maxQty} kpl).`;
  if (code && PARTNER_ERROR_MESSAGES[code]) return PARTNER_ERROR_MESSAGES[code];
  const raw = String(res?.message || '').trim();
  return raw || 'Tilauksen lähetys epäonnistui. Yritä uudelleen tai ota yhteyttä asiakaspalveluun.';
}

/**
 * Täsmälleen Postgresin numeric-pyöristystä vastaava hintalaskenta:
 *   v_full  = round(p_qty * (unit_price_cents / 100.0), 2)
 *   v_total = round(v_full * (1 - discount_percent / 100), 2)
 *   v_disc  = v_full - v_total
 */
export function calcPartnerPrice({ qty, unitPriceCents, discountPercent }) {
  const q = Math.max(0, Math.floor(Number(qty) || 0));
  const unit = Math.max(0, Math.round(Number(unitPriceCents) || 0));
  const discPct = Math.max(0, Math.min(99.9999, Number(discountPercent) || 0));
  const discBps = Math.round(discPct * 10000); // numeric(7,4) -> 100% = 1_000_000
  const fullCents = q * unit;
  const totalCents = Math.floor((fullCents * (1000000 - discBps) + 500000) / 1000000);
  const discountCents = fullCents - totalCents;
  return {
    qty: q,
    unitPriceCents: unit,
    discountPercent: discPct,
    fullCents,
    discountCents,
    totalCents,
  };
}

export function formatEurCents(cents) {
  const n = (Number(cents) || 0) / 100;
  return new Intl.NumberFormat('fi-FI', { style: 'currency', currency: 'EUR' }).format(n);
}

export function formatPercentFi(pct) {
  const n = Number(pct) || 0;
  return new Intl.NumberFormat('fi-FI', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n) + ' %';
}

export function formatFinnishDate(isoOrDate) {
  const s = String(isoOrDate ?? '').trim();
  if (!s) return '';
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return new Intl.DateTimeFormat('fi-FI', { timeZone: 'Europe/Helsinki', day: 'numeric', month: 'numeric', year: 'numeric' }).format(d);
}

export function extractPortalToken({ hash = '', search = '' } = {}) {
  const cleanHash = String(hash || '').replace(/^#/, '').trim();
  const hashToken = cleanHash.startsWith('token=') ? cleanHash.slice(6).trim() : cleanHash;
  if (hashToken) return { token: hashToken, fromQuery: false };
  try {
    const sp = new URLSearchParams(String(search || ''));
    const qToken = (sp.get('token') || '').trim();
    if (qToken) return { token: qToken, fromQuery: true };
  } catch { /* ignore malformed search */ }
  return { token: '', fromQuery: false };
}

export function formatPartnerCodesText(codes) {
  if (!Array.isArray(codes)) return '';
  return codes
    .map((item) => (typeof item === 'string' ? item : item?.code))
    .map((c) => String(c ?? '').trim())
    .filter(Boolean)
    .join('\n');
}

function csvCell(val) {
  const s = String(val ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function buildPartnerCodesCsv(codes, { fallbackValidTo = '', fallbackValueCents = 2900 } = {}) {
  const list = Array.isArray(codes) ? codes : [];
  const header = 'koodi,arvo_eur,voimassa_asti';
  const rows = list
    .map((item) => {
      const obj = typeof item === 'string' ? { code: item } : (item || {});
      const code = String(obj.code ?? '').trim();
      if (!code) return null;
      const cents = obj.value_cents != null ? Number(obj.value_cents) : Number(fallbackValueCents || 0);
      const eurVal = (cents / 100).toFixed(2);
      const validTo = String(obj.valid_to || fallbackValidTo || '').trim();
      return [csvCell(code), csvCell(eurVal), csvCell(validTo)].join(',');
    })
    .filter(Boolean);
  return '\uFEFF' + [header, ...rows].join('\r\n') + '\r\n';
}

export function csvFilename(orderNumber) {
  const safe = String(orderNumber ?? 'koodit').replace(/[^a-zA-Z0-9_-]/g, '') || 'koodit';
  return `saunotus-lahjakortit-${safe}.csv`;
}
