#!/usr/bin/env node
// Procountor-yhteyden tarkistus koneelta (KOO-42). Oletuksena VAIN LUKU: token + GET-kutsut, ei laskuja.
// Salaisuudet ympäristömuuttujista (ei koskaan tulosteeseen):
//   PROCOUNTOR_CLIENT_ID, PROCOUNTOR_CLIENT_SECRET, PROCOUNTOR_API_KEY, [PROCOUNTOR_REDIRECT_URI=https://saunotus.fi/hallinta/]
//   [PROCOUNTOR_ENV=prod|pts] (oletus prod)
// Käyttö:
//   node booking/scripts/procountor-probe.mjs                 # luku: yritys, ALV-tilat, pankkitilit, omat verkkolaskuosoitteet, kierto
//   CONFIRM_DRAFT=1 node booking/scripts/procountor-probe.mjs --create-draft
//       # luo YHDEN UNFINISHED-luonnoslaskun Havuhattu Oy:lle itselleen (ei hyväksyntää, ei lähetystä). Vain Joonaksen luvalla.
//   CONFIRM_DRAFT=1 node booking/scripts/procountor-probe.mjs --invalidate <id>   # mitätöi luonnoksen
const ORIGIN = process.env.PROCOUNTOR_ENV === 'pts' ? 'https://pts-api.procountor.com' : 'https://api.procountor.com';
const PREFIX = '/supported/api';
const need = ['PROCOUNTOR_CLIENT_ID', 'PROCOUNTOR_CLIENT_SECRET', 'PROCOUNTOR_API_KEY'];
const missing = need.filter((k) => !process.env[k]);
if (missing.length) { console.log(JSON.stringify({ ok: false, error: 'credentials_missing', missing })); process.exit(2); }
const SECRETS = [process.env.PROCOUNTOR_CLIENT_SECRET, process.env.PROCOUNTOR_API_KEY, process.env.PROCOUNTOR_CLIENT_ID].filter(Boolean);
const scrub = (t) => { let s = String(t ?? ''); for (const x of SECRETS) s = s.split(x).join('[redacted]'); return s.replace(/eyJ[A-Za-z0-9._-]{20,}/g, '[jwt]'); };
const maskIban = (v) => { const s = String(v ?? '').replace(/\s/g, ''); return s ? s.slice(0, 4) + '…' + s.slice(-4) : null; };

