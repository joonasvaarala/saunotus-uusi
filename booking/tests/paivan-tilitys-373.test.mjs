// UX-vaihe 3 / osa 13 (HALL-TALOUS-02): Päivän tilitys ja Johdon raportti (booking_373). Ei verkkoa eikä tietokantaa; mikään ei lähetä viestiä eikä kirjaa maksuja.
// SQL-testi t373 ajetaan paikallisessa PG17:ssä. Tässä: puhdas logiikka, tekstit, migraation rakenne ja näkymät mock-datalla.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CLOSING_TEXTS_FI, closingText, CLOSING_PREFIX } from '../admin/closing-texts.js';
import { readClosing, parseAmount, differenceState, explanationNeeded, closeCheck, signed, periodPreset, periodError, readManagement, shareOf } from '../admin/closing-logic.js';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, '..', rel), 'utf8');
function installDom() {
  const html = [];
  class Text { constructor(d) { this.nodeType = 3; this.data = String(d); this.parent = null; } get textContent() { return this.data; } }
  class El {
    constructor(tag) { this.nodeType = 1; this.tagName = String(tag).toUpperCase(); this.attrs = {}; this.children = []; this.listeners = {}; this.style = {}; this.dataset = {}; this.className = ''; this.value = ''; this.parent = null;
      this.classList = { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false }; }
    set innerHTML(v) { html.push(String(v)); this.children = []; }
    get innerHTML() { return ''; }
    get textContent() { return this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.children = [new Text(v)]; }
    get innerText() { return this.textContent; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = String(v); if(k === 'checked') this.checked = true; if(k === 'disabled') this.disabled = true; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
    removeEventListener() {}
    append(...xs) { for (const x of xs) { if (x == null || x === false) continue; const n = x.nodeType ? x : new Text(x); n.parent = this; this.children.push(n); } }
    prepend(...xs) { this.append(...xs); }
    after() {} before() {}
    replaceChildren(...xs) { this.children = []; this.append(...xs); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
    appendChild(n) { this.append(n); return n; }
    showModal() {} close() { for (const f of this.listeners.close || []) f({}); }
    focus() {} scrollIntoView() {} closest() { return null; }
    all() { return this.children.filter((c) => c.nodeType === 1).flatMap((c) => [c, ...c.all()]); }
    querySelectorAll(sel) { const m = sel.match(/^\[data-testid="?([^"\]]+)"?\]$/); return this.all().filter((e) => (m ? e.attrs['data-testid'] === m[1] : e.tagName === sel.toUpperCase())); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const body = new El('body');
  globalThis.document = { body, documentElement: new El('html'), createElement: (t) => new El(t), createElementNS: (_n, t) => new El(t), createTextNode: (t) => new Text(t), addEventListener() {}, querySelector: () => null, getElementById: () => null };
  globalThis.window = globalThis;
  globalThis.location = { hash: '#/tapahtumat', search: '?mock=1', pathname: '/hallinta/' };
  globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
  return { html, body };
}


const tmp = join(mkdtempSync(join(tmpdir(), 'tilitys-')), 'admin');
cpSync(join(root, 'admin'), tmp, { recursive: true });
cpSync(join(root, 'shared/sb.js'), join(tmp, 'sb.js'));
const dom = installDom();
const { createClosingApi } = await import(pathToFileURL(join(tmp, 'closing-api.js')).href);
const { createClosingTab } = await import(pathToFileURL(join(tmp, 'views/talous-closing.js')).href);
const { createManagementTab } = await import(pathToFileURL(join(tmp, 'views/talous-management.js')).href);
const { createClosingMock } = await import(pathToFileURL(join(tmp, 'closing-mock.js')).href);
const MIG = 'booking/supabase/migrations/20261203234500_booking_373_day_closing_management_report.sql';
const ROLL = 'booking/supabase/rollbacks/20261203234500_booking_373_ROLLBACK.sql';
const text = (el) => el.textContent.replace(/\s+/g, ' ');
const tick = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const q = (el, id) => el.querySelector(`[data-testid="${id}"]`);
const fire = (el, type) => { for (const f of el.listeners[type] || []) f({ target: el, preventDefault() {} }); };
const typeInto = (el, v) => { el.value = v; fire(el, 'input'); };
const click = (el) => fire(el, 'click');
const mount = async (create, api) => { const tab = create({ api }); dom.body.replaceChildren(tab.node); await tab.load(); await tick(); return tab; };
const mockApi = () => createClosingApi({ rpc: async () => { throw new Error('ei verkkoa'); }, mock: true });

test('parseAmount: suomalainen ja pisteellä kirjoitettu summa, tyhjä = null, kelvoton = NaN', () => {
  assert.equal(parseAmount('1 234,50'), 1234.5);
  assert.equal(parseAmount('1.234,50'), 1234.5);
  assert.equal(parseAmount('85'), 85);
  assert.equal(parseAmount('12.5 €'), 12.5);
  assert.equal(parseAmount('-3,2'), -3.2);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('  '), null);
  assert.ok(Number.isNaN(parseAmount('abc')));
  assert.ok(Number.isNaN(parseAmount('1,234,567')));
  assert.ok(Number.isNaN(parseAmount('12,345')));
});

test('differenceState: erotus = SumUp-erä − järjestelmän korttimyynti; selitys vaaditaan samoin kuin palvelimella', () => {
  assert.deepEqual(differenceState(90, 85), { state: 'diff', diff: -5 });
  assert.deepEqual(differenceState(90, 90), { state: 'ok', diff: 0 });
  assert.equal(differenceState(90.004, 90).state, 'ok', 'alle sentin heitto ei ole erotus');
  assert.deepEqual(differenceState(90, null), { state: 'unknown', diff: null });
  assert.equal(explanationNeeded(90, 85), true);
  assert.equal(explanationNeeded(90, 90), false);
  assert.equal(explanationNeeded(90, null), true, 'erä puuttuu ja korttimyyntiä on');
  assert.equal(explanationNeeded(0, null), false, 'ei korttimyyntiä, ei erää: ei selitystä');
  assert.equal(explanationNeeded(0, 12), true);
});

test('closeCheck: suljettu, ei oikeutta, kelvoton summa ja puuttuva selitys estävät; muuten ok', () => {
  const m = { closed: false, canClose: true, cardSystem: 90 };
  assert.equal(closeCheck({ model: null }).code, 'closed');
  assert.equal(closeCheck({ model: { ...m, closed: true }, batchText: '90' }).code, 'closed');
  assert.equal(closeCheck({ model: { ...m, canClose: false }, batchText: '90' }).code, 'not_allowed');
  assert.equal(closeCheck({ model: m, batchText: 'x' }).code, 'batch_invalid');
  assert.equal(closeCheck({ model: m, batchText: '85', explanation: ' ' }).code, 'explanation_required');
  assert.equal(closeCheck({ model: m, batchText: '', explanation: '' }).code, 'explanation_required');
  assert.deepEqual(closeCheck({ model: m, batchText: '85', explanation: 'Yksi maksu puuttui' }), { ok: true, code: null, batch: 85 });
  assert.deepEqual(closeCheck({ model: m, batchText: '90,00', explanation: '' }), { ok: true, code: null, batch: 90 });
  assert.deepEqual(closeCheck({ model: { ...m, cardSystem: 0 }, batchText: '', explanation: '' }), { ok: true, code: null, batch: null });
});

test('readClosing ja readManagement: väärä muoto → null (ei arvata lukuja)', () => {
  for (const bad of [null, undefined, {}, { ok: false }, { ok: true }, { ok: true, live: null }]) assert.equal(readClosing(bad), null);
  for (const bad of [null, {}, { ok: true }, { ok: false, current: {} }]) assert.equal(readManagement(bad), null);
});

test('periodPreset ja periodError: viimeiset 7 päivää, kuukaudet, enintään 92 päivää', () => {
  assert.deepEqual(periodPreset('p7', '2026-12-04'), { from: '2026-11-28', to: '2026-12-04' });
  assert.deepEqual(periodPreset('month', '2026-12-04'), { from: '2026-12-01', to: '2026-12-04' });
  assert.deepEqual(periodPreset('last_month', '2026-12-04'), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(periodPreset('last_month', '2026-01-15'), { from: '2025-12-01', to: '2025-12-31' });
  assert.equal(periodPreset('custom', '2026-12-04'), null);
  assert.equal(periodError('2026-12-02', '2026-12-01'), 'order');
  assert.equal(periodError('2026-09-01', '2026-12-01'), null, '92 päivää mahtuu');
  assert.equal(periodError('2026-08-31', '2026-12-01'), 'long');
  assert.equal(periodError('', '2026-12-01'), 'invalid');
  assert.equal(signed(-3.04), '−3');
  assert.equal(signed(12.5), '+12,5');
  assert.equal(signed(0), '0');
  assert.equal(signed(null), null);
  assert.equal(shareOf(20, 240), 8.3);
  assert.equal(shareOf(20, 0), null);
});

test('tekstit: FI-sanakirja täsmää tuontiin 215, avaimet closing, paikkamerkit yhteneviä, ei HTML:ää', () => {
  const imp = JSON.parse(read('content/site-texts.pending-import-215.json'));
  assert.equal(imp.length, Object.keys(CLOSING_TEXTS_FI).length);
  for (const r of imp) {
    assert.ok(r.key.startsWith(CLOSING_PREFIX), r.key);
    assert.equal(r.lang, 'fi'); assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain'); assert.equal(r.max_len, 400);
    assert.equal(r.text, CLOSING_TEXTS_FI[r.key], r.key);
    assert.ok(r.text.length <= 400 && !/[<>]/.test(r.text), r.key);
    assert.deepEqual(r.placeholders, [...new Set(r.text.match(/\{\{var:[a-z_]+\}\}/g) || [])], r.key);
  }
  assert.equal(new Set(imp.map((r) => r.key)).size, imp.length);
  assert.equal(closingText('close_confirm_title', { date: '3.12.2026' }), 'Suljetaanko 3.12.2026?');
  assert.equal(closingText('close_confirm_title', { date: '3.12.2026' }, 'en'), 'Suljetaanko 3.12.2026?', 'EN puuttuu → FI');
  assert.ok(!Object.keys(JSON.parse(read('content/site-texts.pending-import-214.json')).map((r) => r.key)).some((k) => k in CLOSING_TEXTS_FI), 'ei päällekkäisiä aiempien tuontien kanssa');
});

test('kaikki koodin käyttämät closing-avaimet ovat sanakirjassa ja sanakirjan avaimet ovat käytössä', () => {
  const strip = (t) => t.replace(/^\s*\/\/.*$/gm, '');
  const src = ['views/talous-closing.js', 'views/talous-management.js', 'views/talous.js', 'closing-logic.js'].map((f) => strip(read(`booking/admin/${f}`))).join('\n');
  const called = new Set([...src.matchAll(/\bX\('([a-z_0-9]+)'/g)].map((m) => m[1]));
  for (const k of called) assert.ok(CLOSING_PREFIX + k in CLOSING_TEXTS_FI, 'puuttuu: ' + k);
  const dynamic = ['tab_', 'mgmt_m_', 'chk_'];   // avain muodostetaan rivin/välilehden tunnisteesta
  for (const k of Object.keys(CLOSING_TEXTS_FI)) {
    const short = k.slice(CLOSING_PREFIX.length);
    if (dynamic.some((p) => short.startsWith(p))) continue;
    assert.ok(src.includes(`'${short}'`), 'käyttämätön: ' + short);
  }
  for (const key of ['shop_net', 'johku_gross', 'combined_gross', 'receipts', 'fill_pct', 'upsell_share_pct', 'customers_total', 'customers_new', 'customers_returning']) assert.ok(`${CLOSING_PREFIX}mgmt_m_${key}` in CLOSING_TEXTS_FI, key);
  for (const k of ['tab_closing', 'tab_management']) assert.ok(CLOSING_PREFIX + k in CLOSING_TEXTS_FI && src.includes(`@${k}`), k);
});

test('migraatio 373: yksi taulu, kuusi + viisi funktiota, ei sähköpostia eikä muutoksia olemassa oleviin funktioihin', () => {
  const sql = read(MIG), body = sql.replace(/--.*$/gm, '');
  assert.equal((sql.match(/create table booking\.day_closings/gi) || []).length, 1);
  assert.equal((body.match(/create function booking\./gi) || []).length, 11);
  assert.ok(!/create or replace/i.test(body), 'ei korvaa olemassa olevia funktioita');
  assert.ok(!/alter\s+table\s+booking\.(payments|orders|receipts|refunds|settings|customers)/i.test(body));
  assert.ok(!/_enqueue_email|email_outbox|net\.http|pg_net|pg_cron|cron\./i.test(body), 'ei lähetystä eikä ajastusta');
  assert.ok(!/insert\s+into\s+booking\.(payments|receipts|orders|refunds|email_outbox)|update\s+booking\.(payments|receipts|orders|refunds)/i.test(body));
  assert.equal((body.match(/set search_path = ''/g) || []).length, 11);
  assert.ok(/row level security/i.test(body) && /revoke all on booking\.day_closings from public, anon, authenticated/.test(body));
  for (const fn of ['admin_day_closing_get(date)', 'admin_day_closing_close(date, numeric, text)', 'admin_day_closing_reopen(date, text)', 'admin_day_closing_list(date, date)', 'admin_management_report(date, date)']) assert.ok(body.includes(`revoke all on function booking.${fn} from public, anon;`), fn);
  assert.ok(body.includes('grant execute on function booking.svc_weekly_report_digest(date) to service_role;') && !/grant execute on function booking\.svc_weekly_report_digest\(date\) to authenticated/.test(body));
  assert.ok(/'reports\.weekly_email_enabled', 'false'::jsonb/.test(body), 'kytkin pois päältä');
  assert.ok(/'reports\.weekly_email_recipients', '\[\]'::jsonb/.test(body), 'ei vastaanottajia');
  assert.ok(!/weekly_email_enabled'[^)]*'true'/.test(body), 'ei päälle');
});

test('rollback 373: poistaa kaiken mitä migraatio loi (taulu, 11 funktiota, 2 asetusta)', () => {
  const sql = read(MIG).replace(/--.*$/gm, ''), rb = read(ROLL).replace(/--.*$/gm, '');
  const created = [...sql.matchAll(/create function (booking\.[a-z_0-9]+)\(/gi)].map((m) => m[1]);
  assert.equal(created.length, 11);
  for (const fn of created) assert.ok(rb.includes(`drop function if exists ${fn}(`), 'rollback ei poista ' + fn);
  assert.ok(/drop table if exists booking\.day_closings/.test(rb));
  assert.ok(/delete from booking\.settings where key in \('reports\.weekly_email_enabled', 'reports\.weekly_email_recipients'\)/.test(rb));
});

test('migraation, rollbackin ja SQL-testin nimet: numero 373, ei törmäystä aiempiin', () => {
  const migs = readdirSync(join(root, 'supabase/migrations')).filter((f) => /booking_373_/.test(f));
  assert.deepEqual(migs, ['20261203234500_booking_373_day_closing_management_report.sql']);
  assert.ok(readdirSync(join(root, 'supabase/rollbacks')).includes('20261203234500_booking_373_ROLLBACK.sql'));
  assert.ok(readdirSync(join(root, 'supabase/tests')).includes('t373_day_closing_management_report.sql'));
  const all = readdirSync(join(root, 'supabase/migrations')).filter((f) => f > '20261203212137' && f.slice(0, 14) <= '20261203234500').filter((f) => /booking_\d+_/.test(f));
  assert.deepEqual(all, migs);
});

test('CSS: uudet säännöt käyttävät teeman muuttujia (ei kovakoodattuja värejä)', () => {
  const css = read('booking/admin/admin.css');
  const block = css.slice(css.indexOf('UX-vaihe 3 / osa 13: Päivän tilitys'));
  assert.ok(block.length > 300);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(block), 'ei hex- eikä rgb-värejä');
  assert.ok(/var\(--line\)/.test(block) && /var\(--ink\)/.test(block));
});

test('Talous: uudet välilehdet Päivän tilitys (reports.daily/view) ja Johdon raportti (reports.view), RPC-nimet vain closing-api.js:ssä', () => {
  const src = read('booking/admin/views/talous.js');
  assert.ok(/\['closing', '@tab_closing'\], \['management', '@tab_management'\]/.test(src));
  assert.ok(/k === 'closing' \? canDaily : k === 'management' \? canFull/.test(src) || /k === 'closing' \? canDaily/.test(src));
  assert.ok(/k === 'management' \? canFull/.test(src));
  for (const f of ['views/talous-closing.js', 'views/talous-management.js']) assert.ok(!/admin_day_closing|admin_management_report/.test(read(`booking/admin/${f}`).replace(/^\s*\/\/.*$/gm, '')), f);
  const api = read('booking/admin/closing-api.js');
  for (const n of ['admin_day_closing_get', 'admin_day_closing_close', 'admin_day_closing_reopen', 'admin_day_closing_list', 'admin_management_report']) assert.ok(api.includes(n), n);
  const code = api.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(/FeatureNotReady/.test(code) && (code.match(/if \(mock\)/g) || []).length === 1 && /isMissingRpc\(e\)\) throw new FeatureNotReady/.test(code), 'oikeassa tilassa ei mock-varaa rahaluvuille');
});

test('API: puuttuva RPC (migraatiota ei ole ajettu) → FeatureNotReady, ei keksittyjä lukuja; muu virhe välittyy', async () => {
  const { FeatureNotReady } = await import(pathToFileURL(join(tmp, 'closing-api.js')).href);
  const missing = createClosingApi({ rpc: async () => { throw Object.assign(new Error('Could not find the function'), { status: 404, code: 'PGRST202' }); }, mock: false });
  await assert.rejects(() => missing.get('2026-12-01'), (e) => e instanceof FeatureNotReady && e.rpc === 'admin_day_closing_get');
  await assert.rejects(() => missing.management('2026-12-01', '2026-12-03'), (e) => e instanceof FeatureNotReady);
  const denied = createClosingApi({ rpc: async () => { throw Object.assign(new Error('Ei oikeuksia'), { status: 400, code: 'forbidden', details: { code: 'BK001' } }); }, mock: false });
  await assert.rejects(() => denied.get('2026-12-01'), (e) => e.code === 'forbidden' && !(e instanceof FeatureNotReady));
  const calls = [];
  const real = createClosingApi({ rpc: async (n, a) => { calls.push([n, a]); return { ok: true }; }, mock: false });
  await real.close({ date: '2026-12-01', batch: 85, explanation: 'x' });
  await real.reopen('2026-12-01', 'syy');
  await real.list('2026-11-01', '2026-12-01');
  assert.deepEqual(calls.map((c) => c[0]), ['admin_day_closing_close', 'admin_day_closing_reopen', 'admin_day_closing_list']);
  assert.deepEqual(calls[0][1], { p_date: '2026-12-01', p_sumup_batch: 85, p_explanation: 'x' });
  assert.deepEqual(calls[1][1], { p_date: '2026-12-01', p_reason: 'syy' });
});

test('Päivän tilitys (mock): maksutavat, korttimyynti, ehdotus, erotus ja selityspakko', async () => {
  const mock = createClosingMock(); const api = createClosingApi({ rpc: async (n, a) => mock.rpc(n, a), mock: false });
  // käytä suoraan mockia, jotta päivä on tunnettu
  const date = (await mock.rpc('admin_day_closing_get', { p_date: null })).date;
  const api2 = { get: (d) => mock.rpc('admin_day_closing_get', { p_date: d }), list: (f, t) => mock.rpc('admin_day_closing_list', { p_from: f, p_to: t }),
    close: ({ date: d, batch, explanation }) => mock.rpc('admin_day_closing_close', { p_date: d, p_sumup_batch: batch, p_explanation: explanation || null }), reopen: (d, r) => mock.rpc('admin_day_closing_reopen', { p_date: d, p_reason: r }) };
  void api;
  const tab = await mount(createClosingTab, api2);
  assert.ok(tab.date <= date);
  const root = dom.body;
  const net = (await mock.rpc('admin_day_closing_get', { p_date: tab.date })).live;
  if (net.by_method.length) {
    assert.ok(q(root, 'closing-methods'), 'taulukko');
    assert.equal(root.querySelectorAll('tr').filter((r) => r.attrs['data-method']).length, net.by_method.length);
    assert.match(text(q(root, 'closing-net')), /€/);
    assert.equal(text(q(root, 'closing-status')), 'Päivää ei ole vielä suljettu.');
    const batch = q(root, 'closing-batch');
    typeInto(batch, '');
    assert.equal(q(root, 'closing-diff').dataset.state, 'unknown');
    typeInto(batch, String(net.card_system).replace('.', ','));
    assert.equal(q(root, 'closing-diff').dataset.state, 'ok');
    assert.match(text(q(root, 'closing-diff')), /Ei erotusta/);
    typeInto(batch, String(net.card_system - 5).replace('.', ','));
    assert.equal(q(root, 'closing-diff').dataset.state, 'diff');
    assert.match(text(q(root, 'closing-diff')), /Erotus/);
    assert.equal(q(root, 'closing-explanation').dataset.required, 'true');
    typeInto(batch, 'abc');
    assert.equal(q(root, 'closing-diff').dataset.state, 'invalid');
  }
});

test('Päivän tilitys (mock): sulkeminen vaatii selityksen, vahvistuksen; suljettu on vain luku; uudelleenavaus vaatii syyn', async () => {
  const mock = createClosingMock();
  const api = { get: (d) => mock.rpc('admin_day_closing_get', { p_date: d }), list: (f, t) => mock.rpc('admin_day_closing_list', { p_from: f, p_to: t }),
    close: ({ date: d, batch, explanation }) => mock.rpc('admin_day_closing_close', { p_date: d, p_sumup_batch: batch, p_explanation: explanation || null }), reopen: (d, r) => mock.rpc('admin_day_closing_reopen', { p_date: d, p_reason: r }) };
  // etsi päivä, jolla on korttimyyntiä
  let d = (await mock.rpc('admin_day_closing_get', { p_date: null })).date, card = 0, tries = 0;
  const addDay = (s, n) => { const x = new Date(`${s}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  while (tries++ < 10) { card = (await mock.rpc('admin_day_closing_get', { p_date: d })).live.card_system; if (card > 0) break; d = addDay(d, -1); }
  assert.ok(card > 0);
  const tab = createClosingTab({ api }); tab.setDate(d); await tick(250);
  const root = dom.body; dom.body.replaceChildren(tab.node);
  // erä puuttuu: sulkeminen ei etene, virhe näkyy, mitään ei lähde palvelimelle
  const before = mock.state.closings.size;
  click(q(root, 'closing-close'));
  assert.equal(q(root, 'closing-input-error').hidden !== true && /selitys/i.test(text(q(root, 'closing-input-error'))), true);
  assert.equal(mock.state.closings.size, before);
  typeInto(q(root, 'closing-batch'), String(card - 5).replace('.', ','));
  typeInto(q(root, 'closing-explanation'), 'Yksi maksu puuttui erästä');
  click(q(root, 'closing-close'));
  assert.ok(q(root, 'closing-confirm-yes'), 'vahvistusdialogi');
  assert.match(text(q(root, 'closing-confirm-summary')), /SumUp-erän summa/);
  assert.equal(mock.state.closings.size, before, 'ei suljettu ennen vahvistusta');
  click(q(root, 'closing-confirm-yes')); await tick(400);
  assert.equal(mock.state.closings.size, before + 1);
  const c = mock.state.closings.get(d);
  assert.equal(c.difference, -5); assert.equal(c.explanation, 'Yksi maksu puuttui erästä');
  assert.match(text(q(root, 'closing-status')), /Päivä suljettu/);
  assert.ok(!q(root, 'closing-close') && !q(root, 'closing-batch'), 'suljettu: ei syöttökenttiä');
  assert.match(text(q(root, 'closing-batch-ro')), /€/);
  assert.equal(text(q(root, 'closing-expl-ro')), 'Yksi maksu puuttui erästä');
  assert.ok(q(root, 'closing-pdf'), 'Tulosta / PDF');
  // sulkemisen jälkeinen muutos
  mock.state.extra.set(d, 1); await tab.load(); await tick(250);
  assert.ok(q(root, 'closing-changed'), 'muuttunut sulkemisen jälkeen -varoitus');
  // uudelleenavaus: syy pakollinen
  click(q(root, 'closing-reopen'));
  click(q(root, 'closing-reopen-yes'));
  assert.equal(q(root, 'closing-reopen-error').hidden !== true, true);
  assert.ok(mock.state.closings.has(d));
  typeInto(q(root, 'closing-reopen-reason'), 'Väärä erä'); click(q(root, 'closing-reopen-yes')); await tick(400);
  assert.ok(!mock.state.closings.has(d));
  assert.ok(q(root, 'closing-history'), 'historia näkyy');
  assert.match(text(q(root, 'closing-history')), /Väärä erä/);
  assert.ok(q(root, 'closing-batch'), 'avattu: syöttö taas näkyvissä');
});

test('Päivän tilitys: puuttuva RPC → rauhallinen ilmoitus; palvelinvirhe → virhe ja Yritä uudelleen', async () => {
  const { FeatureNotReady } = await import(pathToFileURL(join(tmp, 'closing-api.js')).href);
  let tab = await mount(createClosingTab, { get: async () => { throw new FeatureNotReady('admin_day_closing_get'); }, list: async () => null });
  assert.ok(q(dom.body, 'closing-not-ready')); assert.ok(!q(dom.body, 'closing-error'));
  tab = await mount(createClosingTab, { get: async () => { throw Object.assign(new Error('rikki'), { code: 'x' }); }, list: async () => null });
  assert.ok(q(dom.body, 'closing-error') && q(dom.body, 'closing-retry'));
  tab = await mount(createClosingTab, { get: async () => ({ ok: true }), list: async () => null });
  assert.ok(q(dom.body, 'closing-error'), 'väärä vastaus ei tuota lukuja');
});

test('Päivän tilitys: ei oikeutta sulkea → ilmoitus, ei nappia', async () => {
  const mock = createClosingMock(); mock.state.can.close = false;
  await mount(createClosingTab, { get: (d) => mock.rpc('admin_day_closing_get', { p_date: d }), list: async () => null });
  assert.ok(q(dom.body, 'closing-no-perm') && !q(dom.body, 'closing-close'));
});

test('Johdon raportti (mock): kortit, vertailu edelliseen vuoteen, tuotteet ja viikkoraportin tila', async () => {
  const mock = createClosingMock();
  const api = { management: (f, t) => mock.rpc('admin_management_report', { p_from: f, p_to: t }) };
  const tab = await mount(createManagementTab, api);
  const root = dom.body;
  for (const id of ['sales', 'johku', 'combined', 'fill', 'upsell', 'customers']) assert.ok(q(root, `mgmt-kpi-${id}`), id);
  assert.match(text(q(root, 'mgmt-kpi-fill')), /\d+ %/);
  assert.match(text(q(root, 'mgmt-kpi-customers')), /uutta, .* palaavaa/);
  const rows = root.querySelectorAll('tr').filter((r) => r.attrs['data-metric']);
  assert.deepEqual(rows.map((r) => r.attrs['data-metric']), ['shop_net', 'johku_gross', 'combined_gross', 'receipts', 'fill_pct', 'upsell_share_pct', 'customers_total', 'customers_new', 'customers_returning']);
  assert.match(text(rows[0]), /\+.*€ \(\+.* %\)/, 'rahan muutos + prosentti');
  assert.match(text(rows[4]), /%-yks\./, 'täyttöasteen muutos prosenttiyksikköinä');
  assert.match(text(q(root, 'mgmt-weekly')), /ei käytössä/);
  assert.ok(/Vuotta aiemmin/.test(text(root)));
  const total = text(q(root, 'mgmt-products-total'));
  assert.match(total, /€/);
  assert.ok(q(root, 'mgmt-pdf'));
  void tab;
});

test('Johdon raportti: yli 92 päivän ja käänteinen jakso eivät mene palvelimelle; puuttuva RPC ja oikeus → rauhalliset ilmoitukset', async () => {
  const { FeatureNotReady } = await import(pathToFileURL(join(tmp, 'closing-api.js')).href);
  const calls = [];
  const mk = (fn) => ({ management: async (f, t) => { calls.push([f, t]); return fn(f, t); } });
  const mock = createClosingMock();
  const tab = await mount(createManagementTab, mk((f, t) => mock.rpc('admin_management_report', { p_from: f, p_to: t })));
  const n = calls.length;
  const from = q(dom.body, 'mgmt-from'), to = q(dom.body, 'mgmt-to');
  from.value = '2026-01-01'; fire(from, 'change'); await tick(100);
  assert.equal(calls.length, n, 'yli 92 päivää ei kutsu palvelinta');
  assert.match(text(q(dom.body, 'mgmt-period-error')), /enintään 92 päivää/);
  to.value = '2026-12-01'; fire(to, 'change'); from.value = '2026-12-02'; fire(from, 'change'); await tick(100);
  assert.match(text(q(dom.body, 'mgmt-period-error')), /ennen alkamispäivää/);
  assert.equal(calls.length, n);
  await mount(createManagementTab, mk(() => { throw new FeatureNotReady('admin_management_report'); }));
  assert.ok(q(dom.body, 'mgmt-not-ready'));
  await mount(createManagementTab, mk(() => { throw Object.assign(new Error('Ei oikeuksia'), { code: 'forbidden' }); }));
  assert.ok(q(dom.body, 'mgmt-no-perm'));
  void tab;
});
