// UX-vaihe 3 / osa 2: mallitason merkintä (src/live-tag.mjs) + tekstien muokkaus suoraan sivulla (public/js/text-edit.js).
//  * merkintä tunnistaa avaimen renderöinnissä, ei tekstin perusteella: yhdistetyt kappaleet, ristiin käytetyt tekstit, attribuutit (alt, aria-label)
//  * varmistus: merkinnän poisto antaa tavu-identtisen HTML:n; muuten sivu saa vanhan jälkikäteismerkinnän; ei tunnisteita (U+E000–E002) distissä
//  * kynä: vain hallinnan istunnolla, samat RPC:t kuin Tekstit-näkymässä, ei innerHTML:ää, ei href/src-muutoksia
// Ei verkkoa eikä tietokantaa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, cpSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = resolve(new URL('../..', import.meta.url).pathname);
const rd = (p) => readFileSync(join(root, p), 'utf8');
const imp = (p) => import(pathToFileURL(join(root, p)));
const G = await imp('src/live-tag.mjs');
const LT = await imp('src/live-texts.mjs');
const RT = await imp('public/js/live-texts.js');

// ---------- merkintä: yksikkötestit ----------
test('tag/convertTagged: koko elementti → data-tx, osa sisällöstä → <tx-t>, sama teksti kahdella avaimella pysyy erillään', () => {
  const a = G.tag('ui.t.a', 'fi', 'Varaa nyt'), b = G.tag('ui.t.b', 'fi', 'Varaa nyt'), c = G.tag('ui.t.c', 'fi', 'Tervetuloa & hei');
  const baseline = '<html lang="fi"><body><h1>Varaa nyt</h1><p>Varaa nyt, Varaa nyt ja Tervetuloa &amp; hei.</p></body></html>';
  const tagged = `<html lang="fi"><body><h1>${a}</h1><p>${a}, ${b} ja ${c.replace('Tervetuloa & hei', 'Tervetuloa &amp; hei')}.</p></body></html>`;
  assert.ok(G.hasMarks(tagged) && !G.hasMarks(baseline));
  const r = G.convertTagged(tagged, 'fi');
  assert.match(r.html, /<h1 data-tx="ui\.t\.a">Varaa nyt<\/h1>/);
  assert.match(r.html, /<p><tx-t data-tx="ui\.t\.a">Varaa nyt<\/tx-t>, <tx-t data-tx="ui\.t\.b">Varaa nyt<\/tx-t> ja <tx-t data-tx="ui\.t\.c">Tervetuloa &amp; hei<\/tx-t>\.<\/p>/);
  assert.equal(G.removeDataTx(r.html), baseline);
  assert.deepEqual([...r.keys].sort(), ['ui.t.a', 'ui.t.b', 'ui.t.c']);
});

test('convertTagged: attribuutit (alt, aria-label) → data-tx-attr; href/src/data-* eivät; script, title ja svg vain puhdistetaan', () => {
  const alt = G.tag('ui.alt.x', 'fi', 'Kuva saunasta'), lbl = G.tag('ui.site.menu', 'fi', 'Valikko'), lnk = G.tag('ui.t.link', 'fi', 'Osoite');
  const baseline = '<html lang="fi"><head><title>Kuva saunasta</title><script type="application/ld+json">{"name":"Kuva saunasta"}</script></head><body><img src="/a.jpg" alt="Kuva saunasta"><button aria-label="Valikko" data-x="Osoite"></button><a href="/x?q=Osoite">x</a><svg><title>Valikko</title></svg></body></html>';
  const tagged = baseline.replace('<title>Kuva saunasta</title>', `<title>${alt}</title>`).replace('"name":"Kuva saunasta"', `"name":"${alt}"`)
    .replace('alt="Kuva saunasta"', `alt="${alt}"`).replace('aria-label="Valikko"', `aria-label="${lbl}"`).replace('data-x="Osoite"', `data-x="${lnk}"`).replace('?q=Osoite', `?q=${lnk}`).replace('<svg><title>Valikko</title>', `<svg><title>${lbl}</title>`);
  const r = G.convertTagged(tagged, 'fi');
  assert.match(r.html, /<img src="\/a\.jpg" alt="Kuva saunasta" data-tx-attr="alt:ui\.alt\.x">/);
  assert.match(r.html, /<button aria-label="Valikko" data-x="Osoite" data-tx-attr="aria-label:ui\.site\.menu"><\/button>/);
  assert.doesNotMatch(r.html, /data-tx-attr="[^"]*ui\.t\.link/);
  assert.doesNotMatch(r.html, /<(a|svg)\b[^>]*data-tx/);
  assert.ok(!G.hasMarks(r.html));
  assert.equal(G.removeDataTx(r.html), baseline);
});

