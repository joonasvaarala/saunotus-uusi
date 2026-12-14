// Etusivun joulumainos (KOO-37, Joonas t672u 14.12.2026): src/joulu-promo.mjs. Tekstit = joulusivun omat, vain FI, piiloutuu 25.12.2026 Suomen aikaa.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

delete process.env.SITE_ENV;
process.env.SITE_URL = 'https://saunotus.fi';
const P = await import('../../src/joulu-promo.mjs');
const R = await import('../../src/render.mjs');
const { JOULU_TEXTS } = await import('../../src/joulu-texts.mjs');
const { jouluBody } = await import('../../src/joulu-landing.mjs');
const imp = JSON.parse(readFileSync(new URL('../../content/site-texts.pending-import-226.json', import.meta.url), 'utf8'));
const css = readFileSync(new URL('../../src/styles.css', import.meta.url), 'utf8');

const NOW = Date.UTC(2026, 11, 14, 15, 0, 0);
const fi = R.home('fi', { now: NOW });
const promo = (html) => (html.match(/<section class="section xm-sec"[\s\S]*?<\/section>/) || [''])[0];

test('FI-etusivu: joulumainos heron jälkeen, ennen Valitse elämys -osiota', () => {
  const p = promo(fi);
  assert.ok(p, 'mainos puuttuu');
  const iHero = fi.indexOf('<section class="hero home">'), iPromo = fi.indexOf('id="joulumainos"'), iChoose = fi.indexOf('id="valitse-elamys"');
  assert.ok(iHero >= 0 && iHero < iPromo && iPromo < iChoose, 'järjestys hero → mainos → valitse-elamys');
  assert.equal((fi.match(/id="joulumainos"/g) || []).length, 1);
});

test('linkit: CTA ja joulusauna-linkki osoittavat olemassa olevaan /joulu/-sivuun (#joulusauna on sivulla)', () => {
  const p = promo(fi);
  const hrefs = [...p.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1].replace(/^https?:\/\/[^/]+/, ''));
  assert.equal(hrefs.length, 2);
  assert.ok(hrefs[0].endsWith('/joulu/'), hrefs[0]);
  assert.ok(hrefs[1].endsWith('/joulu/#joulusauna'), hrefs[1]);
  assert.match(jouluBody(), /id="joulusauna"/);
});

test('tekstit ovat joulusivun omia sanamuotoja eikä mainoksessa ole hintoja tai tarjousväitteitä', () => {
  const T = P.XMAS_PROMO_TEXTS;
  assert.equal(T['ui.site.xmas_title'], JOULU_TEXTS['page.joulu.hero.title']);
  assert.equal(T['ui.site.xmas_text'], JOULU_TEXTS['page.joulu.hero.text']);
  assert.equal(T['ui.site.xmas_deadline'], JOULU_TEXTS['page.joulu.deadline.strong']);
  assert.equal(T['ui.site.xmas_sauna'], JOULU_TEXTS['page.joulu.deadline.note']);
  const text = promo(fi).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(text, /€|alennus|tarjous|%/i);
  for (const v of Object.values(T)) assert.match(text, new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')));
});

test('saavutettavuus: otsikko-aria, koriste-kuva alt="" ja lazy, ei ulkoisia kirjastoja', () => {
  const p = promo(fi);
  assert.match(p, /aria-labelledby="xm-title"/);
  assert.match(p, /<h2 id="xm-title"/);
  assert.match(p, /<img [^>]*alt=""[^>]*loading="lazy"/);
  assert.match(p, /joulu-hero-640\.avif/);
  assert.doesNotMatch(p, /<script[^>]*src=/);
  assert.match(css, /\.xm :focus-visible/);
});

test('EN-etusivu: ei mainosta eikä linkkiä suomenkieliselle joulusivulle', () => {
  const en = R.home('en', { now: NOW });
  assert.equal(promo(en), '');
  assert.doesNotMatch(en, /joulumainos|\/joulu\//);
});

test('piiloutuminen: raja = 25.12.2026 00:00 Suomen aikaa; build ei renderöi rajan jälkeen', () => {
  assert.equal(P.XMAS_PROMO_END, new Date('2026-12-25T00:00:00+02:00').getTime());
  assert.ok(promo(R.home('fi', { now: P.XMAS_PROMO_END - 1 })), '24.12. 23:59:59 Suomen aikaa: näkyy');
  assert.equal(promo(R.home('fi', { now: P.XMAS_PROMO_END })), '', '25.12. 00:00: ei näy');
  assert.equal(P.xmasPromoHtml('fi', P.XMAS_PROMO_END + 86400000), '');
});

test('ajonaikainen piilotus: skripti piilottaa mainoksen rajan jälkeen, ei ennen', () => {
  const html = P.xmasPromoHtml('fi', NOW);
  const js = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const run = (clock) => {
    const el = { hidden: false };
    const RealDate = Date;
    const FakeDate = class extends RealDate { static now() { return clock; } };
    vm.runInNewContext(js, { document: { getElementById: (id) => (id === 'joulumainos' ? el : null) }, Date: FakeDate });
    return el.hidden;
  };
  assert.equal(run(P.XMAS_PROMO_END - 1), false);
  assert.equal(run(P.XMAS_PROMO_END), true);
  assert.equal(run(P.XMAS_PROMO_END + 5 * 86400000), true);
  assert.match(css, /\.xm-sec\[hidden\]\{display:none\}/);
});

test('tuonti 226: vain uudet FI-avaimet ui.site.xmas_*, rivit = koodin oletukset', () => {
  assert.deepEqual(imp, P.xmasPromoImportRows());
  assert.equal(imp.length, Object.keys(P.XMAS_PROMO_TEXTS).length);
  for (const r of imp) { assert.match(r.key, /^ui\.site\.xmas_/); assert.equal(r.lang, 'fi'); assert.equal(r.kind, 'plain'); assert.ok(r.max_len >= r.text.length); }
});

test('joulusivu itse ei muutu: hinnat ja ostolinkit ennallaan', () => {
  const body = jouluBody();
  assert.ok(body.includes('xmas26_peat_mask_2') && body.includes('29 €'));
});
