// Kassa: kentässä oleva mutta hylätty tai käyttämätön alennus- / vuosikorttikoodi estää jatkamisen (DEV-testi 30.11.2026: hylätyn
// vuosikorttikoodin jälkeen "Jatka maksamaan" teki tavallisen 29 € tilauksen). Asiakas korjaa koodin tai poistaa sen napilla
// "Poista koodi ja jatka normaalihinnalla". Yhteystiedon vaihto hyväksynnän jälkeen → koodi tarkistetaan uudelleen. Tekstit pending-import-198.
// Selaintesti mock-tilassa: tilanteet RAJA01 (annual_card_limit), TURVE01 (annual_card_product), OMA01 (vuosikortti, omistaja), lahjakorttikoodi, tyhjä kenttä.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, dirname, join } from 'node:path';
import { codeGate, contactSignature } from '../shop/src/discount-code-logic.js';
import { DISCOUNT_TEXTS } from '../shop/src/discount-texts.js';
// shop-mock.js tuo './sb.js':n (rakennuksessa kopio booking/shared/sb.js:stä) → sama asettelu väliaikaiskansioon (kuten hiljaiset-ajat.test.mjs).
const tmp = mkdtempSync(join(tmpdir(), 'kassa-koodi-'));
cpSync(new URL('../shop/src/', import.meta.url), tmp, { recursive: true });
cpSync(new URL('../shared/sb.js', import.meta.url), join(tmp, 'sb.js'));
writeFileSync(join(tmp, 'package.json'), '{"type":"module"}');
const { createShopMock } = await import(pathToFileURL(join(tmp, 'shop-mock.js')).href);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const rd = (p) => readFileSync(resolve(root, p), 'utf8');
const SHOP = rd('booking/shop/src/shop.js');

test('codeGate: tyhjä kenttä ei estä; hylätty, käyttämätön, kesken oleva ja vanhentunut hyväksyntä estävät', () => {
  assert.equal(codeGate({}), null);
  assert.equal(codeGate({ typed: '   ' }), null, 'pelkät välilyönnit = tyhjä');
  assert.equal(codeGate({ typed: 'ilves07', rejected: 'ILVES07' }), 'rejected');
  assert.equal(codeGate({ typed: 'ILVES08', rejected: 'ILVES07' }), 'unapplied', 'korjattu teksti pitää vielä käyttää');
  assert.equal(codeGate({ typed: 'KESA15' }), 'unapplied');
  assert.equal(codeGate({ typed: 'HH3A-7CEF-HJKL', rejected: 'HH3A-7CEF-HJKL' }), 'rejected', 'lahjakorttikoodi kentässä: sama käytös');
  assert.equal(codeGate({ typed: 'KESA15', applied: 'KESA15', fresh: true }), null);
  assert.equal(codeGate({ typed: 'KESA15', applied: 'KESA15', fresh: false }), 'stale');
  assert.equal(codeGate({ typed: 'KESA15', applied: 'KESA15', checking: true }), 'checking');
  assert.equal(codeGate({ typed: 'MUU', applied: 'KESA15', fresh: true }), 'stale');
});

test('contactSignature: sähköposti ilman kirjainkokoa ja välilyöntejä, puhelin vain numerot', () => {
  assert.equal(contactSignature(' Testi@Test.FI ', '040 123-4567'), 'testi@test.fi|0401234567');
  assert.equal(contactSignature(null, undefined), '|');
  assert.notEqual(contactSignature('a@b.fi', ''), contactSignature('c@b.fi', ''));
});

