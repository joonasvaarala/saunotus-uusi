// booking_358: pikakassan kuitti sähköpostilla (SumUp ja maksulinkki). Keinotekoinen DOM, ei verkkoa eikä tietokantaa.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';
const href = (rel) => new URL(rel, import.meta.url).href;
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const root = new URL('../../', import.meta.url);

const domSrc = read('./pikakassa-nakyma.test.mjs');
const start = domSrc.indexOf('function installDom() {');
const end = domSrc.indexOf('\ninstallDom();');
assert.ok(start >= 0 && end > start, 'installDom löytyy');
new Function(`${domSrc.slice(start, end)}\ninstallDom();`)();
globalThis.location = { search: '?mock=1', hash: '', pathname: '/hallinta/' };
globalThis.window = globalThis;
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };

const texts = await import(href('../admin/pos-texts.js'));
const { renderPos } = await import(href('../admin/pos-screen.js'));
const { createAdminMock } = await import(href('../admin/options-mock.js'));

function all(node, acc = []) {
  if (node?.nodeType === 1) { acc.push(node); for (const c of node.children || []) all(c, acc); }
  return acc;
}
const q = (node, id) => all(node).find((n) => n.getAttribute('data-testid') === id) || null;
async function flush() { for (let i = 0; i < 15; i++) await new Promise((r) => setTimeout(r, 0)); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function reset() {
  document.body.replaceChildren();
  document.body.className = ''; document.body.style.overflow = ''; document.body.dataset = {};
  document.documentElement.className = ''; document.documentElement.style.overflow = ''; document.documentElement.dataset = {};
  document.listeners = {}; document.activeElement = document.body;
}

const ctx = { can: (p) => p === 'pos.use' || p === 'catalog.edit' || p === 'settings.edit' };
function suRpc(extra = {}) {
  const mock = createAdminMock({ delay: 0, sumup: true, ...extra });
  const st = { paid: false, calls: [], rpcArgs: [] };
  const rpc = async (name, args) => {
    st.calls.push(name); st.rpcArgs.push([name, args]);
    if (name === 'admin_pos_status' && st.paid) {
      const r = await mock.rpc(name, args);
      return { ...r, payment_status: 'paid', receipts: r.receipts?.length ? r.receipts : [{ receipt_no: 'K-1' }] };
    }
    return mock.rpc(name, args);
  };
  return { rpc, st, mock };
}
async function mountWith(rpc, fn, c = ctx) {
  reset();
  const rootEl = await renderPos({ ctx: c, rpc, fn });
  document.body.append(rootEl);
  return rootEl;
}
const tenderRadio = (dlg, v) => all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === v);
async function confirmSumup(rootEl, emailValue) {
  q(rootEl, 'pos-product-101').click();
  q(rootEl, 'pos-pay').click();
  tenderRadio(document.getElementById('pos-pay-dialog'), 'sumup').dispatch('change');
  const dlg = document.getElementById('pos-pay-dialog');
  if (emailValue != null) {
    const inp = q(dlg, 'pos-email');
    inp.value = emailValue;
    inp.dispatch('input');
  }
  q(dlg, 'pos-confirm').click();
  await flush();
  return document.getElementById('pos-pay-dialog');
}
function startFn(st) {
  const fnCalls = [];
  const fn = async (name, body) => {
    fnCalls.push([name, body]);
    if (body.action === 'start') return { ok: true, payment_id: 77, amount: 3 };
    if (body.action === 'status') { st.paid = true; return { ok: true, state: 'paid' }; }
    throw new Error('odottamaton');
  };
  return { fn, fnCalls };
}

const KEYS = ['receipt_email', 'receipt_email_help', 'receipt_send', 'receipt_sent_to', 'receipt_queued'];
const pending200 = JSON.parse(readFileSync(new URL('../../content/site-texts.pending-import-200.json', import.meta.url), 'utf8'));

