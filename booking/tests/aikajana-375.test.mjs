// UX-vaihe 3 / osa 15 (HALL-KALENTERI-02): päivän resurssiaikajana ja siirto vetämällä. Ei migraatiota (olemassa olevat RPC:t).
// Ei verkkoa eikä tietokantaa; mikään ei lähetä viestiä, tee hyvitystä tai käännä kytkimiä. Tiedostonimessä 375 = osan 15 testi (numero ei ole migraatio).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as L from '../admin/day-timeline-logic.js';
import { DTL_TEXTS_FI, DTL_PREFIX, dtlText } from '../admin/day-timeline-texts.js';
import { createTimelineApi } from '../admin/day-timeline-api.js';
import { clockIso } from '../admin/day-logic.js';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, '..', rel), 'utf8');

// Sama kevyt DOM kuin osan 14 testissä (tiedostosta poimittu), lisättynä geometria ja osoitinmetodit.
const domSrcAll = readFileSync(join(root, 'tests/asiakkaat-tagit-374.test.mjs'), 'utf8');
const d0 = domSrcAll.indexOf('function installDom() {'), d1 = domSrcAll.indexOf('\n\n// Koko booking-puu');
assert.ok(d0 >= 0 && d1 > d0, 'installDom löytyy');
const dom = new Function(`${domSrcAll.slice(d0, d1)}\nreturn installDom();`)();
const ElProto = Object.getPrototypeOf(document.createElement('div'));
ElProto.getBoundingClientRect = function rect() { const i = Number(this.attrs?.['data-test-i'] ?? -1); return i < 0 ? { left: 0, right: 0, top: 0, bottom: 0 } : { left: i * 200, right: i * 200 + 200, top: 0, bottom: 800 }; };
ElProto.setPointerCapture = function setPointerCapture() {}; ElProto.releasePointerCapture = function releasePointerCapture() {};
// Selain muuttaa replaceChildren-kutsun null-lapset tekstiksi "null"; kevyt DOM jäljittelee sitä, jotta virhe näkyy testissä.
ElProto.replaceChildren = function replaceChildren(...xs) { this.children = []; for (const x of xs) { const n = x && x.nodeType ? x : { nodeType: 3, data: String(x), parent: null, get textContent() { return this.data; } }; n.parent = this; this.children.push(n); } };
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
let wide = true;
globalThis.matchMedia = () => ({ matches: wide, addEventListener() {} });

const base = mkdtempSync(join(tmpdir(), 'aikajana-'));
const bk = join(base, 'booking');
for (const d of ['admin', 'shop', 'shared']) cpSync(join(root, d), join(bk, d), { recursive: true });
cpSync(join(root, 'shared/sb.js'), join(bk, 'admin/sb.js'));
const imp = (rel) => import(pathToFileURL(join(bk, rel)).href);
const V = await imp('admin/views/day-timeline.js');
const MOCK = await imp('admin/options-mock.js');
const SB = await imp('admin/sb.js');
const text = (el) => el.textContent.replace(/\s+/g, ' ');
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const q = (el, id) => el.querySelector(`[data-testid="${id}"]`);
const qa = (el, id) => el.querySelectorAll(`[data-testid="${id}"]`);
const fire = (el, type, extra = {}) => { for (const f of el.listeners[type] || []) f({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...extra }); };
const click = (el) => fire(el, 'click');
const mount = (node) => { dom.body.replaceChildren(node); return node; };

const DATE = '2026-10-17';
const S = L.dayStartMs(DATE, clockIso);
const iso = (hh, mm = 0) => new Date(S + (hh * 60 + mm) * 60000).toISOString();
const can = (p) => ['bookings.manage', 'bookings.override'].includes(p);
const canStaff = (p) => p === 'bookings.manage';
const RES = [
  { code: 'savusauna', name: 'Savusauna', kind: 'space', active: true }, { code: 'rauni', name: 'Hoitosauna Rauni', kind: 'space', active: true },
  { code: 'lovi', name: 'Hoitosauna Lovi', kind: 'space', active: true }, { code: 'ei_resurssia', name: 'Ei resurssia', kind: 'space', active: true },
  { code: 'perinnesaunotus_ryhma', name: 'Ryhmä', kind: 'space', active: true }, { code: 'yleinen_arki', name: 'Pooli', kind: 'capacity_pool', active: true },
  { code: 'saunottaja', name: 'Saunottaja', kind: 'person', active: true }, { code: 'laura', name: 'Laura', kind: 'person', active: true },
];
const res = (id, extra = {}) => ({ reservation_id: id, order_id: 5000 + id, order_no: 1000 + id, customer_id: id, customer_name: `Asiakas ${id}`, status: 'confirmed', persons: 1, product_id: 10, product_name: 'Saunahoito', mode: 'exclusive',
  starts_at: iso(16), ends_at: iso(17), space_code: 'rauni', rule_id: null, legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(16), ends_at: iso(17), persons: 1 }], ...extra });
const shiftRes = (id, extra = {}) => res(id, { product_id: 3, product_name: 'Yleinen saunavuoro', mode: 'shared', space_code: 'savusauna', rule_id: 9001, starts_at: iso(18), ends_at: iso(20), legs: [], persons: 2, ...extra });
const SESSIONS = [
  { rule_id: 9003, product_id: 3, label: 'Iltapäivä', mode: 'shared', starts_at: iso(15), ends_at: iso(17), status: 'available', remaining: 8 },
  { rule_id: 9001, product_id: 3, label: 'Ilta', mode: 'shared', starts_at: iso(18), ends_at: iso(20), status: 'full', remaining: 0 },
  { rule_id: 9005, product_id: 3, label: 'Suljettu', mode: 'shared', starts_at: iso(21), ends_at: iso(22), status: 'closed', remaining: 0 },
];

// ---------- Logiikka ----------
test('sarakkeet: Savusauna, Rauni, Lovi järjestyksessä; virtuaaliset tilat ja poolit piilossa; saunottajat vain jos legejä', () => {
  const rows = [res(1), shiftRes(2)];
  assert.deepEqual(L.timelineColumns({ resources: RES, reservations: rows }).map((c) => c.code), ['savusauna', 'rauni', 'lovi']);
  const withTherapist = [res(1, { legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(16), ends_at: iso(17) }, { role: 'therapist', resource_code: 'laura', starts_at: iso(16), ends_at: iso(17) }] })];
  const cols = L.timelineColumns({ resources: RES, reservations: withTherapist });
  assert.deepEqual(cols.map((c) => `${c.code}:${c.kind}`), ['savusauna:space', 'rauni:space', 'lovi:space', 'laura:person']);
  const virt = L.timelineColumns({ resources: RES, reservations: [res(3, { space_code: 'ei_resurssia', legs: [] })] });
  assert.ok(virt.some((c) => c.code === 'ei_resurssia'), 'virtuaalinen tila näkyy, jos sillä on varaus');
  const unknown = L.timelineColumns({ resources: [], reservations: [res(4, { space_code: 'uusi_tila', legs: [] })] });
  assert.deepEqual(unknown.map((c) => c.code), ['uusi_tila']);
  const cancelled = L.timelineColumns({ resources: RES, reservations: [res(5, { status: 'cancelled', legs: [{ role: 'therapist', resource_code: 'laura', starts_at: iso(16), ends_at: iso(17) }] })] });
  assert.ok(!cancelled.some((c) => c.code === 'laura'), 'peruttu ei tuo saunottajasaraketta');
});

