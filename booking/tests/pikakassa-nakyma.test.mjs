// Pikakassan mobiilijärjestys ja maksupopup. Keinotekoinen DOM, ei verkkoa eikä tietokantaa.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const href = (rel) => new URL(rel, import.meta.url).href;

function installDom() {
  function textOf(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.data;
    return (node.children || []).map(textOf).join('');
  }
  function ClassList(el) { this.el = el; }
  ClassList.prototype.contains = function (name) { return this.el.className.split(/\s+/).filter(Boolean).includes(name); };
  ClassList.prototype.toggle = function (name, force) {
    const has = this.contains(name);
    const on = force === undefined ? !has : !!force;
    const parts = new Set(this.el.className.split(/\s+/).filter(Boolean));
    if (on) parts.add(name); else parts.delete(name);
    this.el.className = [...parts].join(' ');
    return on;
  };
  ClassList.prototype.add = function (...names) { for (const n of names) this.toggle(n, true); };
  ClassList.prototype.remove = function (...names) { for (const n of names) this.toggle(n, false); };
  function Node(type) { this.nodeType = type; this.parent = null; this.children = []; }
  function Text(data) { Node.call(this, 3); this.data = String(data); }
  Text.prototype = Object.create(Node.prototype);
  function El(tag) {
    Node.call(this, 1);
    this.tagName = String(tag).toUpperCase();
    this.attrs = {};
    this.className = '';
    this.classList = new ClassList(this);
    this.listeners = {};
    this.style = { overflow: '' };
    this.dataset = {};
    this.id = '';
    this.disabled = false;
    this.hidden = false;
    this.value = '';
    this.tabIndex = 0;
  }
  El.prototype = Object.create(Node.prototype);
  Object.defineProperty(El.prototype, 'textContent', {
    get() { return textOf(this); },
    set(v) { this.children = [new Text(v)]; this.children[0].parent = this; },
  });
  Object.defineProperty(El.prototype, 'isConnected', {
    get() {
      let n = this;
      while (n) {
        if (n === document.body || n === document.documentElement) return true;
        n = n.parent;
      }
      return false;
    },
  });
  El.prototype.setAttribute = function (k, v) {
    this.attrs[k] = String(v);
    if (k === 'id') this.id = String(v);
    if (k === 'class') this.className = String(v);
    if (k === 'hidden') this.hidden = true;
    if (k === 'disabled') this.disabled = true;
    if (k === 'tabindex') this.tabIndex = Number(v);
  };
  El.prototype.getAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; };
  El.prototype.hasAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); };
  El.prototype.addEventListener = function (type, fn) { (this.listeners[type] ||= []).push(fn); };
  El.prototype.removeEventListener = function (type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); };
  El.prototype.append = function (...items) {
    for (const item of items) {
      if (item == null || item === false) continue;
      const n = item.nodeType ? item : new Text(item);
      if (n.parent) n.parent.children = n.parent.children.filter((c) => c !== n);
      n.parent = this;
      this.children.push(n);
    }
  };
  El.prototype.replaceChildren = function (...items) {
    for (const c of this.children) c.parent = null;
    this.children = [];
    this.append(...items);
  };
  El.prototype.remove = function () {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  };
  El.prototype.contains = function (node) {
    if (node === this) return true;
    return (this.children || []).some((c) => c === node || (c.contains && c.contains(node)));
  };
  El.prototype.focus = function () { document.activeElement = this; };
  El.prototype.click = function () {
    if (this.tagName === 'BUTTON' || this.tagName === 'INPUT' || this.tagName === 'A') document.activeElement = this;
    const ev = { type: 'click', target: this, preventDefault() {} };
    const chain = [];
    for (let n = this; n; n = n.parent) chain.push(n);
    for (const n of chain) for (const fn of n.listeners?.click || []) fn(ev);
  };
  El.prototype.removeAttribute = function (k) {
    delete this.attrs[k];
    if (k === 'hidden') this.hidden = false;
    if (k === 'disabled') this.disabled = false;
    if (k === 'id') this.id = '';
    if (k === 'class') this.className = '';
  };
  El.prototype.closest = function (sel) {
    let n = this;
    while (n) {
      if (n.nodeType === 1 && matchSel(n, sel)) return n;
      n = n.parent;
    }
    return null;
  };
  El.prototype.scrollIntoView = function () {};
  El.prototype.dispatchEvent = function (ev) { this.dispatch(ev.type); return true; };   // stepper-napit lähettävät 'input'-tapahtuman
  if (typeof globalThis.Event !== 'function') globalThis.Event = class { constructor(type) { this.type = type; } };
  El.prototype.dispatch = function (type, extra = {}) {
    const ev = {
      type, target: this, defaultPrevented: false, stopped: false, ...extra,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    const chain = [];
    for (let n = this; n; n = n.parent) chain.push(n);
    for (const n of chain) {
      if (ev.stopped) break;
      for (const fn of n.listeners?.[type] || []) {
        fn(ev);
        if (ev.stopped) break;
      }
    }
    return ev;
  };
  function matchSel(el, sel) {
    if (sel === 'button' || sel === 'input' || sel === 'select' || sel === 'textarea') return el.tagName === sel.toUpperCase();
    if (sel === '[href]') return el.getAttribute('href') != null;
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    const eq = sel.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (eq) return el.getAttribute(eq[1]) === eq[2];
    const has = sel.match(/^\[([^\]]+)\]$/);
    if (has) return el.hasAttribute(has[1]);
    return false;
  }
  function queryAll(root, selector) {
    const parts = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
    const out = [];
    const walk = (n) => {
      if (!n || n.nodeType !== 1) return;
      if (parts.some((p) => matchSel(n, p))) out.push(n);
      for (const c of n.children || []) walk(c);
    };
    for (const c of root.children || []) walk(c);
    return out;
  }
  El.prototype.querySelectorAll = function (sel) { return queryAll(this, sel); };
  El.prototype.querySelector = function (sel) { return queryAll(this, sel)[0] || null; };
  function create(tag) { return new El(tag); }
  const html = create('html');
  const body = create('body');
  html.append(body);
  const document = {
    documentElement: html,
    body,
    activeElement: body,
    listeners: {},
    createElement: create,
    createElementNS: (_ns, tag) => create(tag),
    createTextNode: (t) => new Text(t),
    getElementById(id) {
      let found = null;
      const walk = (n) => {
        if (found || !n || n.nodeType !== 1) return;
        if (n.id === id) { found = n; return; }
        for (const c of n.children || []) walk(c);
      };
      walk(html);
      return found;
    },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); },
  };
  globalThis.document = document;
  globalThis.Element = El;
}

installDom();
globalThis.location = { search: '?mock=1', hash: '', pathname: '/hallinta/' };
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const { renderPos } = await import(href('../admin/pos-screen.js'));
const { createAdminMock } = await import(href('../admin/options-mock.js'));
const texts = await import(href('../admin/pos-texts.js'));

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const pending17 = JSON.parse(read('../../content/site-texts.pending-import-17.json'));
const pending18 = JSON.parse(read('../../content/site-texts.pending-import-18.json'));
const pending113 = JSON.parse(read('../../content/site-texts.pending-import-113.json'));
const pending16 = JSON.parse(read('../../content/site-texts.pending-import-16.json'));
const pending12 = JSON.parse(read('../../content/site-texts.pending-import-12.json'));

