// UX-vaihe 3 / osa 1: tekstit ilman uutta julkaisua (booking_364, public_site_texts_since).
//  * build merkitsee yksiselitteiset tekstielementit (data-tx) eikä muuta HTML:ää muuten
//  * selaimen live-texts.js: vain textContent, vain lehtielementit, paikkamerkit ohitetaan, välimuisti, aikakatkaisu, vika = sivu ennallaan
//  * kaupan loadShopTexts: delta peittää buildin tekstit ennen piirtoa; vika = pelkät buildin tekstit
//  * migraatiot 362 ja 363 tavu-identtisinä, 364 + rollback + SQL-testi
// Ei verkkoa eikä tietokantaa. SQL: booking/supabase/tests/t364_site_texts_since.sql (paikallinen PG17).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const root = resolve(new URL('../..', import.meta.url).pathname);
const rd = (p) => readFileSync(join(root, p), 'utf8');
const imp = (p) => import(pathToFileURL(join(root, p)));
const md5 = (p) => createHash('md5').update(readFileSync(join(root, p))).digest('hex');

const LT = await imp('src/live-texts.mjs');
const LTG = await imp('src/live-tag.mjs');
const RT = await imp('public/js/live-texts.js');
const SH = await imp('booking/shop/src/live-texts.js');
const ST = await imp('booking/shop/src/site-texts.js');

// ---------- apu: pieni feikki-DOM ----------
const el = (key, text, children = 0) => ({ attrs: { 'data-tx': key }, textContent: text, children: { length: children }, getAttribute(n) { return this.attrs[n] ?? null; } });
const fakeDoc = ({ since = '2026-12-03T10:00:00.000Z', lang = 'fi', els = [] } = {}) => ({
  documentElement: { lang },
  querySelector: (sel) => (sel.includes('tx-since') ? (since ? { getAttribute: () => since } : null) : (sel.includes('[data-tx]') && els.length ? els[0] : null)),
  querySelectorAll: (sel) => (sel === '[data-tx]' ? els : []),
});
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; };
const resp = (body, ok = true) => ({ ok, json: async () => body });
const row = (key, text, extra = {}) => ({ key, lang: 'fi', text, version: 2, placeholders: [], ...extra });

