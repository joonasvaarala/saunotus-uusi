// KOO-49: Kiitoskaupan ostosivu (/lahjakortit/kumppani/), koodilista, CSV, hintalaskenta, robots/sitemap/noindex.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  calcPartnerPrice,
  buildPartnerCodesCsv,
  csvFilename,
  extractPortalToken,
  formatFinnishDate,
  formatPartnerCodesText,
  partnerErrorMessage,
} from '../shop/src/partner-gift-logic.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');

test('calcPartnerPrice vastaa 100 % PostgreSQL numeric round(..., 2) -laskentaa', () => {
  // 20 kpl × 29,00 € = 580,00 €; 580 * (1 - 20.68/100) = 460.056 -> 460,06 € (alennus 119,94 €)
  const p20 = calcPartnerPrice({ qty: 20, unitPriceCents: 2900, discountPercent: 20.68 });
  assert.equal(p20.fullCents, 58000);
  assert.equal(p20.totalCents, 46006);
  assert.equal(p20.discountCents, 11994);

  // 1 kpl × 29,00 € = 29,00 €; 29 * 0.7932 = 23.0028 -> 23,00 €
  const p1 = calcPartnerPrice({ qty: 1, unitPriceCents: 2900, discountPercent: 20.68 });
  assert.equal(p1.fullCents, 2900);
  assert.equal(p1.totalCents, 2300);
  assert.equal(p1.discountCents, 600);

  // 5 kpl × 29,00 € = 145,00 €; 145 * 0.7932 = 115.014 -> 115,01 € (sama kuin t416 SQL-testissä)
  const p5 = calcPartnerPrice({ qty: 5, unitPriceCents: 2900, discountPercent: 20.68 });
  assert.equal(p5.fullCents, 14500);
  assert.equal(p5.totalCents, 11501);
  assert.equal(p5.discountCents, 2999);

  // 50 kpl × 29,00 € = 1450,00 €; 1450 * 0.7932 = 1150.14 -> 1150,14 €
  const p50 = calcPartnerPrice({ qty: 50, unitPriceCents: 2900, discountPercent: 20.68 });
  assert.equal(p50.fullCents, 145000);
  assert.equal(p50.totalCents, 115014);
  assert.equal(p50.discountCents, 29986);

  // 100 kpl × 29,00 € = 2900,00 €; 2900 * 0.7932 = 2300.28 -> 2300,28 €
  const p100 = calcPartnerPrice({ qty: 100, unitPriceCents: 2900, discountPercent: 20.68 });
  assert.equal(p100.fullCents, 290000);
  assert.equal(p100.totalCents, 230028);
  assert.equal(p100.discountCents, 59972);
});

test('formatPartnerCodesText palauttaa yhden koodin per rivi', () => {
  const txt = formatPartnerCodesText([
    { code: 'ABCD1234EFGH', value_cents: 2900, valid_to: '2027-06-18' },
    { code: 'JKLM5678NPQR', value_cents: 2900, valid_to: '2027-06-18' },
  ]);
  assert.equal(txt, 'ABCD1234EFGH\nJKLM5678NPQR');
  assert.equal(formatPartnerCodesText(['CODE1', 'CODE2']), 'CODE1\nCODE2');
});

test('buildPartnerCodesCsv tuottaa UTF-8 BOM + koodi,arvo_eur,voimassa_asti', () => {
  const csv = buildPartnerCodesCsv([
    { code: 'ABCD1234EFGH', value_cents: 2900, valid_to: '2027-06-18' },
    { code: 'JKLM5678NPQR', value_cents: 2900, valid_to: '2027-06-18' },
  ]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.equal(
    csv.slice(1),
    'koodi,arvo_eur,voimassa_asti\r\nABCD1234EFGH,29.00,2027-06-18\r\nJKLM5678NPQR,29.00,2027-06-18\r\n',
  );
  assert.equal(csvFilename(15420), 'saunotus-lahjakortit-15420.csv');
});

test('extractPortalToken lukee hashin ja ?token=-parametrin', () => {
  assert.deepEqual(extractPortalToken({ hash: '#abc123', search: '' }), { token: 'abc123', fromQuery: false });
  assert.deepEqual(extractPortalToken({ hash: '#token=abc123', search: '' }), { token: 'abc123', fromQuery: false });
  assert.deepEqual(extractPortalToken({ hash: '', search: '?token=xyz789' }), { token: 'xyz789', fromQuery: true });
  assert.deepEqual(extractPortalToken({ hash: '', search: '' }), { token: '', fromQuery: false });
});

test('partnerErrorMessage kattaa kaikki DB-virhekoodit selkeällä suomella', () => {
  const codes = [
    'portal_not_found', 'invalid_quantity', 'invalid_email', 'invalid_reference',
    'duplicate_order', 'rate_limited', 'einvoice_incomplete', 'invalid_package',
  ];
  for (const code of codes) {
    const msg = partnerErrorMessage({ code }, { minQty: 1, maxQty: 100 });
    assert.ok(msg && msg.length > 10, `virheviesti puuttuu: ${code}`);
    assert.ok(!/undefined|null/.test(msg));
  }
  assert.equal(formatFinnishDate('2027-06-18'), '18.6.2027');
});

test('robots.txt, sitemap, noindex ja synkatut migraatiot 414/415/415b/416', () => {
  const buildRoot = readFileSync(resolve(repo, 'scripts/build.mjs'), 'utf8');
  assert.ok(buildRoot.includes('Disallow: /_siirto/'));
  assert.ok(buildRoot.includes('Disallow: /koulutus/'));
  assert.ok(buildRoot.includes('Disallow: /training/'));
  assert.ok(buildRoot.includes('Disallow: /lahjakortit/kumppani/'));

  const shopBuild = readFileSync(resolve(repo, 'booking/shop/build.mjs'), 'utf8');
  assert.ok(shopBuild.includes("'/lahjakortit/kumppani/'"));
  assert.ok(shopBuild.includes('noindex, nofollow'));
  assert.ok(shopBuild.includes('partner-gift-app'));

  for (const f of [
    'booking/supabase/migrations/20261218150426_booking_414_bokun_channel_getyourguide_payment.sql',
    'booking/supabase/migrations/20261218172536_booking_415_partner_gift_card_portal.sql',
    'booking/supabase/migrations/20261218172538_booking_415b_partner_batch_auto_einvoice_compat.sql',
    'booking/supabase/migrations/20261218200000_booking_416_partner_gift_card_emails.sql',
  ]) {
    assert.ok(existsSync(resolve(repo, f)), `migraatio puuttuu: ${f}`);
  }
});
