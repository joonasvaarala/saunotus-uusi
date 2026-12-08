// Joulun kuluttajien laskeutumissivu /joulu/ (Joonas 8.12.2026: "tee tuo sivu ja julkaise mutta älä näytä vielä etusivulla tai missään muualla linkkiä tuohon").
// Piilosivu: EI site.json pages -listassa → ei valikossa, ei footerissa, ei sitemap.xml:ssä, ei hreflang-vastineita. Mikään sivu ei linkitä tänne (tests/joulu-landing.test.mjs).
// EI noindex-merkintää: mainokset osoittavat sivulle (utm-linkit). Sivu on vain suomeksi; tekstit ovat staattisia (ei site-texts-avaimia), koska kyseessä on kampanjasivu
// jolla on vakioitu elinkaari (24.12. asti) eikä englanninkielistä vastinetta.
// Ostopainikkeet: yksi paikka, JOULU_BUY alla. Tarjouspaketit ovat piilotettuja (booking.gift_card_packages.listed=false) ja aukeavat osoitteella
// /lahjakortti/?paketti=<koodi> (booking/shop/src/gift.js). Hinnat tulee palvelimelta; tässä näytetyt hinnat tarkistetaan buildissa ja tuotannossa julkaisun yhteydessä.
// Lähde (attribuutio): analytics.js tallentaa utm-kentät välilehden ensimmäisellä latauksella (sessionStorage) ja kauppa liittää ne tilaukseen. Linkit aukeavat samassa välilehdessä;
// lisäksi pieni skripti kopioi sivun utm_*-parametrit ostolinkkeihin (varmistus, jos linkki avataan uuteen välilehteen).
import { layout } from './render.mjs';
import { jt } from './joulu-texts.mjs';
import { e, href, pageHref, abs, kb } from './lib.mjs';
import { PUBLISHED_GIFT_PACKAGES } from '../booking/shop/src/gift-offers.js';

export const JOULU_PATH = '/joulu/';
export const OFFER_ENDS = '24.12.';

// Yksi paikka: ostopaketit. code = booking.gift_card_packages.code (piilotetut: xmas26_*), price = näytettävä hinta, was = yliviivattu normaalihinta (vain tarjouskortit).
export const JOULU_BUY = {
  open: { gift: 'open' },                                                    // avoin lahjakortti: normaali lahjakorttisivu
  entry: { code: 'xmas26_entry_2', price: 58, base: 'entry_2' },             // normaalihinta, ei tarjousmerkintää
  peat: { code: 'xmas26_peat_mask_2', price: 79, was: 88, base: 'peat_mask_2' },   // joulutarjous
  arki: { code: 'xmas26_arkivuoro_2', price: 50 },                           // vain joulusivulta
  sauna: { slug: 'sipoonjoen-joulusauna', price: 59 },                       // varaus: /varaa/#/tuote/<slug>
};

const money = (n) => `${String(n).replace('.', ',')} €`;
const pkg = (code) => PUBLISHED_GIFT_PACKAGES.find((p) => p.code === code);
// Vartijat: normaalihinnat tulevat julkaistusta valikoimasta / kb:stä; jos ne muuttuvat, build kaatuu ja sivu tarkistetaan.
function assertPrices() {
  const open = pkg('open');
  if (open.min_amount !== 29 || open.max_amount !== 500) throw new Error(`joulusivu: avoin kortti ${open.min_amount}–${open.max_amount} €, sivulla 29–500 €`);
  for (const k of ['entry', 'peat']) {
    const b = pkg(JOULU_BUY[k].base), o = JOULU_BUY[k];
    if (+b.price !== +(o.was ?? o.price)) throw new Error(`joulusivu: ${b.code} normaalihinta ${b.price} €, sivulla ${o.was ?? o.price} €`);
  }
  const js = kb.products.find((p) => p.slug === JOULU_BUY.sauna.slug);
  if (!js || +js.price !== JOULU_BUY.sauna.price) throw new Error(`joulusivu: joulusauna ${js?.price} €, sivulla ${JOULU_BUY.sauna.price} €`);
}

const giftHref = (code) => `${pageHref('gift', 'fi')}${code ? `?paketti=${encodeURIComponent(code)}` : ''}#gift-app`;
const saunaHref = () => `${pageHref('book', 'fi')}#/tuote/${JOULU_BUY.sauna.slug}`;

