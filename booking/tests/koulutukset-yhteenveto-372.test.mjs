// UX-vaihe 3 / osa 10 (#66): Koulutukset-yhteenveto (booking_372, vain luku), täyttöaste, avoin saatava ja viestin vastaanottajat.
// Ei verkkoa eikä tietokantaa; mikään ei lähetä viestiä eikä kirjaa maksuja. SQL-testi t372 ajetaan paikallisessa PG17:ssä.
const MOCK_TODAY = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' }); // suhteessa nykyhetkeen: mockin päivät (today+21..49) pysyvät tulevina
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createEventsMock, EVENT_MOCK_RESOURCES } from '../admin/events-mock.js';
import { readOverview, fillInfo, receivableInfo, recipientInfo, totalsConsistent } from '../admin/training-overview-logic.js';
import { TRNX_TEXTS_FI, trnxText, TRNX_PREFIX } from '../admin/training-overview-texts.js';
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

const tmp = join(mkdtempSync(join(tmpdir(), 'koulutukset-yht-')), 'admin');
cpSync(join(root, 'admin'), tmp, { recursive: true });
cpSync(join(root, 'shared/sb.js'), join(tmp, 'sb.js'));
const dom = installDom();
const sb = await import(pathToFileURL(join(tmp, 'sb.js')).href);
const koulutukset = await import(pathToFileURL(join(tmp, 'views/koulutukset.js')).href);
const flat = (out) => { dom.body.replaceChildren(...[out].flat(Infinity)); return dom.body; };
const MIG = 'booking/supabase/migrations/20261203212136_booking_372_training_overview.sql';
const ROLL = 'booking/supabase/rollbacks/20261203212136_booking_372_ROLLBACK.sql';

function setup({ withOverview = true } = {}) {
  const mock = createEventsMock({ today: MOCK_TODAY });
  const calls = [];
  sb.setRpcOverride(async (fn, a) => {
    calls.push([fn, a]);
    if (fn === 'public_get_site_texts') return { ok: true, texts: [] };
    if (fn === 'admin_training_overview' && !withOverview) throw new Error('function booking.admin_training_overview does not exist');
    if (!mock.handlers[fn]) throw new Error('Missing ' + fn);
    return mock.handlers[fn](a);
  });
  const r = mock.state.events.find((p) => p.category === 'training').rules[0];
  return { mock, calls, r, ctx: { can: () => true, role: 'manager', refs: { resources: EVENT_MOCK_RESOURCES } } };
}
const list = async (s, q = '') => flat(await koulutukset.render({ ctx: s.ctx, refs: s.ctx.refs, reload() {}, query: new URLSearchParams(q) }));
const detail = async (s, panel = 'osallistujat') => flat(await koulutukset.render({ ctx: s.ctx, refs: s.ctx.refs, reload() {}, query: new URLSearchParams(`tapahtuma=33&kerta=${s.r.id}&valilehti=${panel}`) }));
const text = (el) => el.textContent.replace(/\s+/g, ' ');

test('readOverview: väärä muoto → null (ei arvata lukuja); rivit ja summat normalisoidaan', () => {
  for (const bad of [null, undefined, {}, { ok: false }, { ok: true, rows: 'x', totals: {} }, { ok: true, rows: [] }]) assert.equal(readOverview(bad), null);
  const ov = readOverview({ ok: true, rows: [{ rule_id: '5', max_persons: '8', sold_persons: 3, fill_percent: 38, paid_total: '100.5', due_total: 50, open_orders: 1 }, { nope: 1 }], totals: { rules: 1, participants: 3, due_total: '50' } });
  assert.equal(ov.rows.length, 1);
  assert.equal(ov.byRule.get(5).max_persons, 8);
  assert.equal(ov.byRule.get(5).paid_total, 100.5);
  assert.equal(ov.totals.due_total, 50);
  assert.ok(totalsConsistent(ov));
  assert.ok(!totalsConsistent({ rows: [], totals: { rules: 2 } }));
});

test('fillInfo: täyttöaste, täynnä ja ei paikkarajaa', () => {
  assert.deepEqual(fillInfo(null), { percent: null, sold: null, max: null, level: 'unknown' });
  assert.equal(fillInfo({ max_persons: 8, sold_persons: 8, fill_percent: 100 }).level, 'full');
  assert.equal(fillInfo({ max_persons: 8, sold_persons: 6, fill_percent: 75 }).level, 'high');
  assert.equal(fillInfo({ max_persons: 8, sold_persons: 3 }).percent, 38);
  assert.equal(fillInfo({ max_persons: 8, sold_persons: 1, fill_percent: 13 }).level, 'low');
  assert.equal(fillInfo({ max_persons: null, sold_persons: 4 }).percent, null);
  assert.equal(fillInfo({ max_persons: 0, sold_persons: 4 }).max, null);
});