test('laatat: legit sarakkeisiin, saunottajan osuus omalle sarakkeelle, vedettävä vain vahvistettu yhden tilan varaus oikeudella', () => {
  const multi = res(2, { legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(15), ends_at: iso(16) }, { role: 'space', resource_code: 'lovi', starts_at: iso(16), ends_at: iso(17) }] });
  const t = L.buildTiles({ reservations: [res(1, { legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(16), ends_at: iso(17), persons: 1 }, { role: 'therapist', resource_code: 'laura', starts_at: iso(16), ends_at: iso(17), persons: 1, skill: 'laura' }] }),
    multi, res(3, { status: 'pending' }), res(4, { status: 'cancelled' }), res(5, { status: 'completed' }), shiftRes(6)], startMs: S, can: canStaff });
  assert.equal(t.filter((x) => x.resId === 4).length, 0, 'peruttu ei näy');
  const byKey = (k) => t.find((x) => x.key === k);
  assert.equal(byKey('s1-0').movable, true);
  assert.equal(byKey('t1-0').kind, 'therapist'); assert.equal(byKey('t1-0').movable, false); assert.equal(byKey('t1-0').col, 'laura'); assert.equal(byKey('t1-0').lock, 'therapist');
  assert.equal(byKey('s2-0').movable, false); assert.equal(byKey('s2-0').lock, 'multi'); assert.equal(byKey('s2-1').col, 'lovi');
  assert.equal(byKey('s3-0').lock, 'status'); assert.equal(byKey('s5-0').lock, 'status');
  assert.equal(byKey('s6-0').movable, true); assert.equal(byKey('s6-0').col, 'savusauna'); assert.equal(byKey('s6-0').startMin, 18 * 60);
  const none = L.buildTiles({ reservations: [res(1)], startMs: S, can: () => false });
  assert.equal(none[0].movable, false); assert.equal(none[0].lock, 'permission');
  assert.equal(L.buildTiles({ reservations: [res(7, { starts_at: iso(17), ends_at: iso(16), legs: [] })], startMs: S, can }).length, 0, 'negatiivinen kesto jää pois');
});

test('kaistat: päällekkäiset jaetaan, erilliset eivät; yksityinen päällekkäisyys merkitään ristiriidaksi, jaettu vuoro ei', () => {
  const tiles = L.layoutLanes(L.buildTiles({ reservations: [
    res(1, { starts_at: iso(16), ends_at: iso(17), legs: [] }), res(2, { starts_at: iso(16, 30), ends_at: iso(17, 30), legs: [] }), res(3, { starts_at: iso(18), ends_at: iso(19), legs: [] }),
    shiftRes(4), shiftRes(5), shiftRes(6),
  ], startMs: S, can }));
  const t = (id) => tiles.find((x) => x.resId === id);
  assert.deepEqual([t(1).lane, t(1).lanes, t(2).lane, t(2).lanes], [0, 2, 1, 2]);
  assert.deepEqual([t(3).lane, t(3).lanes], [0, 1], 'yksin oleva tiivistyy täyteen leveyteen');
  assert.ok(t(1).conflict && t(2).conflict && !t(3).conflict, 'exclusive-päällekkäisyys on ristiriita');
  assert.deepEqual([4, 5, 6].map((id) => t(id).lanes), [3, 3, 3]);
  assert.ok([4, 5, 6].every((id) => !t(id).conflict), 'sama jaettu vuoro on sallittu');
  const mixed = L.layoutLanes(L.buildTiles({ reservations: [shiftRes(7), shiftRes(8, { mode: 'exclusive', space_code: 'savusauna' })], startMs: S, can }));
  assert.ok(mixed.every((x) => x.conflict), 'yksityinen jaetun vuoron päällä on ristiriita');
});

test('vuorokaistat ja sulut: sarake varausten tilasta, muuten Savusauna; suljettu vuoro piilossa; aikaväli laajenee tasatunneille', () => {
  const rows = [shiftRes(1), res(2, { rule_id: 9003, space_code: 'rauni', legs: [] })];
  const cols = L.timelineColumns({ resources: RES, reservations: rows });
  const bands = L.sessionBands({ sessions: SESSIONS, reservations: rows, columns: cols, startMs: S });
  assert.deepEqual(bands.map((b) => [b.ruleId, b.col]), [[9003, 'rauni'], [9001, 'savusauna']]);
  const blocks = L.blockBands({ blocks: [{ resource_code: 'lovi', starts_at: iso(6, 30), ends_at: iso(9), reason: 'Huolto' }, { resource_code: null, starts_at: iso(1), ends_at: iso(2) }], startMs: S });
  assert.equal(blocks.length, 1);
  const tiles = L.buildTiles({ reservations: [res(3, { starts_at: iso(23), ends_at: iso(23, 45), legs: [] })], startMs: S, can });
  assert.deepEqual(L.timeRange({ tiles: [], bands: [], blocks: [] }), { from: 480, to: 1320 });
  assert.deepEqual(L.timeRange({ tiles, bands, blocks }), { from: 390 - 30, to: 1440 }, 'sulku 6.30 → 6.00; 23.45 → 24.00');
  assert.deepEqual(L.timeRange({ tiles: [{ startMin: 0, endMin: 1500 }] }), { from: 0, to: 1440 }, 'rajattu vuorokauteen');
});

test('vetokohde: napautus 5 min, rajaus näkyvälle alueelle, sarake osoittimen x-koordinaatista', () => {
  const range = { from: 480, to: 1320 };
  assert.equal(L.snap(962), 960); assert.equal(L.snap(963), 965);
  assert.equal(L.targetMinute({ startMin: 960, endMin: 1020, dyPx: 13, range }), 975);
  assert.equal(L.targetMinute({ startMin: 960, endMin: 1020, dyPx: -2000, range }), 480);
  assert.equal(L.targetMinute({ startMin: 960, endMin: 1020, dyPx: 5000, range }), 1260, 'loppu ei ylitä aluetta');
  assert.equal(L.targetMinute({ startMin: 960, endMin: 1020, dyPx: 30, pxPerMin: 2, range }), 975);
  const rects = [{ code: 'a', left: 0, right: 100 }, { code: 'b', left: 100, right: 200 }];
  assert.equal(L.columnAt(99.9, rects), 'a'); assert.equal(L.columnAt(100, rects), 'b'); assert.equal(L.columnAt(200, rects), null); assert.equal(L.columnAt(-1, rects), null);
  assert.equal(L.hhmm(965), '16:05'); assert.equal(L.hhmm(1440), '00:00');
});

const world = (reservations, sessions = SESSIONS, extra = {}) => {
  const columns = L.timelineColumns({ resources: RES, reservations });
  const tiles = L.layoutLanes(L.buildTiles({ reservations, startMs: S, can: extra.can || can }));
  const bands = L.sessionBands({ sessions, reservations, columns, startMs: S });
  const ctx = { date: DATE, startMs: S, bands, can: extra.can || can, columns, tiles };
  return { columns, tiles, bands, ctx, tile: (id) => tiles.find((x) => x.resId === id && x.kind === 'space') };
};