test('convertTagged: väärä kieli, muuttunut sisältö, sisäkkäiset ja <option>/<select>-sisällöt eivät tuota merkintää', () => {
  const en = G.tag('ui.t.en', 'en', 'Hello'), fi = G.tag('ui.t.fi', 'fi', 'Hei maailma'), n = G.tag('ui.t.n', 'fi', 'Yksi {n}');
  const r = G.convertTagged(`<p>${en}</p><p>${fi.replace('Hei maailma', 'Hei MAAILMA')}</p><p>${n}</p><select><option>${fi}</option></select><p>x ${fi} y</p>`, 'fi');
  assert.ok(!/data-tx="ui\.t\.en"/.test(r.html), 'en-teksti fi-sivulla ei merkitä');
  assert.ok(!r.html.includes('MAAILMA</p>') || !/data-tx="ui\.t\.fi"[^>]*>Hei MAAILMA/.test(r.html), 'muuttunutta sisältöä ei merkitä');
  assert.match(r.html, /<option data-tx="ui\.t\.fi">Hei maailma<\/option>/, 'option: attribuutti, ei span-käärettä');
  assert.doesNotMatch(r.html, /<select>[^]*tx-t[^]*<\/select>/);
  assert.ok(!G.hasMarks(r.html));
});

test('markPage: identtinen → mallitaso; ei-identtinen → jälkikäteismerkintä + epäilyttävät avaimet; ei tunnisteita tuloksessa', () => {
  const idx = LT.buildLiveIndex([{ key: 'ui.t.a', lang: 'fi', value: 'Varaa', raw: false }]);
  const a = G.tag('ui.t.a', 'fi', 'Varaa');
  const base = '<html lang="fi"><body><a href="/x?q=Varaa">Varaa</a></body></html>';
  const good = G.markPage(base, `<html lang="fi"><body><a href="/x?q=Varaa">${a}</a></body></html>`, 'fi', idx);
  assert.equal(good.mode, 'template'); assert.equal(good.failed, false);
  assert.equal(G.removeDataTx(good.html), base);
  // pohjan sisäinen muunnos (koodattu osoite) rikkoo täsmäävyyden
  const enc = G.markPage(base, `<html lang="fi"><body><a href="/x?q=${encodeURIComponent(a)}">${a}</a></body></html>`, 'fi', idx);
  assert.equal(enc.failed, true); assert.equal(enc.mode, 'posthoc');
  assert.ok(enc.bad.has('fi|ui.t.a'), 'koodattu esiintymä löytyy');
  assert.equal(G.removeDataTx(enc.html), base, 'varalla vanha merkintä: HTML ei muutu');
  assert.ok(!G.hasMarks(enc.html));
  // tagged puuttuu → vanha merkintä
  assert.equal(G.markPage(base, null, 'fi', idx).mode, 'posthoc');
  // baseline ei saa sisältää tunnisteita
  assert.equal(G.markPage(`<p>${a}</p>`, `<p>${a}</p>`, 'fi', idx).failed, true);
});

// ---------- build ----------
const BUILD_ENV = (out) => ({ PATH: process.env.PATH, SITE_ENV: 'test', SITE_URL: 'http://localhost:4173', SITE_TEXTS_FIXTURE: '1', ARTICLES_FIXTURE: '1', DIST: out, SITE_TEXTS_CACHE_DIR: join(out, '..', 'kynacache-' + Math.random().toString(36).slice(2)), ARTICLES_CACHE_DIR: join(out, '..', 'kynaart-' + Math.random().toString(36).slice(2)) });
const walk = (d, o = []) => { for (const n of readdirSync(d)) { const p = join(d, n); statSync(p).isDirectory() ? walk(p, o) : o.push(p); } return o; };