function reset() {
  document.body.replaceChildren();
  document.body.className = '';
  document.body.style.overflow = '';
  document.body.dataset = {};
  document.documentElement.className = '';
  document.documentElement.style.overflow = '';
  document.documentElement.dataset = {};
  document.listeners = {};
  document.activeElement = document.body;
}
function all(node, acc = []) {
  if (node?.nodeType === 1) {
    acc.push(node);
    for (const c of node.children || []) all(c, acc);
  }
  return acc;
}
function ids(node) { return all(node).map((n) => n.getAttribute('data-testid')).filter(Boolean); }
function q(node, id) { return all(node).find((n) => n.getAttribute('data-testid') === id) || null; }
function keydown(key, extra = {}) {
  const ev = { type: 'keydown', key, target: document.activeElement, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
  for (const fn of document.listeners.keydown || []) fn(ev);
  return ev;
}
async function flush() {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0));
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ctx = { can: (p) => p === 'pos.use' || p === 'catalog.edit' || p === 'settings.edit' };

async function mount(rpc = createAdminMock({ delay: 0 }).rpc, fn) {
  reset();
  const root = await renderPos({ ctx, rpc, fn: fn || (async (name) => { throw new Error(`fn:${name}`); }) });
  document.body.append(root);
  return root;
}

test('pikapainikkeet ovat ylimpänä, muokkaus alhaalla ja kiinni', async () => {
  const root = await mount();
  const order = ids(root);
  assert.ok(order.indexOf('pos-product-101') >= 0);
  assert.ok(order.indexOf('pos-product-101') < order.indexOf('pos-lines'));
  assert.ok(order.indexOf('pos-lines') < order.indexOf('pos-total'));
  assert.ok(order.indexOf('pos-total') < order.indexOf('pos-pay'));
  assert.ok(order.indexOf('pos-pay') < order.indexOf('pos-edit'));
  assert.equal(order.includes('pos-editor'), false);
  assert.equal(order.includes('pos-pay-dialog'), false);
  assert.equal(all(root).some((n) => n.getAttribute('name') === 'tender'), false);
  assert.equal(ids(q(root, 'pos-grid')).includes('pos-lines'), false);
  const edit = q(root, 'pos-edit');
  assert.equal(edit.textContent, 'Muokkaa pikakassaa');
  assert.equal(edit.classList.contains('pos-edit-link'), true);
  assert.equal(edit.getAttribute('aria-expanded'), 'false');
  assert.match(q(root, 'pos-product-101').textContent, /Vichy/);
  assert.match(q(root, 'pos-total').textContent, /0/);
  edit.click();
  const open = ids(root);
  assert.ok(open.indexOf('pos-edit') < open.indexOf('pos-editor'));
  assert.ok(open.indexOf('pos-pay') < open.indexOf('pos-editor'));
  const tools = q(root, 'pos-tools');
  const last = tools.children.filter((c) => c.nodeType === 1).at(-1);
  assert.equal(last.getAttribute('data-testid'), 'pos-editor');
  assert.equal(q(root, 'pos-edit').getAttribute('aria-expanded'), 'true');
  assert.equal(q(root, 'pos-edit').textContent, 'Valmis');
  assert.ok(all(q(root, 'pos-editor')).some((n) => n.textContent === 'Lisää tuote pikakassaan'));
  assert.ok(all(q(root, 'pos-editor')).some((n) => n.getAttribute('aria-label') === 'Siirrä ylös'));
  assert.ok(all(q(root, 'pos-editor')).some((n) => n.getAttribute('aria-label') === 'Siirrä alas'));
  assert.ok(q(root, 'pos-remove-101'));
});

test('maksurivipalkki on matala rivi ja maara on samalla rivilla', async () => {
  const root = await mount();
  let btn = q(root, 'pos-lines');
  assert.equal(btn.tagName, 'BUTTON');
  assert.equal(btn.classList.contains('pos-lines-btn'), true);
  assert.equal(btn.classList.contains('pos-btn'), false);
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(btn.getAttribute('aria-label'), 'Ostoskori 0');
  const kids = btn.children.filter((c) => c.nodeType === 1);
  assert.equal(kids.length, 2);
  assert.equal(kids[0].className, 'pos-lines-label');
  assert.equal(kids[0].textContent, 'Ostoskori');
  assert.equal(kids[1].className, 'pos-lines-count');
  assert.equal(kids[1].classList.contains('pos-price'), false);
  assert.equal(kids[1].textContent, '0');
  assert.equal(q(root, 'pos-product-101').classList.contains('pos-btn'), true);
  q(root, 'pos-product-101').click();
  q(root, 'pos-product-101').click();
  btn = q(root, 'pos-lines');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(btn.getAttribute('aria-label'), 'Ostoskori 2');
  assert.equal(btn.children.filter((c) => c.nodeType === 1)[1].textContent, '2');
  assert.equal(q(root, 'pos-panel').textContent.includes('Vichy'), false);
  btn.click();
  btn = q(root, 'pos-lines');
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.match(q(root, 'pos-panel').textContent, /Vichy/);
  btn.click();
  assert.equal(q(root, 'pos-lines').getAttribute('aria-expanded'), 'false');
  const css = read('../admin/admin.css');
  const bar = css.match(/\.pos-lines-btn\{[^}]+\}/)[0];
  const prod = css.match(/\.pos-btn\{[^}]+\}/)[0];
  const pill = css.match(/\.pos-lines-count\{[^}]+\}/)[0];
  assert.match(bar, /flex-direction:row/);
  assert.match(bar, /justify-content:space-between/);
  assert.equal(bar.includes('88px'), false);
  assert.ok(Number(bar.match(/padding:(\d+)px/)[1]) <= 8);
  assert.ok(Number(bar.match(/min-height:(\d+)px/)[1]) <= 44);
  assert.match(prod, /flex-direction:column/);
  assert.match(prod, /min-height:88px/);
  assert.ok(Number(pill.match(/font-size:(\d+)px/)[1]) <= 15);
  assert.match(pill, /border-radius:999px/);
  const src = read('../admin/pos-screen.js');
  assert.match(src, /class: 'pos-lines-btn'/);
  assert.equal(src.includes('pos-btn pos-lines-btn'), false);
  assert.match(src, /aria-expanded/);
});

test('tyhjä kassa ei avaa muokkausosioita itsestään', async () => {
  const mock = createAdminMock({ delay: 0 });
  const root = await mount(async (name, args) => (name === 'admin_pos_catalog' ? [] : mock.rpc(name, args)));
  assert.equal(q(root, 'pos-editor'), null);
  assert.ok(q(root, 'pos-empty'));
  assert.ok(ids(root).indexOf('pos-pay') < ids(root).indexOf('pos-edit'));
  q(root, 'pos-edit').click();
  assert.ok(q(root, 'pos-editor'));
  assert.ok(ids(root).indexOf('pos-lines') < ids(root).indexOf('pos-editor'));
});

