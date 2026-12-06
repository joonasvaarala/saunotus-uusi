// node --test: refund-dispatch ilman maksupalvelukutsuja (process* injektoidaan).
import test from 'node:test';
import assert from 'node:assert/strict';

let handleMod = null;
try { handleMod = await import('../supabase/functions/refund-dispatch/handler.ts'); } catch (e) {
  if (!/ERR_UNKNOWN_FILE_EXTENSION|Unknown file extension/.test(String(e?.code || e))) throw e;
}
const skip = handleMod ? false : 'Node ei tue .ts-tuontia (tarvitaan Node >= 22.18)';

const secretOk = (ok) => ({
  rpc: async (fn, args) => {
    if (fn === '_cron_secret_ok') return { data: args?.p_secret === 'secret' && ok, error: null };
    throw new Error(`unexpected rpc ${fn}`);
  },
  listRequested: async () => [],
});

test('refund-dispatch: väärä metodi ja ilman salaisuutta', { skip }, async () => {
  const { handle } = handleMod;
  const db = secretOk(true);
  const unauth = await handle(new Request('http://x', { method: 'POST' }), { db, env: { get: () => undefined } });
  assert.equal(unauth.status, 401);
  const method = await handle(new Request('http://x', { method: 'GET' }), { db, env: { get: () => undefined } });
  assert.equal(method.status, 405);
});

test('refund-dispatch: valitsee auto-rivit, kutsuu claim+käsittelijää, ei koske henkilökunnan riveihin', { skip }, async () => {
  const { handle } = handleMod;
  const calls = [];
  const claimed = [];
  const db = {
    rpc: async (fn, args) => {
      calls.push([fn, args]);
      if (fn === '_cron_secret_ok') return { data: args?.p_secret === 'secret', error: null };
      if (fn === 'montonio_refund_claim' || fn === 'vismapay_refund_claim') {
        claimed.push([fn, args.p_refund_id]);
        return { data: { claimed: [{ refund_id: args.p_refund_id }] }, error: null };
      }
      throw new Error(fn);
    },
    mode: async () => 'test',
    listRequested: async () => ([
      { id: 11, status: 'requested', provider: 'montonio', created_by: null, reason: 'Asiakkaan peruutus verkossa (tilaus #1)' },
      { id: 12, status: 'requested', provider: 'visma_pay', created_by: null, reason: 'Asiakkaan peruutus verkossa (tilaus #2)' },
      { id: 13, status: 'requested', provider: 'montonio', created_by: 'staff', reason: 'Asiakkaan peruutus verkossa (tilaus #3)' },
    ]),
  };
  const processMontonio = async (row) => { calls.push(['montonio', row.refund_id]); return { result: 'pending' }; };
  const processVisma = async (row) => { calls.push(['visma', row.refund_id]); return { result: 'done' }; };
  const res = await handle(new Request('http://x', { method: 'POST', headers: { 'x-sync-secret': 'secret' } }), {
    db, env: { get: () => undefined }, processMontonio, processVisma,
    fetch: async () => { throw new Error('oikeaa maksupalvelua ei saa kutsua testissä'); },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.claimed, 2);
  assert.deepEqual(body.processed.map((p) => [p.refund_id, p.result]), [[11, 'pending'], [12, 'done']]);
  assert.deepEqual(claimed, [['montonio_refund_claim', 11], ['vismapay_refund_claim', 12]]);
  assert.ok(!calls.some((c) => c[1] === 13 || (Array.isArray(c) && c[1]?.p_refund_id === 13)));
});

test('refund-dispatch: mode=off ei kutsu käsittelijää', { skip }, async () => {
  const { handle } = handleMod;
  let processed = false;
  const db = {
    rpc: async (fn, args) => fn === '_cron_secret_ok' ? { data: true, error: null } : { data: { claimed: [] }, error: null },
    mode: async () => 'off',
    listRequested: async () => ([{ id: 1, status: 'requested', provider: 'montonio', created_by: null, reason: 'Asiakkaan peruutus verkossa (tilaus #1)' }]),
  };
  const res = await handle(new Request('http://x', { method: 'POST', headers: { 'x-sync-secret': 'secret' } }), {
    db, env: { get: () => undefined }, processMontonio: async () => { processed = true; return { result: 'done' }; },
  });
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.processed[0].result, 'off');
  assert.equal(processed, false);
});
