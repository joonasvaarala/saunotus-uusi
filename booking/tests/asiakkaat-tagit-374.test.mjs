// UX-vaihe 3 / osa 14 (HALL-ASIAKKAAT-02/03): asiakastagit, no-show-huomautus, lähetettyjen viestien lista ja yhdistämisen tagiesikatselu (booking_374).
// Ei verkkoa eikä tietokantaa; mikään ei lähetä viestiä, kirjaa maksuja tai käännä kytkimiä. SQL-testi t374 ajetaan paikallisessa PG17:ssä.
// Tässä: puhdas logiikka, tekstit ja import 216, migraation ja rollbackin rakenne sekä näkymät mock-datalla (päivänäkymän varausrivin allergiatagi).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CUSTX_TEXTS_FI, CUSTX_PREFIX, custxText } from '../admin/customer-extras-texts.js';
import * as L from '../admin/customer-extras-logic.js';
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
    get childNodes() { return this.children; }
    get isConnected() { return true; }
    replaceWith(n) { if (this.parent) { const i = this.parent.children.indexOf(this); n.parent = this.parent; this.parent.children[i] = n; } }
    showModal() {} close() { for (const f of this.listeners.close || []) f({}); }
    focus() {} scrollIntoView() {} closest() { return null; }
    all() { return this.children.filter((c) => c.nodeType === 1).flatMap((c) => [c, ...c.all()]); }
    querySelectorAll(sel) { const m = sel.match(/^\[data-(testid|slot)="?([^"\]]+)"?\]$/); return this.all().filter((e) => (m ? e.attrs[`data-${m[1]}`] === m[2] : e.tagName === sel.toUpperCase())); }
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

// Koko booking-puu väliaikaishakemistoon (sb.js kopioidaan admin-kansioon kuten julkaisussa), jotta näkymät voi ladata Nodessa.
const base = mkdtempSync(join(tmpdir(), 'asiakkaat-'));
const bk = join(base, 'booking');
for (const d of ['admin', 'shop', 'shared']) cpSync(join(root, d), join(bk, d), { recursive: true });
cpSync(join(root, 'shared/sb.js'), join(bk, 'admin/sb.js'));
const dom = installDom();
const imp = (rel) => import(pathToFileURL(join(bk, rel)).href);
const X = await imp('admin/views/customer-extras.js');
const API = await imp('admin/customer-extras-api.js');
const MOCK = await imp('admin/options-mock.js');
const SB = await imp('admin/sb.js');
const MIG = 'booking/supabase/migrations/20261204013312_booking_374_customer_tags_flags_emails.sql';
const ROLL = 'booking/supabase/rollbacks/20261204013312_booking_374_ROLLBACK.sql';
const text = (el) => el.textContent.replace(/\s+/g, ' ');
const tick = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const q = (el, id) => el.querySelector(`[data-testid="${id}"]`);
const fire = (el, type, extra = {}) => { for (const f of el.listeners[type] || []) f({ target: el, currentTarget: el, preventDefault() {}, ...extra }); };
const click = (el) => fire(el, 'click');
const mockNow = new Date('2026-10-17T10:00:00Z');
const newMock = () => MOCK.createAdminMock({ now: mockNow, role: 'admin' });

// ---------- Logiikka ----------
test('normalizeTags: vain sallitut, ei tuplia, kiinteä järjestys; roskasyöte → tyhjä', () => {
  assert.deepEqual(L.TAGS, ['vip', 'allergy', 'pays_on_site', 'no_show_risk']);
  assert.deepEqual(L.normalizeTags(['no_show_risk', 'vip', 'vip', 'x', 5, null, 'ALLERGY']), ['vip', 'no_show_risk']);
  for (const bad of [null, undefined, 'vip', {}, 5]) assert.deepEqual(L.normalizeTags(bad), []);
  assert.ok(L.sameTags(['vip', 'allergy'], ['allergy', 'vip', 'vip']));
  assert.ok(!L.sameTags(['vip'], []));
});

test('toggleTag ja tagsPatch: vain rajatun listan tagit, ei muutosta → ei patchia', () => {
  assert.deepEqual(L.toggleTag([], 'allergy'), ['allergy']);
  assert.deepEqual(L.toggleTag(['allergy'], 'allergy'), []);
  assert.deepEqual(L.toggleTag(['allergy'], 'vip', true), ['vip', 'allergy'].filter((x) => ['vip', 'allergy'].includes(x)));
  assert.deepEqual(L.toggleTag(['vip'], 'vapaa teksti'), ['vip'], 'tuntematon tagi ei lisäänny');
  assert.equal(L.tagsPatch(['vip'], ['vip']), null);
  assert.deepEqual(L.tagsPatch([], ['pays_on_site', 'x']), { tags: ['pays_on_site'] });
});

test('customerIds ja chunkIds: yksilölliset kokonaisluvut, enintään 500 per kutsu', () => {
  assert.deepEqual(L.customerIds([{ customer_id: 3 }, { customer_id: '3' }, { customer_id: null }, { customer_id: 'x' }, { customer_id: 7 }, null, { customer_id: -1 }]), [3, 7]);
  assert.deepEqual(L.customerIds([]), []);
  const ids = Array.from({ length: 1201 }, (_, i) => i + 1);
  const parts = L.chunkIds(ids);
  assert.deepEqual(parts.map((p) => p.length), [500, 500, 201]);
  assert.equal(L.FLAGS_MAX_IDS, 500);
});

