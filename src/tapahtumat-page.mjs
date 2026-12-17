// KOO-46: Tapahtumat-sivu /tapahtumat/ (vain suomeksi; EN-versio /en/events/ jää Kääntäjälle, jos se halutaan myöhemmin).
// Lista = kaikki aktiiviset, kaupassa näkyvät tuotteet kategoriassa "Tapahtumat" (public_catalog, category 'event').
// Build esirenderöi listan (public_catalog + public_events rakennushetkellä, varalla kb-snapshot), ja selain hakee saman
// listan uudelleen sivun latautuessa (booking/events-page.js) → uusi tai muokattu tapahtumatuote näkyy ilman uudelleenjulkaisua.
import { layout, pageHero } from './render.mjs';
import { e, href, pageHref, abs, kb, picture, icon } from './lib.mjs';
import { productCardInner } from './product-card-image.mjs';
import { makeRpc } from './articles/source.mjs';
import { selectEventProducts, priceLabel } from '../booking/shop/src/events-page-logic.js';

export const TAPAHTUMAT_PATH = '/tapahtumat/';

export const TAPAHTUMAT_TEXTS = Object.freeze({
  title: 'Tapahtumat',
  heroText: 'Saunottajien ohjaamia iltoja, juhlia ja perinnetapahtumia savusaunan lämmössä. Katso tulevat tapahtumat ja varaa paikkasi.',
  heroCta: 'Katso tapahtumat',
  kicker: 'Tulevat tapahtumat',
  lead: 'Lista päivittyy automaattisesti, kun uusia tapahtumia lisätään.',
  metaTitle: 'Tapahtumat | Sipoonjoen Perinnesauna',
  metaDescription: 'Sipoonjoen Perinnesaunan tapahtumat: saunottajien ohjaamat saunaillat, joulusaunat ja perinnejuhlat. Katso tulevat päivät ja varaa paikkasi.',
  loading: 'Ladataan tapahtumia…',
  empty: 'Tällä hetkellä ei ole tulevia tapahtumia. Seuraa meitä somessa, niin kuulet uusista tapahtumista ensimmäisten joukossa.',
  error: 'Tapahtumia ei juuri nyt voitu ladata. Katso tapahtumat varaussivulta.',
  errorCta: 'Avaa varaussivu',
  noDates: 'Seuraava ajankohta ilmoitetaan myöhemmin',
  book: 'Varaa →',
  full: 'Täynnä',
  waitlist: 'Liity jonoon →',
  all: 'Kaikki varattavat vuorot',
});

const CSS = `
.tp-grid{grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:28px}
.tp-card .bd{gap:0}
.tp-card h3{font:500 24px/1.2 var(--head);margin:0 0 .5em}
.tp-card .tp-when{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 10px;margin:0 0 12px;font:600 13px/1.4 var(--label);letter-spacing:.04em;color:var(--gold)}
.tp-card .tp-when .tp-time{color:var(--muted);font-weight:500;letter-spacing:.02em}
.tp-card .tp-when.is-none{color:var(--muted);font-weight:500;font-style:italic}
.tp-card .bd p.tp-text{font-size:15px;line-height:1.6;color:var(--ink)}
.tp-card .tp-price{font:600 14px/1 var(--label);color:var(--ink)}
.tp-card .cta{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 20px}
.tp-card .cta .tp-go{color:var(--green);letter-spacing:.08em;text-transform:uppercase;font-size:12px}
.tp-card.is-full .cta .tp-go{color:var(--muted)}
.tp-card .im .badge{font-size:13px}
.tp-status{margin:0;padding:28px 20px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:12px;background:var(--card)}
.tp-status a{color:var(--green)}
.tp-more{margin-top:34px}
@media (max-width:640px){.tp-grid{grid-template-columns:1fr;gap:20px}.tp-card h3{font-size:22px}}
`;

const T = TAPAHTUMAT_TEXTS;

