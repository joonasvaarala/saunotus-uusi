// Vuosikortin näkyvyys (Joonas t619u 1.12.2026): A etusivun nosto, C Saunavuorot-sivun rivi, D lahjakorttisivun lohko + alatunnisteen linkki,
// E oma esittelysivu /vuosikortti/ (/en/annual-pass/). Ei omaa päävalikon kohtaa: sivu kuuluu Lahjakortit-osioon (valikossa Lahjakortit aktiivisena).
// Tekstit: ui.site.annual_* (tuonti content/site-texts.pending-import-201.json, FI). EN-tekstit tekee Kääntäjä; siihen asti en-sivu käyttää
// tämän tiedoston en-varatekstiä (ei suomea englanninkieliselle sivulle). Hinnat tulevat katalogista ({{price:43}}, {{price:1}}), ei kovakoodattuina.
// Sisältöväitteet: kb.products 43 (description: rajattomat yleiset vuorot vuoden, henkilökohtainen, ei turvetorstai/seremoniat, yksi varaus kerrallaan),
// booking._annual_product_ids() = 1,2,3,4,6 (yleinen, miesten, naisten, hiljainen, tunnin vuoro), booking_356/357 (useampi kortti, oma koodi, alkupäivä).
import { tx, getSiteTexts } from './site-texts.mjs';
import { e, pageHref, money, picture, kb } from './lib.mjs';
import { liveProduct } from './catalog-live.mjs';
import { alts } from './content-texts.mjs';

export const ANNUAL_SLUG = 'vuosikortti';
export const ANNUAL_PRODUCT_ID = 43;
export const PUBLIC_PRODUCT_ID = 1;           // Yleinen vuoro: vertailuhinta
export const HOME_IMAGE = 'palju';            // A: etusivun kuva (ei j-vuosikortti/j-jalkiloylyt-lumiovea, joka on jo Jälkilöylyt-kortissa). Vaihda tästä.
export const ANNUAL_IMAGE = 'j-vuosikortti';  // C, D, E: vuosikorttituotteen oma kuva
export const HERO_IMAGE = 'yleinen';          // E: sivun yläkuva (1200 px, yleinen vuoro)

