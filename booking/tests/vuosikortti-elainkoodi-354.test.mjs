// booking_354: vuosikortin koodi = Suomessa tavatun nisäkkään nimi + kaksi numeroa (Joonas 30.11.2026), ja vuosikortin verkko-osto Montoniolla.
// Migraatio on jo ajettu (DEV 20261130124544, PROD 20261130124647; tiedosto tavu-identtinen Bottiavustuksen SQL:n kanssa).
// SQL-käyttäytyminen (osto → tilaussivun maksulinkki → montonio-start → montonio-notify 'paid' → kortti + eläinkoodi + koodiviesti)
// testataan paikallisessa PG17:ssä: booking/supabase/tests/discounts/t354_annual_card_montonio.sql (CI:ssä ei Postgresia).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import {
  ANNUAL_CODE_WORDS, ANNUAL_CODE_RE, ANNUAL_CODE_MAX_LENGTH, CODE_MAX_LENGTH, normalizeCode, validCodeFormat, isAnimalAnnualCode,
  generatedAnnualCardCode, looksLikeGiftCard, codeFailText,
} from '../shop/src/discount-code-logic.js';
import { ANNUAL_MANAGE_TEXTS } from '../admin/annual-manage-texts.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const rd = (p) => readFileSync(resolve(root, p), 'utf8');
const MIG = 'booking/supabase/migrations/20261130124647_booking_354_annual_card_animal_codes.sql';
const SQL = rd(MIG);
const RB = rd('booking/supabase/rollbacks/20261130124647_booking_354_ROLLBACK.sql');
const T354 = rd('booking/supabase/tests/discounts/t354_annual_card_montonio.sql');
const SHOP = rd('booking/shop/src/shop.js'), ORDER = rd('booking/shop/src/order.js');
const words = () => [...SQL.matchAll(/^\s+\('([A-Z]+)', '([^']+)', '([^']+)'\)/gm)].map((m) => ({ word: m[1], fi: m[2], cat: m[3] }));

test('migraatio 354 repossa PROD-versiolla, tavu-identtinen ajetun kanssa (md5), vain booking-skeemaa, ei hintoja eikä lippuja', () => {
  assert.equal(createHash('md5').update(readFileSync(resolve(root, MIG))).digest('hex'), 'f07050231fddf9104f566d07ff7b3e1d');
  const files = readdirSync(resolve(root, 'booking/supabase/migrations')).filter((f) => /_booking_35\d_/.test(f)).sort();
  assert.ok(files.includes(MIG.split('/').at(-1)), '354 repossa');
  // 354:n jälkeen tunnetut migraatiot: 355 kontaktitarkistus, 356 usea kortti, 357 haltijat ja alkupäivä, 358 pikakassan kuittisähköposti, 359 pimeän kuun saunailta
  assert.deepEqual(files.slice(files.indexOf(MIG.split('/').at(-1)) + 1).map((f) => f.match(/_booking_(35\d)_/)[1]), ['355', '356', '357', '358', '359']);
  assert.doesNotMatch(SQL, /\bpublic\.\w+/i);
  assert.doesNotMatch(SQL, /kb\.products|price|vat_rate|booking\.settings|annual_card_sale_enabled|integration_config/i);
  assert.match(SQL, /revoke all on table booking\.annual_card_code_words from public, anon, authenticated/);
  assert.match(SQL, /alter table booking\.annual_card_code_words enable row level security/);
});

test('sanasto: 80 nisäkästä, vain A–Z (ä/ö → a/o), selainpuolen lista = migraation lista samassa järjestyksessä, pisin koodi 19 merkkiä', () => {
  const w = words();
  assert.equal(w.length, 80);
  assert.deepEqual([...ANNUAL_CODE_WORDS], w.map((x) => x.word));
  for (const x of w) {
    assert.match(x.word, /^[A-Z]{3,30}$/, x.word);
    assert.equal(x.word, x.fi.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z]/g, ''), `${x.word} = ${x.fi}`);
  }
  assert.equal(new Set(ANNUAL_CODE_WORDS).size, 80);
  assert.equal(ANNUAL_CODE_MAX_LENGTH, 19);
  assert.equal(Math.min(...ANNUAL_CODE_WORDS.map((x) => x.length)) + 2, 6);
  assert.ok(ANNUAL_CODE_MAX_LENGTH <= CODE_MAX_LENGTH);
});

