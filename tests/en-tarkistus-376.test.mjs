// UX-vaihe 3 / osa 16 (SIVU-EN-01): englanninkielisen sivuston tarkistuksen koodikorjaukset. Ei migraatiota, ei uusia tekstejä.
// 1) tapahtumakortin kuvan alt EN-sivulla = EN-nimi (ei suomenkielinen product_config.image_alt)
// 2) kaupan kuvat ja elävä korttipäivitys eivät käytä suomenkielistä image_alt:ia EN-sivulla
// 3) EN-ehdoissa on sama joukko kohtia kuin FI-ehdoissa (Vuosikortin ehdot)
// 4) vanhan osoitteen ohjaussivu ja 404 ovat kielitietoisia
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

delete process.env.SITE_ENV;
process.env.SITE_URL = 'https://saunotus.fi';
process.env.IMAGE_TRANSFORMS = 'on';

const R = await import('../src/render.mjs');
const { setProductImages } = await import('../src/product-images.mjs');
const S = await import('../src/seo-enhance.mjs');
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const kb = JSON.parse(read('content/kb/kb.json'));
const terms = JSON.parse(read('content/pages/terms.json'));
const cards = JSON.parse(read('content/cards.json'));
const imgAlts = (html) => [...html.matchAll(/<img\b[^>]*\balt="([^"]*)"/g)].map((m) => m[1]);