test('tekstit: FI+EN samat avaimet, import 200 = POS_RECEIPT_TEXTS, kaikki avaimet käytössä', () => {
  const T = texts.POS_RECEIPT_TEXTS;
  assert.deepEqual(Object.keys(T.fi).sort(), Object.keys(T.en).sort());
  assert.deepEqual(Object.keys(T.fi).sort(), KEYS.slice().sort());
  assert.equal(pending200.length, KEYS.length * 2);
  for (const r of pending200) {
    assert.equal(r.class, 'normal');
    assert.equal(r.kind, 'plain');
    assert.ok(r.key.startsWith('ui.pos.'));
    assert.ok(['fi', 'en'].includes(r.lang));
    const k = r.key.slice('ui.pos.'.length);
    assert.equal(r.text, T[r.lang][k], r.key + ' ' + r.lang);
    assert.ok(r.max_len >= [...r.text].length, r.key);
    assert.ok(!/[<>]/.test(r.text));
  }
  const src = read('../admin/pos-screen.js') + read('../admin/pos-texts.js');
  for (const k of KEYS) assert.match(src, new RegExp(`t\\('${k}'\\)|POS_RECEIPT_TEXTS`));
  for (const k of KEYS) assert.match(src, new RegExp(`['"]${k}['"]`));
  const dir = new URL('../../content/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => /^site-texts\.pending-import-\d+b?\.json$/.test(x) && x !== 'site-texts.pending-import-200.json')) {
    const rows = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    for (const r of rows) {
      if (r.key && String(r.key).startsWith('ui.pos.receipt_')) assert.fail(`${f} sisältää ${r.key}`);
    }
  }
});

test('migraatio 358: tiedoston md5, PROD-aikaleima, resend-korjaus, ei public-skeemaa', () => {
  const migs = readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => /_booking_358_/.test(f));
  assert.deepEqual(migs, ['20261130144728_booking_358_pos_receipt_email.sql']);
  const buf = readFileSync(new URL('../supabase/migrations/' + migs[0], import.meta.url));
  assert.equal(createHash('md5').update(buf).digest('hex'), '19eb7508b30325c12bf59649fe86064b');
  const m = buf.toString('utf8');
  assert.match(m, /admin_pos_set_receipt_email/);
  assert.match(m, /admin_pos_receipt_status/);
  assert.match(m, /_pos_enqueue_receipt/);
  assert.match(m, /receipt_email/);
  assert.match(m, /p_dedupe not like 'receipt:%:resend:%'/);
  assert.match(m, /Ei luo asiakasriviä/);
  assert.equal(/\bpublic\./i.test(m.replace(/--[^\n]*/g, '')), false, 'ei public-skeemaa');
  const rb = readFileSync(new URL('../supabase/rollbacks/20261130144728_booking_358_ROLLBACK.sql', import.meta.url), 'utf8');
  assert.match(rb, /drop function if exists booking\.admin_pos_set_receipt_email/);
  assert.match(rb, /drop column if exists receipt_email/);
  const pages = read('../../.github/workflows/pages.yml');
  assert.match(pages, /pikakassa-kuitti\.test\.mjs/);
});

test('mock: kuittiosoite ei luo asiakasta; tyhjä ei jonota; virheellinen hylätään; maksun jälkeen jonotus ja dedupe', async () => {
  const mock = createAdminMock({ delay: 0, perms: ['pos.use'] });
  const before = mock.state.customers.length + (mock.state.posCustomers?.length || 0);
  const order = await mock.rpc('admin_pos_checkout', { p_items: [{ product_id: 101, quantity: 1 }] });
  const empty = await mock.rpc('admin_pos_set_receipt_email', { p_order_id: order.order_id, p_email: '  ' });
  assert.equal(empty.receipt_email_set, false);
  assert.equal(empty.queued_now, 0);
  await assert.rejects(() => mock.rpc('admin_pos_set_receipt_email', { p_order_id: order.order_id, p_email: 'ei-osoite' }), (e) => e.code === 'invalid_email');
  const set = await mock.rpc('admin_pos_set_receipt_email', { p_order_id: order.order_id, p_email: '  Testi.Asiakas@Example.com ' });
  assert.equal(set.ok, true);
  assert.equal(set.receipt_email_set, true);
  assert.equal(set.queued_now, 0);
  assert.match(set.masked_to, /t\*\*\*@e\*\*\*\.com/);
  assert.equal(mock.state.posOrders[0].customer_id, null);
  assert.equal(mock.state.posOrders[0].receipt_email, 'testi.asiakas@example.com');
  const after = mock.state.customers.length + (mock.state.posCustomers?.length || 0);
  assert.equal(after, before, 'kuittiosoite ei lisää asiakasriviä');
  await mock.rpc('admin_pos_mock_tender', { p_order_id: order.order_id });
  const st = await mock.rpc('admin_pos_status', { p_order_id: order.order_id });
  assert.equal(st.payment_status, 'paid');
  const rec = await mock.rpc('admin_pos_receipt_status', { p_order_id: order.order_id });
  assert.equal(rec.receipt_email_set, true);
  assert.equal(rec.status, 'pending');
  assert.match(rec.receipt_no, /^R-/);
  const again = await mock.rpc('admin_pos_set_receipt_email', { p_order_id: order.order_id, p_email: 'testi.asiakas@example.com' });
  assert.equal(again.queued_now, 0);
  assert.equal(mock.state.posMail.filter((m) => m.kind === 'receipt').length, 1);
});

