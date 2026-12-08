// Koulutussivut /koulutus/ (FI) ja /training/ (EN) (src/training-pages.mjs, Joonas 8.12.2026): piilossa hakukoneilta, ei linkkejä muualta,
// ilmoittautumislinkit nykyisiin kauppatuotteisiin, hinnat ja päivät yhdestä paikasta, kaikki tekstit sivuteksteinä (tuonti 223).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { koulutus, training, koulutusBody, trainingBody, TRAINING_FACTS, KOULUTUS_PATH, TRAINING_PATH, fiRange, enRange } from '../../src/training-pages.mjs';
import { TRAINING_TEXTS, trainingImportRows } from '../../src/training-texts.mjs';
import { site, BASE } from '../../src/lib.mjs';

const root = new URL('../../', import.meta.url).pathname;
const rd = (p) => readFileSync(join(root, p), 'utf8');
const strip = (h) => (BASE ? h.split(`href="${BASE}/`).join('href="/') : h);
const text = (h) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const fi = strip(koulutus()), en = strip(training());

test('molemmat sivut: noindex,nofollow, canonical, hreflang vain toisiinsa, yksi h1', () => {
  for (const [html, self, other, lang] of [[fi, KOULUTUS_PATH, TRAINING_PATH, 'fi'], [en, TRAINING_PATH, KOULUTUS_PATH, 'en']]) {
    assert.ok(html.includes('<meta name="robots" content="noindex,nofollow">'), self);
    assert.equal((html.match(/<meta name="robots"/g) || []).length, 1);
    assert.match(html, new RegExp(`<link rel="canonical" href="[^"]*${self}">`));
    const alts = [...html.matchAll(/<link rel="alternate" hreflang="(\w+)" href="([^"]+)">/g)].map((m) => [m[1], new URL(m[2]).pathname.replace(BASE, '')]);
    assert.deepEqual(alts.sort(), [[lang, self], [lang === 'fi' ? 'en' : 'fi', other]].sort());
    assert.match(html, new RegExp(`<html lang="${lang}">`));
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
    assert.ok(html.includes(`href="${other}"`), 'kielivalinta toiselle sivulle');
  }
});

