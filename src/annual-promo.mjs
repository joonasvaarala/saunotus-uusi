// MOCKUP (ÄLÄ MERGEÄ): vuosikortin näkyvyysehdotukset A–D. Tekstit kovakoodattuina luonnoksina;
// toteutuksessa ne tulevat tekstitaulusta (ui.site.annual_*), hinta kb/public_catalog -riviltä (vuosikortti, id 43).
import { e, pageHref, money, picture } from './lib.mjs';
import { liveProduct } from './catalog-live.mjs';
import { alts } from './content-texts.mjs';

const T = {
  fi: {
    kicker: 'Säännölliselle saunojalle', title: 'Vuosikortti', nav: 'Vuosikortti',
    lead: 'Koko vuosi savusaunaa kymmenen saunavuoron hinnalla. Varaa yleinen vuoro aina kun mieli tekee – kesällä joen rannalla, talvella lumen keskellä.',
    points: ['Rajattomasti yleisiä vuoroja 12 kuukauden ajan', 'Myös naisten, miesten ja hiljaiset vuorot', 'Alkupäivän voi valita – sopii myös lahjaksi'],
    per: '/ 12 kk', buy: 'Osta vuosikortti', more: 'Lue lisää',
    rowTitle: 'Saunot usein? Vuosikortti', rowLead: 'Yleinen vuoro maksaa 29 €. Vuosikortilla saunot koko vuoden – kortti on maksanut itsensä takaisin kymmenennellä käynnillä.',
    rowFacts: [['290 €', 'kertamaksu, sis. ALV'], ['12 kk', 'voimassa alkupäivästä'], ['1 varaus', 'kerrallaan, varaus etukäteen verkossa']],
    rowNote: 'Henkilökohtainen kortti. Ei käy turvetorstaihin eikä muihin seremonioihin tai tapahtumiin.',
    giftKicker: 'Lahjaksi koko vuodeksi', giftTitle: 'Vuosikortti lahjaksi', giftLead: 'Anna lahjaksi vuoden verran löylyjä. Voit ostaa kerralla useamman kortin, nimetä kortinhaltijat ja valita, milloin kortti alkaa – vaikka syntymäpäivästä.', giftCta: 'Osta vuosikortti',
  },
  en: {
    kicker: 'For the regular sauna-goer', title: 'Annual pass', nav: 'Annual pass',
    lead: 'A whole year of smoke sauna for the price of ten sessions. Book a public session whenever you like – by the river in summer, in the snow in winter.',
    points: ['Unlimited public sessions for 12 months', 'Also women’s, men’s and silent sessions', 'Choose the start date – also a great gift'],
    per: '/ 12 months', buy: 'Buy an annual pass', more: 'Read more',
    rowTitle: 'Sauna often? Annual pass', rowLead: 'A public session costs €29. With the annual pass you sauna all year – it has paid for itself by your tenth visit.',
    rowFacts: [['€290', 'one-off, incl. VAT'], ['12 months', 'valid from the start date'], ['1 booking', 'at a time, booked online in advance']],
    rowNote: 'Personal card. Not valid for Peat Thursday or other ceremonies or events.',
    giftKicker: 'A gift for the whole year', giftTitle: 'Annual pass as a gift', giftLead: 'Give a year of löyly. Buy several passes at once, name the cardholders and choose when the pass starts.', giftCta: 'Buy an annual pass',
  },
};
export const annualT = (lang) => T[lang] || T.fi;
export const annualBuyHref = (lang) => pageHref('book', lang, '/vuosikortti');
export const annualInfoHref = (lang) => pageHref('sauna', lang, 'vuosikortti');
const price = (lang) => money(liveProduct('vuosikortti')?.price ?? 290, lang);
const photo = (lang, sizes) => picture('j-vuosikortti', { alt: alts['j-vuosikortti']?.[lang] || '', sizes });