test('siirtoehdotus, vuoromalli: toiseen vuoroon (sama tuote) → session; oma kellonaika → time; tilan vaihto ja ei-muutos estetään', () => {
  const w = world([shiftRes(1, { starts_at: iso(18), ends_at: iso(20) }), res(2)]);
  const t = w.tile(1);
  const toAfternoon = L.proposeMove(t, { col: 'savusauna', startMin: 15 * 60 + 30 }, w.ctx);
  assert.equal(toAfternoon.kind, 'session'); assert.equal(toAfternoon.rule_id, 9003); assert.equal(toAfternoon.date, DATE);
  assert.deepEqual(toAfternoon.to, { col: 'savusauna', startMin: 15 * 60, endMin: 17 * 60 }, 'laatta asettuu vuoron aikaan');
  assert.equal(L.proposeMove(t, { col: 'savusauna', startMin: 18 * 60 + 5 }, w.ctx).reason, 'no_change', 'sama vuoro, pieni heilahdus');
  assert.equal(L.proposeMove(t, { col: 'savusauna', startMin: 18 * 60 }, w.ctx).reason, 'no_change');
  const custom = L.proposeMove(t, { col: 'savusauna', startMin: 21 * 60 }, w.ctx);
  assert.equal(custom.kind, 'time'); assert.equal(custom.rule_id, 9001);
  assert.equal(custom.start, iso(21)); assert.equal(custom.end, iso(23), 'kesto säilyy');
  assert.equal(L.proposeMove(t, { col: 'rauni', startMin: 18 * 60 }, w.ctx).reason, 'shift_space_fixed');
  assert.equal(L.proposeMove(t, { col: null, startMin: 0 }, w.ctx).reason, 'no_target');
  assert.equal(L.proposeMove({ ...t, movable: false, lock: 'status' }, { col: 'savusauna', startMin: 900 }, w.ctx).reason, 'locked_status');
  assert.equal(L.proposeMove(null, { col: 'x' }, w.ctx).reason, 'locked_unknown');
  const other = world([shiftRes(3, { product_id: 8 })]).tile(3);
  assert.equal(L.proposeMove(other, { col: 'savusauna', startMin: 15 * 60 + 30 }, world([shiftRes(3, { product_id: 8 })]).ctx).kind, 'time', 'toisen tuotteen vuoroon ei siirrytä');
});

test('siirtoehdotus, resurssivaraus: vain tilan vaihto Rauni ↔ Lovi, aikaa ei voi vetää; usean hengen ei Laviin; päällekkäinen kohde merkitään', () => {
  const w = world([res(1), res(2, { space_code: 'lovi', legs: [{ role: 'space', resource_code: 'lovi', starts_at: iso(16), ends_at: iso(17), persons: 1 }] }), res(3, { persons: 2, starts_at: iso(10), ends_at: iso(11), legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(10), ends_at: iso(11), persons: 2 }] }),
    res(4, { starts_at: iso(12), ends_at: iso(13), legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(12), ends_at: iso(13), persons: 1 }] })]);
  assert.equal(L.proposeMove(w.tile(4), { col: 'lovi', startMin: 12 * 60 }, w.ctx).kind, 'space');
  assert.equal(L.proposeMove(w.tile(4), { col: 'lovi', startMin: 12 * 60 }, w.ctx).to_code, 'lovi');
  assert.equal(L.proposeMove(w.tile(4), { col: 'lovi', startMin: 12 * 60 }, w.ctx).clash, false);
  assert.equal(L.proposeMove(w.tile(1), { col: 'lovi', startMin: 16 * 60 }, w.ctx).clash, true, 'Lovessa on jo varaus samaan aikaan');
  assert.equal(L.proposeMove(w.tile(2), { col: 'rauni', startMin: 16 * 60 }, w.ctx).clash, true);
  assert.equal(L.proposeMove(w.tile(3), { col: 'lovi', startMin: 10 * 60 }, w.ctx).reason, 'space_not_allowed', 'kaksi henkeä ei mahdu Laviin');
  assert.equal(L.proposeMove(w.tile(4), { col: 'rauni', startMin: 14 * 60 }, w.ctx).reason, 'resource_time_fixed');
  assert.equal(L.proposeMove(w.tile(4), { col: 'rauni', startMin: 12 * 60 }, w.ctx).reason, 'no_change');
  assert.equal(L.proposeMove(w.tile(4), { col: 'savusauna', startMin: 12 * 60 }, w.ctx).reason, 'space_not_allowed');
  assert.equal(L.proposeMove(w.tile(4), { col: 'laura', startMin: 12 * 60 }, { ...w.ctx, columns: [...w.columns, { code: 'laura', kind: 'person' }] }).reason, 'not_a_space');
  assert.deepEqual(L.dropColumns(w.tile(4), { columns: w.columns, can }), ['rauni', 'lovi']);
  assert.deepEqual(L.dropColumns(w.tile(3), { columns: w.columns, can }), ['rauni', ...[]].slice(0, 1).concat(L.dropColumns(w.tile(3), { columns: w.columns, can }).slice(1)).slice(0, 1) , 'kaksi henkeä: vain oma sarake');
  const shiftTile = world([shiftRes(9)]).tile(9);
  assert.deepEqual(L.dropColumns(shiftTile, { columns: w.columns, can }), ['savusauna']);
  assert.deepEqual(L.dropColumns({ ...shiftTile, movable: false }, { columns: w.columns, can }), []);
  const staffOnly = world([res(4)], SESSIONS, { can: () => false });
  assert.equal(L.proposeMove(staffOnly.tile(4), { col: 'lovi', startMin: 960 }, staffOnly.ctx).reason, 'locked_permission');
});

test('RPC-argumentit: ei viestiä, ei hyvitystä; esikatselu sulkee varauksen pois; hintavertailu estää hinnanmuutoksen', () => {
  const tile = { resId: 7, persons: 3 };
  const s = { kind: 'session', rule_id: 9003, date: DATE };
  const tm = { kind: 'time', rule_id: 9001, date: DATE, start: iso(21), end: iso(23) };
  assert.deepEqual(L.previewArgs(tile, s), { p_kind: 'shift', p_rule_id: 9003, p_date: DATE, p_persons: 3, p_start: null, p_end: null, p_exclude_reservation: 7 });
  assert.deepEqual(L.previewArgs(tile, tm), { p_kind: 'shift', p_rule_id: 9001, p_date: DATE, p_persons: 3, p_start: iso(21), p_end: iso(23), p_exclude_reservation: 7 });
  assert.deepEqual(L.changeArgs(tile, s), { p_reservation_id: 7, p_persons: null, p_rule_id: 9003, p_date: DATE, p_allow_overbook: false, p_allow_off_schedule: false });
  assert.deepEqual(L.changeArgs(tile, tm, { allowOff: true }), { p_reservation_id: 7, p_persons: null, p_rule_id: 9001, p_date: DATE, p_start: iso(21), p_end: iso(23), p_allow_overbook: false, p_allow_off_schedule: true });
  for (const a of [L.changeArgs(tile, s), L.changeArgs(tile, tm, { allowOff: true, allowOverbook: true })]) for (const k of ['p_notify', 'p_refund_amount', 'p_refund_reason']) assert.ok(!(k in a), `${k} ei kuulu argumentteihin`);
  assert.deepEqual(L.priceArgs(tile, tm), { p_reservation_id: 7, p_rule_id: 9001, p_date: DATE, p_persons: null, p_start: iso(21) });
  assert.deepEqual(L.priceVerdict({ ok: true, diff: 0, old_total: 36, new_total: 36 }), { ok: true, reason: null, diff: 0, oldTotal: 36, newTotal: 36 });
  assert.equal(L.priceVerdict({ ok: true, diff: 2, old_total: 36, new_total: 38 }).reason, 'changes');
  assert.equal(L.priceVerdict({ ok: true, diff: -5, old_total: 36, new_total: 31 }).reason, 'changes');
  assert.equal(L.priceVerdict({ ok: true, diff: 0.001, old_total: 36, new_total: 36 }).ok, true, 'alle sentin kynnys on pyöristystä');
  for (const bad of [null, undefined, { ok: false }]) assert.deepEqual(L.priceVerdict(bad), { ok: false, reason: 'unknown' });
  assert.deepEqual(L.previewNotices({ overbook: [{ code: 'capacity_exceeded', used: 12, capacity: 10 }], off_schedule: [{ code: 'outside_hours' }], conflict: [{ code: 'space_busy' }] }).map((n) => `${n.kind}:${n.code}`), ['overbook:capacity_exceeded', 'off:outside_hours', 'conflict:space_busy']);
  assert.deepEqual(L.previewNotices(null), []);
});