/** Esirenderöity lista buildissa. */
export function prerenderRows(now = Date.now()) {
  return selectEventProducts(prerenderCatalog(), liveEvents || kb.events_shop, { lang: 'fi', now });
}
let liveRows = null;
let liveEvents = null;
export function setEventsPageCatalog(rows) { liveRows = Array.isArray(rows) ? rows : null; }
/** Build: hae public_events (shop) esirenderöinnin päivämääriä varten. Virhe → kb.events_shop. */
export async function refreshEventsPageEvents({ env = process.env, log = console } = {}) {
  const url = (env.BOOKING_SUPABASE_URL || '').trim(), key = (env.BOOKING_ANON_KEY || '').trim();
  if (!url || !key) return;
  try {
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) && !/^http:\/\/localhost(:\d+)?$/.test(url)) throw new Error('BOOKING_SUPABASE_URL ei ole sallittu');
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
    const rows = await makeRpc({ url, key })('public_events', { p_from: today, p_channel: 'shop' });
    const list = Array.isArray(rows) ? rows : (typeof rows === 'string' ? JSON.parse(rows) : null);
    if (Array.isArray(list)) liveEvents = list;
  } catch (err) {
    liveEvents = null;
    log.warn?.(`tapahtumat-sivu: VAROITUS: public_events epäonnistui (${err.message}); esirenderöinti käyttää kb-snapshotia`);
  }
}
function prerenderCatalog() {
  if (liveRows) return liveRows;
  return Array.isArray(kb.products) ? kb.products.filter((p) => p && p.active !== false) : null;
}

function cardHtml(r) {
  const sizes = '(min-width:1100px) 360px, 92vw';
  const im = productCardInner({ slug: r.slug, alt: r.name, fallbackHtml: picture('saunottajat', { alt: '', sizes }), sizes });
  const link = `${pageHref('book', 'fi')}${r.href}`;
  const price = priceLabel(r, 'fi');
  const cta = r.full ? T.waitlist : T.book;
  const when = r.dates
    ? `<p class="tp-when"><span>${e(r.dates)}</span>${r.time ? `<span class="tp-time">${e(r.time)}</span>` : ''}</p>`
    : `<p class="tp-when is-none"><span>${e(T.noDates)}</span></p>`;
  return `<li class="card ev tp-card${r.full ? ' is-full' : ''}" data-testid="tapahtumat-card" data-slug="${e(r.slug)}"><div class="im"${im.attrs}>${im.html}${r.full ? `<span class="pill full">${e(T.full)}</span>` : ''}</div>
<div class="bd"><h3><a href="${e(link)}">${e(r.name)}${r.full ? `<span class="sr">, ${e(T.full)}</span>` : ''}</a></h3>
${when}${r.text ? `<p class="tp-text">${e(r.text)}</p>` : ''}</div><div class="cta"><span class="tp-price">${e(price)}</span><span class="tp-go" aria-hidden="true">${e(cta)}</span></div></li>`;
}

export function eventsPageListHtml(rows) {
  if (!rows.length) return `<p class="tp-status" data-tp-status>${e(T.empty)}</p>`;
  return `<ul class="events tp-grid" data-tp-list>${rows.map(cardHtml).join('')}</ul>`;
}

export function tapahtumatPage(now = Date.now()) {
  const rows = prerenderRows(now);
  const hero = pageHero({ title: T.title, text: T.heroText, img: 'saunottajat', buttons: [{ label: T.heroCta, to: '#tapahtumalista' }] }, 'fi', 'tapahtumat');
  const cfg = {
    shopHref: pageHref('book', 'fi'), lang: 'fi',
    texts: { empty: T.empty, error: T.error, errorCta: T.errorCta, noDates: T.noDates, book: T.book, full: T.full, waitlist: T.waitlist },
  };
  const body = hero
    + `<section class="section" id="tapahtumalista"><div class="wrap"><header class="center"><p class="kicker">${e(T.kicker)}</p><h2 class="sec-title">${e(T.title)}</h2><div class="divider">${icon('ikoni-ornamentti', 34)}</div><p class="lead">${e(T.lead)}</p></header>`
    + `<div data-tapahtumat-page data-tp-texts="${e(JSON.stringify(cfg))}" aria-live="polite">${eventsPageListHtml(rows)}</div>`
    + `<p class="center tp-more"><a class="btn light sm" href="${e(pageHref('book', 'fi'))}">${e(T.all)}</a></p></div></section>`;
  return layout({
    lang: 'fi', key: 'tapahtumat', meta: { title: T.metaTitle, description: T.metaDescription, og: 'hero-ovi-uusi' }, body, extraCss: CSS,
    seo: { url: abs(TAPAHTUMAT_PATH), hreflangs: [], switchHref: pageHref('home', 'en') },
  });
}