test('kassa: hylkäys estää lähetyksen, selvä poisto, normaalihinta näkyy, yhteystiedot kuuluvat hyväksynnän tunnisteeseen', () => {
  assert.match(SHOP, /const code = \{ value: '', quote: null, sig: '', timer: null, rejected: '', checking: false \};/);
  assert.match(SHOP, /const sig = \(\) => `\$\{quoteSignature\(n, addons\.map\(\(a\) => qty\.get\(a\.id\)\)\)\}\|\$\{ritualSig\(ritOn\(\) \? rit\.sel : null\)\}\|\$\{contactSig\(\)\}`;/);
  assert.match(SHOP, /if \(code\.quote && code\.sig !== sig\(\) && !code\.checking\) recheckCode\(\);/, 'myös vuosikortti tarkistetaan uudelleen');
  assert.doesNotMatch(SHOP, /code\.quote && !annualOn\(\) && code\.sig !== sig\(\)/);
  assert.match(SHOP, /code\.rejected = v; codeInput\.readOnly = false;/, 'mikä tahansa hylkäys merkitään');
  assert.match(SHOP, /setStatus\(`\$\{notStartedText\(r\) \|\| codeFailText\(S\.lang, r, v\)\}[^`]*\$\{t\.codeBlocked\}`, false\)/);   // booking_357: alkamaton vuosikortti → päivä
  assert.match(SHOP, /'data-testid': 'code-drop', hidden: true, text: t\.codeDropContinue/);
  assert.match(SHOP, /onclick: \(\) => \{ clearCode\(false\); setStatus\(t\.codeDropped, true\); errorsFor\(form\)\.clear\(\); submit\.focus\(\); \}/);
  assert.match(SHOP, /codeInput\.value = '';   \/\/ poisto tyhjentää myös kentän/);
  assert.match(SHOP, /'data-testid': 'checkout-code-not-used', text: `\$\{typedCode\(\)\} · \$\{t\.codeNotUsed\}`/);
  // lähetys: vanhentunut hyväksyntä tarkistetaan ensin, sitten portti lomakkeen virheisiin (fokus koodikenttään, koodiosio auki)
  const end = SHOP.indexOf('const cust = cf.read(form, msg, extra); if (!cust) return;');
  const sub = SHOP.slice(SHOP.lastIndexOf("const form = h('form', { class: 'bk-form', novalidate: true, onsubmit: async (ev) => {", end), end);
  assert.ok(sub.length > 100 && sub.length < 2500, 'lähetyksen alku löytyi');
  assert.match(sub, /if \(code\.value && code\.sig !== sig\(\) && !code\.checking\) \{ clearTimeout\(code\.timer\); await applyCode\(code\.value, true\); \}/);
  assert.match(sub, /const cg = gate\(\);\n\s+if \(cg\) \{\n\s+codeBox\.open = true;/);
  assert.match(sub, /extra\.push\(\{ el: codeInput, msg: gm, label: t\.codeLabel, inline: true \}\);/);
  assert.match(SHOP, /form\.addEventListener\('change', \(e\) => \{ if \(code\.value && \['email', 'phone'\]\.includes\(e\.target\?\.name\)\) upd\(\); \}\);/);
  assert.match(rd('booking/shop/src/shop.css'), /\.bk-code-row input\[aria-invalid=true\]\{border-color:var\(--danger\)/);
});

test('tekstit: pending-import-198 FI+EN = koodin oletukset, ei < eikä linkkejä, ei päällekkäin aiempien tuontien kanssa', async () => {
  const rows = JSON.parse(rd('content/site-texts.pending-import-198.json'));
  const { collectDefaults, classFor } = await import('../shop/src/text-registry.js');
  const def = new Map(collectDefaults().map((r) => [`${r.key}|${r.lang}`, r.text]));
  const want = { code_blocked: 'codeBlocked', code_unapplied: 'codeUnapplied', code_drop_continue: 'codeDropContinue', code_not_used: 'codeNotUsed', code_dropped: 'codeDropped' };
  assert.equal(rows.length, Object.keys(want).length * 2);
  for (const r of rows) {
    const k = r.key.replace('ui.shop.', ''), w = `${r.key} [${r.lang}]`;
    assert.ok(want[k], w);
    assert.equal(r.text, DISCOUNT_TEXTS[r.lang][want[k]], w);
    assert.equal(r.text, def.get(`${r.key}|${r.lang}`), w);
    assert.equal(r.class, classFor(r.key, def.get(`${r.key}|fi`)), w);
    assert.equal(r.kind, 'plain', w); assert.deepEqual(r.placeholders, [], w);
    assert.ok(r.text.length <= r.max_len && r.reason, w);
    assert.doesNotMatch(r.text, /[<>]|https?:\/\/|www\./, w);
  }
  for (const k of Object.keys(want)) for (const l of ['fi', 'en']) assert.ok(rows.some((r) => r.key === `ui.shop.${k}` && r.lang === l), k + l);
  const fb = JSON.parse(rd('content/site-texts.fallback.json')).texts;
  assert.ok(!fb.some((x) => rows.some((r) => r.key === x.key)), 'uudet avaimet, ei vielä varatekstissä');
});

test('mock: public_check_code-tilanteet kassan kokeiluun (ei palvelinta)', async () => {
  const m = createShopMock({ storage: null });
  const chk = (c, email = '') => m.rpc('public_check_code', { p_code: c, p_rule_id: 6, p_date: '2026-12-06', p_persons: 1, p_email: email || null, p_phone: null });
  assert.equal((await chk('RAJA01')).code, 'annual_card_limit');
  assert.equal((await chk('TURVE01')).code, 'annual_card_product');
  assert.equal((await chk('MUU99')).code, 'invalid_code');
  assert.equal((await chk('OMA01', 'toinen@test.fi')).code, 'annual_card_customer_mismatch');
  const ok = await chk('OMA01', 'omistaja@test.fi');
  assert.equal(ok.ok, true); assert.equal(ok.type, 'annual_card'); assert.equal(ok.total, 0);
  for (const c of ['annual_card_limit', 'annual_card_product', 'invalid_code', 'annual_card_customer_mismatch']) assert.ok(DISCOUNT_TEXTS.fi.codeErrors[c] && DISCOUNT_TEXTS.en.codeErrors[c], c);
});

test('CI: testi on pages.yml:ssä', () => {
  assert.match(rd('.github/workflows/pages.yml'), /node --test booking\/tests\/kassa-koodi-hylkays\.test\.mjs/);
});
