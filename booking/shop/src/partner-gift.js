// Kumppanin salaisella linkillä suojattu lahjakorttien ostosivu: /lahjakortit/kumppani/#<token> (KOO-49).
// Token luetaan hash-fragmentista; jos joku avaa ?token=..., siivotaan URL heti history.replaceState:lla hashiksi.
import { rpc } from './sb.js';
import {
  calcPartnerPrice,
  extractPortalToken,
  formatEurCents,
  formatPercentFi,
  partnerErrorMessage,
} from './partner-gift-logic.js';
import { renderPartnerOrderResult } from './partner-gift-ui.js';

const S = window.BOOKING_PARTNER_PORTAL || {};
const root = document.getElementById('partner-gift-app');
const QUICK_QTYS = [10, 20, 50];

const h = (tag, attrs, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
};

function mount(...nodes) {
  root.removeAttribute('aria-busy');
  root.replaceChildren(...nodes.filter(Boolean));
}

function contactBox() {
  return h('p', { class: 'bk-note pk-contact' },
    'Kysyttävää tilauksesta? Ota yhteyttä: ',
    S.email ? h('a', { href: `mailto:${S.email}`, text: S.email }) : null,
    S.email && S.phone ? ' · ' : null,
    S.phone ? h('a', { href: `tel:${S.phoneTel || ''}`, text: S.phone }) : null,
  );
}

async function main() {
  if (!root) return;
  const { token, fromQuery } = extractPortalToken({ hash: location.hash, search: location.search });
  if (fromQuery && token) {
    try {
      const sp = new URLSearchParams(location.search);
      sp.delete('token');
      const qs = sp.toString();
      history.replaceState(null, '', `${location.pathname}${qs ? '?' + qs : ''}#${token}`);
    } catch { /* ignore history errors */ }
  }

  if (!token || token.length < 32) {
    return mount(
      h('section', { class: 'ord-card pk-card', role: 'alert', 'data-testid': 'partner-invalid-link' },
        h('h2', { text: 'Ostosivun linkki puuttuu' }),
        h('p', { text: 'Avaa sivu saamallasi henkilökohtaisella ostosivulinkillä.' }),
        contactBox(),
      ),
    );
  }

  root.replaceChildren(h('p', { class: 'bk-loading', role: 'status', text: 'Ladataan kumppanin ostosivua…' }));

  let portal;
  try {
    portal = await rpc('public_get_partner_portal', { p_token: token });
  } catch {
    return mount(
      h('section', { class: 'ord-card pk-card', role: 'alert' },
        h('h2', { text: 'Yhteysvirhe' }),
        h('p', { text: 'Ostosivun tietojen haku epäonnistui. Yritä ladata sivu uudelleen.' }),
        contactBox(),
      ),
    );
  }

  if (!portal?.ok) {
    return mount(
      h('section', { class: 'ord-card pk-card', role: 'alert', 'data-testid': 'partner-portal-error' },
        h('h2', { text: 'Ostosivua ei löydy' }),
        h('p', { text: partnerErrorMessage(portal) }),
        contactBox(),
      ),
    );
  }

  renderPortal(token, portal);
}