test('palvelimen arvonta: sana + lpad(0–99, 2), törmäystarkistus myös lahjakortteihin ja kumppanikoodeihin, ei muuta olemassa olevia koodeja', () => {
  assert.match(SQL, /c := w \|\| lpad\(n::text, 2, '0'\)/);
  assert.match(SQL, /% 100/);
  assert.match(SQL, /booking\.gift_cards g where upper\(g\.code\) = upper\(p_code\)/);
  assert.match(SQL, /booking\.voucher_claims v where upper\(v\.code\) = upper\(p_code\)/);
  assert.match(SQL, /code_exhausted/);
  assert.doesNotMatch(SQL, /update\s+booking\.annual_cards/i);
  assert.match(SQL, /\^\[A-Z0-9-\]\{3,40\}\$/, 'käsin annettu koodi: sama 3–40 merkin raja kuin ennen');
});

test('rollback: palauttaa 10 merkin arvonnan ja vanhan triggerin, poistaa apufunktion ja sanaston; myönnetyt koodit jäävät', () => {
  assert.match(RB, /CREATE OR REPLACE FUNCTION booking\._generate_annual_card_code\(\)[\s\S]*len constant int := 10/);
  assert.match(RB, /CREATE OR REPLACE FUNCTION booking\._annual_card_code_trg\(\)/);
  assert.match(RB, /drop function if exists booking\._annual_code_taken\(text\);/);
  assert.match(RB, /drop table if exists booking\.annual_card_code_words;/);
  assert.doesNotMatch(RB, /update\s+booking\.annual_cards|delete\s+from\s+booking\.annual_cards/i);
});