test('readFlags: tyhjä tai virheellinen vastaus → tyhjä kartta; kelvolliset rivit normalisoidaan', () => {
  for (const bad of [null, undefined, {}, { ok: false }, { ok: true }, { ok: true, flags: 'x' }, 5]) assert.equal(L.readFlags(bad).size, 0);
  const m = L.readFlags({ ok: true, flags: { 5: { tags: ['allergy', 'x'], no_show: 2, last_no_show: '2026-09-01T10:00:00Z' }, 6: { tags: [], no_show: 0 }, abc: { tags: ['vip'] }, 7: null, 8: { tags: ['vip'], no_show: -3 } } });
  assert.deepEqual([...m.keys()].sort(), [5, 8]);
  assert.deepEqual(m.get(5), { tags: ['allergy'], no_show: 2, last_no_show: '2026-09-01T10:00:00Z' });
  assert.equal(m.get(8).no_show, 0);
  assert.equal(L.flagFor(m, '5').no_show, 2);
  assert.equal(L.flagFor(m, 99), null);
  assert.equal(L.flagFor(null, 5), null);
  assert.equal(L.mergeFlagMaps(m, L.readFlags({ ok: true, flags: { 9: { tags: ['vip'] } } })).size, 3);
});

test('flagFromCustomer ja noShowWarning: varoitus vasta kun no-show ≥ 1', () => {
  assert.equal(L.flagFromCustomer({ tags: [], stats: { no_show: 0 } }), null);
  assert.equal(L.flagFromCustomer(null), null);
  assert.deepEqual(L.flagFromCustomer({ tags: ['vip'], stats: { no_show: 1, last_no_show: '2026-09-12T15:00:00Z' } }), { tags: ['vip'], no_show: 1, last_no_show: '2026-09-12T15:00:00Z' });
  assert.deepEqual(L.noShowWarning({ no_show: 0 }), { show: false, n: 0, last: null });
  assert.deepEqual(L.noShowWarning(null), { show: false, n: 0, last: null });
  assert.deepEqual(L.noShowWarning({ no_show: 3, last_no_show: 'x' }), { show: true, n: 3, last: 'x' });
});

test('readEmails: vain tunnetut kentät; ei sisältöä, vastaanottajaa tai virhetekstiä', () => {
  assert.deepEqual(L.readEmails(null), { total: 0, shown: 0, items: [] });
  assert.deepEqual(L.readEmails({ ok: false }), { total: 0, shown: 0, items: [] });
  const r = L.readEmails({ ok: true, total: 7, items: [{ id: 1, kind: 'receipt', status: 'sent', created_at: 'a', sent_at: 'b', attempts: 1, order_no: 12, to_email: 'x@example.test', payload: { secret: 1 }, last_error: 'smtp' }, null, 'x'] });
  assert.equal(r.total, 7); assert.equal(r.shown, 1);
  assert.deepEqual(Object.keys(r.items[0]).sort(), ['attempts', 'created_at', 'id', 'kind', 'order_no', 'sent_at', 'status']);
});

test('viestityypit ja -tilat: kaikki tietokannan arvot on nimetty, tuntematon ei kaada', () => {
  assert.equal(L.EMAIL_KINDS.length, 23);
  assert.deepEqual(L.EMAIL_STATUSES, ['pending', 'sending', 'sent', 'failed', 'dead', 'skipped', 'dry_run']);
  for (const k of L.EMAIL_KINDS) assert.ok(CUSTX_TEXTS_FI[`${CUSTX_PREFIX}${L.kindKey(k)}`], `kind ${k}`);
  for (const s of L.EMAIL_STATUSES) assert.ok(CUSTX_TEXTS_FI[`${CUSTX_PREFIX}${L.statusKey(s)}`], `status ${s}`);
  assert.equal(L.kindKey('uusi_tuntematon'), null);
  assert.equal(L.statusKey('outo'), null);
  assert.equal(L.statusTone('sent'), 'ok'); assert.equal(L.statusTone('dead'), 'err'); assert.equal(L.statusTone('pending'), 'warn'); assert.equal(L.statusTone('dry_run'), 'muted');
});

test('isMissingRpc: puuttuva funktio tunnistetaan, muu virhe ei', () => {
  assert.ok(L.isMissingRpc({ status: 404 }));
  assert.ok(L.isMissingRpc({ code: 'PGRST202', message: 'Could not find the function' }));
  assert.ok(L.isMissingRpc({ message: 'function booking.admin_customer_flags(bigint[]) does not exist' }));
  assert.ok(!L.isMissingRpc({ status: 500, message: 'boom' }));
  assert.ok(!L.isMissingRpc(null));
});