test('receivableInfo ja recipientInfo: Johku-osuus on arvio, vastaanottajat erikseen', () => {
  const r = receivableInfo({ due_total: 3900, due_external: 1950, open_orders: 2, external_orders: 1 });
  assert.equal(r.due, 3900); assert.equal(r.external, 1950); assert.equal(r.shop, 1950); assert.equal(r.estimate, true);
  assert.equal(receivableInfo({ due_total: 100, due_external: 0, open_orders: 1, external_orders: 0 }).estimate, false);
  assert.equal(receivableInfo(null), null);
  assert.deepEqual(recipientInfo({ email_recipients: 2, no_email_orders: 1, external_orders: 1 }), { recipients: 2, noEmail: 1, external: 1 });
  assert.equal(recipientInfo(null), null);
});

test('tekstit: FI-sanakirja täsmää tuontiin 213, avaimet trnx, paikkamerkit yhteneviä, ei HTML:ää', () => {
  const imp = JSON.parse(read('content/site-texts.pending-import-213.json'));
  assert.equal(imp.length, Object.keys(TRNX_TEXTS_FI).length);
  for (const r of imp) {
    assert.ok(r.key.startsWith(TRNX_PREFIX), r.key);
    assert.equal(r.lang, 'fi'); assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain'); assert.equal(r.max_len, 400);
    assert.equal(r.text, TRNX_TEXTS_FI[r.key], r.key);
    assert.ok(r.text.length <= 400 && !/[<>]/.test(r.text), r.key);
    assert.deepEqual(r.placeholders, [...new Set(r.text.match(/\{\{var:[a-z_]+\}\}/g) || [])], r.key);
  }
  assert.equal(new Set(imp.map((r) => r.key)).size, imp.length);
  assert.equal(trnxText('fill_label', { percent: 38, sold: 3, max: 8 }), 'Täyttöaste 38 % (3 / 8)');
  assert.equal(trnxText('fill_label', { percent: 38, sold: 3, max: 8 }, 'en'), 'Täyttöaste 38 % (3 / 8)', 'EN puuttuu → FI');
});

