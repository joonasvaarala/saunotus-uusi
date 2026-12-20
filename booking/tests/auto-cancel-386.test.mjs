// booking_386: asiakkaan automaattiperuutus – esikatselu, tekstit, hyvityslähetin (vain mock).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createOrderApi, RPC } from '../shop/src/order-api.js';
import { cancelViewMode, normCancelPreview, refundConfirmText, refundSuccessLines, isAutoCancelResult, refundSummaryParts } from '../shop/src/order-cancel-logic.js';
import { OT } from '../shop/src/order-texts.js';
import { autoFallbackCode, openCancelRequests, lateAttempts } from '../admin/cancel-inbox-logic.js';
import { pickAutoRefunds, isAutoCustomerRefund, AUTO_REASON_PREFIX } from '../supabase/functions/refund-dispatch/logic.ts';

const fi = OT.fi;
const money = (n) => `${Number(n).toFixed(2)} €`;
const date = (iso) => {
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : String(iso);
};

test('RPC.cancelPreview osoittaa public_cancel_preview', () => {
  assert.equal(RPC.cancelPreview, 'public_cancel_preview');
  assert.equal(RPC.requestCancel, 'public_request_cancel');
});

test('createOrderApi tarjoaa cancelPreview-kääreen (puuttuva RPC → notReady)', async () => {
  const api = createOrderApi({
    token: '11111111-2222-4333-8444-555555555555',
    mock: false,
    rpc: async (name) => { const e = new Error('could not find the function'); e.code = 'PGRST202'; e.status = 404; throw e; },
  });
  const r = await api.cancelPreview();
  assert.equal(r.ok, false);
  assert.equal(r.notReady, true);
  assert.equal(r.rpc, 'public_cancel_preview');
});

test('normCancelPreview ja cancelViewMode', () => {
  assert.equal(normCancelPreview(null), null);
  assert.deepEqual(normCancelPreview({ notReady: true }), { ok: false, notReady: true });
  assert.equal(cancelViewMode(null, { cancel_request: { status: 'open' } }), 'request_exists');
  const auto = normCancelPreview({ ok: true, mode: 'auto', hours_before: 48, refunds: { money_total: '40', gift_total: 20, gift: [{ amount: 20, code_last4: '8001', valid_to: '2027-05-30' }], partner_total: 0 } });
  assert.equal(auto.mode, 'auto');
  assert.equal(auto.refunds.money_total, 40);
  assert.equal(auto.refunds.gift[0].code_last4, '8001');
  assert.equal(cancelViewMode(auto, {}), 'auto');
  assert.equal(cancelViewMode(normCancelPreview({ ok: true, mode: 'too_late', hours_before: 48 }), {}), 'too_late');
  assert.equal(cancelViewMode(normCancelPreview({ ok: true, mode: 'request', reason: 'disabled' }), {}), 'request');
  assert.equal(cancelViewMode({ notReady: true }, { can_request_cancel: true }), 'legacy');
});

test('hyvitystekstit: vahvistus ja onnistuminen (raha, lahjakortti, kumppanisaldo, money_pending)', () => {
  const refunds = { money_total: 40, money_pending: 40, gift_total: 20, gift: [{ amount: 20, code_last4: '8001', valid_to: '2027-05-30' }], partner_total: 25, partner: [{ amount: 25, source: 'Elämyslahjat', code_masked: '1234', valid_to: '2027-06-30' }] };
  const confirm = refundConfirmText(refunds, fi, { money, date });
  assert.match(confirm, /Varaus perutaan heti/);
  assert.match(confirm, /40\.00 € alkuperäiseen maksutapaan/);
  assert.match(confirm, /20\.00 € lahjakortille …8001 \(voimassa 30\.5\.2027\)/);
  assert.match(confirm, /Elämyslahjat/);
  const lines = refundSuccessLines(refunds, fi, { money, date });
  assert.ok(lines.some((l) => /Varaus on peruttu/.test(l)));
  assert.ok(lines.some((l) => /muutaman pankkipäivän/.test(l)));
  assert.ok(lines.some((l) => /sähköpostiisi/.test(l)));
  assert.equal(isAutoCancelResult({ ok: true, auto: true }), true);
  assert.equal(isAutoCancelResult({ ok: true, request: { status: 'open' } }), false);
  assert.ok(refundSummaryParts({ partner_total: 25 }, fi, { money, date }).join(' ').includes('25.00 € jää kumppanikortin saldoksi'));
});