// ---- kuvat (scripts/optimize-joulu.mjs) ----
const IMG = {
  hero: { w: 1600, h: 1068, widths: [640, 1024, 1600] },
  havut: { w: 1600, h: 1068, widths: [640, 1100] },
  'kortti-avoin': { w: 1200, h: 750, widths: [600, 1200] },
  'kortti-savusaunavuoro': { w: 1200, h: 750, widths: [600, 1200] },
  'kortti-turvenaamio': { w: 1200, h: 750, widths: [600, 1200] },
  'kortti-arkivuoro': { w: 1200, h: 750, widths: [600, 1200] },
};
const set = (id, ext) => IMG[id].widths.map((w) => `${href(`/img/joulu-${id}-${w}.${ext}`)} ${w}w`).join(', ');
const pic = (id, { alt, sizes, eager = false, cls = '' }) => {
  const m = IMG[id], last = m.widths[m.widths.length - 1];
  return `<picture><source type="image/avif" srcset="${set(id, 'avif')}" sizes="${sizes}"><source type="image/webp" srcset="${set(id, 'webp')}" sizes="${sizes}"><img${cls ? ` class="${cls}"` : ''} src="${href(`/img/joulu-${id}-${last}.webp`)}" width="${m.w}" height="${m.h}" alt="${alt}"${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async"></picture>`;
};

