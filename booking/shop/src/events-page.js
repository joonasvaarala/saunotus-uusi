// KOO-46: Tapahtumat-sivu /tapahtumat/ selaimessa. Hakee public_catalog + public_events + public_product_images ja piirtää
// tapahtumat-kategorian tuotteet uudelleen, joten hallinnassa lisätty tai muokattu tapahtumatuote näkyy ilman uudelleenjulkaisua.
// Hakuvirhe: esirenderöity lista jää. Jos esirenderöityä listaa ei ole, näytetään virheteksti ja linkki varaussivulle.
import { rpc } from './sb.js';
import { liveImageUrl } from './product-image.js';
import { selectEventProducts } from './events-page-logic.js';
import { renderEventProducts, showError } from './events-page-render.js';

const host = globalThis.document?.querySelector?.('[data-tapahtumat-page]');
if (host && window.BOOKING_CONFIG?.url) {
  let cfg = {};
  try { cfg = JSON.parse(host.dataset.tpTexts || '{}'); } catch { cfg = {}; }
  const texts = cfg.texts || {};
  const lang = cfg.lang === 'en' ? 'en' : 'fi';
  const shopHref = cfg.shopHref || '/varaa/';
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
  const list = (v) => { if (Array.isArray(v)) return v; if (typeof v === 'string') { try { const j = JSON.parse(v); return Array.isArray(j) ? j : null; } catch { return null; } } return null; };
  Promise.all([
    rpc('public_catalog', {}).then(list).catch(() => null),
    rpc('public_events', { p_from: today, p_channel: 'shop' }).then(list).catch(() => null),
    rpc('public_product_images', {}).then(list).catch(() => null),
  ]).then(([catalog, events, imgs]) => {
    if (catalog == null && events == null) { showError(host, { shopHref, texts }); return; }
    const base = String(window.BOOKING_CONFIG.url).replace(/\/$/, '') + '/storage/v1/object/public/product-images/';
    const images = new Map();
    for (const im of imgs || []) {
      const url = im && im.slug ? liveImageUrl(base, im) : '';
      if (url) images.set(im.slug, { url, alt: im.alt || '' });
    }
    renderEventProducts(host, selectEventProducts(catalog, events, { lang, now: Date.now() }), { shopHref, texts, images, lang });
  }).catch(() => { showError(host, { shopHref, texts }); });
}
