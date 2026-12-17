// KOO-46: Tapahtumat-sivun korttien piirto (puhdas, testattava ilman sb.js:ää). Käynnistys: events-page.js. Hakee public_catalog + public_events + public_product_images ja piirtää
// tapahtumat-kategorian tuotteet uudelleen, joten hallinnassa lisätty tai muokattu tapahtumatuote näkyy ilman uudelleenjulkaisua.
// Hakuvirhe: esirenderöity lista jää. Jos esirenderöityä listaa ei ole, näytetään virheteksti ja linkki varaussivulle.
// Ei innerHTML:ää: kaikki solmut createElement + textContent.
import { liveImageUrl } from './product-image.js';
import { selectEventProducts, priceLabel } from './events-page-logic.js';

export function renderEventProducts(host, rows, { shopHref = '', texts = {}, images = new Map(), lang = 'fi' } = {}) {
  const doc = host.ownerDocument;
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  if (!rows.length) {
    const p = el('p', 'tp-status', texts.empty || '');
    p.dataset.tpStatus = '';
    host.replaceChildren(p);
    return 0;
  }
  // Esirenderöidyt kuvat varalle (slug → kuva), jos tuotteella ei ole live-kuvaa.
  const prev = new Map();
  for (const li of host.querySelectorAll('[data-slug]')) {
    const pic = li.querySelector('.im picture, .im img');
    if (pic) prev.set(li.dataset.slug, pic);
  }
  const ul = el('ul', 'events tp-grid');
  ul.dataset.tpList = '';
  for (const r of rows) {
    const li = el('li', r.full ? 'card ev tp-card is-full' : 'card ev tp-card');
    li.dataset.testid = 'tapahtumat-card';
    li.dataset.slug = r.slug;
    const im = el('div', 'im');
    im.dataset.productImage = '';
    im.dataset.slug = r.slug;
    const live = images.get(r.slug);
    const old = prev.get(r.slug);
    if (live?.url) {
      const img = doc.createElement('img');
      img.src = live.url; img.alt = live.alt || r.name; img.loading = 'lazy'; img.decoding = 'async'; img.width = 900; img.height = 600;
      img.addEventListener('error', () => { if (old) img.replaceWith(old.cloneNode(true)); else img.remove(); }, { once: true });
      im.append(img);
    } else if (old) im.append(old.cloneNode(true));
    if (r.full) im.append(el('span', 'pill full', texts.full || 'Täynnä'));
    const bd = el('div', 'bd');
    const h3 = el('h3');
    const a = el('a', '', r.name);
    a.href = shopHref + r.href;
    if (r.full) a.append(el('span', 'sr', `, ${texts.full || 'Täynnä'}`));
    h3.append(a);
    const when = el('p', r.dates ? 'tp-when' : 'tp-when is-none');
    when.append(el('span', '', r.dates ? r.dates : (texts.noDates || '')));
    if (r.dates && r.time) when.append(el('span', 'tp-time', r.time));
    bd.append(h3, when);
    if (r.text) bd.append(el('p', 'tp-text', r.text));
    const cta = el('div', 'cta');
    cta.append(el('span', 'tp-price', priceLabel(r, lang)));
    const go = el('span', 'tp-go', r.full ? (texts.waitlist || '') : (texts.book || ''));
    go.setAttribute('aria-hidden', 'true');
    cta.append(go);
    li.append(im, bd, cta);
    ul.append(li);
  }
  host.replaceChildren(ul);
  return rows.length;
}

export function showError(host, { shopHref = '', texts = {} } = {}) {
  if (host.querySelector('[data-tp-list], [data-tp-status]:not([data-tp-loading])')) return false; // esirenderöity sisältö jää
  const doc = host.ownerDocument;
  const p = doc.createElement('p');
  p.className = 'tp-status';
  p.dataset.tpStatus = '';
  const msg = doc.createElement('span');
  msg.textContent = (texts.error || '') + ' ';
  p.append(msg);
  const a = doc.createElement('a');
  a.href = shopHref || '/varaa/';
  a.textContent = texts.errorCta || '';
  p.append(a);
  host.replaceChildren(p);
  return true;
}