const CSS = `
.jl{--xmas:#5A1F1B;--xmas2:#7A2E27;--pine:#1F3026}
.jl .jl-eyebrow{font:600 11px/1 var(--label);letter-spacing:.2em;text-transform:uppercase;color:#E3C79A;margin:0 0 16px}
.jl-hero{position:relative;isolation:isolate;color:#fff;overflow:hidden;background:#15110d;min-height:min(60vw,640px);display:flex;align-items:flex-end}
.jl-hero picture,.jl-hero img{position:absolute;inset:0;width:100%;height:100%}
.jl-hero img{object-fit:cover;object-position:62% 55%;z-index:-2}
.jl-hero::after{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(90deg,rgba(12,7,5,.9) 0,rgba(12,7,5,.62) 46%,rgba(12,7,5,.08) 100%)}
.jl-snow{position:absolute;inset:0;z-index:0;pointer-events:none;opacity:.55;background-image:radial-gradient(2px 2px at 12% 18%,#fff 50%,transparent 52%),radial-gradient(1.5px 1.5px at 28% 62%,#fff 50%,transparent 52%),radial-gradient(2.5px 2.5px at 44% 30%,#fff 50%,transparent 52%),radial-gradient(1.5px 1.5px at 58% 78%,#fff 50%,transparent 52%),radial-gradient(2px 2px at 71% 22%,#fff 50%,transparent 52%),radial-gradient(1.5px 1.5px at 83% 58%,#fff 50%,transparent 52%),radial-gradient(2px 2px at 92% 12%,#fff 50%,transparent 52%),radial-gradient(1.5px 1.5px at 36% 86%,#fff 50%,transparent 52%),radial-gradient(2px 2px at 66% 48%,#fff 50%,transparent 52%),radial-gradient(1.5px 1.5px at 20% 40%,#fff 50%,transparent 52%)}
.jl-hero .wrap{position:relative;z-index:1}
.jl-hero-in{padding:72px 0 64px;max-width:36em}
.jl-hero h1{font:500 clamp(40px,6vw,68px)/1.06 var(--head);color:#fff;margin:0 0 .4em;max-width:16ch;text-wrap:balance}
.jl-hero p{font:400 18px/1.55 var(--body);color:#f3ece1;margin:0 0 1.3em;max-width:32em}
.jl-cta{display:flex;flex-wrap:wrap;gap:12px}
.jl .btn.ghost{background:transparent;border-color:rgba(227,199,154,.75);color:#fff}
.jl .btn.ghost:hover{background:rgba(227,199,154,.14);color:#fff}
.jl-deadline{background:var(--xmas);color:#FAF7F1;padding:14px 0;position:relative;font-size:16px;line-height:1.4}
.jl-deadline::before,.jl-deadline::after{content:"";position:absolute;left:0;right:0;height:3px;background:repeating-linear-gradient(90deg,#E3C79A 0 14px,transparent 14px 26px);opacity:.7}
.jl-deadline::before{top:0}.jl-deadline::after{bottom:0}
.jl-deadline .wrap{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 24px}
.jl-deadline strong{font:500 22px/1.2 var(--head);color:#E3C79A}
.jl-deadline .note{color:#f3d9b0;font-size:15px}
.jl .lead{margin:0 0 32px}
.jl-feat{display:grid;grid-template-columns:1.05fr .95fr;background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden;box-shadow:0 14px 34px rgba(63,53,44,.1)}
.jl-feat-img{position:relative;background:#2B3A30;display:flex;align-items:center}
.jl-feat-img picture,.jl-feat-img img{width:100%;height:100%;object-fit:cover}
.jl-ribbon{position:absolute;top:18px;left:18px;background:var(--xmas);color:#F6E3C2;font:600 11px/1 var(--label);letter-spacing:.14em;text-transform:uppercase;padding:10px 16px;border-radius:999px;border:1px solid rgba(227,199,154,.6);box-shadow:0 4px 10px rgba(0,0,0,.25)}
.jl-feat-body{padding:44px 44px 40px}
.jl-feat-body h3{font-size:clamp(30px,3.4vw,42px)}
.jl-kick{font:600 11px/1 var(--label);letter-spacing:.16em;text-transform:uppercase;color:var(--gold);margin:0 0 6px}
.jl-price{font:500 36px/1.1 var(--head);color:var(--ink);margin:6px 0 14px}
.jl-price small{font:400 15px/1 var(--body);color:var(--muted);margin-left:4px}
.jl-ticks{list-style:none;margin:0 0 24px;padding:0;display:grid;gap:8px}
.jl-ticks li{position:relative;padding-left:28px}
.jl-ticks li::before{content:"✦";position:absolute;left:0;top:0;color:var(--accent);font-size:16px}
.jl-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px;list-style:none;margin:0;padding:0}
.jl-card{position:relative;background:var(--card);border:1px solid var(--line);border-radius:var(--r);overflow:hidden;display:flex;flex-direction:column;box-shadow:0 8px 22px rgba(63,53,44,.07)}
.jl-card-img{background:#2B3A30;aspect-ratio:16/10;overflow:hidden}
.jl-card-img picture,.jl-card-img img{width:100%;height:100%;object-fit:cover}
.jl-card-body{padding:22px 22px 22px;display:flex;flex-direction:column;gap:8px;flex:1}
.jl-card h3{font-size:27px;margin:0}
.jl-card .off{font-size:14.5px;color:var(--muted);margin:0}
.jl-card .inc{font-size:17px;line-height:1.55;color:var(--text);margin:0}
.jl-card .btn{margin-top:auto;align-self:flex-start}
.jl-badge{position:absolute;top:16px;right:16px;z-index:2;background:linear-gradient(180deg,#7A2E27,#5A1F1B);color:#F6E3C2;border:1px solid rgba(227,199,154,.7);border-radius:999px;padding:8px 14px;font:600 11px/1 var(--label);letter-spacing:.16em;text-transform:uppercase;box-shadow:0 6px 14px rgba(0,0,0,.28)}
.jl-badge::before{content:"✦";margin-right:7px;color:#E3C79A}
.jl-badge.here{background:linear-gradient(180deg,#d1a56f,#a87b45);color:#1c1209;border-color:#a87b45}
.jl-badge.here::before{color:#1c1209}
.jl-prow{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 12px;margin:6px 0 2px}
.jl-prow .was{font:400 19px/1 var(--body);color:var(--muted);text-decoration:line-through;text-decoration-thickness:1.5px}
.jl-prow .now{font:500 36px/1 var(--head);color:var(--ink)}
.jl-prow .now.offer{color:var(--xmas)}
.jl-prow .per{font-size:15px;color:var(--muted)}
.jl-cond{margin:0 0 4px;padding:0;list-style:none;font-size:14.5px;display:grid;gap:4px}
.jl-cond li{position:relative;padding-left:20px}
.jl-cond li::before{content:"✦";position:absolute;left:0;top:0;color:var(--accent);font-size:12px}
.jl-valid{margin:0 0 28px;font:500 22px/1.2 var(--head);color:var(--xmas)}
.jl-valid::before{content:"✦";margin-right:8px;color:var(--accent)}
.jl-more{margin:26px 0 0;font-size:16px;color:var(--muted)}
.jl-dark{background:var(--pine);color:#e8e0d2;position:relative;overflow:hidden}
.jl-split{display:grid;grid-template-columns:1fr 1fr;gap:56px;align-items:center;position:relative;z-index:1}
.jl-split-img{border-radius:16px;overflow:hidden;box-shadow:0 18px 40px rgba(0,0,0,.35);border:1px solid rgba(227,199,154,.25)}
.jl-split-img picture,.jl-split-img img{width:100%;height:100%;object-fit:cover}
.jl-split-img img{aspect-ratio:4/3.4}
.jl-dark h2,.jl-cta-band h2{color:#fff}
.jl-dark p{color:#e2dccf}
.jl-facts{display:grid;grid-template-columns:repeat(2,1fr);gap:14px 24px;margin:22px 0;padding:18px 0;border-top:1px solid rgba(227,199,154,.3);border-bottom:1px solid rgba(227,199,154,.3)}
.jl-facts div{display:flex;flex-direction:column;gap:2px}
.jl-facts dt{font:600 11px/1.3 var(--label);letter-spacing:.16em;text-transform:uppercase;color:#E3C79A}
.jl-facts dd{margin:0;font:500 24px/1.25 var(--head);color:#fff}
.jl-dark .jl-ticks li::before{color:#E3C79A}
.jl-steps{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;list-style:none;margin:0;padding:0}
.jl-step{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:28px 26px}
.jl-step .num{font:500 42px/1 var(--head);color:var(--gold);display:block;margin-bottom:8px}
.jl-step h3{font-size:26px;margin:0 0 8px}
.jl-faq{border-top:1px solid var(--line)}
.jl-faq details{border-bottom:1px solid var(--line)}
.jl-faq summary{cursor:pointer;padding:16px 0;font:500 22px/1.3 var(--head);color:var(--ink);list-style:none}
.jl-faq summary::-webkit-details-marker{display:none}
.jl-faq details p{margin:0 0 16px;max-width:42em}
.jl-cta-band{background:linear-gradient(120deg,var(--xmas) 0,#3d1512 100%);color:#f3ece1;padding:64px 0}
.jl-cta-in{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:24px}
.jl-cta-in h2{margin:0}
@media (max-width:980px){.jl-cards{grid-template-columns:1fr}.jl-feat,.jl-split{grid-template-columns:1fr}.jl-feat-body{padding:28px 22px}.jl-split{gap:28px}.jl-steps{grid-template-columns:1fr}}
@media (max-width:899px){.jl-hero{min-height:min(125vw,520px)}.jl-hero::after{background:linear-gradient(180deg,rgba(8,6,4,.2) 0,rgba(8,6,4,.82) 70%)}.jl-hero-in{padding:48px 0 40px}}
@media (max-width:620px){.jl-ribbon{font-size:10px;top:12px;left:12px;padding:8px 12px}.jl-facts dd{font-size:21px}.jl-cta-band{padding:48px 0}.jl .section{padding:48px 0}}
`.replace(/\n/g, '');