/** A: etusivun nosto (sama kortti-ilme kuin rituaalinosto, kuva vasemmalla). */
export function annualHomeHtml(lang) {
  const t = annualT(lang);
  return `<div class="tradition ak-annual"><div class="tradition-photo">${photo(lang, '(min-width:900px) 640px, 100vw')}</div><div class="tradition-copy"><p class="kicker">${e(t.kicker)}</p><h2 class="sec-title">${e(t.title)}</h2><p class="lead">${e(t.lead)}</p><ul class="ak-annual-pts">${t.points.map((p) => `<li>${e(p)}</li>`).join('')}</ul><p class="tradition-price">${e(price(lang))}<small>${e(t.per)}</small></p><p class="ak-annual-act"><a class="btn gold" href="${e(annualBuyHref(lang))}">${e(t.buy)}</a><a class="ak-annual-more" href="${e(annualInfoHref(lang))}">${e(t.more)} →</a></p></div></div>`;
}

/** C: Saunavuorot-sivun rivi hintojen yhteydessä (#vuosikortti). */
export function annualRowHtml(lang) {
  const t = annualT(lang);
  return `<div class="ak-row" id="vuosikortti"><div class="ak-row-im">${photo(lang, '(min-width:900px) 360px, 100vw')}</div><div class="ak-row-bd"><p class="kicker">${e(t.kicker)}</p><h3>${e(t.rowTitle)}</h3><p>${e(t.rowLead)}</p><ul class="ak-row-facts">${t.rowFacts.map(([a, b]) => `<li><b>${e(a)}</b><span>${e(b)}</span></li>`).join('')}</ul><p class="ak-row-note">${e(t.rowNote)}</p><p><a class="btn gold" href="${e(annualBuyHref(lang))}">${e(t.buy)}</a></p></div></div>`;
}

/** D: lahjakorttisivun lohko (sama .company-asettelu kuin avoin lahjakortti). */
export function annualGiftHtml(lang) {
  const t = annualT(lang);
  return `<div class="company"><div><p class="kicker">${e(t.giftKicker)}</p><h2 class="sec-title">${e(t.giftTitle)}</h2><p>${e(t.giftLead)}</p><p class="price" style="color:var(--gold)">${e(price(lang))} <small style="color:var(--muted)">${e(t.per)}</small></p><a class="btn" href="${e(annualBuyHref(lang))}">${e(t.giftCta)}</a></div><div class="im">${photo(lang, '(min-width:900px) 520px, 100vw')}</div></div>`;
}

export const annualCss = `
.ak-annual .tradition-photo{order:-1}
.ak-annual-pts{list-style:none;padding:0;margin:0 0 18px;align-self:stretch}
.ak-annual-pts li{position:relative;padding:6px 0 6px 26px;border-bottom:1px solid var(--line)}
.ak-annual-pts li::before{content:"";position:absolute;left:4px;top:15px;width:8px;height:8px;border-radius:50%;background:var(--accent)}
.ak-annual-act{display:flex;flex-wrap:wrap;align-items:center;gap:14px 22px;margin:0}
.ak-annual-more{font:600 11px/1.4 var(--label);letter-spacing:.12em;text-transform:uppercase;text-decoration:none}
.ak-row{display:grid;grid-template-columns:minmax(0,360px) minmax(0,1fr);gap:0;margin-top:36px;background:var(--card);border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:14px;overflow:hidden;box-shadow:0 10px 26px rgba(60,45,30,.08);scroll-margin-top:100px}
.ak-row-im img{display:block;width:100%;height:100%;object-fit:cover}
.ak-row-im picture{display:block;height:100%}
.ak-row-bd{padding:30px 34px}
.ak-row-bd h3{font:500 clamp(26px,2.6vw,32px)/1.15 var(--head);margin-bottom:.4em}
.ak-row-facts{list-style:none;padding:0;margin:18px 0 10px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.ak-row-facts li{background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.ak-row-facts b{display:block;font:500 26px/1.1 var(--head);color:var(--gold)}
.ak-row-facts span{font-size:14px;color:var(--muted)}
.ak-row-note{font-size:14px;color:var(--muted)}
.nav-desk a.nav-annual,.nav-mob a.nav-annual{color:var(--gold)}
@media (max-width:900px){.ak-row{grid-template-columns:1fr}.ak-row-im{aspect-ratio:16/9}.ak-row-bd{padding:22px 20px}.ak-row-facts{grid-template-columns:1fr}.ak-annual .tradition-photo{min-height:220px}}
`;
