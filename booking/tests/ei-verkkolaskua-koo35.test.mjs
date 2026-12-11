// KOO-35 (11.12.2026): verkkolasku pois julkisesta kaupasta toistaiseksi. Yritys valitsee PDF-laskun (oletus) tai Maksa verkossa.
// Hallinta ja palvelin (booking._clean_company) eivät muutu: vanhat verkkolaskut ja hallinnan verkkolaskulähetys toimivat ennallaan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PUBLIC_INVOICE_METHODS, formPaysOnline, paysByInvoice } from '../shop/src/company-pay.js';
import { validateCustomer } from '../shop/src/form-errors.js';
import { T } from '../shop/src/i18n.js';

const rd = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const shop = rd('booking/shop/src/shop.js');

test('julkiset laskutustavat: vain PDF-lasku (oletus) ja Maksa verkossa, ei verkkolaskua', () => {
  assert.deepEqual([...PUBLIC_INVOICE_METHODS], ['pdf', 'online']);
  assert.ok(!PUBLIC_INVOICE_METHODS.includes('einvoice'));
  assert.ok(Object.isFrozen(PUBLIC_INVOICE_METHODS));
});

test('kauppalomake: radiot ja oletus tulevat listasta; verkkolaskukentät luodaan vain jos lista sallii', () => {
  assert.match(shop, /let invoiceMethod = PUBLIC_INVOICE_METHODS\[0\]/);
  assert.match(shop, /PUBLIC_INVOICE_METHODS\.map\(\(m\) =>/);
  assert.match(shop, /checked: m === invoiceMethod \|\| null/);
  assert.match(shop, /const einvoiceBox = einvoiceOn \? h\('div'/);
  assert.match(shop, /PUBLIC_INVOICE_METHODS\.includes\(m\) \? m : PUBLIC_INVOICE_METHODS\[0\]/, 'tuntematon tapa (esim. einvoice) putoaa PDF-laskuksi');
  assert.doesNotMatch(shop, /let invoiceMethod = 'einvoice'/);
  assert.doesNotMatch(shop, /checked: m === 'einvoice'/);
  // sama lomake palvelee sekä saunavarausta että hoitovarausta (treatment-ui saa customerFields-funktion)
  assert.match(rd('booking/shop/src/treatment-ui.js'), /cf = customerFields\(\)/);
  // PDF-laskulla lähetetään invoice_method 'pdf' ilman OVT-tietoja ja require_einvoice false
  assert.match(shop, /const ei = invoiceMethod === 'einvoice';/);
  assert.match(shop, /invoice_method: invoiceMethod, einvoice_address: ei \? normOvt/);
  assert.match(shop, /require_einvoice: ei/);
});

test('PDF-lasku: validointi ei vaadi OVT-tietoja oletuksella; PDF/online toimivat kuten ennen', () => {
  const co = { name: 'Matti', email: 'matti@example.test', phone: '0401234567', company_name: 'Testi Oy', business_id: '0112038-9', street: 'Testitie 1', zip: '00100', city: 'Helsinki' };
  assert.deepEqual(validateCustomer(co, { kind: 'company' }), []);
  assert.deepEqual(validateCustomer(co, { kind: 'company', invoiceMethod: 'pdf' }), []);
  assert.deepEqual(validateCustomer(co, { kind: 'company', invoiceMethod: 'online' }), []);
  assert.equal(paysByInvoice({ customer_kind: 'company', invoice_method: 'pdf' }), true);
  assert.equal(paysByInvoice({ customer_kind: 'company', invoice_method: 'online' }), false);
  assert.equal(formPaysOnline({ kind: 'company', invoiceMethod: () => 'online' }), true);
  assert.equal(formPaysOnline({ kind: 'company', invoiceMethod: () => 'pdf' }), false);
  assert.equal(formPaysOnline({ kind: 'private', invoiceMethod: () => 'pdf' }), true);
});

test('ohjeteksti: PDF-lasku FI + EN; kassa ja hoitovarauksen yhteenveto käyttävät sitä', () => {
  assert.match(T.fi.companyPdfNote, /PDF-laskuna/);
  assert.match(T.en.companyPdfNote, /as a PDF/);
  assert.doesNotMatch(T.fi.companyPdfNote + T.en.companyPdfNote, /verkkolasku|e-invoice/i);
  assert.match(shop, /text: t\.companyPdfNote/);
  assert.match(shop, /payNote\.textContent = t\.companyPdfNote/);
  assert.match(rd('booking/shop/src/treatment-ui.js'), /'review-invoice-note', text: t\.companyPdfNote/);
  assert.equal(T.fi.invoiceMethodPdf, 'PDF-lasku sähköpostiin');
});

test('hallinta ja palvelin ennallaan: admin-näkymät tukevat verkkolaskua, _clean_company hyväksyy edelleen einvoicen (vain suora API-kutsu)', () => {
  assert.match(rd('booking/admin/views/invoices.js'), /einvoice/i);
  const sql = rd('booking/supabase/migrations/20261027080744_booking_187_company_online_payment.sql');
  assert.match(sql, /v_method not in \('einvoice', 'pdf', 'online'\)/);
  assert.equal(PUBLIC_INVOICE_METHODS.length, 2);
});