// UTM-varmistus: kopioi sivun utm_*-parametrit [data-utm]-linkkeihin (ennen #-osaa, jotta kaupan #/-reitti säilyy).
const UTM_JS = `(function(){var q=new URLSearchParams(location.search),p=[];['utm_source','utm_medium','utm_campaign','utm_content','utm_term'].forEach(function(n){var v=q.get(n);if(v)p.push(n+'='+encodeURIComponent(v))});if(!p.length)return;document.querySelectorAll('a[data-utm]').forEach(function(a){var h=a.getAttribute('href'),i=h.indexOf('#'),b=i<0?h:h.slice(0,i),t=i<0?'':h.slice(i);a.setAttribute('href',b+(b.indexOf('?')<0?'?':'&')+p.join('&')+t)})})();`;

const buy = (url, label, cls = '') => `<a class="btn${cls ? ' ' + cls : ''}" href="${e(url)}" data-utm>${label}</a>`;   // label = jt(): jo HTML-suojattu
// Sivuteksti (src/joulu-texts.mjs): HTML-suojattu; hinnat {{var:…}}-paikkamerkkeihin koodista.
const T = (k, vars = null) => jt(`page.joulu.${k}`, e, vars);
// Attribuutit (title, meta, og:alt): ilman merkintöjä, layout suojaa HTML:n.
// Monirivinen teksti (rivinvaihto \n kannassa): jokainen rivi erikseen avaimella, välissä <br>.
const TL = (k) => jt(`page.joulu.${k}`, e, null, { lines: true });
const raw = (key) => jt(key, (x) => x).replace(/\uE000\d+\uE001|[\uE000-\uE002]/g, '');

