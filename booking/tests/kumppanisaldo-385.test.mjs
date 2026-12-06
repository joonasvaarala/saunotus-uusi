// booking_385: kumppanilahjakortin käyttämätön arvo saldoksi samalle koodille (kauppa + hallinta).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as G from '../shop/src/gift-logic.js';
import { createGiftMock } from '../shop/src/gift-mock.js';
import * as L from '../admin/partner-credit-logic.js';
import { PCR_TEXTS_FI, pcrText, hasPcr, clearPcrTextCache, loadPcrTexts } from '../admin/partner-credit-texts.js';
import { paymentMethodSplit, cancelFlowExtras, buildTimeline } from '../admin/order-view-logic.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const J = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const read = (p) => readFileSync(join(root, p), 'utf8');

const applied = { ok: true, amount: 25, balance: 0, partner_credit: true, gift_card: { code_last4: 'CD34', balance: 0, valid_to: '2027-12-06', partner_credit: true, source: 'elamyslahjat', source_label: 'Elämyslahjat' } };

test('kauppa: partner_credit_available → saldo käytetään heti public_apply_gift_cardilla (ei uutta pyyntöä)', async () => {
  const calls = [];
  const api = { submitClaim: async (a) => { calls.push(['submit', a]); return { ok: false, code: 'partner_credit_available' }; }, apply: async (a) => { calls.push(['apply', a]); return applied; } };
  const r = await G.submitClaim({ api, token: 't', code: 'ABCD-EFGH-CD34', source: 'elamyslahjat' });
  assert.equal(r.type, 'applied'); assert.equal(r.viaCredit, true); assert.equal(r.result, applied);
  assert.deepEqual(calls.map((c) => c[0]), ['submit', 'apply']);
  assert.deepEqual(calls[1][1], { token: 't', code: 'ABCD-EFGH-CD34', amount: null });
  // apply epäonnistuu → virhe applyn koodilla
  const r2 = await G.submitClaim({ api: { submitClaim: async () => ({ ok: false, code: 'partner_credit_available' }), apply: async () => ({ ok: false, code: 'gift_card_empty' }) }, token: 't', code: 'X', source: 'elamyslahjat' });
  assert.deepEqual(r2, { type: 'error', code: 'gift_card_empty', where: 'apply' });
  // muut virheet ennallaan
  const r3 = await G.submitClaim({ api: { submitClaim: async () => ({ ok: false, code: 'invalid_code' }), apply: async () => assert.fail('ei applya') }, token: 't', code: 'X', source: 'elamyslahjat' });
  assert.deepEqual(r3, { type: 'error', code: 'invalid_code' });
});

test('kauppa: partnerCreditInfo lukee check- ja apply-vastauksen; ei kovakoodattua voimassaoloa', () => {
  assert.equal(G.partnerCreditInfo({ kind: 'own', balance: 10 }), null);
  assert.deepEqual(G.partnerCreditInfo({ kind: 'own', partner_credit: true, credit_source: 'elamyslahjat', credit_source_label: 'Elämyslahjat', balance: '12.50', valid_to: '2027-01-01' }),
    { source: 'elamyslahjat', label: 'Elämyslahjat', balance: 12.5, validTo: '2027-01-01' });
  assert.deepEqual(G.partnerCreditInfo(applied), { source: 'elamyslahjat', label: 'Elämyslahjat', balance: 0, validTo: '2027-12-06' });
  assert.deepEqual(G.partnerCreditInfo({ partner_credit: true, credit_source: 'offerilla' }), { source: 'offerilla', label: 'Offerilla', balance: 0, validTo: null });
  const has = (k) => ['pc.nr.empty', 'nr.inactive'].includes(k);
  assert.equal(G.partnerCreditBlockedKey('empty', has), 'pc.nr.empty');
  assert.equal(G.partnerCreditBlockedKey('inactive', has), 'nr.inactive');
  assert.equal(G.partnerCreditBlockedKey('zzz', has), 'err.generic');
  for (const f of ['shop/src/gift-logic.js', 'shop/src/order-gift.js']) assert.doesNotMatch(read(`booking/${f}`), /12\s*kk|12 months|valid_months\s*=\s*12/, f);
});

test('kauppa: resolveCode käyttää kumppanisaldon kuten oman lahjakortin', async () => {
  const api = { resolve: async () => ({ ok: true, kind: 'own', type: 'value', partner_credit: true, credit_source: 'elamyslahjat', balance: 25, redeemable: true }), apply: async () => applied };
  const r = await G.resolveCode({ api, token: 't', code: 'EL5ALD0K0D3X' });
  assert.equal(r.type, 'applied'); assert.equal(G.isPartnerCredit(r.result), true);
  const b = await G.resolveCode({ api: { resolve: async () => ({ ok: true, kind: 'own', partner_credit: true, redeemable: false, not_redeemable_reason: 'empty' }) }, token: 't', code: 'x' });
  assert.equal(b.type, 'blocked'); assert.equal(G.isPartnerCredit(b.card), true);
});

