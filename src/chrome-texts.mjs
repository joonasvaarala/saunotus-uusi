// Muokkaustila koko sivustolle (Joonas 8.12.2026): sivupohjien viimeiset kovakoodatut asiakasnäkyvät tekstit sivuteksteiksi, jotta ne voi muokata kynällä.
// Oletus = nykyinen teksti (ei näkyvää muutosta ennen tuontia eikä sen jälkeen). Tuonti 224 (content/site-texts.pending-import-224.json) vie avaimet kantaan:
// vain uudet avaimet, FI + EN = sivuilla nyt näkyvä teksti. Hinnat, osoitteet, yhteystiedot ja yritysnimi eivät kuulu tänne (ne tulevat tietopankista/asetuksista).
import { tx } from './site-texts.mjs';
import { classForContent, maxLenFor } from './content-texts.mjs';
import { cfg as articlesCfg, labelText } from './articles/config.mjs';

export const CHROME_TEXTS = {
  // yläpalkin ja alatunnisteen logoteksti (render.mjs layout)
  'ui.site.brand_word': { fi: 'SAUNOTUS', en: 'SAUNOTUS' },
  // Saunatietoa-osion nimi (content/articles.json label): valikko, alatunniste, murupolku, etusivun osio, listasivun otsikko
  'ui.articles.label': { fi: articlesCfg.label.fi, en: articlesCfg.label.en },
  // maksulinkkisivu /maksa/, /en/pay/ (booking/shop/build.mjs; aiemmin kovakoodattu)
  'page.paylink.title': { fi: 'Maksulinkki', en: 'Payment link' },
  'page.paylink.lead': { fi: 'Maksa tilauksesi verkossa.', en: 'Pay for your order online.' },
  'page.paylink.noscript': { fi: 'Maksaminen vaatii JavaScriptin. Voit myös soittaa meille', en: 'Payment requires JavaScript. You can also call us' },
};
const QUIET = { warn() {} };
/** Teksti sivulle: tietokannan teksti (merkintäkierroksella merkittynä), avain puuttuu → nykyinen oletus. */
export const ct = (key, lang) => tx(key, lang, { fallback: CHROME_TEXTS[key]?.[lang === 'en' ? 'en' : 'fi'], log: QUIET });
labelText.fn = (lang) => ct('ui.articles.label', lang);

/** Tuontirivit (content/site-texts.pending-import-224.json): FI + EN = nykyinen teksti. */
export function chromeImportRows() {
  return Object.entries(CHROME_TEXTS).flatMap(([key, t]) => ['fi', 'en'].map((lang) => ({
    key, lang, text: t[lang],
    class: classForContent(key, t.fi),
    kind: 'plain',
    max_len: maxLenFor(t.fi, t.en),
    placeholders: [],
    reason: 'Muokkaustila koko sivustolle (Joonas 8.12.2026): viimeiset kovakoodatut sivupohjan tekstit muokattaviksi; teksti = sivulla nyt näkyvä (tuonti 224)',
  })));
}
