// Käytännön info päävalikkoon (Joonas 3.12.2026 klo 12.16, backlog #67).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

delete process.env.SITE_ENV;
process.env.SITE_URL = 'https://saunotus.fi';

const R = await import('../src/render.mjs');
const site = JSON.parse(readFileSync(new URL('../content/site.json', import.meta.url), 'utf8'));
const imp = JSON.parse(readFileSync(new URL('../content/site-texts.pending-import-202.json', import.meta.url), 'utf8'));

const deskNav = (html) => html.match(/<nav class="nav-desk"[^>]*>([\s\S]*?)<\/nav>/)[1];
const mobNav = (html) => html.match(/<details class="nav-mob">[\s\S]*?<nav[^>]*>([\s\S]*?)<\/nav>/)[1];
const hrefs = (nav) => [...nav.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);

test('sivun osoitteet pysyvät: /info/ ja /en/info/', () => {
  assert.deepEqual(site.pages.info, { fi: '/info/', en: '/en/info/' });
});

test('päävalikossa on Käytännön info viimeisenä, lahjakortti pysyy indeksissä 3', () => {
  assert.equal(site.ui.fi.nav.at(-1)[0], 'info');
  assert.equal(site.ui.fi.nav.at(-1)[1], 'Käytännön info');
  assert.equal(site.ui.en.nav.at(-1)[0], 'info');
  assert.equal(site.ui.en.nav.at(-1)[1], 'Practical info');
  assert.equal(site.ui.fi.nav[3][0], 'gift');
  assert.equal(site.ui.en.nav[3][0], 'gift');
  assert.equal(site.ui.fi.nav[4][0], 'companies');
  assert.equal(site.ui.en.nav[4][0], 'companies');
});

test('tuonti 202: nav.main.info FI+EN, EN sama kuin ui.footer.info', () => {
  const fi = imp.find((r) => r.key === 'nav.main.info' && r.lang === 'fi');
  const en = imp.find((r) => r.key === 'nav.main.info' && r.lang === 'en');
  assert.equal(fi?.text, 'Käytännön info');
  assert.equal(en?.text, 'Practical info');
  assert.equal(en?.text, site.ui.en.footerInfo);
  assert.equal(fi.class, 'normal');
  assert.equal(en.class, 'normal');
  assert.equal(imp.length, 2);
});

test('FI ja EN: kohta näkyy työpöytä- ja mobiilivalikossa, aktiivinen info-sivulla, URL ennallaan', () => {
  for (const [lang, path, label] of [['fi', '/info/', 'Käytännön info'], ['en', '/en/info/', 'Practical info']]) {
    const info = R.info(lang);
    const home = R.home(lang, { articlesHtml: '' });
    for (const nav of [deskNav(info), mobNav(info), deskNav(home), mobNav(home)]) {
      assert.match(nav, new RegExp(`href="${path.replaceAll('/', '\\/')}"`));
      assert.ok(nav.includes(`>${label}<`) || nav.includes(`>${label}</a>`), `${lang} ${label} puuttuu`);
      assert.equal(hrefs(nav).filter((h) => h === path || h.endsWith(path)).length, 1, `${lang} duplikaatti`);
    }
    assert.match(deskNav(info), new RegExp(`href="${path.replaceAll('/', '\\/')}" aria-current="page"`));
    assert.match(mobNav(info), new RegExp(`href="${path.replaceAll('/', '\\/')}" aria-current="page"`));
    assert.doesNotMatch(deskNav(home), /\/info\/" aria-current="page"/);
    assert.doesNotMatch(deskNav(R.sauna(lang)), /\/info\/" aria-current="page"/);
    assert.doesNotMatch(deskNav(R.gift(lang)), /\/info\/" aria-current="page"/);
  }
});