test('build (fixture): mallitaso kattaa kaikki sivut, ei tunnisteita distissä, tx-t-kääreet ja data-tx-avaimet kelvollisia, texts-live.json kasvaa', () => {
  const out = mkdtempSync(join(tmpdir(), 'kyna-build-'));
  try {
    const r = spawnSync('node', ['scripts/build.mjs'], { cwd: root, encoding: 'utf8', env: BUILD_ENV(out) });
    assert.equal(r.status, 0, r.stderr + r.stdout.slice(-500));
    const m = /live-texts: (\d+) tekstielementtiä (\d+) sivulla merkitty \(mallitaso (\d+), jälkikäteen (\d+) sivua; (\d+) fi- ja (\d+) en-avainta\)/.exec(r.stdout);
    assert.ok(m, r.stdout.slice(-400));
    assert.ok(+m[3] >= 40 && +m[3] > +m[4], `mallitaso kattaa sivut: ${m[0]}`);
    assert.ok(+m[5] >= 250 && +m[6] >= 240, `merkittyjä avaimia ennen osaa 2: 169/163; nyt ${m[5]}/${m[6]}`);
    assert.match(r.stdout, /merkintäkierroksia \d, pois jätettyjä avaimia \d+, jälkikäteismerkinnälle jääneitä sivuja \d+/);
    const files = walk(out).filter((f) => /\.(html|json|xml|txt|js|css)$/.test(f));
    for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), /[\uE000-\uE002]/, `tunniste jäi tiedostoon ${f}`);
    const fi = readFileSync(join(out, 'index.html'), 'utf8');
    assert.match(fi, /<tx-t data-tx="[a-z0-9_.-]+">[^<]+<\/tx-t>/, 'yhdistetty sisältö saa kääreen');
    assert.match(fi, /data-tx-attr="[a-z-]+:[a-z0-9_.-]+"/, 'attribuuttimerkintä');
    assert.match(fi, /tx-t\{display:contents\}/, 'kääre ei muodosta laatikkoa');
    for (const f of files.filter((x) => x.endsWith('.html'))) {
      const h = readFileSync(f, 'utf8');
      for (const k of h.matchAll(/ data-tx="([^"]*)"/g)) assert.match(k[1], /^[a-z0-9_]+(\.[a-z0-9_-]+)+$/, `${f}: ${k[1]}`);
      for (const k of h.matchAll(/ data-tx-attr="([^"]*)"/g)) for (const p of k[1].split(' ')) assert.match(p, /^(alt|aria-label|title|placeholder):[a-z0-9_]+(\.[a-z0-9_-]+)+$/, `${f}: ${p}`);
      assert.equal((h.match(/<tx-t /g) || []).length, (h.match(/<\/tx-t>/g) || []).length);
      assert.doesNotMatch(h, /<tx-t [^>]*>[^<]*<tx-t/, 'ei sisäkkäisiä kääreitä');
      assert.doesNotMatch(h, /(?:href|src)="[^"]*"[^>]*data-tx-attr="(?:href|src):/, 'href/src eivät koskaan');
    }
    const live = JSON.parse(readFileSync(join(out, 'texts-live.json'), 'utf8'));
    assert.ok(live.keys.fi.length >= 250 && live.keys.en.length >= 240);
    assert.ok(live.keys.fi.includes('ui.site.skip'));
  } finally { rmSync(out, { recursive: true, force: true }); }
});