test('Maksa avaa popupin; Escape, tausta ja sulku palauttavat fokuksen ja scrollin', async () => {
  const root = await mount();
  q(root, 'pos-pay').click();
  assert.equal(document.getElementById('pos-pay-dialog'), null);
  assert.match(document.getElementById('toast').textContent, /Ostoskori on tyhjä/);
  q(root, 'pos-product-101').click();
  assert.match(q(root, 'pos-total').textContent, /3/);
  q(root, 'pos-pay').click();
  const dlg = document.getElementById('pos-pay-dialog');
  assert.ok(dlg);
  assert.equal(root.contains(dlg), false);
  assert.equal(dlg.getAttribute('role'), 'dialog');
  assert.equal(dlg.getAttribute('aria-modal'), 'true');
  assert.equal(dlg.getAttribute('aria-labelledby'), 'pos-pay-title');
  assert.equal(document.getElementById('pos-pay-title').textContent, 'Maksu');
  assert.equal(q(dlg, 'pos-amount').textContent.includes('Summa') || dlg.textContent.includes('Summa'), true);
  assert.match(q(dlg, 'pos-amount').textContent, /3/);
  assert.equal(document.body.style.overflow, 'hidden');
  assert.equal(document.documentElement.style.overflow, 'hidden');
  assert.equal(document.body.classList.contains('pos-modal-open'), true);
  assert.equal(document.activeElement, dlg);
  const radios = all(dlg).filter((n) => n.getAttribute('name') === 'tender');
  assert.deepEqual(radios.map((n) => n.value), ['payment_link', 'payment_link_qr']);   // t1865u: harmaa Korttipääte – Tulossa -rivi poistettu; booking_370: + pelkkä QR-linkki
  assert.equal(radios.find((n) => n.value === 'payment_link').hasAttribute('disabled'), false);
  assert.equal(dlg.textContent.includes('MobilePay'), false);
  assert.equal(all(root).some((n) => n.getAttribute('name') === 'tender'), false);
  assert.equal(dlg.textContent.includes('Käteinen'), false);
  assert.equal(dlg.textContent.includes('Tulossa'), false);
  assert.equal(q(dlg, 'pos-confirm').textContent, 'Vahvista maksu');
  dlg.click();
  assert.ok(document.getElementById('pos-pay-dialog'));
  const esc = keydown('Escape');
  assert.equal(esc.defaultPrevented, true);
  assert.equal(document.getElementById('pos-pay-dialog'), null);
  assert.equal(document.body.style.overflow, '');
  assert.equal(document.body.classList.contains('pos-modal-open'), false);
  assert.equal(document.activeElement, q(root, 'pos-pay'));
  q(root, 'pos-pay').click();
  document.getElementById('pos-pay-overlay').click();
  assert.equal(document.getElementById('pos-pay-dialog'), null);
  assert.equal(document.activeElement.getAttribute('data-testid'), 'pos-pay');
  q(root, 'pos-pay').click();
  q(document.getElementById('pos-pay-dialog'), 'pos-pay-close').click();
  assert.equal(document.getElementById('pos-pay-overlay'), null);
  assert.equal(q(document.body, 'pos-pay-close'), null);
});

test('maksutapa vahvistetaan popupissa; maksulinkki pysyy, MobilePayta ei ole', async () => {
  const mock = createAdminMock({ delay: 0 });
  const root = await mount(mock.rpc);
  q(root, 'pos-product-101').click();
  q(root, 'pos-pay').click();
  let dlg = document.getElementById('pos-pay-dialog');
  q(dlg, 'pos-confirm').click();
  await flush();
  assert.match(document.getElementById('toast').textContent, /Valitse maksutapa/);
  assert.equal(mock.state.calls.some((c) => c.name === 'admin_pos_checkout'), false);
  dlg = document.getElementById('pos-pay-dialog');
  assert.equal(all(dlg).some((n) => n.getAttribute('name') === 'tender' && n.value === 'mobilepay'), false);
  assert.equal(all(dlg).some((n) => n.getAttribute('name') === 'mpflow'), false);
  assert.equal(q(dlg, 'pos-phone'), null);
  assert.equal(dlg.textContent.includes('MobilePay'), false);
  const link = all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link');
  link.dispatch('change');
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  try {
    dlg = document.getElementById('pos-pay-dialog');
    const email = q(dlg, 'pos-email');
    assert.equal(email.getAttribute('type'), 'text');
    assert.equal(email.getAttribute('role'), 'combobox');
    assert.equal(email.getAttribute('aria-autocomplete'), 'list');
    assert.equal(email.getAttribute('autocomplete'), 'off');
    email.value = 'asiakas@example.test';
    email.dispatch('input');
    q(dlg, 'pos-confirm').click();
    await flush();
    const paid = document.getElementById('pos-pay-dialog');
    assert.match(paid.textContent, /Maksettu/);
    const checkout = mock.state.calls.find((c) => c.name === 'admin_pos_checkout');
    assert.deepEqual(checkout.args.p_items, [{ product_id: 101, quantity: 1 }]);
    assert.equal(checkout.args.p_email, 'asiakas@example.test');
    assert.equal(mock.state.calls.some((c) => c.name === 'admin_create_payment_link'), false);
    assert.equal(mock.state.calls.some((c) => c.name === 'admin_pos_send_link'), true);
    assert.equal(mock.state.calls.some((c) => c.name === 'admin_pos_mock_tender'), true);
    assert.equal(all(root).some((n) => n.getAttribute('name') === 'tender'), false);
  } finally {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
  }
});

test('kaksi peräkkäistä vahvistusta luo yhden kassatilauksen', async () => {
  const mock = createAdminMock({ delay: 0 });
  let pending = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const rpc = async (name, args) => {
    if (name === 'admin_pos_checkout') { pending += 1; await gate; }
    return mock.rpc(name, args);
  };
  const root = await mount(rpc);
  q(root, 'pos-product-101').click();
  q(root, 'pos-pay').click();
  let dlg = document.getElementById('pos-pay-dialog');
  all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
  dlg = document.getElementById('pos-pay-dialog');
  const email = q(dlg, 'pos-email');
  email.value = 'asiakas@example.test';
  email.dispatch('input');
  const first = q(dlg, 'pos-confirm');
  first.click();
  first.click();
  const again = q(document.getElementById('pos-pay-dialog'), 'pos-confirm');
  again.click();
  q(root, 'pos-pay').click();
  assert.equal(pending, 1);
  assert.equal(again.hasAttribute('disabled'), true);
  assert.equal(again.textContent, 'Odotetaan');
  assert.equal(q(root, 'pos-pay').hasAttribute('disabled'), true);
  assert.ok(document.getElementById('pos-pay-dialog'));
  release();
  await flush();
  assert.equal(mock.state.calls.filter((c) => c.name === 'admin_pos_checkout').length, 1);
  assert.equal(mock.state.calls.filter((c) => c.name === 'admin_pos_send_link').length, 1);
});

test('MobilePay-maksutapaa ei näytetä pikakassan maksuikkunassa', async () => {
  const prev = globalThis.location.search;
  globalThis.location.search = '';
  const mock = createAdminMock({ delay: 0 });
  try {
    const root = await mount(mock.rpc);
    q(root, 'pos-product-101').click();
    q(root, 'pos-pay').click();
    const dlg = document.getElementById('pos-pay-dialog');
    assert.equal(all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'mobilepay'), undefined);
    assert.match(dlg.textContent, /Maksulinkki/);
    assert.equal(dlg.textContent.includes('Tulossa'), false);
    assert.equal(dlg.textContent.includes('MobilePay'), false);
    const src = read('../admin/pos-screen.js');
    assert.equal(src.includes('mobilepay-start'), false);
    assert.equal(src.includes('mobilepay-notify'), false);
    assert.equal(src.includes('pos-phone'), false);
    q(dlg, 'pos-confirm').click();
    await flush();
    assert.equal(mock.state.calls.some((c) => c.name === 'admin_pos_checkout'), false);
    assert.match(document.getElementById('toast').textContent, /Valitse maksutapa/);
  } finally {
    globalThis.location.search = prev;
  }
});