test('robots.txt: /koulutus/ ja /training/ estetty, /_siirto/ säilyy; ei sitemapissa eikä site.pages-listassa', () => {
  const b = rd('scripts/build.mjs');
  const line = b.split('\n').find((l) => l.startsWith("write('/robots.txt'"));
  for (const d of ['Disallow: /_siirto/', 'Disallow: /koulutus/', 'Disallow: /training/']) assert.ok(line.includes(d), d);
  assert.ok(!Object.values(site.pages).some((p) => [KOULUTUS_PATH, TRAINING_PATH].includes(p.fi) || [KOULUTUS_PATH, TRAINING_PATH].includes(p.en)));
  // Sivumap rakennetaan vain site.pages-listasta ja artikkeleista: sivut kirjoitetaan write():llä mutta eivät urls-listaan.
  assert.ok(!/urls\.push\([^)]*(KOULUTUS|TRAINING)/.test(b));
  const sm = join(root, 'dist/sitemap.xml');
  if (existsSync(sm)) assert.ok(!/\/(koulutus|training)\//.test(readFileSync(sm, 'utf8')), 'dist/sitemap.xml');
  const rb = join(root, 'dist/robots.txt');
  if (existsSync(rb) && process.env.SITE_ENV !== 'test') for (const d of ['Disallow: /_siirto/', 'Disallow: /koulutus/', 'Disallow: /training/']) assert.ok(readFileSync(rb, 'utf8').includes(d), `dist/robots.txt ${d}`);
});

test('ei linkkejä muualta: sivupohjat, valikko, footer ja sisällöt eivät viittaa /koulutus/ tai /training/', () => {
  const files = ['src/render.mjs', 'src/home-front.mjs', 'src/annual-promo.mjs', 'src/joulu-landing.mjs', 'src/treatments-page.mjs', 'src/event-cards.mjs', 'content/site.json', 'content/cards.json',
    ...readdirSync(join(root, 'content/pages')).map((f) => `content/pages/${f}`)];
  for (const f of files) assert.ok(!/["'(=](?:https?:\/\/saunotus\.fi)?\/(koulutus|training)\//.test(rd(f)), f);
  const dist = join(root, 'dist');
  if (existsSync(join(dist, 'koulutus/index.html'))) {
    const bad = [];
    const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) { if (!['koulutus', 'training', 'hallinta', 'booking'].includes(n)) walk(p); } else if (n.endsWith('.html') && /href="[^"]*\/(koulutus|training)\/"/.test(readFileSync(p, 'utf8'))) bad.push(p); } };
    walk(dist);
    assert.deepEqual(bad, []);
  }
});

test('ilmoittautuminen: nykyiset kauppalinkit (samat kuin saunakoulutus.fi ja saunahealer.com)', () => {
  assert.ok(fi.includes('href="/varaa/#/tuote/saunottajakoulutus-2027"'));
  const body = strip(trainingBody({ now: '2026-12-08' }));
  for (const s of ['intro-course-saunotus-ritual-foundations', 'retreat-2-vihta-herbal-healing', 'retreat-3-forest-sauna-ceremony', 'full-training-15-days-in-one-go']) assert.ok(body.includes(`href="/en/book/#/tuote/${s}"`), s);
  // Retreat 1:llä ei ole tulevia päiviä (30.11.–4.12.2026 meni): ei varauslinkkiä, vaan kysy-painike
  assert.ok(!body.includes('#/tuote/retreat-1-sauna-healing'));
  assert.ok(body.includes('mailto:savusauna@saunotus.fi?subject='));
  // ei omaa ilmoittautumislomaketta
  assert.ok(!/<form[\s>]/.test(fi + en));
});

test('faktat: hinnat ja päivät lähteiden mukaan; menneet päivät pois', () => {
  const F = TRAINING_FACTS;
  assert.equal(F.fi.price, 2400); assert.equal(F.fi.deposit, 200); assert.equal(F.fi.weekends.length, 6);
  assert.deepEqual(F.fi.weekends.map(fiRange), ['22.–24.1.2027', '5.–7.3.2027', '16.–18.4.2027', '21.–23.5.2027', '13.–15.8.2027', '3.–5.9.2027']);
  const ft = text(koulutusBody());
  for (const d of ['22.–24.1.2027', '3.–5.9.2027', '2400 €', '200 €', 'klo 19–22', 'klo 11–18', 'klo 9–16', 'Hindsbyntie 124']) assert.ok(ft.includes(d), d);
  assert.deepEqual([...new Set([...ft.matchAll(/(\d+) €/g)].map((m) => m[1]))].sort((a, b) => a - b), ['60', '200', '2400']);
  assert.equal(F.en.intro.price, 890); assert.equal(F.en.full.price, 4200); assert.ok(F.en.retreats.every((r) => r.price === 1500));
  const et = text(trainingBody({ now: '2026-12-08' }));
  for (const p of ['€890', '€1,500', '€4,200', '€200', '€500', '19–21 April 2027', '8–12 February 2027', '7–11 June 2027', '8–12 + 15–21 February 2027', '7–11 + 14–20 June 2027']) assert.ok(et.includes(p), p);
  assert.ok(!/2026/.test(et.replace(/© 2026/, '')), 'menneitä 2026-päiviä näkyvissä');
  assert.deepEqual([...new Set([...et.matchAll(/€([\d,]+)/g)].map((m) => m[1]))].sort(), ['1,500', '200', '4,200', '500', '60', '890']);
  assert.equal(enRange(['2026-11-30', '2026-12-04']), '30 November – 4 December 2026');
});

test('tuonti 223 = TRAINING_TEXTS: uudet avaimet, FI-avaimet fi ja EN-avaimet en, paikkamerkit oikein', () => {
  const imp = JSON.parse(rd('content/site-texts.pending-import-223.json'));
  assert.deepEqual(imp, trainingImportRows());
  for (const r of imp) {
    assert.match(r.key, /^(page|seo)\.(koulutus|training)\./);
    assert.equal(r.lang, /\.koulutus\./.test(r.key) ? 'fi' : 'en', r.key);
    assert.ok(r.text.trim(), r.key);
    assert.deepEqual([...r.placeholders].sort(), [...new Set(r.text.match(/\{\{var:\w+\}\}/g) || [])].sort(), r.key);
    assert.ok(!/\d\s?€|€\s?\d/.test(r.text) || /terms|faq\.a7/.test(r.key), `hinta tekstissä: ${r.key}`);
  }
  assert.equal(new Set(imp.map((r) => r.key)).size, imp.length);
});

test('jokainen teksti on käytössä ja oletukset näkyvät sivulla', () => {
  const src = rd('src/training-pages.mjs');
  const html = (fi + en).replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const unused = Object.keys(TRAINING_TEXTS).filter((k) => {
    const short = k.replace(/^(page|seo)\.(koulutus|training)\./, '');
    const plain = TRAINING_TEXTS[k].split(/\{\{var:\w+\}\}/)[0].trim();
    return !(plain && html.includes(plain.replace(/&/g, '&'))) && !src.includes(`'${short}'`);
  });
  assert.deepEqual(unused, []);
});

test('ei luonnosmerkintöjä eikä testiaineistoa', () => {
  const t = text(fi + en);
  for (const bad of ['Luonnos', 'luonnos', 'Lorem', 'TODO', 'TARKISTA', 'undefined', 'NaN']) assert.ok(!t.includes(bad), bad);
});