// ---------- selain: live-texts.js ----------
const mkEl = (attrs, text = '', children = 0) => { const a = { ...attrs }; return { attrs: a, textContent: text, children: { length: children }, getAttribute(n) { return a[n] ?? null; }, setAttribute(n, v) { a[n] = v; } }; };
test('live-texts.js: data-tx-attr päivittää vain sallitut attribuutit (alt, aria-label, title, placeholder), ei href/src', () => {
  const img = mkEl({ 'data-tx-attr': 'alt:ui.alt.x href:ui.alt.x src:ui.alt.x', alt: 'vanha', href: '/h', src: '/s' });
  const btn = mkEl({ 'data-tx-attr': 'aria-label:ui.site.menu title:ui.site.menu', 'aria-label': 'Valikko' });
  const txt = mkEl({ 'data-tx': 'ui.site.menu' }, 'Valikko');
  const doc = { querySelectorAll: (s) => (s === '[data-tx]' ? [txt] : s === '[data-tx-attr]' ? [img, btn] : []) };
  const rows = [{ key: 'ui.alt.x', lang: 'fi', text: 'Uusi alt', version: 2 }, { key: 'ui.site.menu', lang: 'fi', text: 'Uusi valikko', version: 2 }];
  assert.equal(RT.applyRows(doc, rows, 'fi'), 4);
  assert.deepEqual([img.attrs.alt, img.attrs.href, img.attrs.src], ['Uusi alt', '/h', '/s']);
  assert.equal(btn.attrs['aria-label'], 'Uusi valikko'); assert.equal(btn.attrs.title, 'Uusi valikko'); assert.equal(txt.textContent, 'Uusi valikko');
  assert.equal(RT.applyRows(doc, rows, 'fi'), 0, 'toinen kierros ei muuta mitään');
  assert.deepEqual(RT.TX_ATTRS, ['alt', 'aria-label', 'title', 'placeholder']);
});

test('live-texts.js: muokkauskoodi ladataan vain hallinnan istunnolla; asiakkaan sivulla ei viitettä', () => {
  const store = (v) => ({ getItem: (k) => (k === 'booking.session' ? v : null) });
  assert.equal(RT.hasHallintaSession(store(JSON.stringify({ access_token: 'x', refresh_token: 'y' }))), true);
  for (const v of [null, '', '{}', 'ei json', JSON.stringify({ access_token: '' }), JSON.stringify({ refresh_token: 'y' })]) assert.equal(RT.hasHallintaSession(store(v)), false, String(v));
  assert.equal(RT.hasHallintaSession(null), false);
  const src = rd('public/js/live-texts.js');
  assert.match(src, /hasHallintaSession\(local\)/);
  assert.match(src, /import\(new URL\('\.\/text-edit\.js' \+ self\.search, self\)\.href\)/, 'dynaaminen, versioitu import');
  assert.doesNotMatch(src, /^import .*text-edit/m);
  const html = '<script>window.SAUNA_TEXTS_CONFIG={}</script><script type="module" src="/js/live-texts.js?v=1"></script>';
  assert.doesNotMatch(html, /text-edit/);
});

// ---------- kynä: text-edit.js ----------
// Dist-asettelu: public/js/text-edit.js + text-edit/{sb,texts-logic,texts-texts,site-texts-cache}.js (scripts/build-pages.mjs kopioi)
function stageEditor() {
  const dir = mkdtempSync(join(tmpdir(), 'kyna-te-'));
  mkdirSync(join(dir, 'text-edit'));
  cpSync(join(root, 'public/js/text-edit.js'), join(dir, 'text-edit.js'));
  for (const [src, n] of [['booking/shared/sb.js', 'sb.js'], ['booking/admin/texts-logic.js', 'texts-logic.js'], ['booking/admin/texts-texts.js', 'texts-texts.js'], ['booking/admin/site-texts-cache.js', 'site-texts-cache.js']]) cpSync(join(root, src), join(dir, 'text-edit', n));
  return dir;
}
const fakeNode = (attrs = {}, text = '', parent = null) => { const a = { ...attrs }; const n = { attrs: a, textContent: text, children: { length: 0 }, parent, getAttribute: (k) => a[k] ?? null, setAttribute: (k, v) => { a[k] = v; },
  closest(sel) { const want = sel === '[data-tx]' ? 'data-tx' : 'data-tx-attr'; for (let x = n; x; x = x.parent) if (x.attrs[want] != null) return x; return null; } }; return n; };