test('näkymän valinta: puhelimessa aina lista; muuten tallennettu valinta, oletus lista; nykyhetken viiva vain tälle päivälle', () => {
  assert.equal(L.chooseViewMode('timeline', false), 'list');
  assert.equal(L.chooseViewMode('timeline', true), 'timeline');
  assert.equal(L.chooseViewMode(null, true), 'list'); assert.equal(L.chooseViewMode('outo', true), 'list');
  assert.equal(L.TIMELINE_MIN_WIDTH, 820);
  assert.equal(L.nowMinute(DATE, DATE, new Date(S + 14 * 3600000 + 5 * 60000), S), 14 * 60 + 5);
  assert.equal(L.nowMinute(DATE, '2026-10-18', new Date(S), S), null);
});

// ---------- API ----------
test('API: tarkistus kutsuu vain esikatseluja (luku); siirrot ilman p_notify/p_refund; tilan vaihto syyllä', async () => {
  const calls = [];
  const rpc = async (fn, args) => { calls.push([fn, args]); if (fn === 'admin_preview_booking_limits') return { ok: true, overbook: [], off_schedule: [{ code: 'outside_hours' }], conflict: [] }; if (fn === 'admin_change_booking_preview') return { ok: true, diff: 0, old_total: 36, new_total: 36 }; return { ok: true }; };
  const api = createTimelineApi(rpc);
  const tile = { resId: 7, persons: 2 }; const tm = { kind: 'time', rule_id: 9001, date: DATE, start: iso(21), end: iso(23) };
  const chk = await api.checkShift(tile, tm);
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['admin_change_booking_preview', 'admin_preview_booking_limits']);
  assert.equal(chk.price.ok, true); assert.equal(chk.notices[0].code, 'outside_hours'); assert.equal(chk.blockedCode, null);
  calls.length = 0;
  await api.moveShift(tile, tm, { allowOff: true });
  await api.moveSpace({ resId: 8 }, { to_code: 'lovi' }, '  tilan vaihto  ');
  await api.moveSpace({ resId: 8 }, { to_code: 'rauni' }, '   ');
  assert.deepEqual(calls.map((c) => c[0]), ['admin_change_booking', 'admin_move_reservation_space', 'admin_move_reservation_space']);
  assert.deepEqual(calls[1][1], { p_reservation_id: 8, p_space_code: 'lovi', p_reason: 'tilan vaihto' });
  assert.equal(calls[2][1].p_reason, null);
  assert.ok(!('p_notify' in calls[0][1]) && !('p_refund_amount' in calls[0][1]));
  // esikatselun hinta puuttuu → ei tiedetä → estetään; esikatselu ei löydä sääntöä → estetään
  const unknown = createTimelineApi(async (fn) => { if (fn === 'admin_change_booking_preview') throw new Error('x'); return { ok: true, overbook: [], off_schedule: [], conflict: [] }; });
  assert.equal((await unknown.checkShift(tile, tm)).price.ok, false);
  const noRule = createTimelineApi(async () => ({ ok: false, code: 'rule_not_found' }));
  assert.equal((await noRule.checkShift(tile, tm)).blockedCode, 'rule_not_found');
});

// ---------- Vetoyhteys ----------
const rectsOf = (n) => () => Array.from({ length: n }, (_, i) => ({ code: ['savusauna', 'rauni', 'lovi'][i], left: i * 200, right: i * 200 + 200 }));
test('vetoyhteys: osoitin siirtää, napautus ei tee mitään, Esc peruu; näppäimistö liikkuu 5 min ja sarakkeittain, Page = tunti', () => {
  const w = world([res(1, { starts_at: iso(12), ends_at: iso(13), legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(12), ends_at: iso(13), persons: 1 }] })]);
  const tile = w.tile(1); const log = { prev: [], drop: [], cancel: 0 };
  const mk = () => L && V.createDragController({ tile, rects: rectsOf(3), range: { from: 480, to: 1320 }, columns: w.columns, propose: (t) => L.proposeMove(tile, t, w.ctx),
    onPreview: (s) => log.prev.push(s), onDrop: (s) => log.drop.push(s), onCancel: () => { log.cancel += 1; } });
  const c = mk();
  assert.equal(c.move(10, 10), null, 'ei vetoa ennen begin');
  c.begin(300, 100);
  const s1 = c.move(500, 100);   // saraketta oikealle (Lovi)
  assert.equal(s1.col, 'lovi'); assert.equal(s1.proposal.kind, 'space');
  const s2 = c.move(300, 130);   // sama sarake, 30 min alemmas
  assert.equal(s2.startMin, 12 * 60 + 30); assert.equal(s2.proposal.reason, 'resource_time_fixed');
  c.move(900, 100);              // sarakkeiden ulkopuolella
  assert.equal(c.last.proposal.reason, 'no_target');
  c.move(500, 100); assert.ok(c.end()); assert.equal(log.drop.length, 1); assert.equal(log.drop[0].proposal.to_code, 'lovi');
  const c2 = mk(); c2.begin(300, 100); c2.move(301, 102); assert.equal(c2.end(), null); assert.equal(log.cancel, 1, 'napautus = peruutus (ei siirtoa)');
  const c3 = mk(); c3.begin(300, 100); c3.move(500, 100); c3.cancel(); assert.equal(log.cancel, 2); assert.equal(c3.active, false);
  const k = mk();
  assert.equal(k.nudge('right').col, 'lovi'); assert.equal(k.last.proposal.kind, 'space'); assert.equal(k.last.dx, 200);
  assert.equal(k.nudge('left').col, 'rauni'); assert.equal(k.nudge('left').col, 'savusauna'); assert.equal(k.nudge('left').col, 'savusauna', 'reunalla paikallaan');
  assert.equal(k.nudge('down').startMin, 12 * 60 + 5); assert.equal(k.nudge('pagedown').startMin, 13 * 60 + 5); assert.equal(k.nudge('pageup').startMin, 12 * 60 + 5);
  for (let i = 0; i < 100; i += 1) k.nudge('up');
  assert.equal(k.last.startMin, 480, 'ei ylitä näkyvää aluetta');
  assert.ok(k.end()); assert.equal(log.drop.length, 2);
});

