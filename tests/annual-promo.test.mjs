// Vuosikortin näkyvyys (Joonas t619u 1.12.2026): A etusivu, C Saunavuorot, D lahjakortit + alatunniste, E /vuosikortti/. Ei omaa päävalikkokohtaa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

delete process.env.SITE_ENV;
process.env.SITE_URL = 'https://saunotus.fi';

const A = await import('../src/annual-promo.mjs');
const R = await import('../src/render.mjs');
const site = JSON.parse(readFileSync(new URL('../content/site.json', import.meta.url), 'utf8'));
const kb = JSON.parse(readFileSync(new URL('../content/kb/kb.json', import.meta.url), 'utf8'));
const imp = JSON.parse(readFileSync(new URL('../content/site-texts.pending-import-201.json', import.meta.url), 'utf8'));
const navOf = (html) => html.match(/<nav class="nav-desk"[^>]*>([\s\S]*?)<\/nav>/)[1];
const footerOf = (html) => html.slice(html.indexOf('<footer'));

test('sivun osoitteet: /vuosikortti/ ja /en/annual-pass/', () => {
  assert.deepEqual(site.pages.annual, { fi: '/vuosikortti/', en: '/en/annual-pass/' });
});

test('hinnat katalogista: 290 € ja takaisinmaksu 10. käynnillä (ei kovakoodattua hintaa teksteissä)', () => {
  const p43 = kb.products.find((p) => p.id === 43), p1 = kb.products.find((p) => p.id === 1);
  assert.equal(A.paybackVisits(), Math.ceil(Number(p43.price) / Number(p1.price)));
  for (const [k, v] of Object.entries(A.ANNUAL_TEXTS)) for (const l of ['fi', 'en']) assert.doesNotMatch(v[l], /\d+\s?€|€\s?\d+/, `${k} ${l}: hinta kovakoodattu`);
});

test('ei väitettä "12 kk" eikä hiljaisia lupauksia: väitteet vastaavat kb-tuotetta 43', () => {
  for (const [k, v] of Object.entries(A.ANNUAL_TEXTS)) assert.doesNotMatch(v.fi, /12 kk|kylmä|allas|altaat|laavu/i, k);
  assert.match(A.ANNUAL_TEXTS['ui.site.annual_row_note'].fi, /turvetorstai/);
});

test('etusivu (A): nosto ilman lumiovikuvaa, linkit ostoon ja esittelysivulle', () => {
  for (const lang of ['fi', 'en']) {
    const h = A.annualHomeHtml(lang);
    assert.doesNotMatch(h, /j-vuosikortti|j-jalkiloylyt/);
    assert.match(h, new RegExp(`/img/${A.HOME_IMAGE}-`));
    assert.ok(h.includes(lang === 'fi' ? 'href="/varaa/#/vuosikortti"' : 'href="/en/book/#/vuosikortti"'));
    assert.ok(h.includes(lang === 'fi' ? 'href="/vuosikortti/"' : 'href="/en/annual-pass/"'));
  }
  const html = R.home('fi', { articlesHtml: '' });
  assert.match(html, /data-annual="home"/);
});

test('ei omaa päävalikkokohtaa; alatunnisteessa linkki Lahjakortit-linkin perässä; esittelysivulla Lahjakortit aktiivisena', () => {
  for (const lang of ['fi', 'en']) {
    const href = site.pages.annual[lang];
    for (const page of [R.home(lang, { articlesHtml: '' }), R.sauna(lang), R.gift(lang), R.annual(lang)]) {
      assert.ok(!navOf(page).includes(`href="${href}"`), 'vuosikortti päävalikossa');
      const f = footerOf(page);
      assert.ok(f.indexOf(`href="${href}"`) > f.indexOf(`href="${site.pages.gift[lang]}"`));
    }
    assert.match(navOf(R.annual(lang)), new RegExp(`href="${site.pages.gift[lang]}" aria-current="page"`));
  }
});

test('Saunavuorot (C) ja lahjakortit (D) sisältävät lohkon', () => {
  for (const lang of ['fi', 'en']) {
    assert.match(R.sauna(lang), /data-annual="sauna"/);
    assert.match(R.gift(lang), /data-annual="gift"/);
  }
});

test('esittelysivu (E): h1, sisältö, ohje, UKK; en-sivu ilman suomea', () => {
  const fi = R.annual('fi'), en = R.annual('en');
  assert.match(fi, /<h1>Vuosikortti<\/h1>/);
  assert.match(fi, /id="sisalto"/); assert.match(fi, /id="nain-toimii"/); assert.match(fi, /id="ukk"/);
  assert.match(en, /<h1>Annual pass<\/h1>/);
  assert.doesNotMatch(en.slice(en.indexOf('<main'), en.indexOf('</main>')), /Vuosikortti|vuoroja/);
});

test('tuonti 201: kaikki FI-avaimet, sama teksti kuin koodissa, paikkamerkit ilmoitettu', () => {
  const keys = Object.keys(A.ANNUAL_TEXTS);
  assert.deepEqual(imp.map((r) => r.key), keys);
  for (const r of imp) {
    assert.equal(r.lang, 'fi');
    assert.equal(r.text, A.ANNUAL_TEXTS[r.key].fi);
    assert.deepEqual(r.placeholders, [...new Set(r.text.match(/\{\{[^}]+\}\}/g) || [])]);
    assert.ok(r.text.length <= r.max_len);
  }
});