function renderPortal(token, portal) {
  const minQty = Number(portal.min_qty) || 1;
  const maxQty = Number(portal.max_qty) || 100;
  const unitPriceCents = Number(portal.unit_price_cents) || 2900;
  const discountPercent = Number(portal.discount_percent) || 0;
  const defaultQty = Math.min(maxQty, Math.max(minQty, 20));
  let submitting = false;

  const qtyInput = h('input', {
    id: 'pk-qty',
    type: 'number',
    min: String(minQty),
    max: String(maxQty),
    step: '1',
    value: String(defaultQty),
    required: true,
    inputmode: 'numeric',
    'data-testid': 'partner-qty-input',
  });

  const emailInput = h('input', {
    id: 'pk-email',
    type: 'email',
    value: String(portal.default_delivery_email || ''),
    placeholder: String(portal.default_delivery_email || 'nimi@yritys.fi'),
    autocomplete: 'email',
    'data-testid': 'partner-email-input',
  });

  const refInput = h('input', {
    id: 'pk-ref',
    type: 'text',
    maxlength: '100',
    placeholder: 'Valinnainen tilausviite laskulle',
    'data-testid': 'partner-ref-input',
  });

  const fullEl = h('dd', { 'data-testid': 'partner-price-full' });
  const discEl = h('dd', { 'data-testid': 'partner-price-disc' });
  const totalEl = h('dd', { class: 'pk-total-val', 'data-testid': 'partner-price-total' });
  const errBox = h('div', { class: 'bk-error pk-error', role: 'alert', hidden: true, 'data-testid': 'partner-form-error' });
  const submitBtn = h('button', { type: 'submit', class: 'btn gold pk-submit', 'data-testid': 'partner-submit', text: 'Tilaa lahjakortit' });

  const quickBtns = QUICK_QTYS
    .filter((q) => q >= minQty && q <= maxQty)
    .map((q) => h('button', {
      type: 'button',
      class: 'btn light pk-quick-btn',
      'data-qty': String(q),
      'data-testid': `partner-quick-${q}`,
      text: `${q} kpl`,
      onclick: () => {
        qtyInput.value = String(q);
        updatePrice();
      },
    }));

  function currentQty() {
    const raw = Number(qtyInput.value);
    if (!Number.isFinite(raw)) return 0;
    return Math.floor(raw);
  }

  function updatePrice() {
    const q = currentQty();
    const valid = q >= minQty && q <= maxQty;
    for (const b of quickBtns) {
      b.classList.toggle('is-active', Number(b.dataset.qty) === q);
    }
    const p = calcPartnerPrice({ qty: valid ? q : 0, unitPriceCents, discountPercent });
    fullEl.textContent = valid ? formatEurCents(p.fullCents) : '–';
    discEl.textContent = valid ? `−${formatEurCents(p.discountCents)}` : '–';
    totalEl.textContent = valid ? formatEurCents(p.totalCents) : '–';
  }

  qtyInput.addEventListener('input', updatePrice);
  updatePrice();

  function showError(msg) {
    errBox.textContent = msg;
    errBox.hidden = !msg;
  }

  const form = h('form', {
    class: 'pk-form',
    novalidate: true,
    onsubmit: async (ev) => {
      ev.preventDefault();
      if (submitting) return;
      showError('');
      const q = currentQty();
      if (!Number.isInteger(q) || q < minQty || q > maxQty) {
        showError(`Tarkista määrä (${minQty}–${maxQty} kpl).`);
        qtyInput.focus();
        return;
      }
      const emailVal = emailInput.value.trim();
      if (emailVal && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailVal)) {
        showError('Tarkista toimitussähköpostiosoite.');
        emailInput.focus();
        return;
      }
      const refVal = refInput.value.trim();
      if (refVal.length > 100) {
        showError('Laskun viite saa olla enintään 100 merkkiä.');
        refInput.focus();
        return;
      }

      submitting = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Luodaan lahjakortteja…';
      try {
        const res = await rpc('public_create_partner_gift_card_order', {
          p_token: token,
          p_qty: q,
          p_delivery_email: emailVal || null,
          p_reference: refVal || null,
        });
        if (!res?.ok) {
          showError(partnerErrorMessage(res, { minQty, maxQty }));
          submitting = false;
          submitBtn.disabled = false;
          submitBtn.textContent = 'Tilaa lahjakortit';
          return;
        }
        renderSuccess(token, portal, res);
      } catch {
        showError('Tilauksen lähetys epäonnistui. Yritä uudelleen tai ota yhteyttä asiakaspalveluun.');
        submitting = false;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Tilaa lahjakortit';
      }
    },
  },
    h('div', { class: 'bk-field' },
      h('label', { for: 'pk-qty', text: `Määrä (${minQty}–${maxQty} kpl)` }),
      quickBtns.length ? h('div', { class: 'pk-quick' }, ...quickBtns) : null,
      qtyInput,
    ),
    h('dl', { class: 'ord-sums pk-price-box', 'data-testid': 'partner-price-box' },
      h('div', {}, h('dt', { text: 'Normaalihinta' }), fullEl),
      h('div', {}, h('dt', { text: `Kumppanialennus (−${formatPercentFi(discountPercent)})` }), discEl),
      h('div', { class: 'pk-total-row' }, h('dt', { text: 'Maksettava yhteensä (ei ALV)' }), totalEl),
    ),
    h('div', { class: 'bk-field' },
      h('label', { for: 'pk-email', text: 'Toimitussähköposti koodilistalle (valinnainen)' }),
      emailInput,
      h('p', { class: 'bk-meta', text: `Tyhjänä koodilista lähetetään oletusosoitteeseen ${portal.default_delivery_email}.` }),
    ),
    h('div', { class: 'bk-field' },
      h('label', { for: 'pk-ref', text: 'Laskun viite (valinnainen)' }),
      refInput,
    ),
    errBox,
    h('div', { class: 'pk-submit-row' }, submitBtn),
  );

  const infoCard = h('section', { class: 'ord-card pk-card', 'aria-labelledby': 'pk-info-h', 'data-testid': 'partner-portal-info' },
    h('h2', { id: 'pk-info-h', text: portal.partner_name }),
    h('dl', { class: 'ord-sums pk-meta-list' },
      portal.invoice_company ? h('div', {}, h('dt', { text: 'Laskutettava yritys' }), h('dd', { text: portal.invoice_company })) : null,
      h('div', {}, h('dt', { text: 'Tuote' }), h('dd', { text: portal.product_name || 'Avoin lahjakortti 29 €' })),
      h('div', {}, h('dt', { text: 'Voimassaolo' }), h('dd', { text: `${portal.validity_months || 6} kk (voimassa heti)` })),
      h('div', {}, h('dt', { text: 'Kumppanialennus' }), h('dd', { text: formatPercentFi(discountPercent) })),
      h('div', {}, h('dt', { text: 'Maksutapa' }), h('dd', { 'data-testid': 'partner-payment-method', text: 'Verkkolasku (lähtee automaattisesti)' })),
    ),
  );

  const orderCard = h('section', { class: 'ord-card pk-card', 'aria-labelledby': 'pk-form-h' },
    h('h3', { id: 'pk-form-h', text: 'Tee lahjakorttitilaus' }),
    form,
  );

  mount(h('div', { class: 'ord pk-wrap', 'data-testid': 'partner-portal-page' }, infoCard, orderCard, contactBox()));
}

function renderSuccess(token, portal, res) {
  const resultCard = renderPartnerOrderResult({
    h,
    data: res,
    orderHref: S.orderHref || '/tilaus/',
    title: `Tilaus #${res.order_number} valmis`,
    showSummary: true,
  });

  const newOrderBtn = h('button', {
    type: 'button',
    class: 'btn light pk-btn',
    'data-testid': 'partner-new-order',
    text: 'Tee uusi tilaus',
    onclick: () => renderPortal(token, portal),
  });

  mount(
    h('div', { class: 'ord pk-wrap', 'data-testid': 'partner-order-success' },
      h('p', { class: 'pk-banner', role: 'status', text: `Tilaus #${res.order_number} luotu. Koodilista lähetetään myös sähköpostitse osoitteeseen ${res.delivery_email}.` }),
      resultCard,
      h('div', { class: 'pk-footer-actions' }, newOrderBtn),
      contactBox(),
    ),
  );
  root.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

main();