// ---------- build: merkintä ----------
test('annotateHtml: merkitsee elementin, jonka koko sisältö on yhden avaimen teksti; escapaus ja kieli huomioidaan', () => {
  const idx = LT.buildLiveIndex([
    { key: 'ui.t.a', lang: 'fi', value: 'Varaa <nyt> & hyvä', raw: false },
    { key: 'ui.t.b', lang: 'en', value: 'Book now', raw: false },
  ]);
  const html = '<html lang="fi"><head><title>Varaa &lt;nyt&gt; &amp; hyvä</title></head><body><a href="/x/">Varaa &lt;nyt&gt; &amp; hyvä</a><p>Book now</p></body></html>';
  const r = LT.annotateHtml(html, 'fi', idx);
  assert.equal(r.n, 1);
  assert.match(r.html, /<a href="\/x\/" data-tx="ui\.t\.a">Varaa &lt;nyt&gt; &amp; hyvä<\/a>/);
  assert.doesNotMatch(r.html, /<title[^>]*data-tx/);
  assert.equal(r.html.replace(/ data-tx="[^"]+"/g, ''), html, 'HTML ei muutu merkintää lukuun ottamatta');
  assert.equal(LT.annotateHtml(html, 'en', idx).n, 1);
  assert.equal(LT.pageLang('<html lang="en-GB">'), 'en');
  assert.equal(LT.pageLang('<html lang="fi">'), 'fi');
});

test('annotateHtml: epäselvä (sama teksti kahdella avaimella), paikkamerkkiä sisältävä, raaka ja script-sisältö jätetään merkitsemättä', () => {
  const idx = LT.buildLiveIndex([
    { key: 'a.one', lang: 'fi', value: 'Sauna', raw: false }, { key: 'b.two', lang: 'fi', value: 'Sauna', raw: false },
    { key: 'c.ph', lang: 'fi', value: 'Hinta {n} €', raw: false },
    { key: 'd.raw', lang: 'fi', value: 'Lihava **teksti**', raw: true },
    { key: 'e.scr', lang: 'fi', value: 'Skriptiteksti', raw: false },
    { key: 'f.ok', lang: 'fi', value: 'Selkeä teksti', raw: false },
  ]);
  const html = '<body><a>Sauna</a><b>Hinta {n} €</b><script>var x = "<i>Skriptiteksti</i>";</script><i>Selkeä teksti</i><i>Selkeä teksti</i></body>';
  const r = LT.annotateHtml(html, 'fi', idx);
  assert.equal(r.n, 2, 'sama avain voi esiintyä useassa kohdassa');
  assert.match(r.html, /<i data-tx="f\.ok">Selkeä teksti<\/i><i data-tx="f\.ok">/);
  assert.doesNotMatch(r.html, /data-tx="a\.one"|data-tx="b\.two"|data-tx="c\.ph"|data-tx="d\.raw"|data-tx="e\.scr"/);
});

test('build (fixture): data-tx + tx-since sivuille, HTML muuten identtinen', () => {
  const out = mkdtempSync(join(tmpdir(), 'live-build-'));
  try {
    const run = (extraEnv) => spawnSync('node', ['scripts/build.mjs'], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, SITE_ENV: 'test', SITE_URL: 'http://localhost:4173', SITE_TEXTS_FIXTURE: '1', DIST: out, SITE_TEXTS_CACHE_DIR: join(out, '.c'), ...extraEnv } });
    const r = run({});
    assert.equal(r.status, 0, r.stderr + r.stdout.slice(-400));
    assert.match(r.stdout, /live-texts: \d+ tekstielementtiä \d+ sivulla merkitty \(mallitaso \d+, jälkikäteen \d+ sivua; \d+ fi- ja \d+ en-avainta\) \(tx-since 2026-10-18T/);
    const fi = readFileSync(join(out, 'index.html'), 'utf8');
    assert.match(fi, /<meta name="tx-since" content="2026-10-18T11:26:35\.57876\+00:00">/);
    assert.match(fi, /data-tx="ui\.site\.skip"/);
    assert.doesNotMatch(fi, /SAUNA_TEXTS_CONFIG/, 'konfiguraatio lisätään vasta julkaisu-buildissa (build-pages)');
    // sama build ilman merkintää: poistetaan data-tx ja meta → identtinen
    const strip = (h) => LTG.removeDataTx(h).replace(/<meta name="tx-since"[^>]*>/, '').replace('tx-t{display:contents}', '');
    const out2 = mkdtempSync(join(tmpdir(), 'live-build2-'));
    try {
      const r2 = spawnSync('node', ['scripts/build.mjs'], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, SITE_ENV: 'test', SITE_URL: 'http://localhost:4173', SITE_TEXTS_FIXTURE: '1', DIST: out2, SITE_TEXTS_CACHE_DIR: join(out2, '.c') } });
      assert.equal(r2.status, 0);
      assert.equal(strip(fi), strip(readFileSync(join(out2, 'index.html'), 'utf8')));
    } finally { rmSync(out2, { recursive: true, force: true }); }
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('build-pages: selainkoodi vain merkityille sivuille, ei hallintaan; vain julkinen avain', () => {
  const s = rd('scripts/build-pages.mjs');
  assert.match(s, /name="tx-since"/);
  assert.match(s, /window\.SAUNA_TEXTS_CONFIG=/);
  assert.match(s, /\['hallinta', 'vuoro', 'juomat', 'drinks', 'booking'\]\.includes\(n\)\) injectLive/);
  assert.match(s, /\/js\/live-texts\.js' \+ VER/);
  assert.match(s, /assertPublicKey\(KEY\)/);
  assert.ok(existsSync(join(root, 'public/js/live-texts.js')));
});

// ---------- selain: live-texts.js ----------
test('readSince / pageLang / requestFor', () => {
  assert.equal(RT.readSince(fakeDoc()), '2026-12-03T10:00:00.000Z');
  assert.equal(RT.readSince(fakeDoc({ since: 'huomenna' })), null);
  assert.equal(RT.readSince(fakeDoc({ since: null })), null);
  assert.equal(RT.pageLang(fakeDoc({ lang: 'en-GB' })), 'en');
  const { url, init } = RT.requestFor({ url: 'https://x.supabase.co/', anonKey: 'k' }, '2026-12-03T10:00:00Z', 'fi');
  assert.equal(url, 'https://x.supabase.co/rest/v1/rpc/public_site_texts_since');
  assert.equal(init.method, 'POST'); assert.equal(init.credentials, 'omit');
  assert.deepEqual(JSON.parse(init.body), { p_since: '2026-12-03T10:00:00Z', p_lang: 'fi' });
  assert.equal(init.headers['Accept-Profile'], 'booking');
  assert.equal(init.headers.apikey, 'k');
});

test('applyRows: vain oman kielen, paikkamerkitön, lapseton elementti; textContent (ei HTML:ää); uusin versio voittaa', () => {
  const a = el('ui.t.a', 'vanha'), b = el('ui.t.b', 'vanha'), c = el('ui.t.c', 'vanha', 1), d = el('ui.t.d', 'vanha'), e2 = el('ui.t.e', 'sama');
  const doc = fakeDoc({ els: [a, b, c, d, e2] });
  const n = RT.applyRows(doc, [
    row('ui.t.a', 'uusi <b>x</b>', { version: 3 }), row('ui.t.a', 'vanhempi', { version: 2 }),
    row('ui.t.b', 'English', { lang: 'en' }), row('ui.t.c', 'lapsellinen'), row('ui.t.d', 'Hinta {{price:7}}'), row('ui.t.e', 'sama'),
  ], 'fi');
  assert.equal(n, 1);
  assert.equal(a.textContent, 'uusi <b>x</b>');
  assert.deepEqual([b.textContent, c.textContent, d.textContent], ['vanha', 'vanha', 'vanha']);
});

test('run: hakee deltan, päivittää ja tallentaa välimuistiin; tuore välimuisti ei hae uudelleen', async () => {
  const a = el('ui.t.a', 'vanha'); const doc = fakeDoc({ els: [a] }); const st = store(); let calls = 0;
  const fetchImpl = async (url, init) => { calls++; assert.match(url, /public_site_texts_since$/); assert.ok(init.signal); return resp({ ok: true, truncated: false, texts: [row('ui.t.a', 'uusi')] }); };
  const cfg = { url: 'https://x.supabase.co', anonKey: 'k' };
  let r = await RT.run({ doc, cfg, fetchImpl, storage: st, now: 1000 });
  assert.deepEqual([r.source, r.applied, a.textContent, calls], ['network', 1, 'uusi', 1]);
  a.textContent = 'vanha';
  r = await RT.run({ doc, cfg, fetchImpl, storage: st, now: 1000 + 30000 });
  assert.deepEqual([r.source, r.applied, a.textContent, calls], ['cache', 1, 'uusi', 1]);
  r = await RT.run({ doc, cfg, fetchImpl, storage: st, now: 1000 + 61000 });
  assert.equal(calls, 2, 'vanhentunut välimuisti haetaan uudelleen');
});

test('run: vika, katkaistu vastaus, aikakatkaisu, puuttuva leima/konfiguraatio/elementit → sivu ennalleen, ei heitä', async () => {
  const mk = () => { const a = el('ui.t.a', 'vanha'); return { a, doc: fakeDoc({ els: [a] }) }; };
  const cfg = { url: 'https://x.supabase.co', anonKey: 'k' };
  for (const [name, fetchImpl] of [
    ['http 404', async () => resp({}, false)], ['heittää', async () => { throw new Error('offline'); }],
    ['truncated', async () => resp({ ok: true, truncated: true, texts: [] })], ['ok=false', async () => resp({ ok: false })], ['ei listaa', async () => resp({ ok: true })],
  ]) { const { a, doc } = mk(); const r = await RT.run({ doc, cfg, fetchImpl, storage: store() }); assert.equal(a.textContent, 'vanha', name); assert.ok(['failed', 'error'].includes(r.source), name); }
  { const { a, doc } = mk(); const r = await RT.run({ doc, cfg, timeoutMs: 20, storage: store(), fetchImpl: (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('abort')))) }); assert.equal(a.textContent, 'vanha'); assert.equal(r.source, 'error'); }
  assert.equal((await RT.run({ doc: fakeDoc({ since: null, els: [el('k', 'x')] }), cfg, fetchImpl: async () => { throw new Error('ei saa kutsua'); } })).source, 'off');
  assert.equal((await RT.run({ doc: fakeDoc({ els: [el('k', 'x')] }), cfg: null })).source, 'off');
  assert.equal((await RT.run({ doc: fakeDoc({ els: [] }), cfg, fetchImpl: async () => { throw new Error('ei saa kutsua'); } })).source, 'off');
});