test('kauppa: mock antaa kumppanisaldon kentät ja partner_credit_available-virheen', async () => {
  const m = createGiftMock({ settings: { redeem_enabled: true, voucher_claims_enabled: true } });
  const fns = Object.keys(m);
  assert.ok(fns.length > 0);
  const src = read('booking/shop/src/gift-mock.js');
  assert.match(src, /EL5ALD0K0D3X/); assert.match(src, /partner_credit_available/);
});

test('hallinta: saldolla maksettu maksu tunnistetaan partner_credit_id:stä (ei muistiinpanosta)', () => {
  const pc = { id: 2, method: 'partner_voucher_elamyslahjat', status: 'paid', amount: 20, refunded_amount: 0, partner_credit_id: 2, note: 'Lahjakortti – Elämyslahjat …CD34 (saldo #2) | Verkkokauppa' };
  const claim = { id: 1, method: 'partner_voucher_elamyslahjat', status: 'partially_refunded', amount: 50, refunded_amount: 30, partner_credit_id: null, refunds: [{ status: 'done', amount: 30, provider_status: 'partner_credit_keep' }] };
  assert.equal(L.creditIdOfPayment(pc), 2);
  assert.equal(L.creditIdOfPayment({ partner_credit_id: 7 }), 7);
  assert.equal(L.creditIdOfPayment({ raw: { partner_credit_id: '8' } }), 8);
  assert.equal(L.creditIdOfPayment({ partner_credit_id: null, note: 'Lahjakortti …CD34 (saldo #2)' }), null);   // booking_385b: ei muistiinpanoheuristiikkaa
  assert.equal(L.isCreditPayment(pc), true);
  assert.equal(L.isCreditPayment({ method: 'partner_voucher_elamyslahjat', note: '(saldo #2)', partner_credit_id: null }), false);
  assert.equal(L.isCreditKeepRefund({ status: 'done', provider_status: 'refunded' }), false);
  assert.equal(L.isCreditKeepRefund({ status: 'done', provider_status: 'partner_credit_keep' }), true);
  assert.equal(L.isCreditKeepRefund({ status: 'done', amount: 30 }), false);   // ei "kaikki kumppanimaksun valmiit hyvitykset"
  assert.equal(L.isCreditKeepRefund({ status: 'requested', provider_status: 'partner_credit_keep' }), false);
  assert.deepEqual(L.creditKeptRows([claim, pc]), { rows: [{ payment_id: 1, source: 'elamyslahjat', source_label: 'Elämyslahjat', amount: 30 }], total: 30 });
  assert.deepEqual(L.creditKeptRows([{ id: 1, method: 'partner_voucher_elamyslahjat', refunds: [{ status: 'done', amount: 30 }] }]), { rows: [], total: 0 });
  const split = paymentMethodSplit([claim, pc]);
  assert.equal(split.length, 2);
  const a = split.find((r) => !r.credit), b = split.find((r) => r.credit);
  assert.equal(a.kept, 30); assert.equal(a.refunded, 0); assert.equal(a.amount, 50);
  assert.equal(b.amount, 20); assert.equal(b.kept, undefined);
});

test('hallinta: Siirrä saldoksi / Käytä kumppanisaldo -napit näkyvät vain oikeassa tilanteessa', () => {
  const can = (p) => p === 'payments.manage';
  const no = () => false;
  const base = { status: 'confirmed', open: 0, payments: [{ id: 1, method: 'partner_voucher_elamyslahjat', status: 'paid', amount: 50, refunded_amount: 0 }], voucher_claims: [{ status: 'redeemed', payment_id: 1 }] };
  assert.equal(L.canReleaseCredit(base, can), true);
  assert.equal(L.canReleaseCredit(base, no), false);
  assert.equal(L.canReleaseCredit({ ...base, locked: true }, can), false);
  assert.equal(L.canReleaseCredit({ ...base, voucher_claims: [] }, can), false);
  assert.equal(L.canReleaseCredit({ ...base, payments: [{ ...base.payments[0], refunded_amount: 50 }] }, can), false);
  assert.equal(L.canReleaseCredit({ ...base, voucher_claims: [], payments: [{ id: 3, method: 'partner_voucher_elamyslahjat', status: 'paid', amount: 10, refunded_amount: 0, partner_credit_id: 4 }] }, can), true);
  assert.equal(L.canApplyCredit({ status: 'confirmed', open: 10 }, can), true);
  assert.equal(L.canApplyCredit({ status: 'confirmed', open: 0 }, can), false);
  assert.equal(L.canApplyCredit({ status: 'cancelled', open: 10 }, can), false);
  assert.equal(L.canApplyCredit({ status: 'confirmed', open: 10, items: [{ kind: 'gift_card' }] }, can), false);
});