export const ANNUAL_TEXTS = Object.freeze({
  'ui.site.annual_kicker': { fi: 'Säännölliselle saunojalle', en: 'For the regular sauna-goer' },
  'ui.site.annual_title': { fi: 'Vuosikortti', en: 'Annual pass' },
  'ui.site.annual_lead': {
    fi: 'Rajattomasti yleisiä saunavuoroja vuoden ajan. Varaat vuoron etukäteen verkossa aina, kun mieli tekee, ja kortti on maksanut itsensä takaisin {{var:n}}. käynnillä.',
    en: 'Unlimited public sauna sessions for a year. Book a session online in advance whenever you like – the pass has paid for itself by visit {{var:n}}.',
  },
  'ui.site.annual_point_1': { fi: 'Rajattomasti yleisiä saunavuoroja vuoden ajan', en: 'Unlimited public sauna sessions for a year' },
  'ui.site.annual_point_2': { fi: 'Käy myös naisten, miesten ja hiljaisille vuoroille', en: 'Also valid for women’s, men’s and silent sessions' },
  'ui.site.annual_point_3': { fi: 'Alkupäivän voi valita – sopii myös lahjaksi', en: 'Choose the start date – also a lovely gift' },
  'ui.site.annual_per': { fi: '/ vuosi', en: '/ year' },
  'ui.site.annual_buy': { fi: 'Osta vuosikortti', en: 'Buy an annual pass' },
  'ui.site.annual_more': { fi: 'Lue lisää vuosikortista', en: 'More about the annual pass' },
  'ui.site.annual_row_title': { fi: 'Saunot usein? Vuosikortti', en: 'Sauna often? Annual pass' },
  'ui.site.annual_row_lead': {
    fi: 'Yleinen vuoro maksaa {{price:1}}. Vuosikortilla ({{price:43}}) saunot yleisillä vuoroilla koko vuoden, ja kortti on maksanut itsensä takaisin {{var:n}}. käynnillä.',
    en: 'A public session costs {{price:1}}. With the annual pass ({{price:43}}) you can join public sessions all year, and it has paid for itself by visit {{var:n}}.',
  },
  'ui.site.annual_row_note': {
    fi: 'Henkilökohtainen kortti. Ei käy turvetorstaihin eikä muihin seremonioihin. Vuoro varataan etukäteen verkossa, ja voimassa voi olla yksi varaus kerrallaan.',
    en: 'Personal pass. Not valid for Peat Thursday or other ceremonies. Sessions are booked online in advance, one booking at a time.',
  },
  'ui.site.annual_gift_kicker': { fi: 'Lahja koko vuodeksi', en: 'A gift for the whole year' },
  'ui.site.annual_gift_title': { fi: 'Vuosikortti lahjaksi', en: 'Annual pass as a gift' },
  'ui.site.annual_gift_lead': {
    fi: 'Anna lahjaksi vuoden verran löylyjä. Voit valita kortin alkupäivän, esimerkiksi lahjan antopäivän. Kun ostat useamman kortin, jokainen kortinhaltija voi saada oman koodin omaan sähköpostiinsa.',
    en: 'Give a year of löyly. You can choose the start date, for example the day you give the gift. When you buy several passes, each cardholder can get their own code by email.',
  },
  'ui.site.annual_page_meta_title': { fi: 'Vuosikortti – yleiset saunavuorot koko vuodeksi | Sipoonjoen Perinnesauna', en: 'Annual pass – public sauna sessions for a whole year | Sipoonjoki Heritage Sauna' },
  'ui.site.annual_page_meta_desc': {
    fi: 'Sipoonjoen Perinnesaunan vuosikortti {{price:43}}: rajattomasti yleisiä savusaunavuoroja vuoden ajan. Henkilökohtainen kortti, alkupäivän voi valita. Sopii myös lahjaksi.',
    en: 'Sipoonjoki Heritage Sauna annual pass {{price:43}}: unlimited public smoke sauna sessions for a year. Personal pass, choose your start date. Also a great gift.',
  },
  'ui.site.annual_page_lead': { fi: 'Koko vuosi savusaunaa: rajattomasti yleisiä saunavuoroja vuoden ajan.', en: 'A whole year of smoke sauna: unlimited public sauna sessions for a year.' },
  'ui.site.annual_inc_title': { fi: 'Mitä vuosikortti sisältää', en: 'What the annual pass includes' },
  'ui.site.annual_inc_1': { fi: 'Rajattomasti yleisiä saunavuoroja vuoden ajan', en: 'Unlimited public sauna sessions for a year' },
  'ui.site.annual_inc_2': { fi: 'Käy kaikille yleisille vuoroille, myös naisten, miesten ja hiljaisille vuoroille', en: 'Valid for all public sessions, including women’s, men’s and silent sessions' },
  'ui.site.annual_inc_3': { fi: 'Voimassa vuoden maksupäivästä tai valitsemastasi alkupäivästä', en: 'Valid for a year from payment or from a start date you choose' },
  'ui.site.annual_inc_4': { fi: 'Henkilökohtainen kortti ja oma koodi, jolla varaat vuorot verkossa', en: 'A personal pass and your own code for booking sessions online' },
  'ui.site.annual_how_title': { fi: 'Näin vuosikortti toimii', en: 'How the annual pass works' },
  'ui.site.annual_how_1': { fi: 'Osta kortti verkossa ja valitse, alkaako se heti vai myöhemmin.', en: 'Buy the pass online and choose whether it starts now or later.' },
  'ui.site.annual_how_2': { fi: 'Saat koodin tilaussivulle ja sähköpostiisi.', en: 'You get your code on the order page and by email.' },
  'ui.site.annual_how_3': {
    fi: 'Varaa yleinen vuoro varauskalenterissa ja kirjoita koodi kassalla. Käytä samaa sähköpostia tai puhelinnumeroa kuin kortin ostossa, niin varaus on maksuton.',
    en: 'Book a public session in the booking calendar and enter the code at checkout. Use the same email or phone number as when buying the pass, and the booking is free.',
  },
  'ui.site.annual_how_4': { fi: 'Kun vuoro on käytetty, varaa seuraava. Voimassa voi olla yksi varaus kerrallaan.', en: 'Once the session is used, book the next one. You can have one booking at a time.' },
  'ui.site.annual_faq_title': { fi: 'Usein kysyttyä', en: 'Frequently asked questions' },
  'ui.site.annual_faq_q1': { fi: 'Voiko vuosikortin antaa lahjaksi?', en: 'Can I give an annual pass as a gift?' },
  'ui.site.annual_faq_a1': {
    fi: 'Voi. Kortti on henkilökohtainen, ja vuorot varataan kortinhaltijan sähköpostilla tai puhelinnumerolla. Kun ostat yhden kortin, kortinhaltija on ostolomakkeelle annettu henkilö. Kun ostat useamman kortin, voit valita oman koodin jokaiselle ja antaa jokaisen kortinhaltijan tiedot erikseen. Alkupäiväksi voit valita esimerkiksi lahjan antopäivän.',
    en: 'Yes. The pass is personal, and sessions are booked with the cardholder’s email or phone number. When you buy one pass, the cardholder is the person named on the purchase form. When you buy several, you can choose a separate code for each and enter each cardholder’s details. You can set the start date to the day you give the gift.',
  },
  'ui.site.annual_faq_q2': { fi: 'Mihin vuoroihin kortti ei käy?', en: 'What is the pass not valid for?' },
  'ui.site.annual_faq_a2': {
    fi: 'Kortti ei käy turvetorstaihin eikä muihin seremonioihin, tapahtumiin tai yksityisvuoroihin. Vuosikorttivaraukseen ei voi lisätä lisäpalveluita.',
    en: 'The pass is not valid for Peat Thursday or other ceremonies, events or private sessions. Add-ons cannot be added to an annual pass booking.',
  },
  'ui.site.annual_faq_q3': { fi: 'Voinko ostaa kortin useammalle?', en: 'Can I buy passes for several people?' },
  'ui.site.annual_faq_a3': {
    fi: 'Voit ostaa kerralla useamman vuosikortin. Valitse yksi yhteinen koodi tai oma koodi jokaiselle kortinhaltijalle.',
    en: 'You can buy several annual passes at once. Choose one shared code or a separate code for each cardholder.',
  },
  'ui.site.annual_faq_q4': { fi: 'Voiko kortin siirtää toiselle?', en: 'Can the pass be transferred?' },
  'ui.site.annual_faq_a4': { fi: 'Ei. Vuosikortti on henkilökohtainen, eikä sitä voi siirtää toiselle.', en: 'No. The annual pass is personal and non-transferable.' },
});