// ---------- Tekstit ja import 217 ----------
test('tekstit: avaimet ui.admin.dtl.*, paikkamerkit kelvolliset, kaikki koodissa käytetyt avaimet löytyvät sanakirjasta', () => {
  const keys = Object.keys(DTL_TEXTS_FI);
  assert.ok(keys.length >= 55);
  for (const k of keys) { assert.ok(k.startsWith(DTL_PREFIX), k); assert.ok(DTL_TEXTS_FI[k].trim(), k); for (const m of DTL_TEXTS_FI[k].match(/\{\{[^}]*\}\}/g) || []) assert.match(m, /^\{\{var:[a-z_]+\}\}$/, `${k}: ${m}`); }
  assert.equal(dtlText('view_timeline'), 'Aikajana');
  assert.equal(dtlText('tile_persons', { n: 3 }), '3 hlö');
  assert.equal(dtlText('olematon_avain'), 'olematon_avain', 'puuttuva avain näkyy avaimena');
  const used = new Set();
  for (const f of ['admin/views/day-timeline.js', 'admin/views/day.js']) {
    const src = readFileSync(join(root, f), 'utf8');
    for (const m of src.matchAll(/\b(?:T|dtlText)\(\s*'([a-z_]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/dtlText\(`(view_)\$\{/g)) used.add('view_list'), used.add('view_timeline');
  }
  used.add('rs_no_change');
  for (const reason of ['locked_status', 'locked_permission', 'locked_multi', 'locked_therapist', 'locked_unknown', 'shift_space_fixed', 'resource_time_fixed', 'space_not_allowed', 'not_a_space', 'no_change', 'no_target']) used.add(`rs_${reason}`);
  for (const k of used) assert.ok(`${DTL_PREFIX}${k}` in DTL_TEXTS_FI, `puuttuu: ${k}`);
});

test('import 217: JSON vastaa sanakirjaa, vain FI, luokka normal, paikkamerkit listattu; ei kosketa muihin avaimiin', () => {
  const imp217 = JSON.parse(read('content/site-texts.pending-import-217.json'));
  assert.equal(imp217.length, Object.keys(DTL_TEXTS_FI).length);
  const byKey = new Map(imp217.map((r) => [r.key, r]));
  for (const [k, v] of Object.entries(DTL_TEXTS_FI)) {
    const r = byKey.get(k); assert.ok(r, k);
    assert.equal(r.text, v); assert.equal(r.lang, 'fi'); assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain');
    assert.deepEqual(r.placeholders, [...new Set(v.match(/\{\{var:[a-z_]+\}\}/g) || [])]);
    assert.ok(r.text.length <= r.max_len);
  }
  assert.ok(imp217.every((r) => r.key.startsWith('ui.admin.dtl.')));
});

// ---------- Näkymä (fake DOM) ----------
const mkRefs = (resources = RES) => ({ products: [], methods: [], resources, productById: new Map() });
const mkView = (rows, extra = {}) => V.timelineView({ date: DATE, view: { sessions: SESSIONS, blocks: [{ resource_code: 'lovi', starts_at: iso(9), ends_at: iso(10), reason: 'Huolto' }] }, rows, refs: mkRefs(), ctx: { can }, reload() {}, openOrder: extra.openOrder || (() => {}), openChange: extra.openChange, clearCache: extra.clearCache,
  rpc: extra.rpc || (async () => ({ ok: true })), todayDate: DATE, now: new Date(S + 14 * 3600000), ...extra });

test('aikajana: sarakkeet, laatat, kahva vain vedettävillä, ristiriita, vuorokaista, sulku ja nykyhetki', () => {
  const rows = [
    res(1), res(2, { starts_at: iso(16, 30), ends_at: iso(17, 30), legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(16, 30), ends_at: iso(17, 30), persons: 1 }, { role: 'therapist', resource_code: 'laura', starts_at: iso(16, 30), ends_at: iso(17, 30), persons: 1 }] }),
    res(3, { status: 'completed', starts_at: iso(10), ends_at: iso(11), legs: [{ role: 'space', resource_code: 'lovi', starts_at: iso(10), ends_at: iso(11), persons: 1 }], space_code: 'lovi' }),
    shiftRes(4), shiftRes(5, { persons: 3 }),
  ];
  const el = mount(mkView(rows));
  assert.deepEqual(['savusauna', 'rauni', 'lovi', 'laura'].map((c) => !!q(el, `dtl-col-${c}`)), [true, true, true, true]);
  assert.equal(qa(el, 'dtl-tile').length, 6, 'neljä tilalaattaa + 1 saunottajalaatta + valmis Lovi-varaus');
  const grips = qa(el, 'dtl-grip');
  assert.equal(grips.length, 4, 'vedettävät: 1, 2, 4, 5 (valmis ja saunottaja eivät)');
  assert.ok(grips.every((g) => /Siirrä varaus: Asiakas/.test(g.getAttribute('aria-label'))));
  assert.equal(qa(el, 'dtl-conflict').length, 2, 'Raunin päällekkäiset 1 ja 2');
  assert.equal(qa(el, 'dtl-session').length, 2); assert.equal(qa(el, 'dtl-block').length, 1);
  assert.match(text(q(el, 'dtl-block')), /Huolto/);
  assert.ok(el.querySelector('[class="dtl-now"]') || el.all().some((e) => /\bdtl-now\b/.test(e.className)), 'nykyhetken viiva tälle päivälle');
  const open = qa(el, 'dtl-open').find((b) => /Asiakas 1,/.test(b.getAttribute('aria-label')));
  assert.match(open.getAttribute('aria-label'), /Asiakas 1, 1 hlö, 16:00–17:00, tila Hoitosauna Rauni\. Avaa tilaus #1001/);
  assert.match(text(q(el, 'dtl-session')), /Iltapäivä · vapaana 8/); assert.ok(text(el).includes('Ilta · täynnä'));
  const ids = new Set(); for (const e of el.all()) { const id = e.attrs?.id; if (id) { assert.ok(!ids.has(id), `uniikki id ${id}`); ids.add(id); } }
  assert.ok(el.all().some((e) => e.attrs['aria-describedby'] && ids.has(e.attrs['aria-describedby'])), 'kahva viittaa ohjetekstiin');
  assert.match(text(el), /Siirrä varaus vetämällä sen kahvasta/);
  assert.equal(text(el).includes('Ei varauksia'), false);
});

test('aikajana: ei oikeutta → ei kahvoja; tyhjä päivä → rauhallinen selite; klikkaus avaa tilauksen', () => {
  const opened = [];
  const el = mount(mkView([res(1)], { ctx: { can: () => false }, openOrder: (r) => opened.push(r.order_no) }));
  assert.equal(qa(el, 'dtl-grip').length, 0);
  click(qa(el, 'dtl-open')[0]); assert.deepEqual(opened, [1001]);
  const empty = mount(V.timelineView({ date: DATE, view: { sessions: [], blocks: [] }, rows: [], refs: mkRefs(), ctx: { can }, rpc: async () => ({}) }));
  assert.equal(text(empty).includes('Ei varauksia tälle päivälle.'), true);
  assert.equal(qa(empty, 'dtl-tile').length, 0);
});

test('aikajana: vedä kahvasta toiseen sarakkeeseen → vahvistusikkuna → tilan vaihto syyllä, ei viestiä; epäsallittu pudotus ilmoittaa syyn', async () => {
  const calls = [];
  const rpc = async (fn, args) => { if (!/texts/.test(fn)) calls.push([fn, args]); return { ok: true }; };
  let reloaded = 0, cleared = 0;
  const rows = [res(4, { starts_at: iso(12), ends_at: iso(13), legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(12), ends_at: iso(13), persons: 1 }] })];
  const el = mount(mkView(rows, { rpc, reload: () => { reloaded += 1; }, clearCache: () => { cleared += 1; } }));
  for (const [i, c] of ['savusauna', 'rauni', 'lovi'].entries()) q(el, `dtl-col-${c}`).setAttribute('data-test-i', String(i));
  const grip = q(el, 'dtl-grip'); const tileEl = q(el, 'dtl-tile');
  fire(grip, 'pointerdown', { button: 0, pointerId: 1, clientX: 300, clientY: 100 });
  assert.equal(el.getAttribute('aria-busy'), 'true', 'automaattipäivitys odottaa vetoa');
  fire(grip, 'pointermove', { pointerId: 1, clientX: 500, clientY: 100 });
  assert.equal(q(el, 'dtl-col-lovi').getAttribute('data-drop'), 'ok'); assert.equal(q(el, 'dtl-col-savusauna').getAttribute('data-drop'), 'no');
  assert.match(text(q(el, 'dtl-live')), /Uusi paikka: Hoitosauna Lovi · 12:00–13:00/);
  assert.match(tileEl.style.transform, /translate\(200px,0px\)/);
  fire(grip, 'pointerup', { pointerId: 1, clientX: 500, clientY: 100 });
  assert.equal(el.hasAttribute('aria-busy'), false); assert.equal(tileEl.style.transform, '');
  const dlg = q(dom.body, 'dtl-confirm'); assert.ok(dlg, 'vahvistusikkuna aukeaa');
  await tick();
  assert.match(text(q(dlg, 'dtl-from')), /Hoitosauna Rauni · 12:00–13:00/); assert.match(text(q(dlg, 'dtl-to')), /Hoitosauna Lovi · 12:00–13:00/);
  assert.match(text(q(dlg, 'dtl-no-message')), /Asiakkaalle ei lähetetä viestiä/);
  assert.ok(!/\bnull\b|undefined/.test(text(dlg)), 'ikkunassa ei null-tekstiä');
  assert.deepEqual(calls, [], 'ennen vahvistusta ei kirjoiteta mitään');
  q(dlg, 'dtl-reason').value = 'Rauni huollossa';
  click(q(dlg, 'dtl-yes')); await tick();
  assert.deepEqual(calls, [['admin_move_reservation_space', { p_reservation_id: 4, p_space_code: 'lovi', p_reason: 'Rauni huollossa' }]]);
  assert.equal(reloaded, 1); assert.equal(cleared, 1);
  // epäsallittu: pudotus Savusaunaan → ei ikkunaa, ei kutsuja
  dom.body.replaceChildren(el);
  fire(grip, 'pointerdown', { button: 0, pointerId: 1, clientX: 300, clientY: 100 }); fire(grip, 'pointermove', { pointerId: 1, clientX: 100, clientY: 100 });
  assert.match(text(q(el, 'dtl-live')), /Ei sallittu tähän: Varausta ei voi siirtää tähän tilaan/);
  fire(grip, 'pointerup', { pointerId: 1, clientX: 100, clientY: 100 });
  assert.equal(q(dom.body, 'dtl-confirm'), null); assert.equal(calls.length, 1);
});

