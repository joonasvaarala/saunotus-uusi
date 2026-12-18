// Jaettu koodilista- ja CSV-latausnäkymä kumppaniportaalin ostosivulle ja /tilaus/-sivulle (KOO-49).
import {
  buildPartnerCodesCsv,
  csvFilename,
  formatEurCents,
  formatFinnishDate,
  formatPartnerCodesText,
} from './partner-gift-logic.js';

async function copyText(text, fallbackEl) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* fallback below */ }
  }
  if (fallbackEl) {
    try {
      fallbackEl.focus();
      fallbackEl.select();
      return document.execCommand('copy');
    } catch { return false; }
  }
  return false;
}

function downloadCsv(csvContent, filename) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Renderöi kumppanitilauksen yhteenvedon, kopioitavan koodilistan (1 koodi / rivi),
 * "Kopioi kaikki" -napin, "Lataa CSV" -napin ja valinnaisen tilaussivulinkin.
 */
export function renderPartnerOrderResult({ h, data, orderHref = null, title = 'Lahjakorttikoodit', showSummary = true }) {
  const codes = Array.isArray(data?.codes) ? data.codes : [];
  const textList = formatPartnerCodesText(codes);
  const qty = Number(data?.quantity ?? codes.length) || codes.length;
  const unitCents = Number(data?.unit_price_cents ?? codes[0]?.value_cents ?? 2900);
  const totalCents = data?.total_cents != null ? Number(data.total_cents) : null;
  const validTo = data?.expires_at || codes[0]?.valid_to || '';
  const validFi = formatFinnishDate(validTo);
  const orderNo = data?.order_number ?? '';
  const deliveryEmail = String(data?.delivery_email || '').trim();
  const reference = String(data?.reference || '').trim();
  const partnerName = String(data?.partner_name || '').trim();

  const textarea = h('textarea', {
    class: 'pk-codes-text',
    readonly: true,
    rows: Math.min(20, Math.max(4, codes.length + 1)),
    spellcheck: 'false',
    'aria-label': 'Lahjakorttikoodit (yksi koodi per rivi)',
    'data-testid': 'partner-codes-list',
    onclick: (ev) => ev.currentTarget.select(),
  });
  textarea.value = textList;

  const copyStatus = h('span', { class: 'pk-copy-status', role: 'status', 'aria-live': 'polite', 'data-testid': 'partner-copy-status' });
  let copyTimer = null;

  const copyBtn = h('button', {
    type: 'button',
    class: 'btn gold pk-btn',
    'data-testid': 'partner-copy-all',
    text: 'Kopioi kaikki',
    onclick: async () => {
      const ok = await copyText(textList, textarea);
      clearTimeout(copyTimer);
      copyStatus.textContent = ok ? `Kopioitu ${codes.length} koodia leikepöydälle!` : 'Valitse koodit kentästä ja kopioi (Ctrl+C).';
      copyBtn.textContent = ok ? 'Kopioitu!' : 'Kopioi kaikki';
      copyTimer = setTimeout(() => { copyBtn.textContent = 'Kopioi kaikki'; }, 2500);
    },
  });

  const csvBtn = h('button', {
    type: 'button',
    class: 'btn light pk-btn',
    'data-testid': 'partner-download-csv',
    text: 'Lataa CSV',
    onclick: () => {
      const csv = buildPartnerCodesCsv(codes, { fallbackValidTo: validTo, fallbackValueCents: unitCents });
      downloadCsv(csv, csvFilename(orderNo));
    },
  });

  const orderLink = orderHref && data?.order_token
    ? h('a', {
        class: 'btn light pk-btn',
        href: `${orderHref}?t=${encodeURIComponent(data.order_token)}`,
        'data-testid': 'partner-order-link',
        text: 'Avaa tilaussivu',
      })
    : null;

  const summaryRows = [];
  if (orderNo) summaryRows.push(h('div', {}, h('dt', { text: 'Tilausnumero' }), h('dd', { 'data-testid': 'partner-res-order-no', text: `#${orderNo}` })));
  if (partnerName) summaryRows.push(h('div', {}, h('dt', { text: 'Kumppani' }), h('dd', { text: partnerName })));
  summaryRows.push(h('div', {}, h('dt', { text: 'Määrä' }), h('dd', { 'data-testid': 'partner-res-qty', text: `${qty} kpl × ${formatEurCents(unitCents)}` })));
  if (totalCents != null) summaryRows.push(h('div', {}, h('dt', { text: 'Yhteensä' }), h('dd', { 'data-testid': 'partner-res-total', text: formatEurCents(totalCents) })));
  if (validFi) summaryRows.push(h('div', {}, h('dt', { text: 'Voimassa asti' }), h('dd', { 'data-testid': 'partner-res-valid', text: validFi })));
  if (deliveryEmail) summaryRows.push(h('div', {}, h('dt', { text: 'Toimitussähköposti' }), h('dd', { 'data-testid': 'partner-res-email', text: deliveryEmail })));
  if (reference) summaryRows.push(h('div', {}, h('dt', { text: 'Laskun viite' }), h('dd', { 'data-testid': 'partner-res-ref', text: reference })));

  return h('section', { class: 'ord-card pk-result', 'aria-labelledby': 'pk-codes-h', 'data-testid': 'partner-codes-section' },
    h('h3', { id: 'pk-codes-h', text: title }),
    showSummary ? h('dl', { class: 'ord-sums pk-summary' }, ...summaryRows) : null,
    h('p', { class: 'bk-note pk-einvoice-note', 'data-testid': 'partner-einvoice-note', text: 'Koodit ovat heti voimassa. Verkkolasku lähtee automaattisesti erikseen.' }),
    h('div', { class: 'pk-actions' }, copyBtn, csvBtn, orderLink, copyStatus),
    textarea,
    h('p', { class: 'bk-meta', text: `${codes.length} koodia (yksi koodi per rivi).` }),
  );
}
