// booking_396 / kuorman kevennys 9.12.2026: hoitojen saatavuushaku (public_treatment_availability) tasataan tänään-päivästä alkaviin 7 pv lohkoihin,
// puuttuvat vierekkäiset lohkot haetaan kahden lohkon kutsuina ja valmiit vastaukset säilyvät sessionStoragessa TTL:n ajan.
// Tulos on sama kuin ennen: rivit rajataan aina pyydettyyn väliin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(new URL('..', import.meta.url).pathname);
const tmp = join(mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'hoitolohko-')), 'shop');
cpSync(join(root, 'shop/src'), tmp, { recursive: true });
writeFileSync(join(tmp, 'sb.js'), `export class ApiError extends Error {}
export async function rpc(name, a) { return globalThis.__RPC(name, a); }
`);
// sessionStorage-mock (moduuli lukee tallennetut vastaukset latautuessaan)
const mem = new Map();
globalThis.sessionStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
let gen = 0;
const load = () => import(`${pathToFileURL(join(tmp, 'treatments.js')).href}?v=${++gen}`);
const T = await load();

const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
const add = (ds, n) => { const d = new Date(`${ds}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const p = (id) => ({ id, duration_minutes: 60 });
// palvelin: yksi vapaa aika joka päivälle välillä, ei menneisyyttä (kuten _treatment_availability_core)
const server = (calls) => async (name, a) => {
  calls.push([a.p_product_id, a.p_from, a.p_to]);
  assert.ok(a.p_to >= a.p_from && Math.round((Date.parse(a.p_to) - Date.parse(a.p_from)) / 864e5) <= 14, 'enintään 14 pv väli');
  const out = [];
  for (let d = a.p_from < today ? today : a.p_from; d <= a.p_to; d = add(d, 1)) out.push({ product_id: a.p_product_id, session_date: d, starts_at: `${d}T14:00:00Z`, ends_at: `${d}T15:00:00Z`, status: 'available', total: 50 });
  return out;
};
const days = (m) => [...m.keys()];
const range = (a, b) => { const o = []; for (let d = a; d <= b; d = add(d, 1)) o.push(d); return o; };

test('blockOf: 7 pv lohkot alkavat tästä päivästä (sama jako kuin etusivun viikko-ohjelmassa)', () => {
  assert.deepEqual(T.blockOf(today, today), [today, add(today, 6)]);
  assert.deepEqual(T.blockOf(add(today, 6), today), [today, add(today, 6)]);
  assert.deepEqual(T.blockOf(add(today, 7), today), [add(today, 7), add(today, 13)]);
  assert.deepEqual(T.blockOf(add(today, 20), today), [add(today, 14), add(today, 20)]);
});

test('päivänäkymä: saman viikon päivät eivät hae uudelleen; etusivun viikko jakaa saman haun', async () => {
  const calls = []; globalThis.__RPC = server(calls); T.clearCache();
  // etusivun viikko-ohjelma: tänään … +6
  assert.deepEqual(days(await T.loadAvailability(p(10), 1, today, add(today, 6))), range(today, add(today, 6)));
  // päivänäkymä: valitun päivän lohko (shop.js fillTreatments), päivät 0…6 → ei uusia hakuja
  for (let i = 0; i < 7; i++) {
    const [bs, be] = T.blockOf(add(today, i), today);
    const m = await T.loadAvailability(p(10), 1, bs, be);
    assert.equal(m.get(add(today, i)).length, 1);
  }
  // maksusivu: yksi päivä lohkon sisältä → välimuisti
  assert.deepEqual(days(await T.loadAvailability(p(10), 1, add(today, 3), add(today, 3))), [add(today, 3)]);
  assert.deepEqual(calls, [[10, today, add(today, 6)]]);
});

test('kahden viikon väli = yksi kutsu (2 lohkoa); osittain välimuistissa → vain puuttuva lohko', async () => {
  const calls = []; globalThis.__RPC = server(calls); T.clearCache();
  const m = await T.loadAvailability(p(11), 1, add(today, 2), add(today, 12));
  assert.deepEqual(days(m), range(add(today, 2), add(today, 12)), 'rivit rajattu pyydettyyn väliin');
  assert.deepEqual(calls, [[11, today, add(today, 13)]]);
  calls.length = 0;
  const m2 = await T.loadAvailability(p(11), 1, add(today, 10), add(today, 20));
  assert.deepEqual(days(m2), range(add(today, 10), add(today, 20)));
  assert.deepEqual(calls, [[11, add(today, 14), add(today, 20)]]);
});

test('tulos on sama kuin palvelimen suora vastaus pyydetylle välille', async () => {
  const calls = []; globalThis.__RPC = server(calls); T.clearCache();
  const want = await server([])('x', { p_product_id: 12, p_from: add(today, 4), p_to: add(today, 9) });
  const m = await T.loadAvailability(p(12), 2, add(today, 4), add(today, 9));
  assert.deepEqual([...m.entries()].map(([d, l]) => [d, l.map((s) => s.start)]), want.map((r) => [r.session_date, [r.starts_at]]));
});

test('sessionStorage: valmis vastaus säilyy sivulatauksen yli TTL:n ajan, clearCache (varaus) tyhjentää', async () => {
  const calls = []; globalThis.__RPC = server(calls); T.clearCache();
  await T.loadAvailability(p(10), 1, today, add(today, 6));
  assert.equal(calls.length, 1);
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(mem.get('saunotus.treatAvail.v1'), 'tallennettu');
  const T2 = await load();   // "uusi sivu"
  await T2.loadAvailability(p(10), 1, add(today, 1), add(today, 1));
  await T2.loadAvailability(p(10), 1, today, add(today, 6));
  assert.equal(calls.length, 1, 'ei uutta hakua uudella sivulla');
  // vanhentunut tallenne ei kelpaa
  const s = JSON.parse(mem.get('saunotus.treatAvail.v1'));
  for (const k of Object.keys(s)) s[k].at -= T2.POLICY.cacheMs + 1;
  mem.set('saunotus.treatAvail.v1', JSON.stringify(s));
  const T3 = await load();
  await T3.loadAvailability(p(10), 1, today, add(today, 6));
  assert.equal(calls.length, 2, 'vanhentunut → uusi haku');
  T3.clearCache();
  assert.equal(mem.has('saunotus.treatAvail.v1'), false);
});

test('virhe ei jää välimuistiin eikä tallenteeseen', async () => {
  let n = 0;
  globalThis.__RPC = async (name, a) => { if (++n === 1) { const e = new Error('x'); e.code = 'rate_limited'; throw e; } return server([])(name, a); };
  T.clearCache();
  await assert.rejects(T.loadAvailability(p(10), 1, today, add(today, 6)));
  assert.equal(mem.has('saunotus.treatAvail.v1'), false);
  const m = await T.loadAvailability(p(10), 1, today, add(today, 6));
  assert.equal(m.size, 7);
  assert.equal(n, 2);
});

test('päivänäkymä (shop.js) hakee valitun päivän lohkon, ei liukuvaa 14 pv ikkunaa', () => {
  const s = readFileSync(join(root, 'shop/src/shop.js'), 'utf8');
  assert.match(s, /treatmentBlockOf\(ds < today \? today : ds, today\)/);
  assert.ok(!/const end = addDays\(ds, 13\);/.test(s));
});