test('aikajana: näppäimistö (nuolet + Enter) tekee saman kuin veto; Esc peruu eikä tee mitään', async () => {
  const calls = [];
  const rows = [res(4, { starts_at: iso(12), ends_at: iso(13), legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(12), ends_at: iso(13), persons: 1 }] })];
  const el = mount(mkView(rows, { rpc: async (fn) => { if (!/texts/.test(fn)) calls.push(fn); return { ok: true }; } }));
  for (const [i, c] of ['savusauna', 'rauni', 'lovi'].entries()) q(el, `dtl-col-${c}`).setAttribute('data-test-i', String(i));
  const grip = q(el, 'dtl-grip');
  fire(grip, 'keydown', { key: 'ArrowRight' });
  assert.match(text(q(el, 'dtl-live')), /Hoitosauna Lovi/);
  fire(grip, 'keydown', { key: 'Escape' });
  assert.equal(text(q(el, 'dtl-live')), ''); assert.equal(q(dom.body, 'dtl-confirm'), null);
  fire(grip, 'keydown', { key: 'ArrowRight' }); fire(grip, 'keydown', { key: 'Enter' });
  assert.ok(q(dom.body, 'dtl-confirm')); await tick(); assert.equal(calls.length, 0);
  click(q(q(dom.body, 'dtl-confirm'), 'dtl-no'));
  assert.equal(calls.length, 0, 'Peruuta ei kirjoita');
  fire(grip, 'blur'); // blur ilman aktiivista vetoa on turvallinen
});

const shiftWorld = (rpcImpl, rows = [shiftRes(1, { persons: 2 })], opts = {}) => {
  const calls = [];
  const rpc = async (fn, args) => { if (!/texts/.test(fn)) calls.push([fn, args]); return rpcImpl(fn, args); };
  const el = mount(mkView(rows, { rpc, ...opts }));
  for (const [i, c] of ['savusauna', 'rauni', 'lovi'].entries()) q(el, `dtl-col-${c}`)?.setAttribute('data-test-i', String(i));
  return { el, calls, grip: q(el, 'dtl-grip'), drag: (x, y) => { fire(q(el, 'dtl-grip'), 'pointerdown', { button: 0, pointerId: 1, clientX: x, clientY: 100 }); fire(q(el, 'dtl-grip'), 'pointermove', { pointerId: 1, clientX: x, clientY: 100 + y }); fire(q(el, 'dtl-grip'), 'pointerup', { pointerId: 1, clientX: x, clientY: 100 + y }); } };
};
const okLimits = (over = {}) => ({ ok: true, overbook: [], off_schedule: [], conflict: [], ...over });
const okPrice = { ok: true, diff: 0, old_total: 36, new_total: 36 };

test('vuoron vaihto vedolla: esikatselu, vahvistus, admin_change_booking ilman viestiä ja hyvitystä', async () => {
  const w = shiftWorld((fn) => (fn === 'admin_preview_booking_limits' ? okLimits() : fn === 'admin_change_booking_preview' ? okPrice : { ok: true }));
  // Ilta (18–20) → Iltapäivä (15–17): 3 h ylös = −180 px
  w.drag(300 - 300 + 100, -150);
  const dlg = q(dom.body, 'dtl-confirm'); assert.ok(dlg); await tick();
  assert.match(text(q(dlg, 'dtl-to')), /Savusauna · 15:00–17:00/);
  assert.match(text(dlg), /Siirto toiseen vuoroon: Iltapäivä/);
  assert.deepEqual(w.calls.map((c) => c[0]).sort(), ['admin_change_booking_preview', 'admin_preview_booking_limits'], 'ennen vahvistusta vain luku');
  assert.deepEqual(w.calls.find((c) => c[0] === 'admin_preview_booking_limits')[1], { p_kind: 'shift', p_rule_id: 9003, p_date: DATE, p_persons: 2, p_start: null, p_end: null, p_exclude_reservation: 1 });
  assert.equal(q(dlg, 'dtl-notices'), null, 'ei ilmoituksia');
  click(q(dlg, 'dtl-yes')); await tick();
  const write = w.calls.filter((c) => c[0] === 'admin_change_booking');
  assert.equal(write.length, 1);
  assert.deepEqual(write[0][1], { p_reservation_id: 1, p_persons: null, p_rule_id: 9003, p_date: DATE, p_allow_overbook: false, p_allow_off_schedule: false });
});