test('maksulinkki vaatii osoitteen, näyttää jonon ja uudelleenlähetys ei perua tilausta', async () => {
  const prev = globalThis.location.search;
  globalThis.location.search = '';
  const mock = createAdminMock({ delay: 0 });
  let tick = null;
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = (fn) => { tick = fn; return 1; };
  globalThis.clearInterval = () => {};
  try {
    const root = await mount(mock.rpc);
    q(root, 'pos-product-101').click();
    q(root, 'pos-pay').click();
    let dlg = document.getElementById('pos-pay-dialog');
    all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
    dlg = document.getElementById('pos-pay-dialog');
    q(dlg, 'pos-confirm').click();
    await flush();
    dlg = document.getElementById('pos-pay-dialog');
    assert.match(q(dlg, 'pos-pay-error').textContent, /Anna sähköpostiosoite/);
    assert.equal(mock.state.calls.some((c) => c.name === 'admin_pos_checkout'), false);
    let inp = q(dlg, 'pos-email');
    inp.value = 'ei-kelpaa';
    inp.dispatch('input');
    q(dlg, 'pos-confirm').click();
    await flush();
    dlg = document.getElementById('pos-pay-dialog');
    assert.match(q(dlg, 'pos-pay-error').textContent, /Tarkista sähköpostiosoite/);
    assert.equal(mock.state.calls.some((c) => c.name === 'admin_pos_checkout'), false);
    inp = q(dlg, 'pos-email');
    inp.value = 'asiakas@example.test';
    inp.dispatch('input');
    q(dlg, 'pos-confirm').click();
    await flush();
    dlg = document.getElementById('pos-pay-dialog');
    assert.match(q(dlg, 'pos-mail').textContent, /jonossa/);
    assert.match(q(dlg, 'pos-mail-to').textContent, /a\*\*\*@e\*\*\*\.test/);
    assert.equal(dlg.textContent.includes('asiakas@example.test'), false);
    assert.match(dlg.textContent, /maksa/i);
    assert.equal(q(dlg, 'pos-mail-resend'), null);
    assert.equal(mock.state.calls.some((c) => c.name === 'admin_create_payment_link'), false);
    assert.equal(mock.state.posMail.length, 1);
    mock.state.posMail[0].status = 'dry_run';
    await tick();
    await flush();
    dlg = document.getElementById('pos-pay-dialog');
    assert.match(q(dlg, 'pos-mail').textContent, /ei lähde oikeasti/);
    mock.state.posMail[0].status = 'failed';
    await tick();
    await flush();
    dlg = document.getElementById('pos-pay-dialog');
    assert.equal(q(dlg, 'pos-mail-resend').textContent, 'Lähetä uudelleen');
    q(dlg, 'pos-mail-resend').click();
    await flush();
    dlg = document.getElementById('pos-pay-dialog');
    assert.match(q(dlg, 'pos-mail-error').textContent, /Liian monta/);
    assert.equal(mock.state.posOrders[0].status, 'pending');
    assert.equal(mock.state.calls.filter((c) => c.name === 'admin_pos_void').length, 0);
    assert.equal(mock.state.posMail.length, 1);
    mock.state.posMail[0].created = Date.now() - 120000;
    q(dlg, 'pos-mail-resend').click();
    await flush();
    assert.equal(mock.state.calls.filter((c) => c.name === 'admin_pos_send_link' && c.args.p_resend === true).length, 2);
    assert.equal(mock.state.posMail.length, 2);
    assert.equal(mock.state.posOrders[0].status, 'pending');
  } finally {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
    globalThis.location.search = prev;
  }
});

test('muuttumaton sähköpostitila ei rakenna popupia uudelleen', async () => {
  const prev = globalThis.location.search;
  globalThis.location.search = '';
  const mock = createAdminMock({ delay: 0 });
  let tick = null;
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = (fn) => { tick = fn; return 1; };
  globalThis.clearInterval = () => {};
  try {
    const root = await mount(mock.rpc);
    q(root, 'pos-product-101').click();
    q(root, 'pos-pay').click();
    let dlg = document.getElementById('pos-pay-dialog');
    all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
    dlg = document.getElementById('pos-pay-dialog');
    const inp = q(dlg, 'pos-email');
    inp.value = 'asiakas@example.test';
    inp.dispatch('input');
    q(dlg, 'pos-confirm').click();
    await flush();
    await tick();
    await flush();
    const settled = document.getElementById('pos-pay-dialog');
    assert.match(q(settled, 'pos-mail').textContent, /jonossa/);
    await tick();
    await flush();
    assert.equal(document.getElementById('pos-pay-dialog'), settled);
    mock.state.posMail[0].status = 'sent';
    mock.state.posMail[0].sent_at = '2026-10-19T05:00:00.000Z';
    await tick();
    await flush();
    const next = document.getElementById('pos-pay-dialog');
    assert.notEqual(next, settled);
    assert.match(q(next, 'pos-mail').textContent, /lähetetty/);
  } finally {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
    globalThis.location.search = prev;
  }
});

test('maksulinkin virhe peruu tilauksen ja jättää popupin auki', async () => {
  const prev = globalThis.location.search;
  globalThis.location.search = '';
  const mock = createAdminMock({ delay: 0 });
  const rpc = async (name, args) => {
    if (name === 'admin_pos_send_link') throw Object.assign(new Error('linkki epaonnistui'), { code: 'link_down' });
    return mock.rpc(name, args);
  };
  try {
    const root = await mount(rpc);
    q(root, 'pos-product-101').click();
    q(root, 'pos-pay').click();
    let dlg = document.getElementById('pos-pay-dialog');
    all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
    dlg = document.getElementById('pos-pay-dialog');
    const inp = q(dlg, 'pos-email');
    inp.value = 'asiakas@example.test';
    inp.dispatch('input');
    q(dlg, 'pos-confirm').click();
    await flush();
    dlg = document.getElementById('pos-pay-dialog');
    assert.match(q(dlg, 'pos-pay-error').textContent, /linkki epaonnistui/);
    assert.ok(q(dlg, 'pos-confirm'));
    assert.equal(q(dlg, 'pos-status'), null);
    assert.equal(mock.state.posOrders[0].status, 'cancelled');
    assert.equal(mock.state.calls.filter((c) => c.name === 'admin_pos_void').length, 1);
    assert.equal(mock.state.calls.some((c) => c.name === 'admin_create_payment_link'), false);
  } finally {
    globalThis.location.search = prev;
  }
});

test('verkkomaksu pois paalta estaa maksulinkin', async () => {
  const mock = createAdminMock({ delay: 0 });
  mock.state.posModes.vismapay_mode = 'off';
  const root = await mount(mock.rpc);
  q(root, 'pos-product-101').click();
  q(root, 'pos-pay').click();
  const dlg = document.getElementById('pos-pay-dialog');
  const link = all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link');
  assert.equal(link.hasAttribute('disabled'), true);
  assert.match(q(dlg, 'pos-vismapay-off').textContent, /maksulinkillä ei voi maksaa/);
  assert.equal(q(dlg, 'pos-email'), null);
});