test('kaikki koodin käyttämät trnx-avaimet ovat sanakirjassa ja sanakirjan avaimet ovat käytössä', () => {
  const src = read('booking/admin/views/koulutukset.js') + read('booking/admin/training-overview-logic.js');
  const used = new Set([...src.matchAll(/X\('([a-z_]+)'/g)].map((m) => TRNX_PREFIX + m[1]));
  for (const k of used) assert.ok(k in TRNX_TEXTS_FI, 'puuttuu: ' + k);
  for (const k of Object.keys(TRNX_TEXTS_FI)) assert.ok(used.has(k), 'käyttämätön: ' + k);
});

test('migraatio 372: vain luku, yksi funktio, vain kirjautunut henkilökunta', () => {
  const sql = read(MIG);
  assert.equal((sql.match(/create function booking\.admin_training_overview/gi) || []).length, 1);
  assert.ok(!/create or replace/i.test(sql));
  assert.ok(/language plpgsql stable security definer/i.test(sql));
  assert.ok(/set search_path = ''/.test(sql));
  assert.ok(/booking\._require_staff\(\)/.test(sql));
  const body = sql.replace(/--.*$/gm, '');
  assert.ok(!/\b(insert\s+into|update\s+booking|delete\s+from|truncate|alter\s+table|create\s+table|create\s+trigger)\b/i.test(body), 'ei kirjoituksia');
  assert.ok(!/enqueue|outbox|send_|space_blocks|closure_|daily_prepare|export_mark|notify\s+pgrst/i.test(body.replace(/notify pgrst, 'reload schema'/i, '')), 'ei lähetys-, sulku- tai vientipolkuja');
  assert.ok(/revoke all on function booking\.admin_training_overview\(boolean, bigint, text\) from public, anon/i.test(sql));
  assert.ok(/grant execute on function booking\.admin_training_overview\(boolean, bigint, text\) to authenticated, service_role/i.test(sql));
  assert.ok(!/public\./.test(body.replace(/from public/gi, '')), 'public-skeemaan ei kosketa');
  assert.ok(sql.includes('Rollback: rollbacks/20261203212136_booking_372_ROLLBACK.sql'));
  const rb = read(ROLL);
  assert.ok(/drop function if exists booking\.admin_training_overview\(boolean, bigint, text\)/i.test(rb));
  assert.ok(!/drop table|delete from|update /i.test(rb));
  assert.ok(existsSync(join(root, 'supabase/tests/t372_training_overview.sql')));
});

test('mock: admin_training_overview laskee tilauksen kerran, erottaa Johku-tilaukset ja vastaanottajat', async () => {
  const s = setup();
  const ov = readOverview(await s.mock.handlers.admin_training_overview({ p_group: 'training' }));
  assert.ok(ov);
  const row = ov.byRule.get(s.r.id);
  assert.equal(row.participants, 3); assert.equal(row.external_orders, 1); assert.equal(row.email_recipients, 2);
  assert.equal(row.open_orders, 2); assert.equal(row.due_external, ov.totals.due_external);
  assert.equal(ov.totals.participants, 3);
  assert.equal(row.fill_percent, Math.round(100 * row.sold_persons / row.max_persons));
});

test('lista: yhteenveto, täyttöaste ja avoin saatava kortilla; vain luku -kutsut', async () => {
  const s = setup();
  const t = text(await list(s));
  assert.match(t, /Yhteenveto/); assert.match(t, /Täyttöaste 38 % \(3 \/ 8\)/); assert.match(t, /Avoin saatava/); assert.match(t, /Johku-tilauksia/);
  assert.ok(!/Tilat Tilat/.test(t));
  assert.ok(s.calls.some(([fn]) => fn === 'admin_training_overview'));
  assert.ok(s.calls.every(([fn]) => !/send|confirm|payment|refund|mark|settle|import/i.test(fn)), 'ei kirjoittavia kutsuja: ' + s.calls.map((c) => c[0]).join());
});

test('lista: puuttuva funktio (vanha kanta) → näkymä toimii kuten ennen, ei virhettä', async () => {
  const s = setup({ withOverview: false });
  const t = text(await list(s));
  assert.match(t, /Saunottajakoulutus/);
  assert.ok(!/Täyttöaste \d+ %/.test(t));
});

test('jakso: mittarit, avoin saatava ja Muokkaa kertoja ja tekstejä -linkki; viestit-välilehdellä vastaanottajat', async () => {
  const s = setup();
  const t = text(await detail(s));
  assert.match(t, /Avoin saatava/); assert.match(t, /Maksettu/); assert.match(t, /Muokkaa kertoja ja tekstejä/);
  assert.ok(!/Tilat Tilat/.test(t));
  const m = text(await detail(s, 'viestit'));
  assert.match(m, /Viesti menee 2 vastaanottajalle/);
  assert.doesNotMatch(m, /Johku-tuotujen tilausten osallistujille/); // KOO-43: Johku-osallistujat saavat viestin, huomautusta ei näytetä
  assert.match(m, /Viesti menee 2 vastaanottajalle/);
  assert.ok(s.calls.every(([fn]) => !/message_send/.test(fn)), 'viestiä ei lähetetä katselussa');
});

test('lähdekoodi: ei innerHTML:ää, ei kovakoodattuja värejä, ei uusia lähetys- tai maksukutsuja', () => {
  const v = read('booking/admin/views/koulutukset.js');
  assert.ok(!/innerHTML/.test(v));
  const css = read('booking/admin/admin.css');
  const part = css.slice(css.indexOf('osa 10: Koulutukset-yhteenveto'));
  assert.ok(part.length > 100 && !/#[0-9a-f]{3,8}\b|rgb\(|rgba\(/i.test(part), 'vain teeman muuttujat');
  const rpcs = [...v.matchAll(/rpc\('([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(rpcs.includes('admin_training_overview'));
  const before = ['admin_create_invoice_from_order', 'admin_event_list', 'admin_training_message_preview', 'admin_training_message_send', 'admin_training_payment_links', 'admin_training_person_add', 'admin_training_person_save', 'admin_training_prepare_balance', 'admin_training_session_copy', 'admin_training_space_add', 'admin_training_space_cancel', 'admin_training_waitlist_add', 'admin_training_waitlist_update', 'admin_training_work_get', 'admin_training_work_list', 'admin_training_work_save'];
  assert.deepEqual([...new Set(rpcs)].filter((f) => !before.includes(f)), ['admin_training_overview'], 'osa 10 lisää vain lukufunktion');
});