test('hallinta: esikatselu, summa, syy ja virheavaimet', () => {
  const p = L.releasePreview({ total: '30', payments: [{ source: 'elamyslahjat', code_masked: '…CD34', amount: 30, balance_after: 30, valid_to_after: '2027-12-06', new_credit: true }], warnings: [{ code: 'reservation_checked_in', reservation_id: 5 }], valid_months: 12 });
  assert.equal(p.total, 30); assert.equal(p.checkedIn, true); assert.equal(p.payments[0].source_label, 'Elämyslahjat'); assert.equal(p.payments[0].new_credit, true);
  assert.equal(p.valid_months, 12);   // tulee palvelimelta, ei koodista
  assert.equal(L.releasePreview({}).checkedIn, false);
  assert.deepEqual(L.parseAmount(''), { value: null });
  assert.deepEqual(L.parseAmount('12,5'), { value: 12.5 });
  assert.deepEqual(L.parseAmount('0'), { error: 'invalid_amount' });
  assert.deepEqual(L.parseAmount('1.234'), { error: 'invalid_amount' });
  assert.equal(L.validateNote('  ', true), 'note_required');
  assert.equal(L.validateNote('', false), null);
  assert.equal(L.validateNote('x'.repeat(501), false), 'note_too_long');
  assert.equal(L.errKey('reservation_used', hasPcr), 'err.reservation_used');
  assert.equal(L.errKey('outo_virhe', hasPcr), 'err.generic');
  for (const c of ['reservation_used', 'reservation_active', 'nothing_to_release', 'order_invoiced', 'amount_needs_claim', 'amount_exceeds_free', 'claim_not_found', 'claim_not_redeemed', 'note_required', 'partner_credit_disabled', 'gift_card_empty', 'gift_card_expired', 'invalid_code'])
    assert.ok(hasPcr(`err.${c}`), c);
});

test('hallinta: RPC-argumentit (esikatselu oletuksena, ei tyhjiä kenttiä)', async () => {
  const calls = [];
  const rpc = async (fn, args) => { calls.push([fn, args]); return fn === L.PCR_RPC.list ? { ok: true, total: 1, rows: [{ id: 1, code: '…CD34', balance: 5 }], settings: { enabled: true, valid_months: 12, partial_use: true, auto_release_on_cancel: true } } : { ok: true }; };
  const api = L.createPartnerCreditApi(rpc);
  await api.release({ orderId: 'o1', note: '  syy ' });
  assert.deepEqual(calls.at(-1), ['admin_partner_credit_release', { p_order_id: 'o1', p_note: 'syy', p_preview: true, p_allow_checked_in: false }]);
  await api.release({ orderId: 'o1', claimId: 3, note: 'x', preview: false, amount: 10, allowCheckedIn: true });
  assert.deepEqual(calls.at(-1)[1], { p_order_id: 'o1', p_claim_id: 3, p_note: 'x', p_preview: false, p_amount: 10, p_allow_checked_in: true });
  await api.apply({ orderId: 'o2', code: 'abcd-efgh-cd34' });
  assert.deepEqual(calls.at(-1), ['admin_partner_credit_apply', { p_order_id: 'o2', p_code: 'ABCDEFGHCD34' }]);
  await api.list({ search: '  ', status: 'bogus' });
  assert.deepEqual(calls.at(-1)[1], { p_limit: L.PCR_PAGE, p_offset: 0 });
  assert.equal(await L.partnerCreditAutoRelease(rpc), true);
  assert.equal(await L.partnerCreditAutoRelease(async () => ({ settings: { enabled: true, auto_release_on_cancel: false } })), false);
  assert.equal(await L.partnerCreditAutoRelease(async () => { throw new Error('PGRST202'); }), false);   // ennen booking_385:tä
});

