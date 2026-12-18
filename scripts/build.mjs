// Rakentaa staattisen sivuston hakemistoon dist/. Käyttö: node scripts/build.mjs  (SITE_ENV=test → noindex + testiosoite)
import { rmSync, mkdirSync, writeFileSync, cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { site, SITE_URL, isTest, abs, kb } from '../src/lib.mjs';
import * as R from '../src/render.mjs';
import { loadForBuild, renderForBuild, renderHomePreview } from '../src/articles/index.mjs';
import { loadSiteTexts, setSiteTexts, txTag } from '../src/site-texts.mjs';
import { refreshLiveCatalog } from '../src/catalog-live.mjs';
import { refreshProductImages } from '../src/product-images.mjs';
import { applyContentTexts, tagContentTexts } from '../src/content-texts.mjs';
import { buildLiveIndex, pageLang } from '../src/live-texts.mjs';
import { markPage, tag, tagKeys } from '../src/live-tag.mjs';
import { validLegacyRedirects, redirectHtml } from '../src/seo-enhance.mjs';
import { imageTransformsOn } from '../booking/shop/src/product-image.js';
import { assertNoRenderImageUrls } from './check-image-urls.mjs';
import { joulu, JOULU_PATH } from '../src/joulu-landing.mjs';
import { koulutus, training, KOULUTUS_PATH, TRAINING_PATH } from '../src/training-pages.mjs';
import { tapahtumatPage, TAPAHTUMAT_PATH, setEventsPageCatalog, refreshEventsPageEvents } from '../src/tapahtumat-page.mjs';
import { liveCatalogRows } from '../src/catalog-live.mjs';

const OUT = process.env.DIST || 'dist';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync('public', OUT, { recursive: true });

// Sisältöosio (Saunatietoa): artikkelit haetaan ennen sivujen renderöintiä (navigaatiolinkki riippuu siitä, onko artikkeleita). RPC-vika ei kaada rakennusta.
const articleData = await loadForBuild();
// Sivutekstit tietokannasta (§18): public_get_site_texts → välimuisti → repon varateksti; tuntematon paikkamerkki kaataa rakennuksen (src/site-texts.mjs). Sivut hakevat tekstit tx():llä.
const siteTexts = await loadSiteTexts();
setSiteTexts(siteTexts);
// Staattisten sivujen tekstit (osa 3 PR 2): tietokannan tekstit peittävät repon JSON-oletukset (site/pages/cards/alts/articles); puuttuva avain → repon oletus
const ct = applyContentTexts(siteTexts);
console.log(`site-texts: staattiset sivut: ${ct.used} tekstiä tietokannasta, ${ct.fallback} repon oletuksella (avain ei vielä tietokannassa)${ct.failed ? `, ${ct.failed} ohitettu virheen vuoksi` : ''}`);

// Live-tekstit (UX-vaihe 3): yksiselitteiset tekstielementit saavat data-tx-avaimen ja sivu meta tx-since -leiman (hetki, jolloin tekstit haettiin).
// Selain hakee vain leiman jälkeen julkaistut tekstit ja päivittää merkityt elementit (public/js/live-texts.js). Ilman leimaa (haku epäonnistui, ei tunnettua hetkeä) sivu ei päivity itsestään.
const liveIndex = buildLiveIndex();
const liveSince = siteTexts.generatedAt || null;
const liveStats = { pages: 0, elements: 0, template: 0, posthoc: 0 };
const liveKeys = { fi: new Set(), en: new Set() };
// Mallitason merkintä (src/live-tag.mjs): sivut renderöidään myös merkintäkierroksella (lopussa); varmistettu tulos korvaa jälkikäteismerkinnän.
const rendered = new Map();       // urlPath → { html (merkitsemätön), lang, keys, mode }
const pageFns = new Map();        // urlPath → renderöintifunktio (perussivut; merkinnän hienosäätö)
const tagged = new Map();         // urlPath → merkintäkierroksen HTML
let taggingRound = false;
const livePage = (html) => liveSince && typeof html === 'string' && /<html[\s>]/i.test(html) && !/data-redirect="legacy"/.test(html);
const toFile = (urlPath) => (urlPath.endsWith('/') ? join(OUT, urlPath, 'index.html') : join(OUT, urlPath));
const putFile = (urlPath, html) => { const file = toFile(urlPath); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, html); };
const withSince = (html) => html.replace('</head>', `<meta name="tx-since" content="${liveSince}"></head>`);
const write = (urlPath, html) => {
  if (taggingRound) { if (livePage(html)) tagged.set(urlPath, html); return; }
  if (livePage(html)) {
    const lang = pageLang(html);
    const r = markPage(html, null, lang, liveIndex);       // varalla jälkikäteismerkintä; mallitason merkintä korvaa sen kierroksen lopussa
    rendered.set(urlPath, { html, lang, keys: r.keys, mode: r.mode, n: r.attrs });
    if (r.mode !== 'none') html = withSince(r.html);
  }
  putFile(urlPath, html);
};
const render = {
  home: R.home, sauna: R.sauna, treatments: R.treatments, gift: R.gift, annual: R.annual, book: R.book, info: R.info, companies: R.companies,
  terms: (l) => R.policyPage('terms', 'terms', l), privacy: (l) => R.policyPage('privacy', 'privacy', l),
};
// Artikkelisivut ennen perussivuja (navigaatiolinkki). Etusivun tuotekortit: public_catalog + public_product_images, epäonnistuminen → kb-snapshot.
const articles = await renderForBuild(articleData, OUT, { write });
await refreshLiveCatalog();
setEventsPageCatalog(liveCatalogRows());
await refreshEventsPageEvents();
await refreshProductImages();
const urls = [];
for (const [key, paths] of Object.entries(site.pages)) {
  for (const lang of ['fi', 'en']) {
    if (!paths[lang]) continue;
    pageFns.set(paths[lang], () => render[key](lang));
    write(paths[lang], render[key](lang));
    urls.push({ key, lang, path: paths[lang] });
  }
}
pageFns.set('/404.html', () => R.notFound());
write('/404.html', R.notFound());
// Piilosivu /joulu/ (src/joulu-landing.mjs): ei site.pages-listassa → ei sitemapissa eikä valikoissa; mikään sivu ei linkitä sinne.
pageFns.set(JOULU_PATH, () => joulu());
write(JOULU_PATH, joulu());
// Koulutussivut /koulutus/ (FI) ja /training/ (EN) (src/training-pages.mjs): piilossa hakukoneilta (noindex + robots.txt), ei site.pages-listassa → ei sitemapissa eikä valikoissa.
pageFns.set(KOULUTUS_PATH, () => koulutus());
write(KOULUTUS_PATH, koulutus());
pageFns.set(TRAINING_PATH, () => training());
write(TRAINING_PATH, training());
// KOO-46: Tapahtumat-sivu /tapahtumat/ (FI). Sitemapissa ja footerissa (FI); ei päävalikkoon, koska ylimääräinen kohta työntää ylätunnisteen yli 1200 px leveydellä.
pageFns.set(TAPAHTUMAT_PATH, () => tapahtumatPage());
write(TAPAHTUMAT_PATH, tapahtumatPage());
// Hallinnan Tekstit-näkymä lukee tästä, mitkä avaimet päivittyvät sivulle heti (muut vasta seuraavassa julkaisussa). Ei salaisuuksia: vain avainlista.
// Paketti 11: vanhat WordPress-polut HTML-ohjauksina (aina noindex, eivät sitemap.xml:ään). Nykyiset polut ohitetaan (validLegacyRedirects).
// Jos sisältöosio (artikkelit) on jo kirjoittanut saman polun, olemassa olevaa sivua ei koskaan korvata ohjauksella.
const legacy = validLegacyRedirects().filter(([oldPath]) => !existsSync(join(OUT, oldPath, 'index.html')));
for (const [oldPath, newPath] of legacy) write(oldPath, redirectHtml(newPath));
// Etusivun osion esikatselu (vain SITE_ENV=test): feikkiartikkelit, noindex, ei sitemapissa
await renderHomePreview(OUT, { write, cacheDir: articleData.cacheDir });