const quiet = { warn() {} };
const priceById = (id) => {
  const base = kb.products.find((p) => String(p.id) === String(id));
  const live = base ? liveProduct(base.slug) : null;
  const v = live?.price ?? base?.price;
  return v == null ? null : Number(v);
};
/** Kortti on maksanut itsensä takaisin n. käynnillä (vuosikortin hinta / yleisen vuoron hinta, ylöspäin). */
export function paybackVisits() {
  const a = priceById(ANNUAL_PRODUCT_ID), p = priceById(PUBLIC_PRODUCT_ID);
  if (!(a > 0) || !(p > 0)) throw new Error('vuosikortti: hinta puuttuu katalogista (43 tai 1)');
  return Math.ceil(a / p);
}
const fillLocal = (s, lang, vars) => String(s)
  .replace(/\{\{price:(\d+)\}\}/g, (_, id) => { const v = priceById(id); if (v == null) throw new Error(`vuosikortti: hinta puuttuu (${id})`); return money(v, lang); })
  .replace(/\{\{var:([a-z_]+)\}\}/g, (_, n) => { if (vars?.[n] == null) throw new Error(`vuosikortti: arvo puuttuu (${n})`); return String(vars[n]); });

/** Teksti: tietokanta (ui.site.annual_*) → varateksti. en-rivin puuttuessa käytetään en-varatekstiä (ei fi-tekstiä englanninkieliselle sivulle). */
export function at(key, lang, vars = null) {
  const d = ANNUAL_TEXTS[key];
  if (!d) throw new Error(`tuntematon vuosikorttiteksti ${key}`);
  const st = getSiteTexts();
  if (lang === 'en' && !st?.idx?.get(key)?.en) return fillLocal(d.en, 'en', vars);
  return tx(key, lang, { fallback: fillLocal(d[lang] ?? d.fi, lang, vars), log: quiet, vars });
}
const visits = () => ({ n: paybackVisits() });

export const annualPageHref = (lang, hash = '') => pageHref('annual', lang, hash);
export const annualBuyHref = (lang) => pageHref('book', lang, '/vuosikortti');
const annualPrice = (lang) => money(priceById(ANNUAL_PRODUCT_ID), lang);
const photo = (id, lang, sizes) => picture(id, { alt: alts[id]?.[lang] || '', sizes });
const buyBtn = (lang, cls = 'btn gold') => `<a class="${cls}" href="${e(annualBuyHref(lang))}">${e(at('ui.site.annual_buy', lang))}</a>`;
const priceHtml = (lang, cls) => `<p class="${cls}">${e(annualPrice(lang))}<small>${e(at('ui.site.annual_per', lang))}</small></p>`;

/** A: etusivun nosto (sama kortti-ilme kuin rituaalinosto, kuva vasemmalla). */
export function annualHomeHtml(lang) {
  const pts = ['ui.site.annual_point_1', 'ui.site.annual_point_2', 'ui.site.annual_point_3'].map((k) => `<li>${e(at(k, lang))}</li>`).join('');
  return `<div class="tradition ak-annual" data-annual="home"><div class="tradition-photo">${photo(HOME_IMAGE, lang, '(min-width:900px) 640px, 100vw')}</div><div class="tradition-copy"><p class="kicker">${e(at('ui.site.annual_kicker', lang))}</p><h2 class="sec-title">${e(at('ui.site.annual_title', lang))}</h2><p class="lead">${e(at('ui.site.annual_lead', lang, visits()))}</p><ul class="ak-pts">${pts}</ul>${priceHtml(lang, 'tradition-price')}<p class="ak-act">${buyBtn(lang)}<a class="ak-more" href="${e(annualPageHref(lang))}">${e(at('ui.site.annual_more', lang))} →</a></p></div></div>`;
}

