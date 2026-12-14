// Joulun piilosivu /joulu/ (src/joulu-landing.mjs): hinnat, ostolinkit, ei linkkejä muualta, ei luonnosmerkintöjä.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { jouluBody, JOULU_BUY, joulu } from '../../src/joulu-landing.mjs';
import { site, BASE } from '../../src/lib.mjs';
const stripBase = (h) => (BASE ? h.split(`href="${BASE}/`).join('href="/') : h);

const body = jouluBody();
const text = body.replace(/<script>[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('ostopaketit: koodit ja hinnat yhdessä paikassa', () => {
  assert.equal(JOULU_BUY.entry.code, 'xmas26_entry_2'); assert.equal(JOULU_BUY.entry.price, 58); assert.equal(JOULU_BUY.entry.was, undefined);
  assert.equal(JOULU_BUY.peat.code, 'xmas26_peat_mask_2'); assert.equal(JOULU_BUY.peat.price, 79); assert.equal(JOULU_BUY.peat.was, 88);
  assert.equal(JOULU_BUY.arki.code, 'xmas26_arkivuoro_2'); assert.equal(JOULU_BUY.arki.price, 50);
  assert.equal(JOULU_BUY.sauna.price, 59);
});
test('kolme pakettikorttia järjestyksessä 50, 58, 79; rituaali ei mukana', () => {
  const cards = [...body.matchAll(/data-gift-code="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(cards, ['xmas26_arkivuoro_2', 'xmas26_entry_2', 'xmas26_peat_mask_2']);
  assert.ok(!/rituaali/i.test(body.replace(/avoin lahjakortti käy kaikkiin[^<]*/i, '')), 'rituaali mainittu');
  assert.ok(!body.includes('saunarituaali'));
});
test('Savusaunavuoro 58 €: ei tarjousmerkintää, ei yliviivattua hintaa', () => {
  const li = body.match(/<li class="jl-card" data-gift-code="xmas26_entry_2">[\s\S]*?<\/li>/)[0];
  assert.ok(li.includes('58 €')); assert.ok(!li.includes('Joulutarjous')); assert.ok(!li.includes('class="was"')); assert.ok(li.includes('myös viikonloppuisin'));
});
test('turvenaamiokortti: 88 € yliviivattu, 79 €, kuvausrivi otsikon alla', () => {
  const li = body.match(/<li class="jl-card" data-gift-code="xmas26_peat_mask_2">[\s\S]*?<\/li>/)[0];
  assert.ok(li.includes('Joulutarjous')); assert.ok(/class="was"[^>]*>(?:<span class="sr">[^<]*<\/span>)?88 €/.test(li)); assert.ok(li.includes('79 €'));
  assert.ok(li.indexOf('</h3><p class="inc">Sisältää yleisen savusaunavuoron sekä turvenaamion ja jalkakylvyn kahdelle.</p>') > 0);
});
test('ostolinkit: ?paketti=<koodi>, utm-merkintä, joulusauna kauppaan', () => {
  for (const c of ['xmas26_arkivuoro_2', 'xmas26_entry_2', 'xmas26_peat_mask_2']) assert.ok(stripBase(body).includes(`href="/lahjakortti/?paketti=${c}#gift-app" data-utm`), c);
  assert.ok(stripBase(body).includes('href="/varaa/#/tuote/sipoonjoen-joulusauna" data-utm'));
  assert.ok(stripBase(body).includes('href="/lahjakortti/#gift-app" data-utm'));
});
test('ei luonnosmerkintöjä', () => {
  for (const bad of ['Luonnos', 'luonnos', 'ehdotus', 'Ehdotus', 'vahvistetaan', 'tarkistetaan', 'ei julkaistu']) assert.ok(!text.includes(bad), bad);
  assert.ok(text.includes('24.12.'));
});
test('hinnat: 29–500, ei muita hintoja kuin sovitut', () => {
  assert.ok(text.includes('29 €–500 €'));
  const prices = new Set([...text.matchAll(/(\d+) €/g)].map((m) => m[1]));
  assert.deepEqual([...prices].sort((a, b) => a - b), ['29', '50', '58', '59', '79', '88', '192', '328', '500']);
});
test('sivu: ei sitemapissa, ei noindex, ei site.pages-listassa, canonical /joulu/', () => {
  assert.ok(!Object.values(site.pages).some((p) => p.fi === '/joulu/' || p.en === '/joulu/'));
  const html = joulu();
  // Testiympäristössä (GitHub Pages, SITE_ENV=test) koko sivusto on noindex; tuotannossa /joulu/ ei saa olla noindex (mainokset ohjaavat sinne).
  const robots = html.match(/<meta name="robots" content="([^"]*)"/);
  if (process.env.SITE_ENV === 'test') assert.ok(!robots || robots[1] === 'noindex,nofollow', robots && robots[1]);
  else assert.ok(!robots, 'tuotannossa /joulu/ ei saa olla noindex');
  assert.ok(/<link rel="canonical" href="[^"]*\/joulu\/">/.test(html));
  assert.equal((html.match(/<h1[ >]/g) || []).length, 1);
});
// 14.12.2026 (KOO-37): etusivun joulumainos linkittää sivulle, mutta linkki on omassa tiedostossaan (src/joulu-promo.mjs, testi joulumainos-etusivu.test.mjs); sivupohjat ja valikot eivät linkitä.
test('lähdekoodissa ei linkkiä /joulu/ muista sivupohjista', () => {
  for (const f of ['../../src/render.mjs', '../../src/home-front.mjs', '../../src/annual-promo.mjs', '../../content/site.json', '../../content/pages/gift.json']) {
    assert.ok(!readFileSync(new URL(f, import.meta.url), 'utf8').includes('/joulu/'), f);
  }
});