// Merkintäkierros: sama renderöinti tunnistetekstein (LIVE-lehdet + tx()), sivut varmistetaan tavu-identtisiksi ja korvataan merkityillä (src/live-tag.mjs).
// Jos sivu ei ole identtinen (teksti on käytetty osoitteessa, lajittelussa, katkaisussa…), sen epäilyttävät avaimet jätetään pois ja kierros ajetaan uudelleen; lopuksi
// sivu, joka ei vieläkään täsmää, saa vanhan jälkikäteismerkinnän.
if (liveSince) {
  const excluded = new Set();   // avaimet (kieli|avain), jotka jätetään merkitsemättä (sivupohjat välimuistittavat osia, joten pois jättö on yhteinen)
  const runTagged = async () => {
    taggingRound = true; tagged.clear();
    const wrap = (key, lang, value) => {
      return excluded.has(`${lang}|${key}`) ? value : tag(key, lang, value);
    };
    const undoContent = tagContentTexts(wrap);
    txTag.fn = wrap;
    const quiet = { log() {}, warn() {} };
    try {
      await renderForBuild(articleData, OUT, { write, log: quiet });
      for (const [key, paths] of Object.entries(site.pages)) for (const lang of ['fi', 'en']) if (paths[lang]) write(paths[lang], render[key](lang));
      write('/404.html', R.notFound());
      write(JOULU_PATH, joulu());
      write(KOULUTUS_PATH, koulutus());
      write(TRAINING_PATH, training());
      write(TAPAHTUMAT_PATH, tapahtumatPage());
      await renderHomePreview(OUT, { write, cacheDir: articleData.cacheDir, log: quiet });
    } finally { txTag.fn = null; undoContent(); taggingRound = false; }
  };
  const verify = (urlPath, taggedHtml) => markPage(rendered.get(urlPath).html, taggedHtml, rendered.get(urlPath).lang, liveIndex);
  let rounds = 0, results = new Map();
  for (; rounds < 6;) {
    await runTagged(); rounds++;
    results = new Map(); let grew = false;
    for (const [urlPath] of rendered) {
      const m = verify(urlPath, tagged.get(urlPath));
      results.set(urlPath, m);
      for (const k of m.bad) if (!excluded.has(k)) { excluded.add(k); grew = true; }
    }
    if (!grew) break;
  }
  // Hienosäätö: sivu, joka ei vieläkään täsmää (avain on mukana vertailussa tai lajittelussa eikä näy tulosteessa, esim. tunnisteena käytetty kenttä), selvitetään puolittamalla:
  // etsitään pienin joukko avaimia, jonka pois jättö tekee sivusta identtisen (perussivut, yksi sivun renderöinti / yritys). Epäonnistuneet jäävät jälkikäteismerkinnälle.
  const stillFailing = [...results].filter(([urlPath, m]) => m.failed && pageFns.has(urlPath)).map(([urlPath]) => urlPath);
  if (stillFailing.length) {
    const probeTagged = (urlPath, ex) => {
      taggingRound = true;
      const wrap = (key, lang, value) => (ex.has(`${lang}|${key}`) ? value : tag(key, lang, value));
      const undo = tagContentTexts(wrap); txTag.fn = wrap;
      try { return pageFns.get(urlPath)(); } finally { txTag.fn = null; undo(); taggingRound = false; }
    };
    const allKeys = tagKeys();
    let probes = 0;
    for (const urlPath of stillFailing) {
      const lang = rendered.get(urlPath).lang;
      const cand = allKeys.filter((k) => k.startsWith(`${lang}|`) && !excluded.has(k));
      const ok = (set) => { probes++; return !verify(urlPath, probeTagged(urlPath, new Set([...excluded, ...set]))).failed; };
      let M = cand;
      if (probes > 4000 || !ok(M)) continue;
      for (let n = Math.ceil(M.length / 2); n >= 1; n = n > 1 ? Math.ceil(n / 2) : 0) {
        for (let i = 0; i < M.length;) { const rest = M.slice(0, i).concat(M.slice(i + n)); if (rest.length < M.length && ok(rest)) M = rest; else i += n; }
      }
      for (const k of M) excluded.add(k);
    }
    await runTagged(); rounds++;
    results = new Map(); for (const [urlPath] of rendered) results.set(urlPath, verify(urlPath, tagged.get(urlPath)));
  }
  if (process.env.LIVE_TAG_DEBUG) console.log('EXCLUDED ' + [...excluded].join(' '));
  let failedPages = 0;
  for (const [urlPath, r] of rendered) {
    const m = results.get(urlPath);
    if (m.failed) failedPages++;
    r.keys = m.keys; r.mode = m.mode; r.n = m.spans + m.attrs;
    if (m.mode === 'none') continue;
    putFile(urlPath, withSince(m.html));
  }
  console.log(`live-texts: merkintäkierroksia ${rounds}, pois jätettyjä avaimia ${excluded.size}, jälkikäteismerkinnälle jääneitä sivuja ${failedPages}`);
  for (const r of rendered.values()) {
    if (r.mode === 'none') continue;
    liveStats.pages++; liveStats.elements += r.n; liveStats[r.mode === 'template' ? 'template' : 'posthoc']++;
    for (const k of r.keys) liveKeys[r.lang === 'en' ? 'en' : 'fi'].add(k);
  }
}