// ---------- kauppa ----------
test('mergeRows: päivittää olemassa olevan, lisää uuden ui/page/seo-avaimen, ei vanhenna, ei muita alueita eikä tyhjiä', () => {
  const base = [{ key: 'ui.shop.a', lang: 'fi', text: 'A', placeholders: [], version: 1 }, { key: 'ui.shop.a', lang: 'en', text: 'A en', placeholders: [] }];
  const { rows, changed } = SH.mergeRows(base, [
    { key: 'ui.shop.a', lang: 'fi', text: 'A2', version: 2, placeholders: [] }, { key: 'ui.shop.a', lang: 'en', text: 'A en 2', version: 1 },
    { key: 'ui.shop.new', lang: 'fi', text: 'Uusi', version: 1 }, { key: 'email.x.y', lang: 'fi', text: 'Sähköposti', version: 1 },
    { key: 'ui.shop.empty', lang: 'fi', text: '  ', version: 1 }, { key: 'ui.shop.a', lang: 'fi', text: 'vanhentunut', version: 1 },
  ]);
  assert.equal(changed, 3);
  assert.deepEqual(rows.map((r) => `${r.key}|${r.lang}|${r.text}`), ['ui.shop.a|fi|A2', 'ui.shop.a|en|A en 2', 'ui.shop.new|fi|Uusi']);
  assert.equal(base[0].text, 'A', 'alkuperäistä taulukkoa ei muuteta');
});