/** C: Saunavuorot-sivun rivi yleisten vuorojen korttien alla. */
export function annualRowHtml(lang) {
  return `<div class="ak-row" id="vuosikortti" data-annual="sauna"><div class="ak-row-im">${photo(ANNUAL_IMAGE, lang, '(min-width:900px) 360px, 100vw')}</div><div class="ak-row-bd"><p class="kicker">${e(at('ui.site.annual_kicker', lang))}</p><h3>${e(at('ui.site.annual_row_title', lang))}</h3><p>${e(at('ui.site.annual_row_lead', lang, visits()))}</p><p class="ak-note">${e(at('ui.site.annual_row_note', lang))}</p><p class="ak-act">${buyBtn(lang)}<a class="ak-more" href="${e(annualPageHref(lang))}">${e(at('ui.site.annual_more', lang))} →</a></p></div></div>`;
}

/** D: lahjakorttisivun lohko (sama .company-asettelu kuin avoin lahjakortti). */
export function annualGiftHtml(lang) {
  return `<div class="company" data-annual="gift"><div><p class="kicker">${e(at('ui.site.annual_gift_kicker', lang))}</p><h2 class="sec-title">${e(at('ui.site.annual_gift_title', lang))}</h2><p>${e(at('ui.site.annual_gift_lead', lang))}</p>${priceHtml(lang, 'price ak-price')}<p class="ak-act">${buyBtn(lang, 'btn')}<a class="ak-more" href="${e(annualPageHref(lang))}">${e(at('ui.site.annual_more', lang))} →</a></p></div><div class="im">${photo(ANNUAL_IMAGE, lang, '(min-width:900px) 520px, 100vw')}</div></div>`;
}

/** D: alatunnisteen linkki (Lahjakortit-linkin perään). */
export const annualFooterLink = (lang) => `<li><a href="${e(annualPageHref(lang))}">${e(at('ui.site.annual_title', lang))}</a></li>`;

export const annualMeta = (lang) => ({ title: at('ui.site.annual_page_meta_title', lang), description: at('ui.site.annual_page_meta_desc', lang), og: HOME_IMAGE });

/** E: esittelysivu. sec/head tulevat render.mjs:stä (sama sivupohja kuin muilla sivuilla). */
export function annualPageBody(lang, { sec, head, icon }) {
  const T = (k) => e(at(k, lang));
  const hero = `<section class="hero page ak-hero">${picture(HERO_IMAGE, { alt: '', sizes: '100vw', eager: true })}<div class="wrap in"><p class="kicker">${T('ui.site.annual_gift_kicker')}</p><h1>${T('ui.site.annual_title')}</h1><p>${T('ui.site.annual_page_lead')}</p><div class="actions">${buyBtn(lang)}</div></div></section>`;
  const inc = [1, 2, 3, 4].map((n) => `<li>${T(`ui.site.annual_inc_${n}`)}</li>`).join('');
  const how = [1, 2, 3, 4].map((n) => `<li>${T(`ui.site.annual_how_${n}`)}</li>`).join('');
  const faq = [1, 2, 3, 4].map((n) => `<details><summary>${T(`ui.site.annual_faq_q${n}`)}</summary><p>${T(`ui.site.annual_faq_a${n}`)}</p></details>`).join('');
  return hero
    + sec('', `<div class="company ak-inc-box"><div><p class="kicker">${T('ui.site.annual_kicker')}</p><h2 class="sec-title">${T('ui.site.annual_inc_title')}</h2><ul class="ak-pts">${inc}</ul>${priceHtml(lang, 'price ak-price')}<p class="ak-note">${T('ui.site.annual_row_note')}</p><p>${buyBtn(lang)}</p></div><div class="im">${photo(ANNUAL_IMAGE, lang, '(min-width:900px) 520px, 100vw')}</div></div>`, 'sisalto')
    + sec('tint', `${head('', at('ui.site.annual_how_title', lang), '', { orn: true })}<ol class="ak-how narrow">${how}</ol>`, 'nain-toimii')
    + sec('', `${head('', at('ui.site.annual_gift_title', lang), at('ui.site.annual_gift_lead', lang), { orn: true })}<p class="center">${buyBtn(lang)}</p>`, 'lahjaksi')
    + sec('tint', `<div class="narrow faq">${head('', at('ui.site.annual_faq_title', lang), '', {})}${faq}</div>`, 'ukk');
}