test('tilaussivu käyttää esikatselua ja auto-polkua (lähdekoodi)', () => {
  const js = readFileSync(new URL('../shop/src/order.js', import.meta.url), 'utf8');
  assert.match(js, /cancelPreview/);
  assert.match(js, /cancelViewMode/);
  assert.match(js, /data-testid': 'cancel-auto-submit'/);
  assert.match(js, /if \(o\.can_request_cancel == null\) return \[note, cancelForm\(\)\];/, 'vanha backend kuten ennen');
  assert.match(js, /if \(o\.cancel_closed\) return \[emailText/, 'legacy too_late säilyttää sähköpostitekstin');
  const shop = readFileSync(new URL('../shop/src/shop.js', import.meta.url), 'utf8');
  assert.match(shop, /isAutoCancelResult/);
  assert.match(shop, /cancel-auto-done/);
});

test('auto_fallback-koodit ja pyyntölista', () => {
  const list = { requests: [
    { id: 1, kind: 'cancel', status: 'open', order_no: 100, payload: { auto_fallback: 'unsupported_payment' } },
    { id: 2, kind: 'change', status: 'open', order_no: 101 },
    { id: 3, kind: 'cancel', status: 'handled', order_no: 102 },
  ], late_attempts: [{ notification_id: 9, order_no: 200, attempts: 2 }] };
  const open = openCancelRequests(list);
  assert.equal(open.length, 1);
  assert.equal(autoFallbackCode(open[0]), 'unsupported_payment');
  assert.equal(lateAttempts(list).length, 1);
  const review = readFileSync(new URL('../admin/views/review.js', import.meta.url), 'utf8');
  assert.match(review, /review-cancel_too_late/);
  assert.match(review, /Myöhästynyt peruutusyritys|cancel_too_late_title/);
  assert.match(review, /admin_list_order_requests/);
});

test('refund-dispatch valitsee tuetut verkkohyvitykset (auto, botti, henkilökunta) ja hylkää tukemattomat', () => {
  const rows = [
    { id: 1, status: 'requested', provider: 'montonio', created_by: null, reason: `${AUTO_REASON_PREFIX} (tilaus #12)` },
    { id: 2, status: 'requested', provider: 'visma_pay', created_by: null, reason: `${AUTO_REASON_PREFIX} (tilaus #13)` },
    { id: 3, status: 'requested', provider: 'montonio', created_by: 'user-1', reason: 'Hallinnan käsin luoma hyvitys' },
    { id: 4, status: 'requested', provider: 'montonio', created_by: null, reason: 'Joonas 19.12.2026: vapautunut paikka myyty' },
    { id: 5, status: 'done', provider: 'montonio', created_by: null, reason: `${AUTO_REASON_PREFIX} (tilaus #15)` },
    { id: 6, status: 'requested', provider: 'mobilepay', created_by: null, reason: `${AUTO_REASON_PREFIX} (tilaus #16)` },
    { id: 7, status: 'requested', provider: 'sumup', created_by: 'user-1', reason: 'SumUp' },
    { id: 8, status: 'requested', provider: 'montonio', provider_refund_id: 'mon-1', created_by: null, reason: 'Jo lähetetty' },
  ];
  const picked = pickAutoRefunds(rows);
  assert.deepEqual(picked.map((r) => r.id), [1, 2, 3, 4]);
  assert.equal(isAutoCustomerRefund(rows[6]), false);
  assert.equal(isAutoCustomerRefund(rows[7]), false);
});

test('refund-dispatch: processing-rivit vasta odotusajan jälkeen, needs_review ei koskaan, max 10 / ajo', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const base = { provider: 'montonio', created_by: null, reason: `${AUTO_REASON_PREFIX} (tilaus #1)` };
  const ago = (min) => new Date(now - min * 60000).toISOString();
  assert.equal(isAutoCustomerRefund({ id: 1, ...base, status: 'processing', updated_at: ago(5) }, now), false, 'alle 10 min');
  assert.equal(isAutoCustomerRefund({ id: 1, ...base, status: 'processing', updated_at: ago(11) }, now), true);
  assert.equal(isAutoCustomerRefund({ id: 1, ...base, status: 'processing', provider_refund_id: 'uuid-1', updated_at: ago(60) }, now), false, 'Montonio jo lähetetty');
  assert.equal(isAutoCustomerRefund({ id: 1, ...base, status: 'processing', provider_status: 'awaiting_settlement', updated_at: ago(60) }, now), false, 'selvitys odottaa 12 h');
  assert.equal(isAutoCustomerRefund({ id: 1, ...base, status: 'processing', provider_status: 'awaiting_settlement', updated_at: ago(13 * 60) }, now), true);
  assert.equal(isAutoCustomerRefund({ id: 1, ...base, status: 'requested', provider_status: 'needs_review' }, now), false);
  assert.equal(isAutoCustomerRefund({ id: 1, ...base, status: 'processing' }, now), false, 'ei updated_at → ei');
  const many = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, ...base, status: 'requested' }));
  assert.equal(pickAutoRefunds(many, now).length, 10);
});

test('refund-dispatch index.ts: Visma-tilan avain on vismapay, haku kattaa kaikki tuettujen palvelujen requested/processing-rivit', () => {
  const ix = readFileSync(new URL('../supabase/functions/refund-dispatch/index.ts', import.meta.url), 'utf8');
  assert.match(ix, /"vismapay"/);
  assert.doesNotMatch(ix, /readMode\("visma_pay"\)/);
  assert.match(ix, /\.in\("provider", \["montonio", "visma_pay"\]\)/);
  assert.doesNotMatch(ix, /\.is\("created_by", null\)/, 'ei rajata pelkkään created_by IS NULL');
  assert.doesNotMatch(ix, /\.like\("reason", "Asiakkaan peruutus verkossa%"\)/, 'ei rajata pelkkään automaattiperuutuksen syyhyn');
  assert.doesNotMatch(ix, /cron\.schedule|customer_auto_cancel_enabled/, 'ei cronia eikä lipun käsittelyä');
});