export function jouluBody() {
  assertPrices();
  const { open, entry, peat, arki } = JOULU_BUY;
  const sizesCard = '(min-width:981px) 380px, (min-width:621px) 90vw, 92vw';
  const hero = `<section class="jl-hero">${pic('hero', { alt: T('hero.alt'), sizes: '100vw', eager: true })}<div class="jl-snow" aria-hidden="true"></div>
<div class="wrap"><div class="jl-hero-in"><p class="jl-eyebrow">${T('hero.eyebrow')}</p><h1>${T('hero.title')}</h1>
<p>${T('hero.text')}</p>
<div class="jl-cta"><a class="btn gold" href="#lahjakortit">${T('hero.cta_gift')}</a><a class="btn ghost" href="#joulusauna">${T('hero.cta_sauna')}</a></div></div></div></section>`;
  const deadline = `<div class="jl-deadline"><div class="wrap"><span><strong>${T('deadline.strong')}</strong> ${T('deadline.text')}</span><span class="note">${T('deadline.note')}</span></div></div>`;
  const feat = `<section class="section" id="lahjakortit"><div class="wrap"><p class="kicker">${T('gifts.kicker')}</p><h2 class="sec-title">${T('gifts.title')}</h2>
<p class="lead">${T('gifts.lead')}</p>
<div class="jl-feat"><div class="jl-feat-img">${pic('kortti-avoin', { alt: T('open.alt'), sizes: '(min-width:981px) 600px, 100vw' })}<span class="jl-ribbon">${T('open.ribbon')}</span></div>
<div class="jl-feat-body"><p class="jl-kick">${T('open.kicker')}</p><h3>${T('open.title')}</h3>
<p>${T('open.text')}</p>
<p class="jl-price">${money(pkg('open').min_amount)}–${money(pkg('open').max_amount)} <small>${T('open.choose')}</small></p>
<ul class="jl-ticks"><li>${T('open.tick1')}</li><li>${T('open.tick2')}</li><li>${T('open.tick3')}</li></ul>
${buy(giftHref(null), T('open.cta'))}</div></div></div></section>`;
  const cardArki = `<li class="jl-card" data-gift-code="${arki.code}"><span class="jl-badge here">${T('arki.badge')}</span><div class="jl-card-img">${pic('kortti-arkivuoro', { alt: T('arki.alt'), sizes: sizesCard })}</div>
<div class="jl-card-body"><p class="jl-kick">${T('arki.kicker')}</p><h3>${T('arki.title')}</h3><p class="off">${T('arki.text')}</p>
<p class="jl-prow"><span class="now offer">${money(arki.price)}</span> <span class="per">${T('price.per2')}</span></p>
<ul class="jl-cond"><li>${T('arki.cond1')}</li><li>${T('arki.cond2')}</li><li>${T('arki.cond3')}</li><li>${T('arki.cond4')}</li></ul>
${buy(giftHref(arki.code), T('arki.cta'), 'gold')}</div></li>`;
  const cardEntry = `<li class="jl-card" data-gift-code="${entry.code}"><div class="jl-card-img">${pic('kortti-savusaunavuoro', { alt: T('entry.alt'), sizes: sizesCard })}</div>
<div class="jl-card-body"><p class="jl-kick">${T('entry.kicker')}</p><h3>${T('entry.title')}</h3><p class="off">${T('entry.text')}</p>
<p class="jl-prow"><span class="now">${money(entry.price)}</span> <span class="per">${T('price.per2')}</span></p>
${buy(giftHref(entry.code), T('entry.cta'))}</div></li>`;
  const cardPeat = `<li class="jl-card" data-gift-code="${peat.code}"><span class="jl-badge">${T('peat.badge')}</span><div class="jl-card-img">${pic('kortti-turvenaamio', { alt: T('peat.alt'), sizes: sizesCard })}</div>
<div class="jl-card-body"><p class="jl-kick">${T('peat.kicker')}</p><h3>${T('peat.title')}</h3><p class="inc">${T('peat.includes')}</p>
<p class="jl-prow"><span class="was"><span class="sr">${T('price.normal')} </span>${money(peat.was)}</span> <span class="now offer"><span class="sr">${T('peat.badge')} </span>${money(peat.price)}</span> <span class="per">${T('price.per2')}</span></p>
${buy(giftHref(peat.code), T('peat.cta'))}</div></li>`;
  const pairs = `<section class="section tint" id="kahdelle"><div class="wrap"><p class="kicker">${T('pairs.kicker')}</p><h2 class="sec-title">${T('pairs.title')}</h2>
<p class="lead">${T('pairs.lead')}</p>
<p class="jl-valid">${T('pairs.valid')}</p>
<ul class="jl-cards">${cardArki}${cardEntry}${cardPeat}</ul>
<p class="jl-more">${T('more.label')} <a href="${e(pageHref('gift', 'fi', 'paketit'))}">${T('more.treatment', { price: money(pkg('sauna_treatment_2').price) })}</a> · <a href="${e(pageHref('gift', 'fi', 'paketit'))}">${T('more.saunotus', { price: money(pkg('saunotus_2').price) })}</a></p></div></section>`;
  const sauna = `<section class="section jl-dark" id="joulusauna"><div class="wrap jl-split"><div class="jl-split-img">${pic('havut', { alt: T('sauna.alt'), sizes: '(min-width:981px) 540px, 92vw' })}</div>
<div><p class="jl-eyebrow">${T('sauna.eyebrow')}</p><h2 class="sec-title">${T('sauna.title')}</h2>
<p>${T('sauna.text')}</p>
<dl class="jl-facts"><div><dt>${T('sauna.fact_when')}</dt><dd>${TL('sauna.fact_when_value')}</dd></div><div><dt>${T('sauna.fact_price')}</dt><dd>${money(JOULU_BUY.sauna.price)} ${T('sauna.fact_price_unit')}</dd></div><div><dt>${T('sauna.fact_duration')}</dt><dd>${T('sauna.fact_duration_value')}</dd></div><div><dt>${T('sauna.fact_age')}</dt><dd>${T('sauna.fact_age_value')}</dd></div></dl>
<ul class="jl-ticks"><li>${T('sauna.tick1')}</li><li>${T('sauna.tick2')}</li><li>${T('sauna.tick3')}</li><li>${T('sauna.tick4')}</li></ul>
${buy(saunaHref(), T('sauna.cta'), 'gold')}</div></div></section>`;
  const steps = `<section class="section" id="viimehetki"><div class="wrap"><p class="kicker">${T('steps.kicker')}</p><h2 class="sec-title">${T('steps.title')}</h2>
<ol class="jl-steps"><li class="jl-step"><span class="num">1</span><h3>${T('steps.s1_title')}</h3><p>${T('steps.s1_text', { min: money(pkg('open').min_amount), max: money(pkg('open').max_amount) })}</p></li>
<li class="jl-step"><span class="num">2</span><h3>${T('steps.s2_title')}</h3><p>${T('steps.s2_text')}</p></li>
<li class="jl-step"><span class="num">3</span><h3>${T('steps.s3_title')}</h3><p>${T('steps.s3_text')}</p></li></ol></div></section>`;
  const faq = [1, 2, 3, 4, 5, 6].map((n) => [T(`faq.q${n}`), T(`faq.a${n}`)]);
  const faqHtml = `<section class="section" id="ukk" style="padding-top:0"><div class="wrap" style="max-width:820px"><p class="kicker">${T('faq.kicker')}</p><h2 class="sec-title">${T('faq.title')}</h2><div class="jl-faq">${faq.map(([q, a], i) => `<details${i === 0 ? ' open' : ''}><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></div></section>`;
  const band = `<section class="jl-cta-band"><div class="wrap jl-cta-in"><div><p class="jl-eyebrow">${T('band.eyebrow')}</p><h2 class="sec-title">${T('band.title')}</h2></div>
<div class="jl-cta">${buy(giftHref(null), T('band.cta_gift'), 'gold')}${buy(saunaHref(), T('band.cta_sauna'), 'ghost')}</div></div></section>`;
  return `<div class="jl">${hero}${deadline}${feat}${pairs}${sauna}${steps}${faqHtml}${band}</div><script>${UTM_JS}</script>`;
}

export function joulu() {
  const lang = 'fi';
  const meta = { title: raw('seo.joulu.title'), description: raw('seo.joulu.description'), og: 'joulu' };
  const preload = `<link rel="preload" as="image" type="image/avif" imagesrcset="${set('hero', 'avif')}" imagesizes="100vw" fetchpriority="high">`;
  return layout({
    lang, key: 'gift', meta, body: jouluBody(), preload, extraCss: CSS,
    seo: {
      url: abs(JOULU_PATH), hreflangs: [], switchHref: pageHref('gift', 'en'), navCurrent: 'gift',
      ogImage: { url: abs('/img/og-joulu.jpg'), width: 1200, height: 630, alt: raw('seo.joulu.og_alt') },
    },
  });
}