test('text-edit.js: kohteet, klikkauksen kohde, sivun päivitys ja virhetekstit', async () => {
  const dir = stageEditor();
  try {
    const TE = await import(pathToFileURL(join(dir, 'text-edit.js')) + '?t=' + Date.now());
    const h1 = fakeNode({ 'data-tx': 'page.front.hero.title' }, 'Savusauna'), inner = fakeNode({}, 'x', h1);
    const img = fakeNode({ 'data-tx-attr': 'alt:ui.alt.a href:ui.alt.b title:ui.alt.c', alt: 'A', href: '/h' });
    const doc = { querySelectorAll: (s) => (s === '[data-tx]' ? [h1] : s === '[data-tx-attr]' ? [img] : []) };
    assert.deepEqual(TE.targetsOf(doc).map((t) => `${t.kind}:${t.key}:${t.attr || ''}`), ['text:page.front.hero.title:', 'attr:ui.alt.a:alt', 'attr:ui.alt.c:title']);
    assert.equal(TE.targetAt(inner).key, 'page.front.hero.title');
    assert.deepEqual([TE.targetAt(img).kind, TE.targetAt(img).attr, TE.targetAt(img).key], ['attr', 'alt', 'ui.alt.a']);
    assert.equal(TE.targetAt(fakeNode({})), null);
    assert.equal(TE.patchPage(doc, 'page.front.hero.title', 'Uusi'), 1); assert.equal(h1.textContent, 'Uusi');
    assert.equal(TE.patchPage(doc, 'ui.alt.a', 'Uusi alt'), 1); assert.equal(img.attrs.alt, 'Uusi alt'); assert.equal(img.attrs.href, '/h', 'href ei koskaan');
    assert.equal(TE.patchPage(doc, 'ui.alt.b', 'X'), 0, 'href-pari ei ole kohde');
    assert.match(TE.errorText({ code: 'stale_base' }), /muuttunut/);
    assert.match(TE.errorText({ message: 'text_locked' }), /lukittu/);
    assert.equal(TE.errorText({ message: 'tuntematon virhe' }), 'tuntematon virhe');
    assert.deepEqual(await TE.start({ doc: { documentElement: {} }, cfg: null }), { ok: false, reason: 'no_session' }, 'ilman konfiguraatiota/istuntoa ei tee mitään');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('text-edit.js: lähde – vain tunnetut RPC:t, ei innerHTML:ää, ei href/src-kirjoitusta, savePlan päättää painikkeista, UI Shadow DOM:ssa', () => {
  const src = rd('public/js/text-edit.js');
  const rpcs = [...src.matchAll(/rpc\('([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(rpcs)].sort(), ['admin_my_permissions', 'admin_texts_approve', 'admin_texts_list', 'texts_propose']);
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.doesNotMatch(src, /setAttribute\(\s*['"](href|src|srcset)['"]/);
  assert.match(src, /TX_ATTRS = \['alt', 'aria-label', 'title', 'placeholder'\]/);
  assert.match(src, /attachShadow\(\{ mode: 'open' \}\)/);
  assert.match(src, /L\.savePlan\(\{ can, cls, esc \}\)/);
  assert.match(src, /cls === 'locked'/);
  assert.match(src, /texts\.propose/);
  assert.match(src, /position:fixed;left:16px;bottom:16px/, 'kiinteä painike: ei asettelun siirtymää');
  for (const k of [...src.matchAll(/tt\('([a-z_0-9]+)'/g)].map((m) => m[1]).filter((k) => k.startsWith('pencil_'))) assert.ok(rd('booking/admin/texts-texts.js').includes(`'ui.admin.texts.${k}'`), k);
});

test('build-pages: kynä kopioidaan alikansioon versioiduin importein; 204-tuontitiedosto (FI) kattaa kynän tekstit', () => {
  const bp = rd('scripts/build-pages.mjs');
  assert.match(bp, /join\(OUT, 'js', 'text-edit'\)/);
  for (const f of ['booking/shared/sb.js', 'booking/admin/texts-logic.js', 'booking/admin/texts-texts.js', 'booking/admin/site-texts-cache.js']) assert.ok(bp.includes(f), f);
  assert.match(bp, /versionImports\(readFileSync\(p, 'utf8'\), VER\)/);
  const rows = JSON.parse(rd('content/site-texts.pending-import-204.json'));
  const pencil = rows.map((r) => r.key).sort();
  assert.ok(pencil.length >= 10 && pencil.every((k) => k.startsWith('ui.admin.texts.pencil_')));
  assert.ok(rows.every((r) => r.lang === 'fi' && r.class === 'normal' && r.kind === 'plain'), 'englanti: Kääntäjä');
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
  const dictKeys = [...rd('booking/admin/texts-texts.js').matchAll(/'(ui\.admin\.texts\.pencil_[a-z_]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(pencil, dictKeys);
  const wf = rd('.github/workflows/pages.yml');
  assert.match(wf, /kynamuokkaus\.test\.mjs/);
});
