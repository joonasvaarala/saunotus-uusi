// Koulutussivut (Joonas 8.12.2026): /koulutus/ = Terve Löyly -saunottajakoulutus (FI, lähde saunakoulutus.fi), /training/ = Saunotus – sauna practitioner training (EN, lähde saunahealer.com).
// Oma kokonaisuus: oma ylätunniste ja alatunniste, sivuston fontit ja värimaailma, ei sivuston valikkoa. Myöhemmin domainit saunakoulutus.fi ja saunahealer.com ohjataan tänne.
// PIILOSSA HAKUKONEILTA, kunnes Joonas hyväksyy: aina <meta name="robots" content="noindex,nofollow">, robots.txt Disallow (scripts/build.mjs), ei site.pages-listassa
// → ei sitemap.xml:ssä, ei valikossa eikä footerissa, mikään muu sivu ei linkitä tänne (booking/tests/koulutus-sivut.test.mjs). hreflang vain näiden kahden sivun välillä.
// Ilmoittautuminen: nykyiset kauppalinkit (/varaa/#/tuote/<slug>, /en/book/#/tuote/<slug>), samat kuin saunakoulutus.fi:ssä ja saunahealer.comissa.
// Hinnat ja päivät: TRAINING_FACTS (yksi paikka, tarkistettu 8.12.2026 sivuilta ja kaupan tuotteista booking.products course_price / training_addons / saatavuus).
// Menneet päivät jätetään pois buildissa (julkaisupäivän mukaan).
import { kt, TRAINING_TEXTS } from './training-texts.mjs';
import { e, href, pageHref, abs } from './lib.mjs';
import { PHONE_DISPLAY_FI, PHONE_DISPLAY_EN, PHONE_TEL } from '../booking/shop/src/phone.js';

export const KOULUTUS_PATH = '/koulutus/';
export const TRAINING_PATH = '/training/';

// ---- faktat (yksi paikka) ----
export const TRAINING_FACTS = {
  fi: {
    slug: 'saunottajakoulutus-2027', price: 2400, deposit: 200,
    weekends: [['2027-01-22', '2027-01-24'], ['2027-03-05', '2027-03-07'], ['2027-04-16', '2027-04-18'], ['2027-05-21', '2027-05-23'], ['2027-08-13', '2027-08-15'], ['2027-09-03', '2027-09-05']],
  },
  en: {
    deposit: 200,
    intro: { slug: 'intro-course-saunotus-ritual-foundations', price: 890, single: 200, dates: [['2026-11-23', '2026-11-25'], ['2027-04-19', '2027-04-21']] },
    retreats: [
      { id: 'r1', slug: 'retreat-1-sauna-healing', price: 1500, dates: [['2026-11-30', '2026-12-04']], img: 'saunotus-selka' },
      { id: 'r2', slug: 'retreat-2-vihta-herbal-healing', price: 1500, dates: [['2027-02-08', '2027-02-12']], img: 'vihta-hoito' },
      { id: 'r3', slug: 'retreat-3-forest-sauna-ceremony', price: 1500, dates: [['2027-06-07', '2027-06-11']], img: 'hunaja' },
    ],
    apprenticeship: 500, retreatSingle: 200,
    full: { slug: 'full-training-15-days-in-one-go', price: 4200, single: 500, dates: [[['2026-11-30', '2026-12-04'], ['2026-12-07', '2026-12-13']], [['2027-02-08', '2027-02-12'], ['2027-02-15', '2027-02-21']], [['2027-06-07', '2027-06-11'], ['2027-06-14', '2027-06-20']]] },
  },
  contact: { email: 'savusauna@saunotus.fi', phoneFi: PHONE_DISPLAY_FI, phoneEn: PHONE_DISPLAY_EN, tel: PHONE_TEL, street: 'Hindsbyntie 124', postal: '04130 Sipoo', maps: 'https://maps.google.com/?q=Hindsbyntie+124,+04130+Sipoo' },
};

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });   // YYYY-MM-DD Helsingin aikaa
// Varattavissa = alkaa tänään tai myöhemmin (jo alkanut kurssi jätetään pois). Kaksiviikkoinen: alkupäivä = ensimmäisen viikon alku.
const upcoming = (ranges, now = today()) => ranges.filter((r) => (Array.isArray(r[0]) ? r[0][0] : r[0]) >= now);
const money = (n, lang) => (lang === 'fi' ? `${n} €` : `€${Number(n).toLocaleString('en-GB')}`);
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const p3 = (s) => s.split('-').map(Number);
export function fiRange([a, b]) {
  const [y1, m1, d1] = p3(a), [y2, m2, d2] = p3(b);
  return m1 === m2 && y1 === y2 ? `${d1}.–${d2}.${m2}.${y2}` : `${d1}.${m1}.–${d2}.${m2}.${y2}`;
}
export function enRange([a, b], { year = true } = {}) {
  const [y1, m1, d1] = p3(a), [y2, m2, d2] = p3(b);
  if (m1 === m2 && y1 === y2) return `${d1}–${d2} ${MONTHS_EN[m2 - 1]}${year ? ` ${y2}` : ''}`;
  return `${d1} ${MONTHS_EN[m1 - 1]} – ${d2} ${MONTHS_EN[m2 - 1]}${year ? ` ${y2}` : ''}`;
}
const enDouble = (two) => {
  const [[a1, b1], [a2, b2]] = two, [, m1] = p3(a1), [y2, m2] = p3(b2);
  return p3(b1)[1] === m1 && p3(a2)[1] === m2 && m1 === m2 ? `${p3(a1)[2]}–${p3(b1)[2]} + ${p3(a2)[2]}–${p3(b2)[2]} ${MONTHS_EN[m2 - 1]} ${y2}` : `${enRange(two[0], { year: false })} + ${enRange(two[1])}`;
};

export const bookHref = (lang, slug) => `${pageHref('book', lang)}#/tuote/${slug}`;
const mailHref = () => `mailto:${TRAINING_FACTS.contact.email}?subject=${encodeURIComponent(TRAINING_TEXTS['page.training.contact.mail_subject'])}`;

// ---- kuvat (public/img; uudet: scripts/optimize-koulutus.mjs) ----
const IMG = {
  'ovi-kaiverrus': { w: 1920, h: 1282, widths: [640, 1024, 1600, 1920] },
  rituaali: { w: 1536, h: 778, widths: [640, 1024, 1536] },
  'saunotus-selka': { w: 1920, h: 1281, widths: [480, 800, 1200, 1920] },
  syvasaunotus: { w: 1200, h: 801, widths: [480, 800, 1200] },
  hunaja: { w: 1200, h: 800, widths: [480, 800, 1200] },
  'vihta-hoito': { w: 1200, h: 801, widths: [480, 800, 1200] },
  saunotus: { w: 1920, h: 1281, widths: [480, 800, 1200, 1920] },
  'koulutus-hero-en': { w: 2200, h: 1467, widths: [640, 1024, 1600, 2200] },
  'koulutus-saunottaja': { w: 965, h: 1447, widths: [480, 965] },
  'koulutus-loyly': { w: 1000, h: 667, widths: [640, 1000] },
  'koulutus-eva': { w: 160, h: 160, widths: [160] },
};
const srcset = (id, ext) => IMG[id].widths.map((w) => `${href(`/img/${id}-${w}.${ext}`)} ${w}w`).join(', ');
export const imgIds = () => Object.keys(IMG);
function pic(id, { alt, sizes, eager = false, cls = '' }) {
  const m = IMG[id], last = m.widths[m.widths.length - 1];
  return `<picture${cls ? ` class="${cls}"` : ''}><source type="image/avif" srcset="${srcset(id, 'avif')}" sizes="${sizes}"><source type="image/webp" srcset="${srcset(id, 'webp')}" sizes="${sizes}"><img src="${href(`/img/${id}-${last}.webp`)}" width="${m.w}" height="${m.h}" alt="${alt}"${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async"></picture>`;
}