test('pending-import-17: vain uudet ui.pos-avaimet, FI+EN, normal, ei numeroita', () => {
  const old = new Set([...pending12, ...pending16].map((r) => `${r.key}|${r.lang}`));
  const seen = new Set();
  assert.ok(pending17.length >= 2);
  for (const row of pending17) {
    assert.match(row.key, /^ui\.pos\.[a-z0-9_]+$/);
    assert.ok(['fi', 'en'].includes(row.lang));
    assert.equal(row.class, 'normal');
    assert.equal(row.kind, 'plain');
    assert.ok(row.max_len >= row.text.length);
    assert.deepEqual(row.placeholders, []);
    assert.equal(/\d|€|@|https?:|www\./i.test(row.text), false);
    assert.equal(old.has(`${row.key}|${row.lang}`), false);
    assert.equal(seen.has(`${row.key}|${row.lang}`), false);
    seen.add(`${row.key}|${row.lang}`);
  }
  for (const key of Object.keys(texts.POS_PAY_TEXTS.fi)) {
    assert.equal(texts.POS_TEXTS.fi[key], undefined);
    assert.equal(texts.POS_EDIT_TEXTS.fi[key], undefined);
    for (const lang of ['fi', 'en']) {
      const row = pending17.find((r) => r.key === `ui.pos.${key}` && r.lang === lang);
      assert.ok(row, key + ' ' + lang);
      assert.equal(row.text, texts.POS_PAY_TEXTS[lang][key]);
      assert.equal(texts.posText(key, lang), texts.POS_PAY_TEXTS[lang][key]);
    }
  }
  const src = read('../admin/pos-screen.js');
  for (const key of Object.keys(texts.POS_PAY_TEXTS.fi)) assert.match(src, new RegExp(`t\\('${key}'\\)`));
  assert.ok(src.indexOf('await load()') < src.indexOf('new MutationObserver'));
  for (const m of src.matchAll(/'([^'\n]*)'/g)) assert.equal(/[äöåÄÖÅ]/.test(m[1]), false, m[1]);
  const css = read('../admin/admin.css');
  const layout = css.match(/\.pos-layout\{[^}]+\}/)[0];
  assert.equal(layout.includes('grid-template-columns'), false);
  assert.match(css, /@media\(min-width:800px\)\{\.pos-layout\{grid-template-columns/);
  assert.match(css, /\.pos-overlay\{position:fixed/);
  assert.match(css, /\.pos-edit-link\{/);
  assert.match(css, /html\.pos-modal-open,body\.pos-modal-open\{overflow:hidden/);
});

test('pending-import-18: maksulinkin tekstit FI+EN, normal, ei numeroita, kaytossa nakymassa', () => {
  const old = new Set([...pending12, ...pending16, ...pending17].map((r) => `${r.key}|${r.lang}`));
  const seen = new Set();
  const ui = pending18.filter((r) => r.key.startsWith('ui.pos.'));
  assert.equal(ui.length, Object.keys(texts.POS_LINK_TEXTS.fi).length * 2);
  for (const row of ui) {
    assert.match(row.key, /^ui\.pos\.[a-z0-9_]+$/);
    assert.ok(['fi', 'en'].includes(row.lang));
    assert.equal(row.class, 'normal');
    assert.equal(row.kind, 'plain');
    assert.ok(row.max_len >= row.text.length);
    assert.deepEqual(row.placeholders, []);
    assert.equal(/\d|€|@|https?:|www\./i.test(row.text), false);
    assert.equal(old.has(`${row.key}|${row.lang}`), false);
    assert.equal(seen.has(`${row.key}|${row.lang}`), false);
    seen.add(`${row.key}|${row.lang}`);
  }
  for (const key of Object.keys(texts.POS_LINK_TEXTS.fi)) {
    assert.equal(texts.POS_TEXTS.fi[key], undefined);
    assert.equal(texts.POS_PAY_TEXTS.fi[key], undefined);
    for (const lang of ['fi', 'en']) {
      const row = ui.find((r) => r.key === `ui.pos.${key}` && r.lang === lang);
      assert.ok(row, key + ' ' + lang);
      assert.equal(row.text, texts.POS_LINK_TEXTS[lang][key]);
      assert.equal(texts.posText(key, lang), texts.POS_LINK_TEXTS[lang][key]);
    }
  }
  const src = read('../admin/pos-screen.js');
  const replaced = new Set(['email', 'email_help']);
  for (const key of Object.keys(texts.POS_LINK_TEXTS.fi)) {
    if (replaced.has(key)) assert.equal(src.includes(`t('${key}')`), false, key);
    else assert.match(src, new RegExp(`t\\('${key}'\\)`));
  }
  assert.equal(src.includes('admin_create_payment_link'), false);
  assert.match(src, /admin_pos_send_link/);
  assert.match(src, /admin_pos_email_status/);
  const pages = read('../../.github/workflows/pages.yml');
  assert.match(pages, /t110 \(booking\/supabase\/tests\/pos\/t110_pos_link_email\.sql\) ei ole tässä ajossa/);
  const sign = pending18.filter((r) => r.key === 'email.payment_link.sign_name');
  assert.deepEqual(sign.map((r) => r.text), ['Tapio', 'Tapio']);
  assert.ok(sign.every((r) => r.class === 'normal' && r.lang && r.max_len === 200));
});

test('asiakaskentta: nimi hakee rekisterista, nuoli ja Enter tayttavat sahkopostin, osoite ilman valintaa kay', async () => {
  const mock = createAdminMock({ delay: 0 });
  const root = await mount(mock.rpc);
  q(root, 'pos-product-101').click();
  q(root, 'pos-pay').click();
  let dlg = document.getElementById('pos-pay-dialog');
  all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
  dlg = document.getElementById('pos-pay-dialog');
  assert.match(dlg.textContent, /Asiakas \(nimi tai sähköposti\)/);
  assert.match(dlg.textContent, /Hae asiakasrekisteristä tai kirjoita sähköposti/);
  const inp = q(dlg, 'pos-email');
  assert.equal(inp.getAttribute('aria-expanded'), 'false');
  assert.equal(inp.getAttribute('aria-controls'), 'pos-customer-list');
  inp.value = 'A';
  inp.dispatch('input');
  await wait(300);
  assert.equal(mock.state.calls.some((c) => c.name === 'admin_search_customers'), false);
  assert.equal(document.getElementById('pos-customer-list').getAttribute('hidden') != null, true);
  inp.value = 'Ai';
  inp.dispatch('input');
  await wait(300);
  await flush();
  const search = mock.state.calls.filter((c) => c.name === 'admin_search_customers');
  assert.equal(search.length, 1);
  assert.deepEqual(search[0].args, { p_search: 'Ai', p_limit: 8 });
  const list = document.getElementById('pos-customer-list');
  assert.equal(list.getAttribute('role'), 'listbox');
  assert.equal(list.hidden, false);
  assert.match(list.textContent, /Aino Testaaja/);
  assert.match(list.textContent, /aino@example.com/);
  const opts = all(list).filter((n) => n.getAttribute('role') === 'option');
  assert.ok(opts.length >= 1 && opts.length <= 8);
  inp.dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(inp.getAttribute('aria-activedescendant'), opts[0].id);
  assert.equal(opts[0].getAttribute('aria-selected'), 'true');
  const esc = inp.dispatch('keydown', { key: 'Escape' });
  assert.equal(esc.defaultPrevented, true);
  assert.equal(document.getElementById('pos-pay-dialog') != null, true);
  assert.equal(document.getElementById('pos-customer-list').hidden, true);
  inp.value = '0401';
  inp.dispatch('input');
  await wait(300);
  await flush();
  const phoneList = document.getElementById('pos-customer-list');
  assert.match(phoneList.textContent, /Liisa Lasku/);
  assert.match(phoneList.textContent, /liisa@t112.test/);
  const phoneOpt = all(phoneList).find((n) => n.getAttribute('role') === 'option');
  phoneOpt.click();
  assert.equal(inp.value, 'liisa@t112.test');
  assert.equal(phoneList.hidden, true);
  inp.value = 'Saunaseura';
  inp.dispatch('input');
  await wait(300);
  await flush();
  assert.equal(document.getElementById('pos-customer-list').textContent.includes('Saunaseura'), false);
  inp.value = 'Ai';
  inp.dispatch('input');
  await wait(300);
  await flush();
  const again = document.getElementById('pos-customer-input');
  again.dispatch('keydown', { key: 'ArrowDown' });
  again.dispatch('keydown', { key: 'Enter' });
  assert.equal(again.value, 'aino@example.com');
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  try {
    q(document.getElementById('pos-pay-dialog'), 'pos-confirm').click();
    await flush();
    const checkout = mock.state.calls.find((c) => c.name === 'admin_pos_checkout');
    assert.equal(checkout.args.p_email, 'aino@example.com');
    assert.equal(mock.state.posOrders[0].customer_id, 1);
    assert.equal('p_customer_id' in checkout.args, false);
  } finally {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
  }
});

test('asiakashaku epaonnistuu hiljaa ja kirjoitettu osoite kelpaa', async () => {
  const mock = createAdminMock({ delay: 0 });
  const rpc = async (name, args) => {
    if (name === 'admin_search_customers' || name === 'admin_list_customers') throw Object.assign(new Error('forbidden'), { code: 'forbidden' });
    return mock.rpc(name, args);
  };
  const root = await mount(rpc);
  q(root, 'pos-product-101').click();
  q(root, 'pos-pay').click();
  let dlg = document.getElementById('pos-pay-dialog');
  all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
  dlg = document.getElementById('pos-pay-dialog');
  const inp = q(dlg, 'pos-email');
  inp.value = 'Aino';
  inp.dispatch('input');
  await wait(300);
  await flush();
  assert.equal(document.getElementById('pos-customer-list').hidden, true);
  const toast = document.getElementById('toast');
  assert.equal(toast ? toast.textContent.includes('forbidden') : false, false);
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  try {
    inp.value = 'asiakas@example.test';
    inp.dispatch('input');
    q(dlg, 'pos-confirm').click();
    await flush();
    assert.equal(mock.state.calls.find((c) => c.name === 'admin_pos_checkout').args.p_email, 'asiakas@example.test');
  } finally {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
  }
});

test('pending-import-113: asiakaskentan uudet tekstit FI+EN, normal, ei numeroita, ei paallekkain', () => {
  const old = new Set([...pending12, ...pending16, ...pending17, ...pending18].map((r) => `${r.key}|${r.lang}`));
  const seen = new Set();
  assert.equal(pending113.length, Object.keys(texts.POS_CUSTOMER_TEXTS.fi).length * 2);
  for (const row of pending113) {
    assert.match(row.key, /^ui\.pos\.[a-z0-9_]+$/);
    assert.ok(['fi', 'en'].includes(row.lang));
    assert.equal(row.class, 'normal');
    assert.equal(row.kind, 'plain');
    assert.ok(row.max_len >= row.text.length);
    assert.deepEqual(row.placeholders, []);
    assert.equal(/\d|€|@|https?:|www\./i.test(row.text), false);
    assert.equal(old.has(`${row.key}|${row.lang}`), false, row.key);
    assert.equal(seen.has(`${row.key}|${row.lang}`), false);
    seen.add(`${row.key}|${row.lang}`);
  }
  for (const key of Object.keys(texts.POS_CUSTOMER_TEXTS.fi)) {
    assert.equal(texts.POS_LINK_TEXTS.fi[key], undefined);
    for (const lang of ['fi', 'en']) {
      const row = pending113.find((r) => r.key === `ui.pos.${key}` && r.lang === lang);
      assert.equal(row.text, texts.POS_CUSTOMER_TEXTS[lang][key]);
      assert.equal(texts.posText(key, lang), texts.POS_CUSTOMER_TEXTS[lang][key]);
    }
  }
  const src = read('../admin/pos-screen.js');
  for (const key of Object.keys(texts.POS_CUSTOMER_TEXTS.fi)) assert.match(src, new RegExp(`t\\('${key}'\\)`));
  assert.match(read('../admin/admin.css'), /\.pos-suggest\{/);
  assert.match(read('../admin/admin.css'), /\.pos-hit\{[^}]*min-height:48px/);
});

// HALL-KASSA-01: kori sivupaneelina ≥ 800 px, selkeät painikenimet, aria-live ja kieli yhteisestä valinnasta
test('leveällä näytöllä kori on aina näkyvissä sivupaneelissa ilman avauspainiketta', async () => {
  globalThis.matchMedia = (q) => ({ matches: /800px/.test(q), addEventListener() {}, removeEventListener() {} });
  try {
    const root = await mount();
    assert.equal(q(root, 'pos-lines'), null, 'ei avauspainiketta');
    const side = q(root, 'pos-side');
    assert.ok(ids(side).includes('pos-panel'), 'kori on sivupaneelissa');
    assert.ok(side.children.some((c) => c.tagName === 'H2' && c.textContent === 'Ostoskori'));
    assert.match(side.textContent, /Ostoskori on tyhjä/);
    q(root, 'pos-product-101').click();
    assert.match(q(root, 'pos-side').textContent, /Vichy/);
    assert.ok(ids(q(root, 'pos-side')).includes('pos-product-line'));
    assert.equal(ids(q(root, 'pos-grid')).includes('pos-panel'), false);
    assert.ok(ids(root).includes('pos-custom-add'), 'vapaa rivi säilyy');
  } finally { delete globalThis.matchMedia; }
});

test('−/+ -painikkeilla on omat nimet ja summa ilmoitetaan ruudunlukijalle', async () => {
  const root = await mount();
  q(root, 'pos-product-101').click();
  q(root, 'pos-lines').click();
  const labels = all(q(root, 'pos-product-line')).filter((n) => n.tagName === 'BUTTON').map((n) => n.getAttribute('aria-label'));
  assert.deepEqual(labels.slice(0, 2), ['Vähennä', 'Lisää']);
  assert.equal(q(root, 'pos-total').getAttribute('aria-live'), 'polite');
});

test('pikakassan kieli tulee yhteisestä valinnasta', async () => {
  const i18n = await import(href('../admin/talous-i18n.js'));
  i18n.setLang('en');
  try {
    const root = await mount();
    assert.equal(q(root, 'pos-lines').getAttribute('aria-label'), 'Cart 0');
    assert.equal(q(root, 'pos-pay').textContent, 'Pay');
  } finally { i18n.setLang('fi'); }
  assert.equal(read('../admin/pos-screen.js').includes("const lang = 'fi'"), false);
});

test('pending-import-159: ostoskorin tekstit FI+EN vastaavat koodin sanakirjaa', () => {
  const rows = JSON.parse(read('../../content/site-texts.pending-import-159.json'));
  for (const key of Object.keys(texts.POS_CART_TEXTS.fi)) {
    for (const lang of ['fi', 'en']) {
      const row = rows.find((r) => r.key === `ui.pos.${key}` && r.lang === lang);
      assert.ok(row, `${key} ${lang}`);
      assert.equal(row.text, texts.POS_CART_TEXTS[lang][key]);
      assert.equal(row.class, 'normal');
    }
  }
  assert.equal(rows.length, Object.keys(texts.POS_CART_TEXTS.fi).length * 2);
  const css = read('../admin/admin.css');
  assert.match(css, /@media\(min-width:1000px\)\{\.pos-grid\{grid-template-columns:repeat\(4,1fr\)\}/);
  assert.match(css, /@media\(min-width:800px\)\{\.pos-layout\{grid-template-columns:minmax\(0,1fr\) 300px\}/);
});

// t1818u: lähetetty maksulinkki jää voimaan; kassan seuraava toimenpide ei peru tilausta. Peruminen vain Peru-napilla (vahvistus).
async function linkSent(mock) {
  const root = await mount(mock.rpc);
  q(root, 'pos-product-101').click();
  q(root, 'pos-pay').click();
  let dlg = document.getElementById('pos-pay-dialog');
  all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
  dlg = document.getElementById('pos-pay-dialog');
  const inp = q(dlg, 'pos-email');
  inp.value = 'asiakas@example.test';
  inp.dispatch('input');
  q(dlg, 'pos-confirm').click();
  await flush();
  assert.equal(mock.state.posOrders.length, 1);
  assert.equal(mock.state.posOrders[0].status, 'pending');
  return root;
}
async function withLinkEnv(fn) {
  const prev = globalThis.location.search;
  globalThis.location.search = '';
  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  try { await fn(createAdminMock({ delay: 0 })); } finally {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
    globalThis.location.search = prev;
  }
}
const voids = (mock) => mock.state.calls.filter((c) => c.name === 'admin_pos_void').length;

test('t1818u: linkin lähetyksen jälkeen tuotteen lisäys vapauttaa kassan uuteen myyntiin perumatta tilausta', () => withLinkEnv(async (mock) => {
  const root = await linkSent(mock);
  let dlg = document.getElementById('pos-pay-dialog');
  assert.ok(q(dlg, 'pos-link-new'), 'Uusi myynti -nappi');
  assert.ok(q(dlg, 'pos-link-cancel'), 'Peru linkkitilaus -nappi');
  assert.match(q(dlg, 'pos-link-valid').textContent, /Linkki ei vanhene/);
  assert.doesNotMatch(q(dlg, 'pos-link-valid').textContent, /24/);
  q(dlg, 'pos-pay-close').click();
  // rivit lukittu: ei −/+/Poista -nappeja lähetetyn linkin riveillä
  const r1 = document.body;
  if (q(r1, 'pos-lines')?.getAttribute('aria-expanded') === 'false') q(r1, 'pos-lines').click();
  assert.ok(q(r1, 'pos-link-locked'));
  assert.equal(all(q(r1, 'pos-product-line')).some((n) => n.tagName === 'BUTTON'), false);
  assert.ok(q(r1, 'pos-link-new-side'));
  q(root, 'pos-product-101').click();
  await flush();
  assert.equal(voids(mock), 0);
  assert.equal(mock.state.posOrders[0].status, 'pending');
  assert.equal(q(document.body, 'pos-pay').textContent, 'Maksa');
  const lines = all(document.body).filter((n) => n.getAttribute('data-testid') === 'pos-product-line');
  assert.equal(lines.length, 1);
  assert.match(lines[0].textContent, /1/);
  assert.equal(q(document.body, 'pos-link-locked'), null);
  // uusi myynti on oma tilauksensa
  q(document.body, 'pos-pay').click();
  dlg = document.getElementById('pos-pay-dialog');
  all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
  dlg = document.getElementById('pos-pay-dialog');
  const inp = q(dlg, 'pos-email');
  inp.value = 'toinen@example.test';
  inp.dispatch('input');
  q(dlg, 'pos-confirm').click();
  await flush();
  assert.equal(mock.state.posOrders.length, 2);
  assert.deepEqual(mock.state.posOrders.map((o) => o.status), ['pending', 'pending']);
  assert.equal(voids(mock), 0);
}));

test('t1818u: oma rivi ja Uusi myynti eivät peru linkkitilausta', () => withLinkEnv(async (mock) => {
  await linkSent(mock);
  let dlg = document.getElementById('pos-pay-dialog');
  q(dlg, 'pos-link-new').click();
  await flush();
  assert.equal(document.getElementById('pos-pay-dialog'), null);
  assert.equal(voids(mock), 0);
  assert.equal(mock.state.posOrders[0].status, 'pending');
  assert.equal(q(document.body, 'pos-pay').textContent, 'Maksa');
  assert.equal(all(document.body).filter((n) => n.getAttribute('data-testid') === 'pos-product-line').length, 0);
}));

test('t1818u: Peru linkkitilaus vaatii vahvistuksen; Älä peru ei peru, Kyllä peruu kerran', () => withLinkEnv(async (mock) => {
  await linkSent(mock);
  let dlg = document.getElementById('pos-pay-dialog');
  q(dlg, 'pos-link-cancel').click();
  dlg = document.getElementById('pos-pay-dialog');
  assert.match(q(dlg, 'pos-link-confirm').textContent, /Perutaanko tilaus/);
  assert.equal(voids(mock), 0);
  q(dlg, 'pos-link-cancel-no').click();
  dlg = document.getElementById('pos-pay-dialog');
  assert.equal(q(dlg, 'pos-link-confirm'), null);
  assert.equal(voids(mock), 0);
  q(dlg, 'pos-link-cancel').click();
  dlg = document.getElementById('pos-pay-dialog');
  q(dlg, 'pos-link-cancel-yes').click();
  await flush();
  assert.equal(voids(mock), 1);
  assert.equal(mock.state.posOrders[0].status, 'cancelled');
  assert.equal(q(document.body, 'pos-pay').textContent, 'Maksa');
}));

test('t1818u: korttimaksun (CheckoutX) ja linkin virhetilanteen peruminen ennallaan; tuonti 179 = sanakirja', () => {
  const src = read('../admin/pos-screen.js');
  // HALL-KASSA-02: pikapainike käyttää yhteistä withCartChange-polkua (sama käytös: linkki vapautetaan, avoin maksu perutaan ensin).
  assert.match(src, /function withCartChange\(go\) \{\n\s+if \(releaseLink\(\)\) go\(\);\n\s+else if \(phase === 'paying'\) voidOpen\(\)\.then\(go\);/);
  assert.match(src, /withCartChange\(\(\) => \{ cart = cartAdd\(cart, c\); draw\(\); \}\)/);
  assert.match(src, /if \(!releaseLink\(\) && phase === 'paying'\) voidOpen\(\);/);
  assert.match(src, /'pos-cx-cancel', text: t\('cx_cancel'\)/);
  assert.match(src, /await voidOpen\(\);\n\s+phase = 'cart';/, 'linkin luonnin virhe peruu yhä tilauksen');
  const imp = JSON.parse(read('../../content/site-texts.pending-import-179.json'));
  assert.equal(imp.length, 18);
  // booking_323: pending-propose-180 päivittää jo tuodun ui.pos.link_valid_help-tekstin (tuonti 179 jää historiaksi = base_text)
  const prop = JSON.parse(read('../../content/site-texts.pending-propose-180.json'));
  assert.equal(prop.length, 2);
  const now = new Map(prop.map((r) => [r.key + '/' + r.lang, r.text]));
  for (const r of prop) {
    const old = imp.find((x) => x.key === r.key && x.lang === r.lang);
    assert.ok(old, r.key + ' on tuonnissa 179');
    assert.equal(r.base_text, old.text);
    assert.equal(r.base_version, 1);
    assert.equal(r.apply, 'texts_propose');
    assert.ok(!/24/.test(r.text) && r.text.length <= r.max_len, r.key);
  }
  for (const r of imp) {
    const k = r.key.replace('ui.pos.', '');
    assert.equal(now.get(r.key + '/' + r.lang) ?? r.text, texts.POS_LINK_HOLD_TEXTS[r.lang][k], r.key);
    assert.equal(r.class, 'normal');
    assert.ok(!r.text.includes('<'));
    assert.deepEqual(r.placeholders, r.text.match(/\{\{var:\w+\}\}/g) || []);
  }
  assert.deepEqual(Object.keys(texts.POS_LINK_HOLD_TEXTS.fi), Object.keys(texts.POS_LINK_HOLD_TEXTS.en));
});

// ---- HALL-KASSA-02 / booking_392: myynnin haku ja hintojen valintapaneeli ----
function saleMock() {
  const mock = createAdminMock({ delay: 0 });
  const P = (o) => ({ active: true, vat_rate: 25.5, variants: [], config: {}, ...o });
  mock.state.products.push(
    P({ id: 910, name: 'Testihoito', category: 'treatment', price_type: 'base_plus_extra_person', price: 99, included_persons: 1, extra_person_price: 35 }),
    P({ id: 911, name: 'Testivuoro', category: 'private_sauna', price_type: 'from', price: 250, variants: [{ id: 1, label: 'Arki', active: true, price: 250 }, { id: 2, label: 'Viikonloppu', active: true, price: 300 }] }),
    P({ id: 912, name: 'Testituntihinta', category: 'ceremony', price_type: 'per_hour', price: 150 }),
    P({ id: 913, name: 'Testiryhmä (tarjouspyyntö)', category: 'corporate', price_type: 'variable', price: null }),
    P({ id: 914, name: 'Testilahjakortti', category: 'gift_card', price_type: 'variable', price: 58 }),
  );
  return mock;
}
async function searchSale(root, text) {
  const inp = q(root, 'pos-sale-input');
  inp.value = text;
  inp.dispatch('input');
  await flush();
  return q(document.body, 'pos-sale-list');
}

test('myynnin haku: löytää kaikki tuotteet, kortit pois, muuttuva hinta ohjaa vapaaseen riviin', async () => {
  const mock = saleMock();
  const root = await mount(mock.rpc);
  let list = await searchSale(root, 'testi');
  const hits = all(list).filter((n) => n.getAttribute('data-testid') === 'pos-sale-hit').map((n) => n.getAttribute('data-product'));
  assert.deepEqual(hits.sort(), ['910', '911', '912', '913']);
  assert.ok(q(list, 'pos-sale-custom'), 'oma rivi aina viimeisenä');
  const variable = all(list).find((n) => n.getAttribute('data-product') === '913');
  assert.match(variable.textContent, /Hinta sovitaan erikseen/);
  variable.click();
  await flush();
  assert.ok(q(document.body, 'pos-sale-variable'));
  q(document.body, 'pos-sale-variable-go').click();
  await flush();
  assert.equal(q(document.body, 'pos-custom-save') != null, true, 'vapaa rivi aukeaa');
  assert.match(q(document.body, 'pos-custom-description')?.value || document.getElementById('pos-custom-description')?.value || '', /Testiryhmä/);
});

test('myynnin haku: henkilömäärä-tuote avaa paneelin, esikatselu 134 €, payload ilman hintaa, palvelimen erittely maksuikkunassa', async () => {
  const mock = saleMock();
  const rpc = (name, args) => mock.rpc(name, args);
  const root = await mount(rpc);
  const list = await searchSale(root, 'testihoito');
  all(list).find((n) => n.getAttribute('data-product') === '910').click();
  await flush();
  const panel = q(document.body, 'pos-sale-panel');
  assert.ok(panel, 'valintapaneeli');
  assert.ok(q(panel, 'pos-sale-help-unbooked'), 'ei pos-kanavassa → ilman varausta');
  assert.match(q(panel, 'pos-sale-price').textContent, /99/);
  const persons = q(panel, 'pos-sale-persons');
  const plus = all(persons).find((n) => n.getAttribute('data-dir') === '1');
  plus.click();
  await flush();
  assert.match(q(document.body, 'pos-sale-price').textContent, /134/);
  assert.match(q(document.body, 'pos-sale-breakdown').textContent, /1 lisähenkilö × 35/);
  q(document.body, 'pos-sale-add').click();
  await flush();
  assert.equal(q(document.body, 'pos-sale-panel'), null, 'paneeli sulkeutuu');
  assert.match(q(document.body, 'pos-total').textContent, /134/);
  q(document.body, 'pos-pay').click();
  let dlg = document.getElementById('pos-pay-dialog');
  all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
  dlg = document.getElementById('pos-pay-dialog');
  const email = q(dlg, 'pos-email');
  email.value = 'asiakas@example.test';
  email.dispatch('input');
  q(dlg, 'pos-confirm').click();
  await flush();
  const call = mock.state.calls.find((c) => c.name === 'admin_pos_checkout');
  assert.deepEqual(call.args.p_items, [{ product_id: 910, quantity: 1, unbooked: true, note: '2 hlö', persons: 2 }]);
  assert.equal(mock.state.posOrders[0].total, 134);
  const bd = q(document.getElementById('pos-pay-dialog'), 'pos-breakdown');
  assert.ok(bd, 'palvelimen hinnoittelu näkyy maksuikkunassa');
  assert.match(bd.textContent, /1 lisähenkilö × 35/);
});

test('myynnin haku: useita hintoja → vaihtoehto pakollinen, tunnit-kenttä, virheellinen tunti estää lisäyksen', async () => {
  const mock = saleMock();
  const root = await mount(mock.rpc);
  let list = await searchSale(root, 'testivuoro');
  all(list).find((n) => n.getAttribute('data-product') === '911').click();
  await flush();
  const panel = q(document.body, 'pos-sale-panel');
  assert.ok(q(panel, 'pos-sale-variant'), 'hintavaihtoehto-valinta');
  assert.equal(q(panel, 'pos-sale-add').disabled, true, 'ilman valintaa ei voi lisätä');
  assert.match(q(panel, 'pos-sale-preview').textContent, /Valitse hintavaihtoehto/);
  const sel = q(panel, 'pos-sale-variant');
  sel.value = '2';
  sel.dispatch('change', { target: sel });
  await flush();
  assert.match(q(document.body, 'pos-sale-price').textContent, /300/);
  // tuntihintainen
  q(document.body, 'pos-sale-cancel').click();
  await flush();
  list = await searchSale(root, 'testituntihinta');
  all(list).find((n) => n.getAttribute('data-product') === '912').click();
  await flush();
  const hours = q(document.body, 'pos-sale-hours');
  assert.ok(hours);
  hours.value = '1,5';
  hours.dispatch('input', { target: hours });
  await flush();
  assert.match(q(document.body, 'pos-sale-price').textContent, /225/);
  hours.value = '30';
  hours.dispatch('input', { target: hours });
  await flush();
  assert.equal(q(document.body, 'pos-sale-add').disabled, true);
  assert.match(q(document.body, 'pos-sale-preview').textContent, /0,01–24/);
});

test('myynnin haku: palvelimen BK001-virhe näytetään suomeksi ja avoin tilaus perutaan', async () => {
  const mock = saleMock();
  const rpc = async (name, args) => {
    if (name === 'admin_pos_checkout' && args.p_items.some((i) => i.persons)) {
      const e = new Error('Valitse hintavaihtoehto (tuotteella on useita hintoja)');
      e.code = 'variant_required';
      throw e;
    }
    return mock.rpc(name, args);
  };
  const root = await mount(rpc);
  const list = await searchSale(root, 'testihoito');
  all(list).find((n) => n.getAttribute('data-product') === '910').click();
  await flush();
  q(document.body, 'pos-sale-add').click();
  await flush();
  q(document.body, 'pos-pay').click();
  let dlg = document.getElementById('pos-pay-dialog');
  all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
  dlg = document.getElementById('pos-pay-dialog');
  const email = q(dlg, 'pos-email');
  email.value = 'asiakas@example.test';
  email.dispatch('input');
  q(dlg, 'pos-confirm').click();
  await flush();
  assert.equal(mock.state.posOrders.length, 0, 'tilausta ei synny');
  assert.equal(q(document.getElementById('pos-pay-dialog'), 'pos-pay-error').textContent, 'Valitse hintavaihtoehto (tuotteella on useita hintoja).');
});

test('maksu ei etene, jos palvelimen summa poikkeaa kassan esikatselusta', async () => {
  const mock = saleMock();
  const rpc = async (name, args) => {
    const res = await mock.rpc(name, args);
    if (name === 'admin_pos_checkout') return { ...res, total: res.total + 5 };
    return res;
  };
  const root = await mount(rpc);
  const list = await searchSale(root, 'testihoito');
  all(list).find((n) => n.getAttribute('data-product') === '910').click();
  await flush();
  q(document.body, 'pos-sale-add').click();
  await flush();
  q(document.body, 'pos-pay').click();
  let dlg = document.getElementById('pos-pay-dialog');
  all(dlg).find((n) => n.getAttribute('name') === 'tender' && n.value === 'payment_link').dispatch('change');
  dlg = document.getElementById('pos-pay-dialog');
  const email = q(dlg, 'pos-email');
  email.value = 'asiakas@example.test';
  email.dispatch('input');
  q(dlg, 'pos-confirm').click();
  await flush();
  assert.equal(mock.state.calls.filter((c) => c.name === 'admin_pos_send_link').length, 0, 'linkkiä ei lähetetä');
  assert.equal(mock.state.calls.filter((c) => c.name === 'admin_pos_void').length, 1, 'tilaus perutaan');
  assert.match(q(document.getElementById('pos-pay-dialog'), 'pos-pay-error').textContent, /poikkeaa/);
});