if (liveSince) writeFileSync(join(OUT, 'texts-live.json'), JSON.stringify({ since: liveSince, keys: { fi: [...liveKeys.fi].sort(), en: [...liveKeys.en].sort() } }) + '\n');
console.log(`live-texts: ${liveStats.elements} tekstielementtiä ${liveStats.pages} sivulla merkitty (mallitaso ${liveStats.template}, jälkikäteen ${liveStats.posthoc} sivua; ${liveKeys.fi.size} fi- ja ${liveKeys.en.size} en-avainta) (${liveSince ? 'tx-since ' + liveSince : 'ei leimaa: ei päivitystä selaimessa'})`);

// sitemap.xml (hreflang-vaihtoehdot)
const today = new Date().toISOString().slice(0, 10);
const alt = (k) => ['fi', 'en'].filter((l) => site.pages[k][l]).map((l) => `<xhtml:link rel="alternate" hreflang="${l}" href="${abs(site.pages[k][l])}"/>`).join('') + `<xhtml:link rel="alternate" hreflang="x-default" href="${abs(site.pages[k].fi)}"/>`;
const xe = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const articleUrls = articles.sitemap.map((u) => `<url><loc>${xe(u.loc)}</loc><lastmod>${u.lastmod}</lastmod>${u.alternates.map((a) => `<xhtml:link rel="alternate" hreflang="${xe(a.hreflang)}" href="${xe(a.href)}"/>`).join('')}</url>`);
write('/sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${[...urls.map((u) => `<url><loc>${abs(u.path)}</loc><lastmod>${today}</lastmod>${alt(u.key)}</url>`), `<url><loc>${abs(TAPAHTUMAT_PATH)}</loc><lastmod>${today}</lastmod></url>`, ...articleUrls].join('\n')}\n</urlset>\n`);
write('/robots.txt', isTest ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nAllow: /\nDisallow: /_siirto/\nDisallow: /koulutus/\nDisallow: /training/\nDisallow: /lahjakortit/kumppani/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`);
if (!imageTransformsOn()) assertNoRenderImageUrls(OUT);
console.log(`build ok: ${urls.length + 1 + articles.pages.length} sivua (sisältöosio ${articles.pages.length}, vanhojen osoitteiden ohjaussivuja ${legacy.length}), ympäristö=${isTest ? 'test (noindex)' : 'prod'}, ${SITE_URL}`);