// ---- symbolit (inline SVG, currentColor) ----
const SVG = {
  sun: '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><circle cx="24" cy="24" r="19" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M24 5v38M5 24h38" stroke="currentColor" stroke-width="1.6"/><circle cx="24" cy="24" r="4" fill="currentColor"/></svg>',
  moon: '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M31 6a19 19 0 1 0 0 36 15 15 0 1 1 0-36z" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  knot: '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M14 14h20v20H14zM8 24c0-9 7-16 16-16M40 24c0 9-7 16-16 16M24 8c9 0 16 7 16 16M24 40c-9 0-16-7-16-16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 1l2.2 8.8L23 12l-8.8 2.2L12 23l-2.2-8.8L1 12l8.8-2.2z" fill="currentColor"/></svg>',
  leaf: '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path d="M24 44V14M24 22l-8-8M24 30l-10-9M24 22l8-8M24 30l10-9M24 38l-12-10M24 38l12-10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};
const orn = () => `<div class="kt-orn" aria-hidden="true"><span></span>${SVG.moon}${SVG.sun}${SVG.moon.replace('<svg ', '<svg class="flip" ')}<span></span></div>`;
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

const CSS = `
@font-face{font-family:"Cormorant Garamond";font-style:normal;font-weight:400 600;font-display:swap;src:url(${href('/fonts/CormorantGaramond-normal-400-600.woff2')}) format("woff2")}
@font-face{font-family:"Cormorant Garamond";font-style:italic;font-weight:400;font-display:swap;src:url(${href('/fonts/CormorantGaramond-italic-400.woff2')}) format("woff2")}
@font-face{font-family:"Lato";font-style:normal;font-weight:400;font-display:swap;src:url(${href('/fonts/Lato-normal-400.woff2')}) format("woff2")}
@font-face{font-family:"Lato";font-style:normal;font-weight:700;font-display:swap;src:url(${href('/fonts/Lato-normal-700.woff2')}) format("woff2")}
@font-face{font-family:"Montserrat";font-style:normal;font-weight:500 600;font-display:swap;src:url(${href('/fonts/Montserrat-normal-500.woff2')}) format("woff2")}
:root{--night:#0E0C0A;--smoke:#17130F;--moss:#141C17;--ember:#B9823F;--gold:#D6B27A;--gold2:#E9D3A8;--pale:#EDE4D3;--paper:#F4EFE7;--paper2:#EBE3D6;--ink:#2A241F;--text:#4A4037;--muted:#6E6155;--line:rgba(63,53,44,.16);--gl:rgba(214,178,122,.26);--head:"Cormorant Garamond",Georgia,"Times New Roman",serif;--label:"Montserrat",Arial,sans-serif;--body:"Lato",Arial,sans-serif;--w:1200px}
*,*::before,*::after{box-sizing:border-box}
html{scroll-behavior:smooth;-webkit-text-size-adjust:100%;scroll-padding-top:84px}
body{margin:0;background:var(--paper);color:var(--text);font:400 17px/1.7 var(--body);-webkit-font-smoothing:antialiased}
img,picture{display:block;max-width:100%}img{height:auto}
a{color:var(--ember);text-underline-offset:3px}
:focus-visible{outline:3px solid var(--gold);outline-offset:3px;border-radius:3px}
h1,h2,h3,h4{font-family:var(--head);font-weight:500;line-height:1.1;margin:0 0 .45em;color:var(--ink)}
p{margin:0 0 1em}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.skip{position:absolute;left:12px;top:-60px;background:var(--moss);color:#fff;padding:10px 16px;border-radius:6px;z-index:100}.skip:focus{top:10px}
.kt-w{width:min(100% - 40px,var(--w));margin-inline:auto}
.kt-sec{padding:clamp(64px,9vw,120px) 0;position:relative}
.kt-kick{font:600 11px/1.4 var(--label);letter-spacing:.28em;text-transform:uppercase;color:var(--ember);margin:0 0 18px;display:flex;align-items:center;gap:12px}
.kt-kick::before{content:"";width:28px;height:1px;background:currentColor;opacity:.7}
.kt-h2{font-size:clamp(34px,4.6vw,58px);letter-spacing:-.005em;max-width:20ch;text-wrap:balance}
.kt-lead{font-size:clamp(18px,1.6vw,20px);line-height:1.7;max-width:40em;color:var(--text)}
.kt-dark{background:var(--smoke);color:#D9CFBF}
.kt-dark h2,.kt-dark h3{color:#F5EDE0}.kt-dark .kt-lead,.kt-dark p{color:#D3C8B6}.kt-dark .kt-kick{color:var(--gold)}
.kt-moss{background:var(--moss)}
.kt-tex{position:relative}.kt-tex::before{content:"";position:absolute;inset:0;pointer-events:none;opacity:.07;background:url(${href('/img/koulutus-puukuvio.webp')}) center/900px auto repeat;filter:invert(1)}
.kt-tex>*{position:relative}
.kt-btn{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:50px;padding:0 28px;border-radius:999px;font:600 12px/1 var(--label);letter-spacing:.16em;text-transform:uppercase;text-decoration:none;border:1px solid transparent;transition:background .25s,color .25s,border-color .25s,transform .25s;white-space:nowrap}
.kt-btn.gold{background:linear-gradient(180deg,#DDB980,#B88A4E);color:#1B120A;border-color:#B88A4E;box-shadow:0 10px 30px rgba(185,130,63,.28)}
.kt-btn.gold:hover{background:#E9D3A8;color:#1B120A;transform:translateY(-1px)}
.kt-btn.line{border-color:rgba(233,211,168,.6);color:#F5EDE0;background:rgba(14,12,10,.25)}
.kt-btn.line:hover{background:#F5EDE0;color:var(--ink)}
.kt-btn.dark{background:var(--ink);color:#F5EDE0}.kt-btn.dark:hover{background:var(--ember);color:#fff}
.kt-btn.ghost{border-color:var(--ink);color:var(--ink)}.kt-btn.ghost:hover{background:var(--ink);color:#fff}
.kt-btn.sm{min-height:40px;padding:0 18px;font-size:11px}
/* ylätunniste */
.kt-hdr{position:sticky;top:0;z-index:50;background:rgba(14,12,10,.82);backdrop-filter:saturate(1.2) blur(12px);-webkit-backdrop-filter:saturate(1.2) blur(12px);border-bottom:1px solid rgba(214,178,122,.18);color:#EDE4D3}
.kt-hdr-in{display:flex;align-items:center;gap:22px;min-height:68px}
.kt-brand{display:flex;align-items:center;gap:12px;text-decoration:none;color:#F5EDE0;margin-right:auto}
.kt-brand svg{width:34px;height:34px;color:var(--gold);flex:none}
.kt-brand b{display:block;font:500 25px/1 var(--head);letter-spacing:.02em}
.kt-brand small{display:block;font:600 9.5px/1.4 var(--label);letter-spacing:.3em;text-transform:uppercase;color:var(--gold);margin-top:4px}
.kt-nav{display:flex;gap:26px}
.kt-nav a{color:#D9CFBF;text-decoration:none;font:500 11.5px/1 var(--label);letter-spacing:.16em;text-transform:uppercase;padding:8px 0;border-bottom:1px solid transparent}
.kt-nav a:hover{color:#fff;border-color:var(--gold)}
.kt-lang{color:#D9CFBF;font:500 11.5px/1 var(--label);letter-spacing:.12em;text-decoration:none;padding:8px 0}
.kt-lang:hover{color:#fff}
/* hero */
.kt-hero{position:relative;isolation:isolate;min-height:min(94vh,900px);display:flex;align-items:flex-end;color:#F5EDE0;overflow:hidden;background:var(--night)}
.kt-hero>picture,.kt-hero>picture img{position:absolute;inset:0;width:100%;height:100%;z-index:-3}
.kt-hero>picture img{object-fit:cover;filter:brightness(.78) saturate(.92) contrast(1.05)}
.kt-hero::before{content:"";position:absolute;inset:0;z-index:-2;background:linear-gradient(90deg,rgba(14,12,10,.9) 0,rgba(14,12,10,.62) 42%,rgba(14,12,10,.12) 78%),linear-gradient(0deg,rgba(14,12,10,.97) 0,rgba(14,12,10,.5) 34%,rgba(14,12,10,0) 62%),radial-gradient(140% 100% at 80% 20%,transparent 40%,rgba(14,12,10,.6) 100%)}
.kt-mist{position:absolute;inset:-20%;z-index:-1;pointer-events:none;background:radial-gradient(40% 30% at 30% 60%,rgba(237,228,211,.10),transparent 70%),radial-gradient(35% 25% at 70% 40%,rgba(237,228,211,.07),transparent 70%);animation:kt-drift 26s ease-in-out infinite alternate}
@keyframes kt-drift{from{transform:translate3d(-3%,2%,0) scale(1)}to{transform:translate3d(4%,-3%,0) scale(1.08)}}
.kt-hero-in{padding:120px 0 72px}
.kt-eyebrow{font:600 11px/1.5 var(--label);letter-spacing:.3em;text-transform:uppercase;color:var(--gold);margin:0 0 22px}
.kt-hero h1{color:#F7F0E4;font-size:clamp(64px,11vw,148px);line-height:.92;letter-spacing:-.015em;margin:0;font-weight:400}
.kt-hero h1.long{font-size:clamp(46px,7.4vw,104px);line-height:.98;max-width:13ch}
.kt-sub{display:block;font:italic 400 clamp(26px,3.4vw,44px)/1.1 var(--head);color:var(--gold2);margin:.15em 0 0;letter-spacing:.01em}
.kt-hero p.t{font-size:clamp(17px,1.6vw,20px);line-height:1.65;color:#E4DACA;max-width:34em;margin:26px 0 30px}
.kt-cta{display:flex;flex-wrap:wrap;gap:12px}
.kt-facts{display:flex;flex-wrap:wrap;gap:0;margin:52px 0 0;padding:0;list-style:none;border-top:1px solid rgba(214,178,122,.3)}
.kt-facts li{padding:18px 28px 0 0;margin-right:28px;font:500 12px/1.5 var(--label);letter-spacing:.14em;text-transform:uppercase;color:#E9DFCF;position:relative}
.kt-facts li+li::before{content:"";position:absolute;left:-28px;top:22px;width:5px;height:5px;border-radius:50%;background:var(--gold);opacity:.8}
.kt-facts li+li{padding-left:0}
/* koriste */
.kt-orn{display:flex;align-items:center;justify-content:center;gap:14px;color:var(--ember);margin:0 auto;max-width:420px}
.kt-orn span{flex:1;height:1px;background:linear-gradient(90deg,transparent,currentColor,transparent);opacity:.55}
.kt-orn svg{width:22px;height:22px}.kt-orn svg:nth-of-type(2){width:30px;height:30px}.kt-orn svg.flip{transform:scaleX(-1)}
.kt-dark .kt-orn{color:var(--gold)}
/* esittely */
.kt-intro{display:grid;grid-template-columns:1.1fr .9fr;gap:clamp(40px,7vw,110px);align-items:center}
.kt-intro .txt p{font-size:18.5px;line-height:1.8}
.kt-intro .txt p:first-of-type::first-letter{float:left;font:400 84px/.8 var(--head);color:var(--ember);padding:8px 12px 0 0}
.kt-frame{position:relative;max-width:440px;justify-self:center}
.kt-frame::before{content:"";position:absolute;inset:-18px 18px 18px -18px;border:1px solid var(--ember);opacity:.55;border-radius:220px 220px 6px 6px}
.kt-frame picture,.kt-frame img{border-radius:220px 220px 6px 6px;overflow:hidden;width:100%;aspect-ratio:2/3;object-fit:cover}
.kt-quote{font:italic 400 clamp(24px,2.6vw,32px)/1.35 var(--head);color:var(--ink);margin:34px 0 0;padding-left:26px;border-left:1px solid var(--ember)}
/* polku */
.kt-path{list-style:none;margin:56px 0 0;padding:0;display:grid;grid-template-columns:repeat(4,1fr);gap:28px;position:relative;counter-reset:s}
.kt-path::before{content:"";position:absolute;left:0;right:0;top:34px;height:1px;background:linear-gradient(90deg,transparent,var(--gold) 12%,var(--gold) 88%,transparent);opacity:.45}
.kt-path li{position:relative}
.kt-path .n{display:grid;place-items:center;width:68px;height:68px;border-radius:50%;border:1px solid var(--gold);background:var(--smoke);font:400 28px/1 var(--head);color:var(--gold2);margin-bottom:26px;box-shadow:0 0 0 8px var(--smoke),0 0 40px rgba(214,178,122,.18)}
.kt-path h3{font-size:27px;margin-bottom:.35em}
.kt-path p{font-size:16px;line-height:1.7;margin:0}
/* aikataulu */
.kt-sched{display:grid;grid-template-columns:1.35fr .65fr;gap:clamp(32px,5vw,72px);margin-top:48px;align-items:start}
.kt-dates{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
.kt-dates li{background:#FBF8F2;border:1px solid var(--line);border-radius:14px;padding:22px 22px 20px;position:relative;overflow:hidden}
.kt-dates li::after{content:attr(data-n);position:absolute;right:14px;top:6px;font:400 54px/1 var(--head);color:var(--ember);opacity:.14}
.kt-dates .m{font:600 10.5px/1 var(--label);letter-spacing:.2em;text-transform:uppercase;color:var(--ember);display:block;margin-bottom:12px}
.kt-dates .d{font:500 30px/1.05 var(--head);color:var(--ink);display:block}
.kt-dates .w{font-size:14px;color:var(--muted)}
.kt-rhythm{background:var(--smoke);color:#DCD2C2;border-radius:18px;padding:30px 30px 26px;position:relative;overflow:hidden}
.kt-rhythm h3{color:#F5EDE0;font-size:28px}
.kt-rhythm dl{margin:0;display:grid;gap:14px}
.kt-rhythm div{display:grid;grid-template-columns:1fr auto;gap:2px 14px;padding-bottom:14px;border-bottom:1px solid rgba(214,178,122,.2)}
.kt-rhythm div:last-child{border:0;padding-bottom:0}
.kt-rhythm dt{font:600 11px/1.5 var(--label);letter-spacing:.18em;text-transform:uppercase;color:var(--gold)}
.kt-rhythm dd{margin:0;font:500 22px/1.2 var(--head);color:#F5EDE0;text-align:right}
.kt-rhythm .note{grid-column:1/-1;font-size:14.5px;color:#BFB3A1}
.kt-swap{margin:22px 0 0;font-size:15.5px;color:var(--muted);display:flex;gap:12px}
.kt-swap svg{width:20px;height:20px;flex:none;color:var(--ember);margin-top:4px}
/* sisältö */
.kt-content{display:grid;grid-template-columns:.8fr 1.2fr;gap:clamp(36px,6vw,90px);margin-top:52px;align-items:start}
.kt-stack{position:sticky;top:100px;display:grid;gap:16px}
.kt-stack picture,.kt-stack img{border-radius:14px;overflow:hidden;width:100%;object-fit:cover}
.kt-stack .a img{aspect-ratio:4/3.1}.kt-stack .b{width:78%;justify-self:end;margin-top:-70px;border:6px solid var(--paper);border-radius:18px;box-shadow:0 24px 50px rgba(30,22,14,.25)}
.kt-wk{list-style:none;margin:0;padding:0}
.kt-wk>li{display:grid;grid-template-columns:76px 1fr;gap:0 18px;padding:30px 0;border-top:1px solid var(--line)}
.kt-wk>li:last-child{border-bottom:1px solid var(--line)}
.kt-wk .r{font:400 46px/1 var(--head);color:var(--ember);opacity:.85}
.kt-wk .l{font:600 10.5px/1.4 var(--label);letter-spacing:.2em;text-transform:uppercase;color:var(--muted);margin:0 0 8px}
.kt-wk h3{font-size:clamp(25px,2.4vw,31px);margin:0 0 12px}
.kt-wk ul{margin:0;padding:0;list-style:none;display:grid;gap:6px}
.kt-wk ul li{position:relative;padding-left:22px;font-size:16.5px}
.kt-wk ul li::before{content:"";position:absolute;left:2px;top:.72em;width:7px;height:7px;border:1px solid var(--ember);transform:rotate(45deg)}
/* hinta */
.kt-price>*,.kt-offer>*,.kt-sched>*,.kt-content>*{min-width:0}
.kt-price{display:grid;grid-template-columns:1fr 1fr;gap:clamp(28px,4vw,56px);margin-top:46px;align-items:stretch}
.kt-pcard{border:1px solid rgba(214,178,122,.35);border-radius:22px;padding:clamp(28px,4vw,46px);background:linear-gradient(160deg,rgba(214,178,122,.08),rgba(214,178,122,0) 60%)}
.kt-amount{font:400 clamp(64px,8vw,104px)/1 var(--head);color:#F7F0E4;margin:0 0 6px;letter-spacing:-.01em}
.kt-amount small{font:500 13px/1 var(--label);letter-spacing:.18em;text-transform:uppercase;color:var(--gold);margin-left:10px;vertical-align:middle}
.kt-ticks{list-style:none;margin:20px 0 22px;padding:0;display:grid;gap:10px}
.kt-ticks li{position:relative;padding-left:30px}
.kt-ticks li svg{position:absolute;left:0;top:.32em;width:15px;height:15px;color:var(--gold)}
.kt-pcard .small{font-size:15px;color:#B9AD9B}
.kt-terms{border-radius:22px;padding:clamp(28px,4vw,46px);background:rgba(255,255,255,.035);border:1px solid rgba(214,178,122,.16)}
.kt-terms h3{font-size:28px}
.kt-terms ul{margin:0 0 18px;padding-left:1.1em;display:grid;gap:8px;font-size:15.5px}
.kt-terms a{color:var(--gold2)}
/* kouluttajat */
.kt-team{display:grid;grid-template-columns:repeat(2,1fr);gap:22px;margin-top:48px}
.kt-person{background:#FBF8F2;border:1px solid var(--line);border-radius:18px;padding:30px 30px 26px;display:grid;grid-template-columns:84px 1fr;gap:6px 22px;align-items:start}
.kt-mono{grid-row:span 3;width:84px;height:84px;border-radius:50%;display:grid;place-items:center;border:1px solid var(--ember);color:var(--ember);font:400 34px/1 var(--head);position:relative;background:radial-gradient(circle,rgba(185,130,63,.08),transparent 70%)}
.kt-mono::after{content:"";position:absolute;inset:6px;border-radius:50%;border:1px dashed rgba(185,130,63,.4)}
.kt-person h3{font-size:30px;margin:4px 0 0}
.kt-role{font:600 10.5px/1.5 var(--label);letter-spacing:.18em;text-transform:uppercase;color:var(--ember);margin:0 0 10px}
.kt-person p{font-size:16px;line-height:1.7;margin:0 0 .7em}
.kt-person .links{grid-column:2;display:flex;flex-wrap:wrap;gap:6px 16px;font-size:14px}
/* paikka */
.kt-info{display:grid;grid-template-columns:repeat(4,1fr);gap:18px;margin-top:44px}
.kt-info>div{padding:26px 24px;border-radius:16px;background:#FBF8F2;border:1px solid var(--line)}
.kt-info svg{width:30px;height:30px;color:var(--ember);margin-bottom:12px}
.kt-info h3{font-size:24px;margin-bottom:.3em}
.kt-info p{font-size:15.5px;line-height:1.65;margin:0}
.kt-info.six{grid-template-columns:repeat(3,1fr)}
/* ukk */
.kt-faq{max-width:860px;margin:40px auto 0}
.kt-faq details{border-top:1px solid var(--line)}.kt-faq details:last-child{border-bottom:1px solid var(--line)}
.kt-faq summary{cursor:pointer;list-style:none;padding:22px 44px 22px 0;font:500 clamp(21px,2vw,25px)/1.3 var(--head);color:var(--ink);position:relative}
.kt-faq summary::-webkit-details-marker{display:none}
.kt-faq summary::after{content:"";position:absolute;right:8px;top:50%;width:12px;height:12px;border-right:1px solid var(--ember);border-bottom:1px solid var(--ember);transform:translateY(-70%) rotate(45deg);transition:transform .25s}
.kt-faq details[open] summary::after{transform:translateY(-30%) rotate(225deg)}
.kt-faq details p{margin:0 0 22px;max-width:46em;font-size:16.5px}
.kt-dark .kt-faq details{border-color:rgba(214,178,122,.22)}.kt-dark .kt-faq summary{color:#F5EDE0}.kt-dark .kt-faq summary::after{border-color:var(--gold)}
/* lopetus */
.kt-band{position:relative;isolation:isolate;overflow:hidden;color:#F5EDE0;text-align:center;padding:clamp(90px,12vw,160px) 0}
.kt-band>picture,.kt-band>picture img{position:absolute;inset:0;width:100%;height:100%;z-index:-2;object-fit:cover}
.kt-band::before{content:"";position:absolute;inset:0;z-index:-1;background:radial-gradient(80% 90% at 50% 50%,rgba(14,12,10,.55),rgba(14,12,10,.92))}
.kt-band h2{color:#F7F0E4;font-size:clamp(36px,5vw,64px);max-width:18ch;margin:22px auto 16px;text-wrap:balance}
.kt-band p{color:#E4DACA;max-width:36em;margin:0 auto 30px}
.kt-band .kt-cta{justify-content:center}
.kt-contact{display:flex;flex-wrap:wrap;justify-content:center;gap:8px 28px;margin:34px 0 0;padding:0;list-style:none;font-size:15px}
.kt-contact a{color:#F5EDE0;text-decoration:none;border-bottom:1px solid rgba(214,178,122,.5)}
.kt-ftr{background:var(--night);color:#9F9483;font-size:14px;padding:34px 0}
.kt-ftr .kt-w{display:flex;flex-wrap:wrap;gap:10px 28px;align-items:center;justify-content:space-between}
.kt-ftr a{color:#D9CFBF}
/* EN: polut, kortit */
.kt-what{display:grid;grid-template-columns:1fr 1fr;gap:clamp(40px,6vw,96px);align-items:center}
.kt-what .img{position:relative}
.kt-what .img picture,.kt-what .img img{border-radius:18px;overflow:hidden;width:100%;aspect-ratio:4/3.3;object-fit:cover}
.kt-what .img::after{content:"";position:absolute;inset:16px;border:1px solid rgba(233,211,168,.55);border-radius:12px;pointer-events:none}
.kt-paths{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:52px;list-style:none;padding:0}
.kt-paths li{border:1px solid rgba(214,178,122,.3);border-radius:20px;padding:34px 30px 30px;display:flex;flex-direction:column;background:linear-gradient(170deg,rgba(214,178,122,.07),transparent 55%);position:relative}
.kt-paths li svg{width:40px;height:40px;color:var(--gold);margin-bottom:22px}
.kt-paths .tag{font:600 10.5px/1.4 var(--label);letter-spacing:.2em;text-transform:uppercase;color:var(--gold);margin:0 0 8px}
.kt-paths h3{font-size:34px}
.kt-paths p{font-size:16px}
.kt-paths .pr{margin-top:auto;padding-top:18px;border-top:1px solid rgba(214,178,122,.22);display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.kt-paths .pr b{font:400 34px/1 var(--head);color:#F7F0E4}
.kt-paths .pr a{font:600 11px/1 var(--label);letter-spacing:.16em;text-transform:uppercase;color:var(--gold2);text-decoration:none}
.kt-how{margin:40px 0 0;display:grid;grid-template-columns:auto 1fr;gap:22px;align-items:start;max-width:960px}
.kt-how svg{width:34px;height:34px;color:var(--gold)}
.kt-how h3{font-size:26px;margin:0 0 6px}.kt-how p{margin:0;font-size:16px}
.kt-testi{display:grid;grid-template-columns:auto 1fr;gap:36px;align-items:center;max-width:980px;margin:0 auto}
.kt-testi picture,.kt-testi img{width:120px;height:120px;border-radius:50%;object-fit:cover;border:1px solid var(--ember);padding:5px}
.kt-testi blockquote{margin:0;font:italic 400 clamp(22px,2.4vw,30px)/1.45 var(--head);color:var(--ink)}
.kt-testi blockquote p{margin:0 0 .6em}
.kt-testi cite{font:600 11px/1 var(--label);letter-spacing:.2em;text-transform:uppercase;color:var(--ember);font-style:normal}
.kt-offer{display:grid;grid-template-columns:1.1fr .9fr;gap:0;border-radius:22px;overflow:hidden;background:#FBF8F2;border:1px solid var(--line);margin-top:44px;box-shadow:0 30px 60px rgba(30,22,14,.08)}
.kt-offer .body{padding:clamp(28px,4vw,48px)}
.kt-offer .side{background:var(--smoke);color:#DCD2C2;padding:clamp(28px,4vw,44px);display:flex;flex-direction:column;gap:18px}
.kt-offer .side h4{font:600 11px/1.4 var(--label);letter-spacing:.2em;text-transform:uppercase;color:var(--gold);margin:0}
.kt-offer .lbl{font:600 11px/1.4 var(--label);letter-spacing:.24em;text-transform:uppercase;color:var(--ember);margin:0 0 10px}
.kt-offer h3{font-size:clamp(30px,3.2vw,42px)}
.kt-when{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.kt-when li{font:500 24px/1.25 var(--head);color:#F5EDE0;display:flex;gap:12px;align-items:center}
.kt-when li svg{width:14px;height:14px;color:var(--gold);flex:none}
.kt-big{font:400 60px/1 var(--head);color:#F7F0E4}
.kt-side-note{font-size:14.5px;color:#B9AD9B;margin:0}
.kt-learn{list-style:none;margin:0 0 6px;padding:0;display:grid;gap:8px}
.kt-learn li{position:relative;padding-left:24px}
.kt-learn li::before{content:"";position:absolute;left:3px;top:.7em;width:7px;height:7px;border:1px solid var(--ember);transform:rotate(45deg)}
.kt-inc{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 0;padding:0;list-style:none}
.kt-inc li{font:500 11px/1 var(--label);letter-spacing:.12em;text-transform:uppercase;padding:9px 13px;border-radius:999px;border:1px solid var(--line);color:var(--text)}
.kt-retreats{display:grid;grid-template-columns:repeat(3,1fr);gap:22px;margin-top:40px;list-style:none;padding:0}
.kt-retreats>li{background:#FBF8F2;border:1px solid var(--line);border-radius:20px;overflow:hidden;display:flex;flex-direction:column}
.kt-retreats .img picture,.kt-retreats .img img{width:100%;aspect-ratio:16/10;object-fit:cover}
.kt-retreats .b{padding:26px 26px 24px;display:flex;flex-direction:column;flex:1}
.kt-retreats .tag{font:600 10.5px/1.4 var(--label);letter-spacing:.2em;text-transform:uppercase;color:var(--ember);margin:0 0 6px}
.kt-retreats h3{font-size:31px;margin:0 0 6px}
.kt-retreats .sub{font-style:italic;font-family:var(--head);font-size:20px;color:var(--muted);margin:0 0 14px}
.kt-retreats .kt-learn{font-size:15.5px;margin-bottom:18px}
.kt-retreats .foot{margin-top:auto;padding-top:18px;border-top:1px solid var(--line);display:grid;gap:14px}
.kt-retreats .when{font:500 22px/1.2 var(--head);color:var(--ink)}
.kt-retreats .when.tba{font:italic 400 18px/1.4 var(--head);color:var(--muted)}
.kt-retreats .row{display:flex;justify-content:space-between;align-items:center;gap:12px}
.kt-retreats .row b{font:400 32px/1 var(--head);color:var(--ink)}
.kt-extras{display:grid;grid-template-columns:1fr 1fr 1fr;gap:18px;margin-top:22px}
.kt-extras>div{border:1px dashed rgba(185,130,63,.5);border-radius:16px;padding:22px 24px}
.kt-extras h4{font:500 23px/1.2 var(--head);color:var(--ink);margin:0 0 6px;display:flex;justify-content:space-between;gap:12px}
.kt-extras h4 span{color:var(--ember)}
.kt-extras p{font-size:15px;margin:0}
.kt-extras .every{border-style:solid;background:var(--paper2);display:flex;align-items:center}
.kt-dep{margin:26px 0 0;font-size:15px;color:var(--muted);text-align:center}
@media (max-width:1080px){.kt-nav{display:none}.kt-path{grid-template-columns:repeat(2,1fr);row-gap:44px}.kt-path::before{display:none}.kt-info{grid-template-columns:repeat(2,1fr)}.kt-retreats,.kt-paths{grid-template-columns:1fr 1fr}.kt-extras{grid-template-columns:1fr 1fr}}
@media (max-width:820px){
 .kt-intro,.kt-sched,.kt-content,.kt-price,.kt-what,.kt-offer{grid-template-columns:1fr}
 .kt-frame{max-width:320px;margin-top:16px}
 .kt-dates{grid-template-columns:1fr 1fr}
 .kt-stack{position:static}.kt-stack .b{display:none}
 .kt-team{grid-template-columns:1fr}
 .kt-retreats,.kt-paths,.kt-extras,.kt-info.six{grid-template-columns:1fr}
 .kt-testi{grid-template-columns:1fr;text-align:center;justify-items:center}
}
@media (max-width:560px){
 body{font-size:16.5px}
 .kt-hdr-in{min-height:60px;gap:14px}.kt-brand b{font-size:21px}.kt-brand small{font-size:8.5px;letter-spacing:.22em}.kt-brand svg{width:28px;height:28px}
 .kt-hdr .kt-btn{display:none}
 .kt-hero{min-height:88vh}.kt-hero-in{padding:96px 0 44px}
 .kt-facts{margin-top:34px}.kt-facts li{width:50%;margin:0;padding:14px 10px 0 0;font-size:11px}.kt-facts li+li::before{display:none}
 .kt-path{grid-template-columns:1fr}.kt-info{grid-template-columns:1fr}
 .kt-person{grid-template-columns:1fr}.kt-mono{grid-row:auto;width:64px;height:64px;font-size:26px}.kt-person .links{grid-column:1}
 .kt-wk>li{grid-template-columns:48px 1fr}.kt-wk .r{font-size:34px}
 .kt-cta .kt-btn{flex:1 1 100%}
 .kt-btn{white-space:normal;text-align:center;line-height:1.35;padding:14px 22px}
}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}.kt-mist{animation:none}.kt-btn{transition:none}}
`;

// ---- yhteinen kuori ----
function shell({ lang, path, altPath, meta, ogImage, preloadImg, body, brand, nav, langLabel, cta }) {
  const url = abs(path);
  const other = lang === 'fi' ? 'en' : 'fi';
  const hl = [[lang, path], [other, altPath]].map(([l, p]) => `<link rel="alternate" hreflang="${l}" href="${e(abs(p))}">`).join('');
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${meta.title}</title><meta name="description" content="${meta.description}">
<meta name="robots" content="noindex,nofollow">
<link rel="canonical" href="${e(url)}">${hl}
<meta property="og:type" content="website"><meta property="og:title" content="${meta.title}"><meta property="og:description" content="${meta.description}"><meta property="og:url" content="${e(url)}"><meta property="og:image" content="${e(abs(ogImage))}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="${meta.ogAlt}"><meta property="og:locale" content="${lang === 'fi' ? 'fi_FI' : 'en_GB'}">
<meta name="twitter:card" content="summary_large_image"><meta name="theme-color" content="#0E0C0A">
<link rel="icon" href="${href('/img/favicon.svg')}" type="image/svg+xml">
<link rel="preload" href="${href('/fonts/CormorantGaramond-normal-400-600.woff2')}" as="font" type="font/woff2" crossorigin>
<link rel="preload" as="image" type="image/avif" imagesrcset="${srcset(preloadImg, 'avif')}" imagesizes="100vw" fetchpriority="high">
<style>${CSS.replace(/\n\s*/g, '')}</style>
</head><body class="kt kt-${lang}">
<a class="skip" href="#main">${lang === 'fi' ? 'Siirry sisältöön' : 'Skip to content'}</a>
<header class="kt-hdr"><div class="kt-w kt-hdr-in">
<a class="kt-brand" href="${href(path)}">${SVG.sun}<span><b>${brand.name}</b><small>${brand.sub}</small></span></a>
<nav class="kt-nav" aria-label="${nav.label}">${nav.items.map(([id, label]) => `<a href="#${id}">${label}</a>`).join('')}</nav>
<a class="kt-lang" href="${href(altPath)}" hreflang="${other}" lang="${other}">${langLabel}</a>
${cta}
</div></header>
<main id="main" tabindex="-1">
${body}
</main>
</body></html>`;
}

// ================= FI =================
export function koulutusBody() {
  const F = TRAINING_FACTS.fi, C = TRAINING_FACTS.contact;
  const T = (k, vars) => kt(`page.koulutus.${k}`, e, vars);
  const signup = bookHref('fi', F.slug);
  const first = F.weekends[0], last = F.weekends[F.weekends.length - 1];
  const [, m1, d1] = p3(first[0]), [y2, m2, d2] = p3(last[1]);
  const range = `${d1}.${m1}.–${d2}.${m2}.${y2}`;
  const hero = `<section class="kt-hero" aria-labelledby="kt-h1">${pic('ovi-kaiverrus', { alt: T('hero.alt'), sizes: '100vw', eager: true })}<div class="kt-mist" aria-hidden="true"></div>
<div class="kt-w kt-hero-in"><p class="kt-eyebrow">${T('hero.eyebrow')}</p><h1 id="kt-h1">${T('hero.title')}<span class="kt-sub">${T('hero.subtitle')}</span></h1>
<p class="t">${T('hero.text')}</p><div class="kt-cta"><a class="kt-btn gold" href="${e(signup)}">${T('hero.cta')}</a><a class="kt-btn line" href="#koulutus">${T('hero.cta2')}</a></div>
<ul class="kt-facts"><li>${T('hero.fact_weekends', { n: F.weekends.length })}</li><li>${e(range)}</li><li>${T('hero.fact_place')}</li><li>${e(money(F.price, 'fi'))}</li></ul></div></section>`;
  const intro = `<section class="kt-sec" id="koulutus"><div class="kt-w kt-intro"><div class="txt"><p class="kt-kick">${T('intro.kicker')}</p><h2 class="kt-h2">${T('intro.title')}</h2>
<p>${T('intro.p1')}</p><p>${T('intro.p2')}</p><p class="kt-quote">${T('intro.p3')}</p></div>
<div class="kt-frame">${pic('koulutus-saunottaja', { alt: T('intro.alt'), sizes: '(max-width:820px) 320px, 440px' })}</div></div></section>`;
  const path = `<section class="kt-sec kt-dark kt-tex" id="polku"><div class="kt-w"><p class="kt-kick">${T('path.kicker')}</p><h2 class="kt-h2">${T('path.title')}</h2>
<ol class="kt-path">${[1, 2, 3, 4].map((n) => `<li><span class="n" aria-hidden="true">${ROMAN[n - 1]}</span><h3>${T(`path.s${n}_title`)}</h3><p>${T(`path.s${n}_text`)}</p></li>`).join('')}</ol></div></section>`;
  const MONTH_FI = { 1: 'Tammikuu', 2: 'Helmikuu', 3: 'Maaliskuu', 4: 'Huhtikuu', 5: 'Toukokuu', 6: 'Kesäkuu', 7: 'Heinäkuu', 8: 'Elokuu', 9: 'Syyskuu', 10: 'Lokakuu', 11: 'Marraskuu', 12: 'Joulukuu' };
  const sched = `<section class="kt-sec" id="aikataulu"><div class="kt-w"><p class="kt-kick">${T('schedule.kicker')}</p><h2 class="kt-h2">${T('schedule.title')}</h2><p class="kt-lead">${T('schedule.lead')}</p>
<div class="kt-sched"><div><ol class="kt-dates">${F.weekends.map((w, i) => `<li data-n="${ROMAN[i]}"><span class="m">${MONTH_FI[p3(w[0])[1]]}</span><span class="d">${e(fiRange(w))}</span><span class="w">${ROMAN[i]} ${T('schedule.weekend')}</span></li>`).join('')}</ol>
<p class="kt-swap">${SVG.star}<span>${T('schedule.swap')}</span></p></div>
<aside class="kt-rhythm kt-tex"><h3>${T('schedule.times_title')}</h3><dl>
<div><dt>${T('schedule.fri')}</dt><dd>${T('schedule.fri_time')}</dd><span class="note">${T('schedule.fri_note')}</span></div>
<div><dt>${T('schedule.sat')}</dt><dd>${T('schedule.sat_time')}</dd></div>
<div><dt>${T('schedule.sun')}</dt><dd>${T('schedule.sun_time')}</dd><span class="note">${T('schedule.weekend_note')}</span></div></dl></aside></div></div></section>`;
  const W = [[1, 4], [2, 4], [3, 5], [4, 4], [5, 5]];
  const content = `<section class="kt-sec" id="sisalto" style="padding-top:0"><div class="kt-w">${orn()}<div style="height:clamp(48px,7vw,90px)"></div><p class="kt-kick">${T('content.kicker')}</p><h2 class="kt-h2">${T('content.title')}</h2>
<div class="kt-content"><div class="kt-stack">${pic('saunotus-selka', { alt: T('content.alt1'), sizes: '(max-width:820px) 100vw, 460px', cls: 'a' })}${pic('koulutus-loyly', { alt: T('content.alt2'), sizes: '360px', cls: 'b' })}</div>
<ol class="kt-wk">${W.map(([n, k]) => `<li><span class="r" aria-hidden="true">${ROMAN[n - 1]}</span><div><p class="l">${T(`content.w${n}_label`)}</p><h3>${T(`content.w${n}_title`)}</h3><ul>${Array.from({ length: k }, (_, i) => `<li>${T(`content.w${n}_i${i + 1}`)}</li>`).join('')}</ul></div></li>`).join('')}</ol></div></div></section>`;
  const tick = SVG.star;
  const price = `<section class="kt-sec kt-moss kt-dark kt-tex" id="hinta"><div class="kt-w"><p class="kt-kick">${T('price.kicker')}</p><h2 class="kt-h2">${T('price.title')}</h2>
<div class="kt-price"><div class="kt-pcard"><p class="kt-amount">${e(money(F.price, 'fi'))}</p><p style="font:600 11px/1.4 var(--label);letter-spacing:.2em;text-transform:uppercase;color:var(--gold);margin:22px 0 0">${T('price.includes_title')}</p>
<ul class="kt-ticks"><li>${tick}${T('price.inc1')}</li><li>${tick}${T('price.inc2')}</li></ul>
<p>${T('price.excludes')}</p><p><strong style="color:#F5EDE0">${T('price.deposit', { deposit: money(F.deposit, 'fi') })}</strong> ${T('price.balance')}</p><p class="small">${T('price.offer')}</p><p class="small">${T('price.vat')}</p>
<a class="kt-btn gold" href="${e(signup)}">${T('price.cta')}</a></div>
<div class="kt-terms"><h3>${T('terms.title')}</h3><ul><li>${T('terms.t1')}</li><li>${T('terms.t2')}</li><li>${T('terms.t3')}</li><li>${T('terms.t4')}</li></ul><a href="${e(pageHref('terms', 'fi'))}">${T('terms.link')} →</a></div></div></div></section>`;
  const people = [
    ['laura', 'Laura Foon', 'LF', ['p1', 'p2'], [['Saunan Naiset', 'https://saunannaiset.fi/'], ['Spirit of Sauna', 'https://www.youtube.com/watch?v=tqvDXH2XFlM'], ['Tietäjä', 'https://tietaja.fi/']]],
    ['joonas', 'Joonas Vaarala', 'JV', ['p1'], [['Havuhattu', 'https://havuhattu.fi/']]],
    ['otto', 'Otto Kronqvist', 'OK', ['p1', 'p2'], [['Havuhattu', 'https://havuhattu.fi/'], ['Joogaradio', 'https://podtail.com/fi/podcast/joogaradio/'], ['Shakta', 'https://shakta.fi/']]],
    ['saara', 'Saara Mäntykoski', 'SM', ['p1'], [['Saunan Naiset', 'https://saunannaiset.fi/']]],
  ];
  const team = `<section class="kt-sec" id="kouluttajat"><div class="kt-w"><p class="kt-kick">${T('teachers.kicker')}</p><h2 class="kt-h2">${T('teachers.title')}</h2>
<div class="kt-team">${people.map(([id, name, mono, ps, links]) => `<article class="kt-person"><span class="kt-mono" aria-hidden="true">${mono}</span><h3>${e(name)}</h3><p class="kt-role">${T(`teachers.${id}_role`)}</p><div>${ps.map((p) => `<p>${T(`teachers.${id}_${p}`)}</p>`).join('')}</div><p class="links">${links.map(([l, u]) => `<a href="${e(u)}" rel="noopener">${e(l)}</a>`).join('')}</p></article>`).join('')}</div></div></section>`;
  const place = `<section class="kt-sec" id="paikka" style="background:var(--paper2)"><div class="kt-w"><p class="kt-kick">${T('place.kicker')}</p><h2 class="kt-h2">${T('place.title')}</h2>
<div class="kt-info"><div>${SVG.leaf}<h3>${T('place.where_title')}</h3><p>${T('place.where')}</p></div><div>${SVG.sun}<h3>${T('place.arrive_title')}</h3><p>${T('place.arrive')} <a href="${e(C.maps)}" rel="noopener">${T('place.map')}</a></p></div>
<div>${SVG.knot}<h3>${T('place.stay_title')}</h3><p>${T('place.stay')}</p></div><div>${SVG.moon}<h3>${T('place.bring_title')}</h3><p>${T('place.bring')}</p></div></div></div></section>`;
  const faq = `<section class="kt-sec" id="kysyttya"><div class="kt-w"><div style="text-align:center"><p class="kt-kick" style="justify-content:center">${T('faq.kicker')}</p><h2 class="kt-h2" style="margin-inline:auto">${T('faq.title')}</h2></div>
<div class="kt-faq">${[1, 2, 3, 4, 5, 6, 7].map((n, i) => `<details${i === 0 ? ' open' : ''}><summary>${T(`faq.q${n}`)}</summary><p>${T(`faq.a${n}`)}</p></details>`).join('')}</div></div></section>`;
  const band = `<section class="kt-band" id="yhteys">${pic('rituaali', { alt: '', sizes: '100vw' })}<div class="kt-w">${orn()}<p class="kt-kick" style="justify-content:center;color:var(--gold);margin-top:26px">${T('contact.kicker')}</p><h2>${T('contact.title')}</h2><p>${T('contact.text')}</p>
<div class="kt-cta"><a class="kt-btn gold" href="${e(signup)}">${T('contact.cta')}</a></div>
<ul class="kt-contact"><li><a href="mailto:${C.email}">${C.email}</a></li><li><a href="tel:${C.tel}">${C.phoneFi}</a></li><li>${C.street}, ${C.postal}</li></ul></div></section>`;
  const foot = `<footer class="kt-ftr"><div class="kt-w"><span>© ${new Date().getFullYear()} ${T('brand')} · ${T('footer.tag')}</span><span><a href="${e(pageHref('home', 'fi'))}">${T('footer.site')}</a> · <a href="${href(TRAINING_PATH)}" hreflang="en" lang="en">${T('lang_switch')}</a></span></div></footer>`;
  return `${hero}${intro}${path}${sched}${content}${price}${team}${place}${faq}${band}${foot}`;
}

export function koulutus() {
  const T = (k, vars) => kt(`page.koulutus.${k}`, e, vars);
  const S = (k) => kt(`seo.koulutus.${k}`, e);
  return shell({
    lang: 'fi', path: KOULUTUS_PATH, altPath: TRAINING_PATH, ogImage: '/img/og-koulutus.jpg', preloadImg: 'ovi-kaiverrus',
    meta: { title: S('title'), description: S('description'), ogAlt: S('og_alt') },
    brand: { name: T('brand'), sub: T('brand_sub') },
    nav: { label: T('nav.label'), items: [['koulutus', T('nav.course')], ['aikataulu', T('nav.schedule')], ['sisalto', T('nav.content')], ['hinta', T('nav.price')], ['kouluttajat', T('nav.teachers')], ['kysyttya', T('nav.faq')]] },
    langLabel: T('lang_switch'),
    cta: `<a class="kt-btn gold sm" href="${e(bookHref('fi', TRAINING_FACTS.fi.slug))}">${T('nav.cta')}</a>`,
    body: koulutusBody(),
  });
}

// ================= EN =================
export function trainingBody({ now } = {}) {
  const F = TRAINING_FACTS.en, C = TRAINING_FACTS.contact;
  const T = (k, vars) => kt(`page.training.${k}`, e, vars);
  const ask = mailHref();
  const cal = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 1l2.2 8.8L23 12l-8.8 2.2L12 23l-2.2-8.8L1 12l8.8-2.2z" fill="currentColor"/></svg>';
  const hero = `<section class="kt-hero" aria-labelledby="kt-h1">${pic('koulutus-hero-en', { alt: T('hero.alt'), sizes: '100vw', eager: true })}<div class="kt-mist" aria-hidden="true"></div>
<div class="kt-w kt-hero-in"><p class="kt-eyebrow">${T('hero.eyebrow')}</p><h1 id="kt-h1" class="long">${T('hero.title')}</h1>
<p class="t">${T('hero.text')}</p><div class="kt-cta"><a class="kt-btn gold" href="#paths">${T('hero.cta')}</a><a class="kt-btn line" href="${e(ask)}">${T('hero.cta2')}</a></div>
<ul class="kt-facts"><li>${T('hero.fact1')}</li><li>${T('hero.fact2')}</li><li>${T('hero.fact3')}</li></ul></div></section>`;
  const what = `<section class="kt-sec" id="saunotus"><div class="kt-w kt-what"><div class="img">${pic('koulutus-loyly', { alt: T('what.alt'), sizes: '(max-width:820px) 100vw, 560px' })}</div>
<div><p class="kt-kick">${T('what.kicker')}</p><h2 class="kt-h2">${T('what.title')}</h2><p class="kt-lead">${T('what.text')}</p><p>${T('what.text2')}</p></div></div></section>`;
  const icons = [SVG.sun, SVG.leaf, SVG.knot];
  const fromPrice = (n) => money(n, 'en');
  const paths = `<section class="kt-sec kt-dark kt-tex" id="paths"><div class="kt-w"><p class="kt-kick">${T('paths.kicker')}</p><h2 class="kt-h2">${T('paths.title')}</h2><p class="kt-lead">${T('paths.lead')}</p>
<ul class="kt-paths">${[['intro', F.intro.price, '#intro'], ['single', F.retreats[0].price, '#retreats'], ['full', F.full.price, '#full']].map(([k, p, a], i) => `<li>${icons[i]}<p class="tag">${T(`paths.${k}_tag`)}</p><h3>${T(`paths.${k}_name`)}</h3><p>${T(`paths.${k}_text`)}</p><div class="pr"><b>${e(fromPrice(p))}</b><a href="${a}">${T('paths.more')} →</a></div></li>`).join('')}</ul>
<div class="kt-how">${SVG.moon}<div><h3>${T('paths.how_title')}</h3><p>${T('paths.how_text')}</p></div></div></div></section>`;
  const testi = `<section class="kt-sec" style="padding-bottom:clamp(40px,6vw,70px)"><div class="kt-w"><figure class="kt-testi" style="margin:0">${pic('koulutus-eva', { alt: T('quote.name'), sizes: '120px' })}<div><blockquote><p>“${T('quote.text')}</p><p>${T('quote.text2')}”</p></blockquote><figcaption><cite>${T('quote.name')}</cite></figcaption></div></figure></div></section>`;
  const inc = `<ul class="kt-inc" aria-label="${T('included.title')}">${[1, 2, 3, 4].map((n) => `<li>${T(`included.i${n}`)}</li>`).join('')}</ul>`;
  const introDates = upcoming(F.intro.dates, now);
  const whenList = (items) => `<ul class="kt-when">${items.map((t) => `<li>${cal}${e(t)}</li>`).join('')}</ul>`;
  const tba = `<p class="kt-side-note">${T('retreats.tba')}</p>`;
  const intro = `<div class="kt-offer" id="intro"><div class="body"><p class="lbl">${T('intro.label')}</p><h3>${T('intro.title')}</h3><p>${T('intro.text')}</p>
<p style="font:600 11px/1.4 var(--label);letter-spacing:.2em;text-transform:uppercase;color:var(--ember);margin:20px 0 10px">${T('intro.learn_title')}</p><ul class="kt-learn">${[1, 2, 3, 4].map((n) => `<li>${T(`intro.l${n}`)}</li>`).join('')}</ul>${inc}</div>
<div class="side kt-tex"><h4>${T('dates.kicker')}</h4>${introDates.length ? whenList(introDates.map((r) => enRange(r))) : tba}<p class="kt-big">${e(money(F.intro.price, 'en'))}</p><p class="kt-side-note">${T('intro.single', { price: money(F.intro.single, 'en') })}</p>
<p class="kt-side-note">${T('dates.deposit', { deposit: money(F.deposit, 'en') })}</p><div>${introDates.length ? `<a class="kt-btn gold" href="${e(bookHref('en', F.intro.slug))}">${T('intro.cta')}</a>` : `<a class="kt-btn line" href="${e(ask)}">${T('retreats.ask')}</a>`}</div></div></div>`;
  const retreats = `<div id="retreats" style="margin-top:clamp(60px,8vw,100px)"><p class="kt-kick">${T('retreats.label')}</p><h3 class="kt-h2" style="font-size:clamp(30px,3.6vw,46px)">${T('retreats.title')}</h3><p class="kt-lead">${T('retreats.text')}</p>
<ul class="kt-retreats">${F.retreats.map((r, i) => {
    const n = i + 1, d = upcoming(r.dates, now), items = n === 3 ? 3 : 4;
    return `<li><div class="img">${pic(r.img, { alt: '', sizes: '(max-width:820px) 100vw, 380px' })}</div><div class="b"><p class="tag">${T('retreats.days')}</p><h3>${T(`retreats.r${n}_name`)}</h3><p class="sub">${T(`retreats.r${n}_tag`)}</p><p style="font-size:15.5px">${T(`retreats.r${n}_text`)}</p>
<ul class="kt-learn">${Array.from({ length: items }, (_, j) => `<li>${T(`retreats.r${n}_i${j + 1}`)}</li>`).join('')}</ul>
<div class="foot">${d.length ? d.map((x) => `<p class="when" style="margin:0">${e(enRange(x))}</p>`).join('') : `<p class="when tba" style="margin:0">${T('retreats.tba')}</p>`}<div class="row"><b>${e(money(r.price, 'en'))}</b>${d.length ? `<a class="kt-btn dark sm" href="${e(bookHref('en', r.slug))}">${T('retreats.cta')}</a>` : `<a class="kt-btn ghost sm" href="${e(ask)}">${T('retreats.ask')}</a>`}</div></div></div></li>`;
  }).join('')}</ul>
<p class="kt-kick" style="margin:40px 0 0">${T('retreats.extras_title')}</p><div class="kt-extras"><div><h4>${T('retreats.x1_name')} <span>${e(money(F.apprenticeship, 'en'))}</span></h4><p>${T('retreats.x1_text')}</p></div><div><h4>${T('retreats.x2_name')} <span>${e(money(F.retreatSingle, 'en'))}</span></h4><p>${T('retreats.x2_text')}</p></div><div class="every"><p>${T('retreats.every')}</p></div></div></div>`;
  const fullDates = upcoming(F.full.dates, now);
  const full = `<div class="kt-offer" id="full" style="margin-top:clamp(60px,8vw,100px)"><div class="body"><p class="lbl">${T('full.label')}</p><h3>${T('full.title')}</h3><p>${T('full.text')}</p><p style="font:italic 400 21px/1.4 var(--head);color:var(--ink)">${T('full.modules')}</p><p>${T('full.note')}</p>${inc}</div>
<div class="side kt-tex"><h4>${T('dates.kicker')}</h4>${fullDates.length ? whenList(fullDates.map(enDouble)) : tba}<p class="kt-big">${e(money(F.full.price, 'en'))}</p><p class="kt-side-note">${T('full.single', { price: money(F.full.single, 'en') })}</p>
<p class="kt-side-note">${T('dates.deposit', { deposit: money(F.deposit, 'en') })}</p><div><a class="kt-btn gold" href="${e(bookHref('en', F.full.slug))}">${T('full.cta')}</a></div></div></div>`;
  const dates = `<section class="kt-sec" id="dates" style="padding-top:clamp(40px,6vw,70px)"><div class="kt-w">${orn()}<div style="height:clamp(40px,6vw,80px)"></div><p class="kt-kick">${T('dates.kicker')}</p><h2 class="kt-h2">${T('dates.title')}</h2>${intro}${retreats}${full}<p class="kt-dep">${T('dates.deposit', { deposit: money(F.deposit, 'en') })}</p></div></section>`;
  const tiles = [['place', SVG.leaf], ['arrive', SVG.sun], ['sleep', SVG.knot], ['food', SVG.star], ['lang', SVG.moon], ['season', SVG.sun]];
  const stay = `<section class="kt-sec" id="stay" style="background:var(--paper2)"><div class="kt-w"><p class="kt-kick">${T('stay.kicker')}</p><h2 class="kt-h2">${T('stay.title')}</h2><p class="kt-lead">${T('stay.lead')}</p>
<div class="kt-info six">${tiles.map(([k, ic]) => `<div>${ic}<h3>${T(`stay.${k}_title`)}</h3><p>${T(`stay.${k}`)}</p></div>`).join('')}</div></div></section>`;
  const people = [['laura', 'Laura Foon', 'LF'], ['joonas', 'Joonas Vaarala', 'JV'], ['otto', 'Otto Kronqvist', 'OK'], ['saara', 'Saara Mäntykoski', 'SM']];
  const team = `<section class="kt-sec" id="teachers"><div class="kt-w"><p class="kt-kick">${T('teachers.kicker')}</p><h2 class="kt-h2">${T('teachers.title')}</h2>
<div class="kt-team">${people.map(([id, name, mono]) => `<article class="kt-person"><span class="kt-mono" aria-hidden="true">${mono}</span><h3>${e(name)}</h3><p class="kt-role">${T(`teachers.${id}_role`)}</p><div><p>${T(`teachers.${id}_p1`)}</p></div></article>`).join('')}</div></div></section>`;
  const faq = `<section class="kt-sec kt-dark kt-tex" id="faq"><div class="kt-w"><div style="text-align:center"><p class="kt-kick" style="justify-content:center">${T('faq.kicker')}</p><h2 class="kt-h2" style="margin-inline:auto">${T('faq.title')}</h2><p class="kt-lead" style="margin-inline:auto">${T('faq.lead')}</p></div>
<div class="kt-faq kt-faq-dark">${[1, 2, 3, 4, 5, 6, 7, 8].map((n, i) => `<details${i === 0 ? ' open' : ''}><summary>${T(`faq.q${n}`)}</summary><p>${T(`faq.a${n}`, { deposit: money(F.deposit, 'en') })}</p></details>`).join('')}</div>
<div class="kt-terms" style="max-width:860px;margin:40px auto 0"><h3>${T('terms.title')}</h3><p>${T('terms.text')}</p><a href="${e(pageHref('terms', 'en'))}">${T('terms.link')} →</a></div></div></section>`;
  const band = `<section class="kt-band" id="contact">${pic('saunotus', { alt: '', sizes: '100vw' })}<div class="kt-w">${orn()}<p class="kt-kick" style="justify-content:center;color:var(--gold);margin-top:26px">${T('contact.kicker')}</p><h2>${T('contact.title')}</h2><p>${T('contact.text')}</p>
<div class="kt-cta"><a class="kt-btn gold" href="${e(ask)}">${T('contact.cta')}</a><a class="kt-btn line" href="#paths">${T('hero.cta')}</a></div>
<ul class="kt-contact"><li><a href="mailto:${C.email}">${C.email}</a></li><li><a href="tel:${C.tel}">${C.phoneEn}</a></li><li>${C.street}, ${C.postal}, Finland</li></ul></div></section>`;
  const foot = `<footer class="kt-ftr"><div class="kt-w"><span>© ${new Date().getFullYear()} ${T('footer.tag')}</span><span><a href="${e(pageHref('home', 'en'))}">${T('footer.site')}</a> · <a href="${href(KOULUTUS_PATH)}" hreflang="fi" lang="fi">${T('lang_switch')}</a></span></div></footer>`;
  return `${hero}${what}${paths}${testi}${dates}${stay}${team}${faq}${band}${foot}`;
}

export function training() {
  const T = (k, vars) => kt(`page.training.${k}`, e, vars);
  const S = (k) => kt(`seo.training.${k}`, e);
  return shell({
    lang: 'en', path: TRAINING_PATH, altPath: KOULUTUS_PATH, ogImage: '/img/og-training.jpg', preloadImg: 'koulutus-hero-en',
    meta: { title: S('title'), description: S('description'), ogAlt: S('og_alt') },
    brand: { name: T('brand'), sub: T('brand_sub') },
    nav: { label: T('nav.label'), items: [['saunotus', T('nav.what')], ['paths', T('nav.paths')], ['dates', T('nav.dates')], ['stay', T('nav.stay')], ['faq', T('nav.faq')]] },
    langLabel: T('lang_switch'),
    cta: `<a class="kt-btn gold sm" href="${e(mailHref())}">${T('nav.cta')}</a>`,
    body: trainingBody(),
  });
}