// ---------- Tekstit ja import 216 ----------
test('tekstit: kaikki avaimet ui.admin.custx.-etuliitteellä, paikkamerkit {{var:x}}, ei EN-oletusta', () => {
  const keys = Object.keys(CUSTX_TEXTS_FI);
  assert.ok(keys.length >= 60);
  assert.ok(keys.every((k) => k.startsWith('ui.admin.custx.')));
  assert.ok(Object.values(CUSTX_TEXTS_FI).every((s) => typeof s === 'string' && s.trim() && s.length <= 400));
  assert.equal(custxText('tag_allergy'), 'Allergia');
  assert.equal(custxText('noshow_chip', { n: 2 }), 'No-show ×2');
  assert.equal(custxText('noshow_banner', { n: 2, when: '12.9.2026' }), 'Huomio: asiakkaalla on aiempia no-show-merkintöjä (2), viimeisin 12.9.2026.');
  assert.equal(custxText('noshow_chip', {}), 'No-show ×');
  assert.equal(custxText('puuttuva_avain'), 'puuttuva_avain');
  assert.equal(custxText('tag_vip', null, 'en'), 'VIP', 'puuttuva EN → FI');
  // jokainen koodissa käytetty avain on sanakirjassa
  const used = new Set();
  for (const f of ['admin/views/customer-extras.js', 'admin/views/customer-admin-panel.js']) for (const m of read(`booking/${f}`).matchAll(/(?:\bt|custxText)\('([a-z_]+)'/g)) used.add(m[1]);
  for (const k of used) if (/^(tag|tags|noshow|nb|messages|merge_tags)/.test(k)) assert.ok(CUSTX_TEXTS_FI[`${CUSTX_PREFIX}${k}`], `avain ${k} puuttuu`);
});

test('import 216: JSON vastaa sanakirjaa (FI, normal, plain, max_len 400, paikkamerkit täsmäävät)', () => {
  const json = JSON.parse(read('content/site-texts.pending-import-216.json'));
  assert.equal(json.length, Object.keys(CUSTX_TEXTS_FI).length);
  for (const r of json) {
    assert.equal(r.lang, 'fi'); assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain'); assert.equal(r.max_len, 400);
    assert.equal(r.text, CUSTX_TEXTS_FI[r.key], r.key);
    assert.deepEqual(r.placeholders, [...new Set(r.text.match(/\{\{var:[a-z_]+\}\}/g) || [])], r.key);
    assert.ok(r.reason.includes('osa 14'));
  }
  assert.equal(new Set(json.map((r) => r.key)).size, json.length);
});

// ---------- Migraation ja rollbackin rakenne ----------
test('migraatio 374: tagit rajattu lista, ei triggeriä asiakkaisiin, ei viestejä eikä rahaa, REVOKE kaikille 7 triggerifunktiolle', () => {
  const m = read(MIG);
  assert.match(m, /add column tags text\[\] not null default '\{\}'::text\[\]/);
  assert.match(m, /customers_tags_allowed check \(tags <@ array\['vip', 'allergy', 'pays_on_site', 'no_show_risk'\]::text\[\]\)/);
  assert.deepEqual(L.TAGS.slice().sort(), ['allergy', 'no_show_risk', 'pays_on_site', 'vip'], 'koodin lista = tietokannan rajoite');
  assert.ok(!/create\s+(or\s+replace\s+)?(constraint\s+)?trigger\s/i.test(m.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')), 'ei uutta triggeriä (yhdistämisen esikatselu varoittaisi tuntemattomasta)');
  assert.ok(!/insert\s+into\s+booking\.(email_outbox|payments|receipts|orders)/i.test(m));
  assert.ok(!/update\s+booking\.settings/i.test(m), 'ei kytkimiä');
  for (const fn of ['_day_closing_guard', '_gc_suspended_guard_trg', '_refunds_gc_guard_trg', '_refunds_gc_hold_trg', '_space_blocks_waitlist_trg', '_vc_partner_ref_guard_trg', 'payments_no_zero_paid_trg']) {
    assert.match(m, new RegExp(`REVOKE ALL ON FUNCTION booking\\.${fn}\\(\\) FROM PUBLIC;`), fn);
  }
  assert.match(m, /REVOKE ALL ON FUNCTION booking\._day_closing_guard\(\) FROM PUBLIC/);
  assert.match(m, /_require_staff\(\)/);
  assert.match(m, /_require_permission\('customers\.manage'\)/);
  assert.match(m, /notify pgrst, 'reload schema'/i);
  assert.ok(!/revoke[^;]*\bkb\./i.test(m), 'kb.* jää rauhaan');
  // allowed-lista (svc_update_customer) ei laajene: _update_customer_core ei kuulu muutettuihin funktioihin
  assert.ok(!/create or replace function booking\._update_customer_core/i.test(m));
  const ro = read(ROLL);
  for (const fn of ['admin_update_customer', '_customer_merge_plan', 'admin_merge_customers', 'admin_anonymize_customer']) assert.match(ro, new RegExp(`function booking\\.${fn}\\(`), `rollback ${fn}`);
  assert.match(ro, /drop function if exists booking\.admin_customer_flags/i);
  assert.match(ro, /drop function if exists booking\.admin_customer_emails/i);
  assert.match(ro, /drop column (if exists )?tags/i);
  assert.match(ro, /GRANT EXECUTE ON FUNCTION booking\._day_closing_guard\(\) TO PUBLIC;/);
});

test('migraation nimi: numero 374, ei törmäystä aiempiin (373 ja alle)', () => {
  const migs = readdirSync(join(root, 'supabase/migrations')).filter((f) => /booking_374_/.test(f));
  assert.deepEqual(migs, ['20261204013312_booking_374_customer_tags_flags_emails.sql']);
  assert.ok(readdirSync(join(root, 'supabase/rollbacks')).includes('20261204013312_booking_374_ROLLBACK.sql'));
  const after373 = readdirSync(join(root, 'supabase/migrations')).filter((f) => f.slice(0, 14) > '20261203234500' && /booking_\d+_/.test(f));
  assert.ok(after373.includes('20261204013312_booking_374_customer_tags_flags_emails.sql'));
  assert.ok(after373.every((f) => +f.match(/_booking_(\d+)_/)[1] >= 374), after373.join(','));
});

test('migraation SQL-testit ja def-md5-muistiinpanot ovat mukana', () => {
  const t = read('booking/supabase/tests/t374_customer_tags_flags_emails.sql');
  assert.match(t, /summary: /);
  assert.match(t, /\brollback;\s*$/);
  for (const part of ['A1 ', 'B1 ', 'C1 ', 'D1 ', 'E1 ', 'E4 ', 'F1 ', 'F2 ', 'G1 ']) assert.ok(t.includes(part), part);
});

// ---------- Näkymät (fake DOM) ----------
const isHidden = (el) => (el.hidden === false ? false : el.hidden === true || el.hasAttribute('hidden'));   // fake DOM: .hidden = false ei poista attribuuttia
const mount = (node) => { dom.body.replaceChildren(node); return node; };

test('flagChips: tagit ja no-show chipeinä, allergia erottuu, ei mitään kun ei merkintöjä', () => {
  assert.equal(X.flagChips(null), null);
  assert.equal(X.flagChips({ tags: [], no_show: 0 }), null);
  const el = mount(X.flagChips({ tags: ['allergy', 'vip'], no_show: 2 }));
  assert.equal(q(el, 'cx-tag-allergy').textContent, 'Allergia');
  assert.match(q(el, 'cx-tag-allergy').className, /\berr\b/);
  assert.equal(q(el, 'cx-tag-vip').textContent, 'VIP');
  assert.equal(q(el, 'cx-noshow').textContent, 'No-show ×2');
  assert.match(el.getAttribute('aria-label'), /Allergia.*VIP.*No-show ×2|VIP.*Allergia/);
  const onlyTags = X.flagChips({ tags: ['pays_on_site'], no_show: 5 }, { noShow: false });
  assert.equal(q(onlyTags, 'cx-noshow'), null);
  assert.equal(X.flagChips({ tags: [], no_show: 1 }, { noShow: false }), null);
});

test('noShowBanner ja newBookingWarning: varoitus vain no-showsta, tagirivi tageista', () => {
  assert.equal(X.noShowBanner(null), null);
  assert.equal(X.noShowBanner({ tags: ['vip'], no_show: 0 }), null);
  const b = X.noShowBanner({ no_show: 2, last_no_show: '2026-09-12T15:00:00Z' });
  assert.match(text(b), /no-show-merkintöjä \(2\), viimeisin 12\.9\.2026/);
  assert.equal(b.getAttribute('role'), 'status');
  assert.match(text(X.noShowBanner({ no_show: 1 })), /\(1\)\.$/, 'ilman päivää');
  assert.equal(X.newBookingWarning(null), null);
  assert.equal(X.newBookingWarning({ tags: [], no_show: 0 }), null);
  const w = X.newBookingWarning({ tags: ['allergy', 'pays_on_site'], no_show: 1, last_no_show: '2026-09-12T15:00:00Z' });
  assert.match(text(q(w, 'cx-nb-noshow')), /no-show/);
  assert.equal(text(q(w, 'cx-nb-tags')), 'Asiakkaan tagit: Allergia, Maksaa paikan päällä.');
  assert.equal(q(X.newBookingWarning({ tags: ['vip'], no_show: 0 }), 'cx-nb-noshow'), null);
});

test('tagsCard: näkymä, muokkaus rajatusta listasta ja tallennus admin_update_customer {tags}', async () => {
  const saved = []; let reloaded = 0;
  const api = { saveCustomerTags: async (...a) => { saved.push(a); } };
  const card = mount(X.tagsCard({ rpc: 'RPC', m: { id: 9 }, tags: [], canEdit: true, onSaved: () => { reloaded += 1; }, api }));
  assert.ok(q(card, 'cx-tags-none'));
  assert.match(text(card), /Älä kirjoita terveystietoja muistiinpanoihin/);
  click(q(card, 'cx-tags-add'));
  const form = q(card, 'cx-tags-form');
  assert.ok(form);
  for (const t of L.TAGS) assert.ok(q(form, `cx-opt-${t}`), t);
  assert.equal(form.all().filter((e) => e.tagName === 'INPUT').length, 4, 'ei vapaata tekstiä: vain 4 valintaruutua');
  const allergy = q(form, 'cx-opt-allergy'); allergy.checked = true; fire(allergy, 'change');
  const vip = q(form, 'cx-opt-vip'); vip.checked = true; fire(vip, 'change');
  fire(form, 'submit'); await tick();
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], [9, [], ['vip', 'allergy'], 'RPC']);
  assert.equal(reloaded, 1);
});

test('tagsCard: muuttamaton tallennus ei kutsu palvelinta; peruuta palaa näkymään; ei oikeutta → ei muokkausta', async () => {
  const saved = [];
  const api = { saveCustomerTags: async (...a) => { saved.push(a); } };
  const card = mount(X.tagsCard({ rpc: null, m: { id: 3 }, tags: ['allergy'], canEdit: true, onSaved() {}, api }));
  assert.equal(q(card, 'cx-tag-allergy').textContent, 'Allergia');
  click(q(card, 'cx-tags-edit'));
  assert.ok(q(card, 'cx-opt-allergy').checked, 'nykyinen tagi valittuna');
  fire(q(card, 'cx-tags-form'), 'submit'); await tick();
  assert.equal(saved.length, 0);
  assert.ok(q(card, 'cx-tags-edit'), 'palasi näkymään');
  click(q(card, 'cx-tags-edit')); click(q(card, 'cx-tags-cancel'));
  assert.ok(q(card, 'cx-tags-edit'));
  const ro = mount(X.tagsCard({ rpc: null, m: { id: 3 }, tags: [], canEdit: false, api }));
  assert.equal(q(ro, 'cx-tags-add'), null); assert.equal(q(ro, 'cx-tags-edit'), null);
  const ro2 = mount(X.tagsCard({ rpc: null, m: { id: 3 }, tags: ['vip'], canEdit: false, api }));
  assert.equal(q(ro2, 'cx-tags-edit'), null); assert.ok(q(ro2, 'cx-tag-vip'));
});

test('tagsCard: tallennusvirhe ei kaada korttia eikä lataa uudelleen', async () => {
  let reloaded = 0;
  const api = { saveCustomerTags: async () => { const e = new Error('Tuntematon tagi'); e.code = 'invalid_tags'; throw e; } };
  const card = mount(X.tagsCard({ rpc: null, m: { id: 3 }, tags: [], canEdit: true, onSaved: () => { reloaded += 1; }, api }));
  click(q(card, 'cx-tags-add'));
  const b = q(card, 'cx-opt-vip'); b.checked = true; fire(b, 'change');
  fire(q(card, 'cx-tags-form'), 'submit'); await tick();
  assert.equal(reloaded, 0);
  assert.ok(q(card, 'cx-tags-form'), 'lomake jää auki');
});

test('messagesCard: lista (tyyppi, aika, tila), tyhjä, puuttuva funktio ja virhe; ei sisältöä eikä vastaanottajaa', async () => {
  const items = [
    { id: 3, kind: 'newsletter', status: 'sent', created_at: '2026-09-27T08:00:00Z', sent_at: '2026-09-27T08:01:00Z', attempts: 1, order_no: null },
    { id: 2, kind: 'receipt', status: 'failed', created_at: '2026-10-14T08:00:00Z', sent_at: null, attempts: 3, order_no: 1001 },
    { id: 1, kind: 'uusi_tuntematon_tyyppi', status: 'outo', created_at: '2026-10-12T08:00:00Z', sent_at: null, attempts: 0, order_no: null },
  ];
  const ok = mount(X.messagesCard({ id: 1, api: { fetchCustomerEmails: async () => ({ total: 7, shown: 3, items, missing: false, error: null }) } }));
  assert.ok(q(ok, 'cx-messages-loading'));
  await tick();
  const rows = ok.querySelectorAll('[data-testid="cx-msg"]');
  assert.equal(rows.length, 3);
  assert.match(text(rows[0]), /Uutiskirje.*Lähetetty.*lähetetty/);
  assert.match(text(rows[1]), /Kuitti.*Epäonnistui, yritetään uudelleen.*Tilaus #1001.*3 yritystä/);
  assert.equal(rows[1].querySelector('A')?.getAttribute('href'), '#/tilaukset/1001');
  assert.match(text(rows[2]), /uusi_tuntematon_tyyppi.*outo/, 'tuntematon tyyppi näkyy raakana');
  assert.match(text(q(ok, 'cx-messages-more')), /3 \/ 7/);
  assert.match(text(ok), /Viestin sisältöä ei näytetä/);
  const none = mount(X.messagesCard({ id: 1, api: { fetchCustomerEmails: async () => ({ total: 0, shown: 0, items: [], missing: false, error: null }) } })); await tick();
  assert.equal(text(q(none, 'cx-messages-none')), 'Asiakkaalle ei ole lähetetty viestejä.');
  const miss = mount(X.messagesCard({ id: 1, api: { fetchCustomerEmails: async () => ({ total: 0, shown: 0, items: [], missing: true, error: null }) } })); await tick();
  assert.match(text(q(miss, 'cx-messages-missing')), /tietokannan päivitys/);
  const bad = mount(X.messagesCard({ id: 1, api: { fetchCustomerEmails: async () => { throw new Error('verkko poikki'); } } })); await tick();
  assert.match(text(q(bad, 'cx-messages-error')), /Viestien haku epäonnistui: verkko poikki/);
});

// ---------- API ----------
test('fetchCustomerFlags: ryhmittelee 500:n erät, yhdistää, sietää puuttuvan funktion ja virheen', async () => {
  API.resetCustomerFlagsState();
  const calls = [];
  const rpc = async (fn, args) => { calls.push([fn, args.p_customer_ids.length]); return { ok: true, flags: { [args.p_customer_ids[0]]: { tags: ['vip'], no_show: 0 } } }; };
  const ids = Array.from({ length: 1001 }, (_, i) => ({ customer_id: i + 1 }));
  const m = await API.fetchCustomerFlags(ids, rpc);
  assert.deepEqual(calls, [['admin_customer_flags', 500], ['admin_customer_flags', 500], ['admin_customer_flags', 1]]);
  assert.equal(m.size, 3);
  assert.equal((await API.fetchCustomerFlags([], rpc)).size, 0);
  assert.equal(calls.length, 3, 'tyhjä lista ei kutsu');
  // puuttuva funktio: tyhjä kartta, eikä toistoa minuuttiin
  let n = 0;
  const missing = async () => { n += 1; const e = new Error('Could not find the function'); e.code = 'PGRST202'; throw e; };
  assert.equal((await API.fetchCustomerFlags([1], missing)).size, 0);
  assert.equal((await API.fetchCustomerFlags([1], missing)).size, 0);
  assert.equal(n, 1, 'ei toistoa heti');
  API.resetCustomerFlagsState();
  const boom = async () => { throw new Error('500'); };
  assert.equal((await API.fetchCustomerFlags([1], boom)).size, 0);
});

test('fetchCustomerEmails ja saveCustomerTags: kutsut ja virhetilat', async () => {
  let call = null;
  const r = await API.fetchCustomerEmails(5, { limit: 20, rpc: async (fn, a) => { call = [fn, a]; return { ok: true, total: 1, items: [{ id: 1, kind: 'receipt', status: 'sent', created_at: 'x', sent_at: 'y', attempts: 1, order_no: 3 }] }; } });
  assert.deepEqual(call, ['admin_customer_emails', { p_customer_id: 5, p_limit: 20 }]);
  assert.equal(r.shown, 1); assert.equal(r.missing, false); assert.equal(r.error, null);
  const miss = await API.fetchCustomerEmails(5, { rpc: async () => { const e = new Error('x'); e.status = 404; throw e; } });
  assert.equal(miss.missing, true); assert.equal(miss.error, null);
  const bad = await API.fetchCustomerEmails(5, { rpc: async () => { throw new Error('boom'); } });
  assert.equal(bad.missing, false); assert.equal(bad.error.message, 'boom');
  const calls = [];
  assert.deepEqual(await API.saveCustomerTags(4, ['vip'], ['vip'], async (...a) => calls.push(a)), { changed: false });
  assert.equal(calls.length, 0);
  assert.deepEqual(await API.saveCustomerTags(4, ['vip'], ['allergy', 'x'], async (...a) => calls.push(a)), { changed: true });
  assert.deepEqual(calls, [['admin_update_customer', { p_id: 4, p_patch: { tags: ['allergy'] } }]]);
});

// ---------- Integraatio: päivänäkymä, asiakasnäkymä, tilausnäkymä, uusi varaus ----------
const withMock = async (fn, { role = 'admin', can = () => true } = {}) => {
  const mock = MOCK.createAdminMock({ now: mockNow, role });
  const log = [];
  SB.setRpcOverride((name, args) => { log.push(name); return mock.rpc(name, args); });
  SB.setMockSession({ access_token: 'mock', refresh_token: 'mock', expires_at: 4102444800, user: { email: 'kokeilu@example.com' } });
  try { return await fn({ mock, log, ctx: { role, can, perms: [], refs: null } }); } finally { SB.setRpcOverride(null); }
};
const mkRefs = async (mock) => {
  const products = await mock.rpc('admin_list_products');
  const methods = await mock.rpc('select:payment_methods', {});
  const resources = await mock.rpc('select:resources', {});
  return { products, methods, resources, productById: new Map(products.map((p) => [p.id, p])) };
};

test('päivänäkymä: allergiatagi näkyy varausrivillä (hyväksymiskriteeri), tagit haetaan yhdellä kutsulla', async () => {
  const DAY = await imp('admin/views/day.js');
  await withMock(async ({ mock, log, ctx }) => {
    ctx.refs = await mkRefs(mock);
    const nodes = await DAY.render({ ctx, refs: ctx.refs, reload() {}, query: new URLSearchParams('d=2026-10-17') });
    const host = dom.body; host.replaceChildren(...nodes);
    const rows = host.querySelectorAll('li').filter((e) => /\bresrow\b/.test(e.className));
    assert.ok(rows.length >= 1, 'päivällä on varauksia');
    const chips = host.querySelectorAll('[data-testid="day-flags"]');
    assert.ok(chips.length >= 1, 'tagirivi näkyy');
    const allergyRows = rows.filter((r) => q(r, 'cx-tag-allergy'));
    assert.ok(allergyRows.length >= 1, 'allergiatagi varausrivillä');
    assert.match(text(allergyRows[0]), /Allergia/);
    assert.equal(log.filter((n) => n === 'admin_customer_flags').length, 1, 'yksi flags-kutsu päivälle');
    for (const r of rows) if (!q(r, 'day-flags')) assert.ok(!q(r, 'cx-tag-allergy'));
  });
});

test('päivänäkymä: puuttuva admin_customer_flags (migraatio ajamatta) → ei merkkejä, näkymä piirtyy', async () => {
  const DAY = await imp('admin/views/day.js');
  API.resetCustomerFlagsState();
  await withMock(async ({ mock, ctx }) => {
    ctx.refs = await mkRefs(mock);
    SB.setRpcOverride((name, args) => {
      if (name === 'admin_customer_flags') { const e = new Error('Could not find the function booking.admin_customer_flags'); e.code = 'PGRST202'; e.status = 404; return Promise.reject(e); }
      return mock.rpc(name, args);
    });
    const nodes = await DAY.render({ ctx, refs: ctx.refs, reload() {}, query: new URLSearchParams('d=2026-10-17') });
    dom.body.replaceChildren(...nodes);
    assert.ok(dom.body.querySelectorAll('li').some((e) => /\bresrow\b/.test(e.className)));
    assert.equal(dom.body.querySelectorAll('[data-testid="day-flags"]').length, 0);
  });
  API.resetCustomerFlagsState();
});

test('asiakasnäkymä: tagikortti, no-show-huomautus, viestilista ja otsikon chipit', async () => {
  const CV = await imp('admin/views/customer-view.js');
  await withMock(async ({ mock, ctx }) => {
    const root = mount(await CV.renderCustomerView({ ctx, rpc: (n, a) => mock.rpc(n, a), id: 2, now: mockNow.toISOString() }));
    await tick();
    assert.ok(q(root, 'cx-tags'), 'tagikortti');
    assert.equal(q(q(root, 'cx-tags'), 'cx-tag-pays_on_site').textContent, 'Maksaa paikan päällä');
    assert.match(text(q(root, 'cx-noshow-banner')), /no-show-merkintöjä \(2\), viimeisin 12\.9\.2026/);
    assert.ok(q(root, 'cx-head-chips'));
    assert.ok(q(root, 'cx-messages'));
    assert.ok(q(root, 'cx-msg-list'), 'viestilista ladattu');
    assert.equal(root.querySelectorAll('[data-testid="cx-msg"]').length, 1);
    // muokkaus tallentaa mockiin ja piirtää uudelleen
    click(q(q(root, 'cx-tags'), 'cx-tags-edit'));
    const box = q(root, 'cx-opt-allergy'); box.checked = true; fire(box, 'change');
    fire(q(root, 'cx-tags-form'), 'submit'); await tick(200);
    const after = await mock.rpc('admin_get_customer', { p_id: 2 });
    assert.deepEqual(after.tags, ['allergy', 'pays_on_site']);
    const flags = await mock.rpc('admin_customer_flags', { p_customer_ids: [1, 2, 3] });
    assert.deepEqual(Object.keys(flags.flags).sort(), ['1', '2']);
    // asiakas ilman tageja ja no-showta: ei huomautusta, tyhjä viestilista
    const clean = mount(await CV.renderCustomerView({ ctx, rpc: (n, a) => mock.rpc(n, a), id: 3, now: mockNow.toISOString() })); await tick();
    assert.equal(q(clean, 'cx-noshow-banner'), null);
    assert.ok(q(clean, 'cx-tags-add') || q(clean, 'cx-tags'));
    assert.ok(q(clean, 'cx-messages-none'));
  });
});

test('asiakasnäkymä: vanha palvelin (ei tags-kenttää, ei viestifunktiota) → ei tagikorttia, rauhallinen selite', async () => {
  const CV = await imp('admin/views/customer-view.js');
  await withMock(async ({ mock, ctx }) => {
    const rpc = async (name, args) => {
      if (name === 'admin_customer_emails') { const e = new Error('nf'); e.status = 404; throw e; }
      const r = await mock.rpc(name, args);
      if (name === 'admin_get_customer') { const { tags, stats, ...rest } = r; return rest; }
      return r;
    };
    const root = mount(await CV.renderCustomerView({ ctx, rpc, id: 1, now: mockNow.toISOString() })); await tick();
    assert.equal(q(root, 'cx-tags'), null);
    assert.ok(q(root, 'cx-messages-missing'));
    assert.equal(q(root, 'cx-noshow-banner'), null);
  });
});

test('asiakasnäkymä: ilman customers.manage tagit näkyvät mutta niitä ei voi muokata; anonymisoidulla ei korttia', async () => {
  const CV = await imp('admin/views/customer-view.js');
  await withMock(async ({ mock, ctx }) => {
    ctx.can = () => false;
    const root = mount(await CV.renderCustomerView({ ctx, rpc: (n, a) => mock.rpc(n, a), id: 1, now: mockNow.toISOString() })); await tick();
    assert.ok(q(q(root, 'cx-tags'), 'cx-tag-allergy'));
    assert.equal(q(root, 'cx-tags-edit'), null);
    const anon = async (n, a) => { const r = await mock.rpc(n, a); return n === 'admin_get_customer' ? { ...r, anonymized_at: '2026-01-01T00:00:00Z' } : r; };
    const root2 = mount(await CV.renderCustomerView({ ctx, rpc: anon, id: 1, now: mockNow.toISOString() })); await tick();
    assert.equal(q(root2, 'cx-tags'), null); assert.equal(q(root2, 'cx-messages'), null);
  });
});

test('tilausnäkymä: asiakaskortille ilmestyy tagit ja no-show-huomautus; ilman merkintöjä ei mitään; puuttuva funktio ei kaada', async () => {
  const OV = await imp('admin/views/order-view.js');
  API.resetCustomerFlagsState();
  await withMock(async ({ mock, ctx }) => {
    ctx.refs = await mkRefs(mock);
    const all = await mock.rpc('admin_list_reservations', { p_from: '2026-10-01T00:00:00Z', p_to: '2026-12-31T00:00:00Z', p_limit: 200 });
    const byCust = (id) => all.find((r) => r.customer_id === id);
    const r2 = byCust(2), r1 = byCust(1), r3 = byCust(3) || byCust(4);
    assert.ok(r2 && r1 && r3, 'mockissa on tilaukset asiakkaille 1, 2 ja kolmannelle');
    const open = async (orderNo, rpc) => { const root = mount(await OV.renderOrderView({ ctx, refs: ctx.refs, rpc, orderNo, now: mockNow.toISOString() })); await tick(200); return root; };
    const rpc = (n, a) => mock.rpc(n, a);
    const o2 = await open(r2.order_no, rpc);
    const slot2 = q(o2, 'ov-flags-slot');
    assert.ok(slot2 && !isHidden(slot2), 'tilaus 2: slot näkyy');
    assert.ok(q(slot2, 'cx-tag-pays_on_site'));
    assert.match(text(q(slot2, 'ov-noshow-banner')), /no-show-merkintöjä \(2\)/);
    const o1 = await open(r1.order_no, rpc);
    assert.ok(q(q(o1, 'ov-flags-slot'), 'cx-tag-allergy'), 'allergia tilausnäkymässä');
    assert.equal(q(q(o1, 'ov-flags-slot'), 'ov-noshow-banner'), null);
    const o3 = await open(r3.order_no, rpc);
    assert.ok(isHidden(q(o3, 'ov-flags-slot')), 'ei merkintöjä → piilossa');
    API.resetCustomerFlagsState();
    const miss = (n, a) => (n === 'admin_customer_flags' ? Promise.reject(Object.assign(new Error('nf'), { status: 404 })) : mock.rpc(n, a));
    const o2b = await open(r2.order_no, miss);
    assert.ok(isHidden(q(o2b, 'ov-flags-slot')));
    assert.ok(q(o2b, 'ov-customer'), 'asiakaskortti piirtyy silti');
  });
  API.resetCustomerFlagsState();
});

// ---------- Lähdetekstitarkistukset ----------
test('uusi varaus: varoitus liitetty asiakasvalintaan (syncCx), haku ei estä varaamista', () => {
  const nb = read('booking/admin/views/newbooking.js');
  assert.match(nb, /fetchCustomerFlags\(\[cid\], rpc\)/);
  assert.match(nb, /customerSearch\(\{ cf, st, onChange: \(\) => \{ syncCard\(\); syncInv\(\); syncCx\(\); \} \}\)/);
  assert.match(nb, /cs\.found\), cxBox, h\('p', \{ class: 'nb-or muted'/);
  assert.ok(!/cx[A-Za-z]*\.(disabled|required)/.test(nb), 'varoitus ei estä lähetystä');
});

test('yhdistämisen esikatselu näyttää lisättävät tagit (tags_added) ja päiväluettelo ei tulosta tageja', () => {
  const panel = read('booking/admin/views/customer-admin-panel.js');
  assert.match(panel, /normalizeTags\(plan\.tags_added\)/);
  assert.match(panel, /custxText\('merge_tags_added'/);
  const day = read('booking/admin/views/day.js');
  assert.match(day, /flagChips\(flagFor\(custFlags, r\.customer_id\), \{ testid: 'day-flags' \}\)/);
  assert.ok(!/printRow[\s\S]{0,900}flagChips/.test(day), 'tulostettavaan päivälistaan ei lisätä terveystietoa (liiketoimintakysymys)');
});

test('CSS: .cx-säännöt vain teemamuuttujilla (ei kovakoodattuja värejä), tulostuksessa piilossa', () => {
  const css = read('booking/admin/admin.css');
  const block = css.slice(css.indexOf('osa 14: asiakastagit'));
  assert.ok(block.length > 200);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsl\(|blue|width:\s*\d{3,}px|white-space:\s*nowrap/i.test(block), 'ei kovakoodattuja värejä (sama sääntö kuin tilausnakyma-v3.test.mjs)');
  assert.match(block, /var\(--err\)/); assert.match(block, /@media print\{\.cx-chips/);
});

test('osa 14 ei lähetä viestejä, ei kirjaa maksuja eikä käännä kytkimiä (koodi ja mock)', () => {
  const files = ['admin/customer-extras-api.js', 'admin/customer-extras-logic.js', 'admin/views/customer-extras.js'].map((f) => read(`booking/${f}`)).join('\n');
  const rpcs = [...files.matchAll(/rpc\('([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(rpcs)].sort(), ['admin_customer_emails', 'admin_customer_flags', 'admin_update_customer']);
  assert.ok(!/admin_set_setting|admin_resend|admin_merge|admin_anonymize|merge_enabled|anonymize_enabled/i.test(files));
});

test('CI: testi ajetaan pages.yml:ssä', () => {
  assert.match(read('.github/workflows/pages.yml'), /node --test booking\/tests\/asiakkaat-tagit-374\.test\.mjs/);
});

test('yhdistämisen esikatselu: tags_added näkyy ("allergia ei katoa hiljaa"); ilman kenttää (vanha palvelin) ei riviä', async () => {
  const PANEL = await imp('admin/views/customer-admin-panel.js');
  const run = async (plan) => {
    const rpc = async (name) => {
      if (name === 'admin_list_customers') return [{ id: 8, name: 'Toinen Asiakas', email: 'toinen@example.test' }];
      if (name === 'admin_merge_customers_preview') return plan;
      throw new Error(`odottamaton kutsu ${name}`);
    };
    const root = mount(PANEL.renderCustomerAdminPanel({ rpc, ctx: { can: () => true }, customer: { id: 7, name: 'Keep Asiakas' }, status: { can_admin: true, merge_enabled: true, anonymize_enabled: false } }));
    const input = q(root, 'cv-merge-q'); input.value = 'toinen';
    click(q(root, 'cv-merge-search')); await tick();
    click(q(root, 'cv-merge-result').querySelectorAll('button')[0]);
    click(q(root, 'cv-merge-preview')); await tick();
    return root;
  };
  const base = { ok: true, keep: { id: 7, name: 'Keep Asiakas', orders: 1 }, merge: { id: 8, name: 'Toinen Asiakas', orders: 2 }, counts: {}, warnings: [], blockers: [] };
  const withTags = await run({ ...base, tags_added: ['allergy', 'vip', 'huijaus'] });
  assert.equal(text(q(withTags, 'cv-merge-tags')), 'Tagit siirtyvät säilytettävälle asiakkaalle: VIP, Allergia.', 'vain sallitut tagit, kiinteässä järjestyksessä');
  const without = await run(base);
  assert.equal(q(without, 'cv-merge-tags'), null);
  const empty = await run({ ...base, tags_added: [] });
  assert.equal(q(empty, 'cv-merge-tags'), null);
});