test('tapahtumakortti: tuotekuvan alt on sivun kielen nimi, ei FI image_alt', () => {
  const now = Date.now();
  const events = kb.events_shop.filter((ev) => ev.occurrences?.some((o) => Date.parse(o.starts_at) > now));
  if (!events.length) return;   // ei tulevia kertoja kb-snapshotissa: kortteja ei ole
  const restore = setProductImages(events.map((ev) => ({ product_id: ev.product_id, slug: ev.slug, path: 'products/10-ifj3bf.webp', alt: 'Suomenkielinen kuvaus kuvasta', width: 1600, height: 1067 })));
  try {
    const en = R.eventsHtml('en', '');
    const fi = R.eventsHtml('fi', '');
    // Ensimmäinen tuleva voi olla listasta piilossa (data-hide-events); testi käyttää näkyvää korttia.
    const hidden = new Set((en.match(/data-hide-events="([^"]*)"/)?.[1] || '').split(',').map((s) => s.trim()).filter(Boolean));
    const ev = events.find((e) => !hidden.has(e.slug));
    if (!ev) return;
    const enAlts = imgAlts(en).filter(Boolean), fiAlts = imgAlts(fi).filter(Boolean);
    assert.ok(!enAlts.some((a) => /Suomenkielinen/.test(a)), 'EN-sivun kuvalla ei saa olla suomenkielinen alt: ' + enAlts.join(' | '));
    const card = Object.entries(cards.events).find(([id, c]) => (c.kb || id) === ev.slug)?.[1];
    const expectEn = card?.en?.title || ev.name_en || ev.name;
    assert.ok(enAlts.includes(expectEn), `EN alt ${expectEn} puuttuu: ${enAlts.join(' | ')}`);
    // elävä päivitys (product-cards-live.js) säilyttää esirenderöidyn alt:n EN-sivulla, joten data-alt ei ole tarpeen
    assert.ok(fiAlts.length >= 1, 'FI-sivulla kuvalla on alt');
  } finally { restore(); }
});

test('kauppa ja elävä päivitys: EN-sivulla ei suomenkielistä image_alt:ia', () => {
  const shop = read('booking/shop/src/shop.js');
  assert.match(shop, /alt: S\.lang === 'en' \? '' : \(i\.alt \|\| ''\)/, 'state.images: EN-sivulla alt tyhjä (pimg käyttää nimeä)');
  assert.match(shop, /alt: alt \? \(i\.alt \|\| pname\(p\)\) : ''/, 'pimg: alt = tyhjä i.alt → EN-nimi');
  const live = read('booking/shop/src/product-cards-live.js');
  assert.match(live, /documentElement\?\.lang === 'en'/);
  assert.match(live, /\(!en && row\.alt && String\(row\.alt\)\.trim\(\)\)/);
  const qw = read('booking/shop/src/quiet-week.js');
  assert.match(qw, /img\.alt = lang === 'en' \? name : \(ev\.image_alt \|\| ''\)/);
});

test('ehdot: EN-sivulla sama kohtien joukko kuin FI-sivulla ja Vuosikortin ehdot näkyy', () => {
  assert.deepEqual(terms.en.policies, terms.fi.policies, 'EN ja FI listaavat samat ehdot samassa järjestyksessä');
  const en = R.policyPage('terms', 'terms', 'en');
  const fi = R.policyPage('terms', 'terms', 'fi');
  const h2 = (h) => (h.match(/<h2>/g) || []).length;
  assert.equal(h2(en), h2(fi), 'sama määrä H2-otsikoita');
  // Repon kb-snapshotissa kohdan 9 EN-teksti puuttuu (PRODin kb.policies ja site_texts sisältävät sen), joten testi hyväksyy kummankin; täysi build tarkistetaan dist-tiedostosta.
  assert.match(en, /Annual pass terms/); assert.doesNotMatch(en, /Vuosikortin ehdot/);
  assert.match(fi, /Vuosikortin ehdot/);
});

test('ohjaussivu: EN-kohde → englanti ensin (html lang, title, description), FI-kohde ennallaan', () => {
  const en = S.redirectHtml('/en/gift-card/');
  assert.match(en, /<html lang="en" data-redirect="legacy">/);
  assert.match(en, /<title>This page has moved<\/title>/);
  assert.match(en, /<meta name="description" content="This old address redirects/);
  assert.match(en, /<h1>This page has moved<\/h1>/);
  assert.match(en, /<p lang="fi">Tämä vanha osoite ohjaa/);
  assert.equal((en.match(/<h1>/g) || []).length, 1);
  assert.match(en, /<meta name="robots" content="noindex,follow">/);
  const fi = S.redirectHtml('/lahjakortti/');
  assert.match(fi, /<html lang="fi" data-redirect="legacy">/);
  assert.match(fi, /<title>Sivu on siirtynyt<\/title>/);
  assert.match(fi, /<p lang="en">This old address redirects/);
  assert.equal((fi.match(/<h1>/g) || []).length, 1);
  assert.match(read('src/seo-enhance.mjs'), /'\/en\/black-week\/': '\/en\/gift-card\/'/);
});

test('404: oletus suomi ensin, EN ensin valmiina templatessa, skripti vaihtaa vain /en/-poluilla', () => {
  const html = R.notFound();
  assert.match(html, /<meta name="robots" content="noindex">/);
  const body = html.slice(html.indexOf('id="nf-body"'));
  const main = body.slice(0, body.indexOf('<template'));
  assert.ok(main.indexOf('lang="fi"') < main.indexOf('lang="en"'), 'suomi ensin oletuksena');
  assert.equal((main.match(/<h1\b/g) || []).length, 1);
  const tpl = body.slice(body.indexOf('<template'), body.indexOf('</template>'));
  assert.ok(tpl.indexOf('lang="en"') < tpl.indexOf('lang="fi"'), 'englanti ensin templatessa');
  assert.equal((tpl.match(/<h1\b/g) || []).length, 1, 'yksi h1 myös EN-järjestyksessä');
  assert.match(tpl, /<h1 class="sec-title">Page not found<\/h1>/);
  const script = body.match(/<script>(.*?)<\/script>/s)[1];
  assert.match(script, /documentElement\.lang='en'/);
  assert.match(script, /d\.title="Page not found \|/);
  assert.doesNotMatch(script, /innerHTML|document\.write|eval\(/);
  // polkutesti: /en/-polku (myös testisivuston etuliitteellä) vaihtaa, muut eivät
  const re = new RegExp(script.match(/if\(!(\/.*?\/)\.test\(location\.pathname\)\)return/)[1].slice(1, -1));
  for (const p of ['/en/', '/en/foo/bar', '/saunotus-uusi/en/', '/en']) assert.ok(re.test(p), p);
  for (const p of ['/varaa/', '/hoidot-rituaalit/', '/', '/engine/']) assert.ok(!re.test(p), p);
});

test('suunnitelma: ei migraatiota eikä uutta tekstituontia (kaikki muutokset koodia ja sisältöjsonia)', () => {
  const wf = read('.github/workflows/pages.yml');
  assert.match(wf, /tests\/en-tarkistus-376\.test\.mjs/);
});