async function token() {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: process.env.PROCOUNTOR_CLIENT_ID,
    client_secret: process.env.PROCOUNTOR_CLIENT_SECRET,
    redirect_uri: process.env.PROCOUNTOR_REDIRECT_URI || 'https://saunotus.fi/hallinta/',
    api_key: process.env.PROCOUNTOR_API_KEY,
  });
  const r = await fetch(ORIGIN + '/api/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const t = await r.text();
  if (!r.ok) { console.log(JSON.stringify({ ok: false, step: 'token', status: r.status, body: scrub(t).slice(0, 400) })); process.exit(1); }
  const j = JSON.parse(t);
  return { value: j.access_token, expires_in: j.expires_in };
}
async function api(tok, method, path, body) {
  const r = await fetch(ORIGIN + PREFIX + path, { method, headers: { authorization: 'Bearer ' + tok, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = { raw: scrub(t).slice(0, 300) }; }
  return { status: r.status, data: j };
}

const args = process.argv.slice(2);
const tok = await token();
const out = { ok: true, origin: ORIGIN, token: { ok: true, expires_in: tok.expires_in } };
if (args[0] === '--create-draft' || args[0] === '--invalidate') {
  if (process.env.CONFIRM_DRAFT !== '1') { console.log(JSON.stringify({ ok: false, error: 'CONFIRM_DRAFT=1 puuttuu' })); process.exit(2); }
}
if (args[0] === '--invalidate') {
  const id = Number(args[1]);
  const r = await api(tok.value, 'PUT', `/invoices/${id}/invalidate`, {});
  console.log(JSON.stringify({ ...out, invalidate: { id, status: r.status, body: r.status >= 300 ? scrub(JSON.stringify(r.data)).slice(0, 400) : null } }, null, 2));
  process.exit(r.status < 300 ? 0 : 1);
}

const u = await api(tok.value, 'GET', '/users');
out.user = { status: u.status, companyId: u.data?.companyId ?? null };
const c = await api(tok.value, 'GET', '/company');
out.company = { status: c.status, name: c.data?.name ?? null, businessId: c.data?.businessId ?? c.data?.identifier ?? null };
const v = await api(tok.value, 'GET', '/vats/default');
out.vats = { status: v.status, data: v.status < 300 ? v.data : scrub(JSON.stringify(v.data)).slice(0, 300) };
const b = await api(tok.value, 'GET', '/bankaccounts');
const accts = Array.isArray(b.data?.results) ? b.data.results : Array.isArray(b.data) ? b.data : [];
out.bankaccounts = { status: b.status, accounts: accts.map((a) => ({ id: a.id, iban: maskIban(a.accountNumber ?? a.iban), name: a.name ?? null, defaultAccount: a.defaultAccount ?? null })) };
const e = await api(tok.value, 'GET', '/company/einvoiceaddresses');
out.einvoiceaddresses = { status: e.status, data: e.status < 300 ? e.data : scrub(JSON.stringify(e.data)).slice(0, 300) };
const ic = await api(tok.value, 'GET', '/company/invoicecirculation/settings');
out.invoicecirculation = { status: ic.status, data: ic.status < 300 ? ic.data : scrub(JSON.stringify(ic.data)).slice(0, 300) };
const inv = await api(tok.value, 'GET', '/invoices?types=SALES_INVOICE&size=1');
out.invoices_read = { status: inv.status, total: inv.data?.meta?.resultCount ?? null };

if (args[0] === '--create-draft') {
  // Luonnos Havuhattu Oy:lle itselleen. Ei approve- eikä send-kutsua: lasku jää UNFINISHED-tilaan Procountoriin.
  const vatStatus = Number(process.env.PROCOUNTOR_VAT_STATUS || '');
  const iban = String(process.env.PROCOUNTOR_BANK_ACCOUNT || '').replace(/\s/g, '');
  if (!vatStatus || !iban) { console.log(JSON.stringify({ ok: false, error: 'PROCOUNTOR_VAT_STATUS ja PROCOUNTOR_BANK_ACCOUNT tarvitaan' })); process.exit(2); }
  const today = new Date().toISOString().slice(0, 10);
  const addr = { name: 'Havuhattu Oy', country: 'FINLAND' }; // NO_SENDING ei vaadi osoitetta
  const body = {
    type: 'SALES_INVOICE', date: today, language: 'FINNISH', discountPercent: 0, invoiceChannel: 'NO_SENDING', vatStatus,
    counterParty: { counterPartyAddress: addr, identifier: '3018112-1' }, billingAddress: {},
    extraInfo: { accountingByRow: false, unitPricesIncludeVat: true },
    invoiceRows: [{ product: 'TESTI KOO-42 – ei lähetetä', quantity: 1, unit: 'PIECE', unitPrice: 1, discountPercent: 0, vatPercent: 25.5 }],
    paymentInfo: { paymentMethod: 'BANK_TRANSFER', currency: 'EUR', currencyRate: 1, dueDate: today, bankReferenceCode: '', bankAccount: { accountNumber: iban } },
    originalInvoiceNumber: 'KOO42-TESTI', additionalInformation: 'Testiluonnos (KOO-42). Ei lähetetä. Mitätöidään.',
  };
  const r = await api(tok.value, 'POST', '/invoices', body);
  out.draft = { status: r.status, id: r.data?.id ?? null, invoiceStatus: r.data?.status ?? null, errors: r.status >= 300 ? scrub(JSON.stringify(r.data)).slice(0, 600) : null };
}
console.log(JSON.stringify(out, null, 2));
