// UX-vaihe 3 / osa 12: etusivun yleisilme. Varaa-painike aina näkyvissä, yksi otsikkokirjasin, tasaiset kortit, vapaat paikat viikko-ohjelmassa.
// Ei migraatiota, ei tekstimuutoksia, URL-osoitteet ja hinnat ennallaan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/styles.css'), art = read('src/articles/articles.css'), render = read('src/render.mjs');

test('yksi otsikkoserif: Playfair Display ei ole fonttina eikä muuttujana', () => {
  for (const [name, s] of [['styles.css', css], ['articles.css', art]]) {
    assert.doesNotMatch(s, /@font-face\{[^}]*Playfair/, `${name}: ei Playfair-@font-facea`);
    assert.doesNotMatch(s, /var\(--disp\)/, `${name}: ei --disp-käyttöä`);
  }
  assert.doesNotMatch(css, /--disp:/);
  assert.doesNotMatch(render, /Playfair/);
  const families = [...css.matchAll(/@font-face\{font-family:"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(families)].sort(), ['Cormorant Garamond', 'Lato', 'Montserrat']);
});

test('hero- ja artikkeliotsikko käyttävät samaa otsikkoserifiä kuin osio-otsikot (--head)', () => {
  assert.match(css, /\.hero h1\{font:500 clamp\([^)]*\)\/1\.04 var\(--head\)/);
  assert.match(art, /\.art-band h1\{font:500 clamp\([^)]*\)\/1\.08 var\(--head\)/);
  assert.match(css, /--head:"Cormorant Garamond"/);
  assert.match(css, /\.sec-title\{[^}]*var\(--head\)/);
});

test('Varaa-painike on ylätunnisteessa aina: ei valikon sisällä eikä piilotettu millään leveydellä', () => {
  const start = render.indexOf('<header class="site-header">'), hdr = render.slice(start, render.indexOf('</header>', start));
  const outsideMenu = hdr.replace(/<details class="nav-mob">[\s\S]*?<\/details>/, '');
  assert.match(outsideMenu, /<a class="btn sm" href="\$\{bookHref\}">\$\{e\(u\.book\)\}<\/a>/, 'Varaa suoraan ylätunnisteessa');
  assert.match(css, /\.site-header\{position:sticky;top:0/);
  const rules = [...css.matchAll(/([^{}]*\.hdr>\.btn[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length >= 3);
  for (const [, sel, body] of rules) assert.doesNotMatch(body, /display:none|visibility:hidden/, `piilottaa Varaa: ${sel}`);
  assert.ok(css.includes('.hdr>.btn.sm{display:inline-flex;align-items:center;justify-content:center;min-height:44px'), 'kosketuskohde ≥ 44 px kapealla');
});

test('Valitse elämys -korttien hintarivi: kiinteä korkeus kahdelle riville, ensimmäinen rivi samalle tasolle', () => {
  assert.match(css, /\.xp \.xp-meta\{margin:auto 0 0;/);
  assert.match(css, /\.xp \.bd>\.xp-meta\{min-height:3\.1em\}/);
  assert.match(css, /\.xp \.card\{height:100%\}/);
});

test('viikko-ohjelman paikkatieto ja täynnä-tila säilyvät (ei piiloteta täyttä vuoroa)', () => {
  const logic = read('booking/shop/src/week-grid-logic.js'), view = read('booking/shop/src/week-grid-view.js'), texts = read('booking/shop/src/week-grid-texts.js');
  assert.match(logic, /remaining\) && \+x\.r\.remaining <= 3/);
  assert.match(logic, /full: !free\.length/);
  assert.match(view, /is-full/); assert.match(view, /is-low/);
  assert.match(texts, /vk_left_many/); assert.match(texts, /vk_legend_low/);
});