test('kentät ja normalisointi: eläinkoodi kelpaa kaikkialla, ääkköset ja välilyönnit siistitään, vanhat koodit kelpaavat edelleen', () => {
  for (const c of ['ILVES07', 'HARMAAKUVEMYYRA42', 'VAIVAISPAASTAINEN99', 'TS5DSYAH2X', 'KUMPPANI-VK']) assert.ok(validCodeFormat(c), c);
  assert.equal(normalizeCode('  Mäyrä 07 '), 'MAYRA07');
  assert.equal(normalizeCode('metsäjänis 3'), 'METSAJANIS3');
  assert.ok(isAnimalAnnualCode('saukko 42') && isAnimalAnnualCode('Grönlanninhylje00') && !isAnimalAnnualCode('SAUKKO4') && !isAnimalAnnualCode('KESA15'));
  for (let i = 0; i < 200; i++) { const c = generatedAnnualCardCode(); assert.match(c, ANNUAL_CODE_RE); assert.ok(isAnimalAnnualCode(c), c); }
  assert.equal(generatedAnnualCardCode(() => 0), 'SIILI00');
  assert.equal(generatedAnnualCardCode(() => 0.99999), 'VILLISIKA99');
  // yhtään eläinkoodia ei tulkita lahjakortiksi (PARTAHYLJE + 3/4/7/9 osuisi lahjakortin merkistöön)
  for (const w of ANNUAL_CODE_WORDS) for (let n = 0; n < 100; n++) assert.equal(looksLikeGiftCard(w + String(n).padStart(2, '0')), false, w + n);
  assert.notEqual(codeFailText('fi', { code: 'invalid_code' }, 'PARTAHYLJE37'), codeFailText('fi', { code: 'invalid_code' }, 'HH3A-7CEF-HJKL'));
  // koodikentät: maxlength 40 (≥ 19), ei 10 merkin rajaa tai muotoa
  const fields = [
    ['booking/shop/src/shop.js', /id: 'bk-code', name: 'discount_code', maxlength: 40/],
    ['booking/admin/views/discounts.js', /name: 'code', maxlength: 40, autocomplete: 'off', spellcheck: 'false', 'data-testid': 'annual-code'/],
    ['booking/admin/views/customer-cards.js', /name: 'vcode', maxlength: 40/],
    ['booking/admin/views/newbooking.js', /name: 'discount', maxlength: 40/],
    ['booking/admin/views/resbooking.js', /name: 'discount', maxlength: 40/],
  ];
  for (const [f, re] of fields) assert.match(rd(f), re, f);
  assert.match(rd('booking/admin/views/newbooking.js'), /const code = normalizeCode\(raw\);/);
  assert.match(rd('booking/admin/views/resbooking.js'), /p_discount_code: normalizeCode\(discountIn\.value\) \|\| null/);
  for (const f of ['booking/shop/src/shop.js', 'booking/shop/src/order.js', 'booking/admin/views/discounts.js', 'booking/admin/views/customer-cards.js', 'booking/admin/views/annual-card-panel.js',
    'booking/supabase/functions/send-emails/templates.ts']) {
    assert.doesNotMatch(rd(f), /ANNUAL_CODE_LENGTH|ANNUAL_ALPHABET|\{10\}|length (===|!==|==) 10\b/, f);
  }
  assert.match(rd('booking/shop/src/shop.css'), /\.ord-annual-code\{font:700 clamp\(19px,6vw,26px\)/);
});

test('hallinnan vihje: uusi avain code_hint_animal (tuonti 197), ei 10 merkin mainintaa', () => {
  const rows = JSON.parse(rd('content/site-texts.pending-import-197.json'));
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.key, 'ui.admin.annual_manage.code_hint_animal');
    assert.equal(r.text, ANNUAL_MANAGE_TEXTS[r.lang][r.key]);
    assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain'); assert.deepEqual(r.placeholders, []);
    assert.ok(r.text.length <= r.max_len && r.reason);
    assert.match(r.text, /ILVES07/); assert.doesNotMatch(r.text, /10|TS5DSYAH2X|[<>]|https?:/);
  }
  assert.deepEqual(rows.map((r) => r.lang).sort(), ['en', 'fi']);
});

test('verkko-osto ja maksu: osto ohjaa tilaussivulle, jossa avoin maksu maksetaan maksulinkillä (montonio-start link_token), kuten lahjakortti', () => {
  assert.match(SHOP, /rpc\('public_buy_annual_card', withAttribution\('public_buy_annual_card'/);
  assert.match(SHOP, /location\.assign\(`\$\{orderHref\}\?t=\$\{encodeURIComponent\(r\.token\)\}/);
  assert.match(ORDER, /const link = o\.online_payment_enabled && !onState\.show \? o\.payments\.find\(\(p\) => p\.status === 'pending' && p\.link_path\) : null;/);
  assert.match(ORDER, /'public_annual_card_purchase_code'/);
  assert.match(rd('booking/shop/src/pay-link.js'), /createOnlinePayApi/);
  assert.match(rd('booking/shop/src/online-pay-api.js'), /post\('montonio-start', \{ \.\.\.\(linkToken \? \{ link_token: linkToken \} : \{ order_token: token \}\), method \}\)/);
  // paikallinen SQL-testi kattaa koko polun
  for (const s of ['public_buy_annual_card', 'public_get_order', 'montonio_payment_prepare(null, pay.link_token', "montonio_payment_apply(v_ref, 'paid'", 'annual_card_code_words',
    'annual_card_code', 'VAIVAISPAASTAINEN99', 'TESTRESULT']) assert.ok(T354.includes(s), s);
  assert.doesNotMatch(T354, /^\s*commit\b/im);
});

test('CI: testi on pages.yml:ssä', () => {
  assert.match(rd('.github/workflows/pages.yml'), /node --test booking\/tests\/vuosikortti-elainkoodi-354\.test\.mjs/);
});