test('loadShopTexts: delta rinnakkain (textsSince) tai tiedoston generated_at:n jälkeen; vika → pelkät buildin rivit; ilman konfiguraatiota ennallaan', async () => {
  const base = { generated_at: '2026-12-03T09:00:00Z', texts: [{ key: 'ui.shop.a', lang: 'fi', text: 'A', placeholders: [] }] };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    if (/site-texts\.json$/.test(url)) return resp(base);
    const body = JSON.parse(init.body);
    assert.deepEqual(body.p_prefixes, ['ui.', 'page.', 'seo.']);
    calls.push(body.p_since);
    return resp({ ok: true, truncated: false, texts: [{ key: 'ui.shop.a', lang: 'fi', text: 'A uusi', version: 2, placeholders: [] }] });
  };
  const cfg = { url: 'https://x.supabase.co', anonKey: 'k' };
  assert.deepEqual(await ST.loadShopTexts('/booking/site-texts.json', fetchImpl, { cfg: undefined, storage: null }), base.texts, 'ilman konfiguraatiota ennallaan');
  let rows = await ST.loadShopTexts('/booking/site-texts.json', fetchImpl, { cfg, storage: null });
  assert.equal(rows[0].text, 'A uusi'); assert.ok(calls.includes('2026-12-03T09:00:00Z'), 'since = tiedoston generated_at');
  calls.length = 0;
  rows = await ST.loadShopTexts('/booking/site-texts.json', fetchImpl, { cfg: { ...cfg, textsSince: '2026-12-03T09:30:00Z' }, storage: null });
  assert.equal(rows[0].text, 'A uusi'); assert.ok(calls.includes('2026-12-03T09:30:00Z'), 'since = BOOKING_CONFIG.textsSince');
  const failing = async (url) => { if (/site-texts\.json$/.test(url)) return resp(base); throw new Error('offline'); };
  assert.deepEqual(await ST.loadShopTexts('/booking/site-texts.json', failing, { cfg, storage: null }), base.texts);
  const fn404 = async (url) => (/site-texts\.json$/.test(url) ? resp(base) : resp({ message: 'function not found' }, false));
  assert.deepEqual(await ST.loadShopTexts('/booking/site-texts.json', fn404, { cfg, storage: null }), base.texts);
  assert.deepEqual(await ST.loadShopTexts('', fetchImpl, { cfg }), []);
  assert.deepEqual(await ST.loadShopTexts('/x.json', async () => resp({}, false), { cfg, storage: null }), []);
});

test('kauppa-build: BOOKING_CONFIG.textsSince kirjoitetaan buildin hakuhetkestä', () => {
  assert.match(rd('booking/shop/build.mjs'), /\.\.\.\(siteTexts\.generatedAt \? \{ textsSince: siteTexts\.generatedAt \} : \{\}\)/);
});

// ---------- migraatiot ----------
test('migraatiot 362 ja 363 tavu-identtisinä (Bottiavustuksen ajamat), 364 + rollback + SQL-testi', () => {
  assert.equal(md5('booking/supabase/migrations/20261203102554_booking_362_treatment_buffer_after_3h.sql'), '383717a7e23e204bf6c75987fab1ceed');
  assert.equal(md5('booking/supabase/migrations/20261203103521_booking_363_svc_adjust_redeemed_voucher_order_price.sql'), '21684a05d9ed582079b994d7da1e6f9f');
  assert.equal(md5('booking/supabase/rollbacks/20261203103521_booking_363_ROLLBACK.sql'), 'ef280ced247004e7a5945f99fb1c9c15');
  const m = rd('booking/supabase/migrations/20261203110724_booking_364_site_texts_since.sql');
  assert.match(m, /create or replace function booking\.public_site_texts_since\(p_since timestamptz, p_prefixes text\[\] default null, p_lang text default null\)/);
  assert.match(m, /security definer set search_path = ''/);
  assert.match(m, /grant execute on function booking\.public_site_texts_since\(timestamptz, text\[\], text\) to anon, authenticated, service_role/);
  assert.match(m, /t\.class <> 'locked'/);
  assert.match(m, /\^\(ui\\\.admin\|admin\)\\\./);
  assert.doesNotMatch(m, /\b(insert|update|delete)\s+(into|from)?\s*booking\./i, 'vain luku');
  const rb = rd('booking/supabase/rollbacks/20261203110724_booking_364_ROLLBACK.sql');
  assert.match(rb, /drop function if exists booking\.public_site_texts_since\(timestamptz, text\[\], text\)/);
  assert.match(rd('booking/supabase/tests/t364_site_texts_since.sql'), /SUMMARY/);
});