test('näkymä: SumUpissa vapaaehtoinen kuittikenttä; tyhjä ei kutsu set_receipt_email eikä näytä virhettä', async () => {
  mem.clear();
  const { rpc, st } = suRpc();
  const { fn, fnCalls } = startFn(st);
  const rootEl = await mountWith(rpc, fn);
  q(rootEl, 'pos-product-101').click();
  q(rootEl, 'pos-pay').click();
  tenderRadio(document.getElementById('pos-pay-dialog'), 'sumup').dispatch('change');
  let dlg = document.getElementById('pos-pay-dialog');
  assert.ok(q(dlg, 'pos-receipt-email'));
  assert.match(q(dlg, 'pos-receipt-email').textContent, /Kuitti sähköpostiin \(vapaaehtoinen\)/);
  assert.equal(q(dlg, 'pos-pay-error'), null);
  q(dlg, 'pos-confirm').click();
  await flush();
  assert.equal(st.rpcArgs.some(([n]) => n === 'admin_pos_set_receipt_email'), false);
  const checkout = st.rpcArgs.find(([n]) => n === 'admin_pos_checkout');
  assert.equal(checkout[1].p_email, null);
  assert.ok(fnCalls.some(([, b]) => b.action === 'start'));
  assert.equal(q(document.getElementById('pos-pay-dialog'), 'pos-pay-error'), null);
});

test('näkymä: kelvollinen osoite kutsutaan ennen startSumupia, checkout ilman p_emailia, maksettu näyttää tilan', async () => {
  mem.clear();
  const { rpc, st } = suRpc();
  const { fn, fnCalls } = startFn(st);
  const rootEl = await mountWith(rpc, fn);
  q(rootEl, 'pos-product-101').click();
  q(rootEl, 'pos-pay').click();
  tenderRadio(document.getElementById('pos-pay-dialog'), 'sumup').dispatch('change');
  let dlg = document.getElementById('pos-pay-dialog');
  assert.ok(q(dlg, 'pos-receipt-email'));
  assert.match(q(dlg, 'pos-receipt-email').textContent, /Kuitti sähköpostiin \(vapaaehtoinen\)/);
  const inp = q(dlg, 'pos-email');
  inp.value = '  Asiakas@Example.test ';
  inp.dispatch('input');
  q(dlg, 'pos-confirm').click();
  await flush();
  const setIdx = st.rpcArgs.findIndex(([n]) => n === 'admin_pos_set_receipt_email');
  const startIdx = fnCalls.findIndex(([, b]) => b.action === 'start');
  const checkoutIdx = st.rpcArgs.findIndex(([n]) => n === 'admin_pos_checkout');
  assert.ok(setIdx >= 0, 'set_receipt_email kutsuttu');
  assert.ok(startIdx >= 0, 'start kutsuttu');
  assert.ok(checkoutIdx >= 0 && checkoutIdx < setIdx, 'checkout ennen set_receipt_email');
  const checkout = st.rpcArgs[checkoutIdx];
  assert.equal(checkout[1].p_email, null);
  assert.equal(st.rpcArgs[setIdx][1].p_email, 'Asiakas@Example.test');
  assert.equal(fnCalls[startIdx][1].order_id, st.rpcArgs[setIdx][1].p_order_id);
  await flush();
  dlg = document.getElementById('pos-pay-dialog');
  assert.ok(q(dlg, 'pos-paid-dialog'));
  assert.ok(q(dlg, 'pos-receipt-mail'));
  assert.ok(q(dlg, 'pos-receipt-send'));
  assert.match(q(dlg, 'pos-receipt-send').textContent, /Lähetä kuitti sähköpostiin/);
  assert.ok(st.calls.includes('admin_pos_receipt_status'));
});