test('hallinta: peruutusdialogi kertoo saldosta vain kun palvelin siirtää automaattisesti', () => {
  const options = [{ reservation_id: 1, active: true, partner_share: 30 }];
  const keyOf = (pc) => cancelFlowExtras({ options, partnerCredit: pc }).partnerNotes.map((n) => n.key);
  assert.ok(keyOf(false).includes('partner_share'));
  assert.ok(keyOf(true).includes('partner_share_credit'));
  assert.match(read('booking/admin/views/refunds.js'), /pcrText\('cancel_partner_share'/);
  assert.match(pcrText('cancel_partner_share', { amount: '30,00 €' }, 'fi'), /30,00 €.*saldoksi/);
});

test('hallinta: aikajana erottaa saldolla maksetun ja saldoksi siirron rahahyvityksestä', () => {
  const ev = buildTimeline({
    created_at: '2026-12-01T10:00:00Z',
    reservations: [],
    payments: [
      { id: 1, method: 'partner_voucher_elamyslahjat', status: 'paid', amount: 25, paid_at: '2026-12-01T10:01:00Z', partner_credit_id: 9 },
      { id: 2, method: 'partner_voucher_elamyslahjat', status: 'partially_refunded', amount: 50, paid_at: '2026-12-01T10:02:00Z', partner_credit_id: null,
        refunds: [{ status: 'done', amount: 30, provider_status: 'partner_credit_keep', done_at: '2026-12-01T11:00:00Z' },
                  { status: 'done', amount: 5, provider_status: null, done_at: '2026-12-01T11:05:00Z' }] },
    ],
  });
  const keys = ev.map((e) => e.key);
  assert.ok(keys.includes('paid.partner_credit'));
  assert.ok(keys.includes('paid.partner'));
  assert.ok(keys.includes('credit_kept'));
  assert.ok(keys.includes('refund_done'));
  assert.equal(ev.find((e) => e.key === 'paid.partner_credit').vars.amount, 25);
  assert.equal(ev.find((e) => e.key === 'credit_kept').vars.amount, 30);
  assert.equal(ev.find((e) => e.key === 'refund_done').vars.amount, 5);
  assert.match(pcrText('tl.paid', { amount: '25,00 €' }, 'fi'), /\(saldo\).*25,00 €/);
  assert.match(pcrText('tl.credit_kept', { amount: '30,00 €' }, 'fi'), /saldoksi.*30,00 €/);
});

test('tekstit: ui.admin.pcr.* ja ui.gift.pc.* tuonnissa 218 (vain FI), sama teksti kuin koodissa', async () => {
  const rows = J('content/site-texts.pending-import-218.json');
  const seen = new Set();
  for (const r of rows) {
    assert.equal(r.lang, 'fi', r.key);
    assert.ok(!seen.has(r.key), r.key); seen.add(r.key);
    assert.ok(/^ui\.(admin\.pcr\.|gift\.pc\.|gift\.vc\.err\.partner_credit_available$|admin\.nav\.giftcards_partner_credits$)/.test(r.key), r.key);
    assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain');
    assert.ok(r.max_len >= r.text.length, r.key);
    assert.deepEqual(r.placeholders, [...new Set(r.text.match(/\{\{var:[a-z0-9_]+\}\}/g) || [])], r.key);
    assert.doesNotMatch(r.text, /[<>]|\p{Extended_Pictographic}/u, r.key);
    assert.doesNotMatch(r.text, /\d+[,.]\d{2}\s*€/, `${r.key}: ei kovakoodattuja hintoja`);
    assert.match(r.reason, /booking_385/);
  }
  const pcr = rows.filter((r) => r.key.startsWith('ui.admin.pcr.'));
  assert.deepEqual(pcr.map((r) => r.key).sort(), Object.keys(PCR_TEXTS_FI).sort());
  for (const r of pcr) assert.equal(r.text, PCR_TEXTS_FI[r.key], r.key);
  // avaimet eivät ole muissa tuonneissa
  const { readdirSync } = await import('node:fs');
  for (const f of readdirSync(join(root, 'content'))) {
    if (!/^site-texts\.(pending-import|imported)/.test(f) || !f.endsWith('.json') || f === 'site-texts.pending-import-218.json') continue;
    const j = J(`content/${f}`);
    for (const r of Array.isArray(j) ? j : j.texts || []) assert.ok(!seen.has(r.key), `${f}: ${r.key}`);
  }
  // kannan rivi voittaa, rikkinäinen paikkamerkki → sanakirja
  clearPcrTextCache();
  await loadPcrTexts(async () => ({ ok: true, texts: [{ key: 'ui.admin.pcr.act.release', lang: 'fi', text: 'Siirrä saldoon' }] }));
  assert.equal(pcrText('act.release', null, 'fi'), 'Siirrä saldoon');
  clearPcrTextCache();
  assert.equal(pcrText('act.release', null, 'fi'), PCR_TEXTS_FI['ui.admin.pcr.act.release']);
});