test('vuoron vaihto: ristiriita estää (ei Vahvista-painiketta), hinnanmuutos estää ja tarjoaa Muuta varausta, ylitys vaatii adminin ja näkyy varoituksena', async () => {
  const conflict = shiftWorld((fn) => (fn === 'admin_preview_booking_limits' ? okLimits({ conflict: [{ code: 'private_booked' }] }) : okPrice));
  conflict.drag(100, -150); await tick();
  let dlg = q(dom.body, 'dtl-confirm');
  assert.ok(q(dlg, 'dtl-blocked')); assert.equal(q(dlg, 'dtl-yes'), null); assert.match(text(q(dlg, 'dtl-blocked')), /Siirtoa ei voi tehdä/);
  assert.equal(conflict.calls.filter((c) => c[0] === 'admin_change_booking').length, 0);
  const opened = [];
  const price = shiftWorld((fn) => (fn === 'admin_preview_booking_limits' ? okLimits() : { ok: true, diff: 2, old_total: 36, new_total: 38 }), [shiftRes(1, { persons: 2 })], { openChange: (r) => opened.push(r.order_no) });
  price.drag(100, -150); await tick();
  dlg = q(dom.body, 'dtl-confirm');
  assert.equal(q(dlg, 'dtl-yes'), null); assert.match(text(q(dlg, 'dtl-blocked')), /muuttaisi tilauksen hintaa \(36,00 € → 38,00 €\)/);
  click(q(dlg, 'dtl-open-change')); assert.deepEqual(opened, [1001]);
  assert.equal(price.calls.filter((c) => c[0] === 'admin_change_booking').length, 0);
  const unknown = shiftWorld((fn) => { if (fn === 'admin_change_booking_preview') throw new Error('verkko'); return okLimits(); });
  unknown.drag(100, -150); await tick();
  dlg = q(dom.body, 'dtl-confirm'); assert.equal(q(dlg, 'dtl-yes'), null); assert.match(text(q(dlg, 'dtl-blocked')), /Hintaa ei voitu tarkistaa/);
  // ylitys: admin saa jatkaa vahvistuksella, henkilökunta ei
  const over = () => okLimits({ overbook: [{ code: 'capacity_exceeded', used: 12, capacity: 10 }] });
  const adm = shiftWorld((fn) => (fn === 'admin_preview_booking_limits' ? over() : okPrice));
  adm.drag(100, -150); await tick();
  dlg = q(dom.body, 'dtl-confirm'); assert.ok(q(dlg, 'dtl-yes')); assert.ok(q(dlg, 'dtl-notices')); click(q(dlg, 'dtl-yes')); await tick();
  assert.equal(adm.calls.find((c) => c[0] === 'admin_change_booking')[1].p_allow_overbook, true);
  const staff = shiftWorld((fn) => (fn === 'admin_preview_booking_limits' ? over() : okPrice), [shiftRes(1, { persons: 2 })], { ctx: { can: canStaff } });
  staff.drag(100, -150); await tick();
  dlg = q(dom.body, 'dtl-confirm'); assert.equal(q(dlg, 'dtl-yes'), null, 'henkilökunta: ylitys on kova este');
  assert.equal(staff.calls.filter((c) => c[0] === 'admin_change_booking').length, 0);
});

test('oma kellonaika vedolla: aikataulun ulkopuolinen vaatii vahvistuksen ja välittyy p_start/p_end + p_allow_off_schedule; virhe näkyy ikkunassa', async () => {
  const w = shiftWorld((fn) => (fn === 'admin_preview_booking_limits' ? okLimits({ off_schedule: [{ code: 'outside_hours' }] }) : fn === 'admin_change_booking' ? Promise.reject(Object.assign(new Error('Tila on varattu'), { code: 'space_busy' })) : okPrice));
  w.drag(100, 2 * 60);   // 18:00 → 20:00 (näkyvän alueen reuna 22:00), ei vuoroa
  const dlg = q(dom.body, 'dtl-confirm'); await tick();
  assert.match(text(dlg), /Oma kellonaika/); assert.ok(q(dlg, 'dtl-notices')); assert.ok(q(dlg, 'dtl-yes'));
  assert.deepEqual(w.calls.find((c) => c[0] === 'admin_preview_booking_limits')[1].p_start, iso(20));
  click(q(dlg, 'dtl-yes')); await tick();
  const write = w.calls.find((c) => c[0] === 'admin_change_booking')[1];
  assert.equal(write.p_start, iso(20)); assert.equal(write.p_end, iso(22)); assert.equal(write.p_allow_off_schedule, true); assert.equal(write.p_allow_overbook, false);
  assert.match(text(q(dlg, 'dtl-error')), /Siirto epäonnistui: Tila on jo varattu/);
  assert.equal(q(dlg, 'dtl-yes').disabled, false, 'uusi yritys mahdollinen');
});

test('tilan vaihto: päällekkäinen kohde estetään ennen kirjoitusta', async () => {
  const rows = [res(1, { starts_at: iso(12), ends_at: iso(13), legs: [{ role: 'space', resource_code: 'rauni', starts_at: iso(12), ends_at: iso(13), persons: 1 }] }),
    res(2, { space_code: 'lovi', starts_at: iso(12, 30), ends_at: iso(13, 30), legs: [{ role: 'space', resource_code: 'lovi', starts_at: iso(12, 30), ends_at: iso(13, 30), persons: 1 }] })];
  const w = shiftWorld(() => ({ ok: true }), rows);
  fire(qa(w.el, 'dtl-grip')[0], 'pointerdown', { button: 0, pointerId: 1, clientX: 300, clientY: 100 }); fire(qa(w.el, 'dtl-grip')[0], 'pointermove', { pointerId: 1, clientX: 500, clientY: 100 }); fire(qa(w.el, 'dtl-grip')[0], 'pointerup', { pointerId: 1, clientX: 500, clientY: 100 });
  await tick();
  const dlg = q(dom.body, 'dtl-confirm');
  assert.match(text(q(dlg, 'dtl-blocked')), /Kohdetilassa on jo varaus samaan aikaan/); assert.equal(q(dlg, 'dtl-yes'), null); assert.equal(w.calls.length, 0);
});

// ---------- Päivänäkymä (mock) ----------
const withMock = async (fn, { role = 'admin', can = () => true } = {}) => {
  const mock = MOCK.createAdminMock({ now: new Date('2026-10-17T10:00:00Z'), role });
  const log = [];
  SB.setRpcOverride((name, args) => { log.push(name); return mock.rpc(name, args); });
  SB.setMockSession({ access_token: 'mock', refresh_token: 'mock', expires_at: 4102444800, user: { email: 'kokeilu@example.com' } });
  try { return await fn({ mock, log, ctx: { role, can, perms: [], refs: null } }); } finally { SB.setRpcOverride(null); }
};
const mkMockRefs = async (mock) => { const products = await mock.rpc('admin_list_products'); return { products, methods: await mock.rpc('select:payment_methods', {}), resources: await mock.rpc('select:resources', {}), productById: new Map(products.map((p) => [p.id, p])) }; };