test('näkymä: virheellinen osoite näyttää email_invalid ennen tilauksen luontia', async () => {
  mem.clear();
  const { rpc, st } = suRpc();
  const { fn, fnCalls } = startFn(st);
  const rootEl = await mountWith(rpc, fn);
  await confirmSumup(rootEl, 'ei-osoite');
  const dlg = document.getElementById('pos-pay-dialog');
  assert.match(q(dlg, 'pos-pay-error').textContent, /Tarkista sähköpostiosoite/);
  assert.equal(st.calls.includes('admin_pos_checkout'), false);
  assert.equal(fnCalls.length, 0);
});

test('näkymä: maksulinkki kutsuu myös set_receipt_email samalla osoitteella', async () => {
  mem.clear();
  const mock = createAdminMock({ delay: 0, sumup: true });
  const rpc = async (name, args) => mock.rpc(name, args);
  const rootEl = await mountWith(rpc, async () => { throw new Error('ei sumup'); });
  q(rootEl, 'pos-product-101').click();
  q(rootEl, 'pos-pay').click();
  tenderRadio(document.getElementById('pos-pay-dialog'), 'payment_link').dispatch('change');
  let dlg = document.getElementById('pos-pay-dialog');
  assert.ok(q(dlg, 'pos-customer'));
  assert.equal(q(dlg, 'pos-receipt-email'), null);
  const inp = q(dlg, 'pos-email');
  inp.value = 'linkki@example.test';
  inp.dispatch('input');
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  try {
    q(dlg, 'pos-confirm').click();
    await flush();
    const calls = mock.state.calls.map((c) => c.name);
    assert.ok(calls.includes('admin_pos_checkout'));
    assert.ok(calls.includes('admin_pos_set_receipt_email'));
    assert.ok(calls.includes('admin_pos_send_link'));
    assert.ok(calls.indexOf('admin_pos_set_receipt_email') < calls.indexOf('admin_pos_send_link'));
    const set = mock.state.calls.find((c) => c.name === 'admin_pos_set_receipt_email');
    const checkout = mock.state.calls.find((c) => c.name === 'admin_pos_checkout');
    assert.equal(checkout.args.p_email, 'linkki@example.test');
    assert.equal(set.args.p_email, 'linkki@example.test');
    assert.equal(set.args.p_order_id, checkout.args && mock.state.posOrders[0].order_id);
  } finally {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
  }
});

test('näkymä: maksettu-näkymästä voi lähettää kuitin, ja asiakashaku toimii korttimaksussa', async () => {
  mem.clear();
  const { rpc, st, mock } = suRpc();
  const { fn } = startFn(st);
  const rootEl = await mountWith(rpc, fn);
  q(rootEl, 'pos-product-101').click();
  q(rootEl, 'pos-pay').click();
  tenderRadio(document.getElementById('pos-pay-dialog'), 'sumup').dispatch('change');
  let dlg = document.getElementById('pos-pay-dialog');
  const inp = q(dlg, 'pos-email');
  inp.value = 'Ai';
  inp.dispatch('input');
  await wait(300);
  await flush();
  const search = st.rpcArgs.filter(([n]) => n === 'admin_search_customers');
  assert.equal(search.length, 1);
  assert.equal(search[0][1].p_search, 'Ai');
  assert.equal(search[0][1].p_limit, 8);
  const list = document.getElementById('pos-customer-list');
  assert.match(list.textContent, /Aino Testaaja/);
  const opt = all(list).find((n) => n.getAttribute('role') === 'option');
  opt.click();
  assert.equal(inp.value, 'aino@example.com');
  q(dlg, 'pos-confirm').click();
  await flush();
  await flush();
  dlg = document.getElementById('pos-pay-dialog');
  assert.ok(q(dlg, 'pos-paid-dialog'));
  assert.match(q(dlg, 'pos-receipt-to').textContent, /aino@example.com|a\*\*\*@e\*\*\*/);
  const sendInp = q(dlg, 'pos-receipt-send-email');
  sendInp.value = 'toinen@example.test';
  sendInp.dispatch('input');
  const before = st.rpcArgs.filter(([n]) => n === 'admin_pos_set_receipt_email').length;
  q(dlg, 'pos-receipt-send').click();
  await flush();
  const sets = st.rpcArgs.filter(([n]) => n === 'admin_pos_set_receipt_email');
  assert.ok(sets.length > before);
  assert.equal(sets.at(-1)[1].p_email, 'toinen@example.test');
  assert.equal(mock.state.posOrders[0].customer_id, null);
});