test('päivänäkymä: oletus lista; Aikajana-painike tallentaa valinnan; aikajanalla ei varauslistaa; puhelimessa aina lista; tulostuslista säilyy', async () => {
  const DAY = await imp('admin/views/day.js');
  await withMock(async ({ mock, ctx }) => {
    ctx.refs = await mkMockRefs(mock);
    const render = async () => { const nodes = await DAY.render({ ctx, refs: ctx.refs, reload() { reloads += 1; }, query: new URLSearchParams('d=2026-10-17') }); dom.body.replaceChildren(...nodes); return dom.body; };
    let reloads = 0;
    store.clear(); wide = true;
    let host = await render();
    assert.equal(q(host, 'dtl'), null, 'oletus on lista'); assert.ok(host.querySelectorAll('li').some((e) => /\bresrow\b/.test(e.className)));
    assert.equal(q(host, 'dtl-mode-list').getAttribute('aria-pressed'), 'true'); assert.equal(q(host, 'dtl-mode-timeline').getAttribute('aria-pressed'), 'false');
    click(q(host, 'dtl-mode-timeline')); assert.equal(store.get(L.VIEW_MODE_KEY), 'timeline'); assert.equal(reloads, 1);
    host = await render();
    const tl = q(host, 'dtl'); assert.ok(tl, 'aikajana piirtyy');
    assert.equal(host.querySelectorAll('li').filter((e) => /\bresrow\b/.test(e.className)).length, 0, 'lista ei ole samalla näkyvissä');
    assert.deepEqual(['savusauna', 'rauni', 'lovi', 'saunottaja_aino'].map((c) => !!q(host, `dtl-col-${c}`)), [true, true, true, true]);
    assert.ok(qa(host, 'dtl-tile').length >= 6); assert.ok(qa(host, 'dtl-grip').length >= 4);
    assert.ok(qa(host, 'dtl-session').length >= 2);
    assert.ok(q(host, 'day-print'), 'tulostettava päivälista säilyy'); assert.ok(q(host, 'day-tools'));
    assert.ok(qa(host, 'dtl-flags').length >= 1, 'allergia-/VIP-merkit näkyvät aikajanallakin');
    wide = false; host = await render();
    assert.equal(q(host, 'dtl'), null, 'puhelin: lista'); assert.ok(host.querySelectorAll('li').some((e) => /\bresrow\b/.test(e.className)));
    wide = true; store.clear();
  });
});

test('mock-polku koko ketjuna: vedä Lovi-hoito Rauniin, vuorosiirto toiseen vuoroon ja hinnanmuutoksen esto', async () => {
  const DAY = await imp('admin/views/day.js');
  await withMock(async ({ mock, log, ctx }) => {
    ctx.refs = await mkMockRefs(mock);
    store.set(L.VIEW_MODE_KEY, 'timeline'); wide = true;
    const render = async () => { const nodes = await DAY.render({ ctx, refs: ctx.refs, reload() {}, query: new URLSearchParams('d=2026-10-17') }); dom.body.replaceChildren(...nodes); return dom.body; };
    let host = await render();
    for (const [i, c] of ['savusauna', 'rauni', 'lovi'].entries()) q(host, `dtl-col-${c}`).setAttribute('data-test-i', String(i));
    const tileOf = (col, pred = () => true) => qa(host, 'dtl-tile').find((t) => t.attrs['data-col'] === col && t.attrs['data-kind'] === 'space' && pred(t));
    // Lovi-hoito (14:30, 1 hlö) → Rauni (tila vapaa kello 14.30–15.30)
    const lovi = tileOf('lovi'); const grip = q(lovi, 'dtl-grip'); assert.ok(grip);
    fire(grip, 'pointerdown', { button: 0, pointerId: 1, clientX: 500, clientY: 100 }); fire(grip, 'pointermove', { pointerId: 1, clientX: 300, clientY: 100 }); fire(grip, 'pointerup', { pointerId: 1, clientX: 300, clientY: 100 });
    let dlg = q(dom.body, 'dtl-confirm'); assert.ok(dlg); await tick();
    assert.ok(q(dlg, 'dtl-yes'), `mock ei näe ristiriitaa: ${text(dlg)}`); click(q(dlg, 'dtl-yes')); await tick();
    assert.ok(log.includes('admin_move_reservation_space'));
    host = await render();
    assert.ok(tileOf('rauni', (t) => t.attrs['data-start'] === iso(14, 30)) || qa(host, 'dtl-tile').some((t) => t.attrs['data-col'] === 'rauni'), 'varaus on nyt Raunin sarakkeessa');
    // Vuorovaraus ilta (9001, 18–20) → iltapäivävuoro (9003) maksaa 2 € enemmän (mock) → estetään, ei kirjoitusta
    for (const [i, c] of ['savusauna', 'rauni', 'lovi'].entries()) q(host, `dtl-col-${c}`).setAttribute('data-test-i', String(i));
    const sh = tileOf('savusauna'); assert.ok(sh);
    const g2 = q(sh, 'dtl-grip');
    fire(g2, 'pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100 }); fire(g2, 'pointermove', { pointerId: 1, clientX: 100, clientY: -50 }); fire(g2, 'pointerup', { pointerId: 1, clientX: 100, clientY: -50 });
    dlg = q(dom.body, 'dtl-confirm'); await tick();
    assert.ok(dlg && q(dlg, 'dtl-blocked'), `hinnan muutos estää: ${dlg && text(dlg)}`); assert.match(text(dlg), /muuttaisi tilauksen hintaa/);
    assert.ok(!log.includes('admin_change_booking'));
  });
});

// ---------- Rakenne: ei migraatiota, CI, CSS, ei kiellettyä ----------
test('ei migraatiota eikä tietokantamuutoksia osassa 15; vain olemassa olevat RPC:t', () => {
  const migs = readdirSync(join(root, 'supabase/migrations')).filter((f) => f.slice(0, 14) > '20261204013312' && /booking_\d+_/.test(f));
  // osa 15 ei lisännyt migraatiota; 375 alkaen ovat erillisiä, myöhempiä migraatioita (svc-toiminnot, booking_381–382 Montonio-pito)
  const unexpected = migs.filter((f) => !/_booking_(3(7[5-9]|[89]\d)|4\d\d)_/.test(f));
  assert.deepEqual(unexpected, [], 'osa 15 ei lisää migraatioita');
  const src = ['admin/day-timeline-api.js', 'admin/views/day-timeline.js'].map((f) => readFileSync(join(root, f), 'utf8')).join('\n').replace(/\/\/[^\n]*/g, '');
  const rpcs = new Set([...src.matchAll(/rpc\(\s*'([a-z_]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...rpcs].sort(), ['admin_change_booking', 'admin_change_booking_preview', 'admin_move_reservation_space', 'admin_preview_booking_limits']);
  assert.ok(!/email_outbox|_enqueue_email|admin_set_setting|merge_enabled|anonymize_enabled|p_notify|p_refund/.test(src), 'ei viestejä, hyvityksiä eikä kytkimiä');
});

test('CSS: aikajanan säännöt vain teemamuuttujilla, ei nowrap-kiellettyä, tulosteessa piilossa; CI ajaa testin', () => {
  const css = read('booking/admin/admin.css');
  const block = css.slice(css.indexOf('osa 15: päivän resurssiaikajana'));
  assert.ok(block.length > 500);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), 'ei kovakoodattuja värejä');
  assert.ok(!/white-space\s*:\s*nowrap/.test(block));
  assert.match(block, /@media print\{\.dtl,\.dtl-toggle,\.dtl-events\{display:none!important\}\}/);
  assert.equal(L.TIMELINE_MIN_WIDTH / 16, 51.25, 'CSS:n em-raja vastaa JS:n 820 px:ää');
  assert.match(block, /@media\(min-width:51\.25em\)\{\.dtl-toggle\{display:inline-flex\}\}/);
  assert.match(block, /\.dtl-grip\{[^}]*touch-action:none/);
  assert.match(read('.github/workflows/pages.yml'), /node --test booking\/tests\/aikajana-375\.test\.mjs/);
});
