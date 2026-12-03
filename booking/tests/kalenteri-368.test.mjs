// UX-vaihe 3 / osa 6 (HALL-KALENTERI-01, HALL-SULUT-01): Kalenterin täyttöaste, sulkujen muokkaus, pikavalinnat ja esikatselu.
// Ei verkkoa eikä tietokantaa. SQL-testi t368 ajetaan paikallisessa PG17:ssä (työnkulussa ei ole Postgresia).
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import test from 'node:test';

const href = (rel) => new URL(rel, import.meta.url);
const read = (rel) => readFileSync(href(rel), 'utf8');
const readRoot = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const L = await import(href('../admin/calendar-fill-logic.js'));
const TX = await import(href('../admin/calendar-texts.js'));
const { viewsMockHandlers } = await import(href('../admin/views-mock.js'));

const MIG = '../supabase/migrations/20261203180000_booking_368_calendar_capacity_block_edit.sql';
const ROLL = '../supabase/rollbacks/20261203180000_booking_368_ROLLBACK.sql';

test('täyttöasteen luokat ja päivähaku', () => {
  assert.equal(L.fillBand(null), 'none');
  assert.equal(L.fillBand(undefined), 'none');
  assert.equal(L.fillBand(0), 'low');
  assert.equal(L.fillBand(33), 'low');
  assert.equal(L.fillBand(34), 'mid');
  assert.equal(L.fillBand(66), 'mid');
  assert.equal(L.fillBand(67), 'high');
  assert.equal(L.fillBand(99), 'high');
  assert.equal(L.fillBand(100), 'full');
  const m = L.fillByDay({ days: [{ date: '2026-12-07', fill_pct: 50 }, { date: 'huono', fill_pct: 1 }, null] });
  assert.equal(m.size, 1);
  assert.equal(m.get('2026-12-07').fill_pct, 50);
  assert.equal(L.fillByDay(null).size, 0);
  assert.equal(L.dayHref('2026-12-07'), '#/?d=2026-12-07');
});

test('sulun laji: vain käsin tehty on muokattavissa', () => {
  const k = L.blockKinds({ blocks: [{ id: 1, kind: 'manual' }, { id: 2, kind: 'calendar' }, { id: 3, kind: 'event' }] });
  assert.equal(L.blockEditable(k.get(1)), true);
  assert.equal(L.blockEditable(k.get(2)), false);
  assert.equal(L.blockEditable(k.get(3)), false);
  assert.equal(L.blockEditable(k.get(99)), false);   // tuntematon laji ei ole muokattavissa
  assert.equal(L.blockKinds({}).size, 0);
});

test('pikavalinnat: koko päivä, huolto, loma', () => {
  assert.deepEqual(L.presetRange('whole_day', '2026-12-31'), { s: '2026-12-31T00:00', e: '2027-01-01T00:00', reasonKey: null });
  assert.deepEqual(L.presetRange('service', '2026-12-07'), { s: '2026-12-07T08:00', e: '2026-12-07T16:00', reasonKey: 'reason_service' });
  assert.deepEqual(L.presetRange('holiday', '2026-12-24', '2026-12-26'), { s: '2026-12-24T00:00', e: '2026-12-27T00:00', reasonKey: 'reason_holiday' });
  assert.deepEqual(L.presetRange('holiday', '2026-12-24', '2026-12-20'), { s: '2026-12-24T00:00', e: '2026-12-25T00:00', reasonKey: 'reason_holiday' }, 'viimeinen päivä ennen alkua → yksi päivä');
  assert.equal(L.presetRange('tuntematon', '2026-12-24'), null);
  assert.equal(L.presetRange('whole_day', ''), null);
  assert.deepEqual(L.BLOCK_PRESETS, ['whole_day', 'service', 'holiday']);
});

test('lomakkeen tarkistus ja aikamuunnos', () => {
  assert.equal(L.blockFormError({ s: '', e: '2026-12-07T10:00' }), 'err_dates');
  assert.equal(L.blockFormError({ s: '2026-12-07T10:00', e: '2026-12-07T10:00' }), 'err_range');
  assert.equal(L.blockFormError({ s: '2026-12-07T11:00', e: '2026-12-07T10:00' }), 'err_range');
  assert.equal(L.blockFormError({ s: '2026-12-07T10:00', e: '2026-12-07T11:00' }), null);
  assert.equal(L.toLocalInput('2026-12-03T14:30:00Z'), '2026-12-03T16:30');   // talvi: UTC+2
  assert.equal(L.toLocalInput('2027-06-03T14:30:00Z'), '2027-06-03T17:30');   // kesä: UTC+3
  assert.equal(L.toLocalInput(null), '');
});

test('esikatselun yhteenveto ja konfliktipäivät', () => {
  const pv = { can_save: false, reservations: [{ persons: 2, starts_at: '2026-12-07T14:00:00Z' }, { persons: 3, starts_at: '2026-12-07T15:00:00Z' }, { persons: 1, starts_at: '2026-12-08T14:00:00Z' }],
    sessions: [{ status_now: 'available', status_after: 'full' }, { status_now: 'unavailable', status_after: 'unavailable' }], sessions_released: [{}], overlapping_blocks: [{}, {}], sessions_truncated: true };
  const s = L.previewSummary(pv);
  assert.deepEqual(s, { canSave: false, reservations: 3, persons: 6, sessions: 2, changed: 1, released: 1, overlaps: 2, truncated: true, days: 2 });
  assert.equal(L.previewSummary({ can_save: true }).canSave, true);
  assert.equal(L.previewSummary(null).canSave, false);
  assert.deepEqual(L.conflictDays(pv, (iso) => iso.slice(0, 10)), ['2026-12-07', '2026-12-08']);
});

test('tekstit: FI-sanakirja, paikkamerkit ja tuonti 208 täsmäävät', () => {
  const imp = JSON.parse(readRoot('content/site-texts.pending-import-208.json'));
  const keys = Object.keys(TX.CAL_TEXTS_FI);
  assert.equal(imp.length, keys.length);
  assert.ok(keys.every((k) => k.startsWith('ui.admin.cal.')));
  assert.deepEqual(imp.map((r) => r.key).sort(), keys.slice().sort());
  const seen = new Set();
  for (const r of imp) {
    assert.equal(r.lang, 'fi', r.key);
    assert.equal(r.text, TX.CAL_TEXTS_FI[r.key], r.key);
    assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain');
    assert.ok(r.max_len >= r.text.length, r.key);
    assert.deepEqual(r.placeholders, [...new Set([...r.text.matchAll(/\{\{var:[a-z_]+\}\}/g)].map((m) => m[0]))], r.key);
    assert.equal(seen.has(r.key), false, r.key); seen.add(r.key);
    assert.doesNotMatch(r.text, /<|&[a-z]+;/, `${r.key}: ei HTML:ää`);
  }
  // ei päällekkäin muiden tuontien kanssa
  const taken = new Set();
  for (const f of readdirSync(new URL('../../content/', import.meta.url))) {
    if (!/^site-texts\.(pending-import-|imported)/.test(f) || f === 'site-texts.pending-import-208.json' || !f.endsWith('.json')) continue;
    const j = JSON.parse(readRoot(`content/${f}`));
    for (const r of Array.isArray(j) ? j : j.texts || []) taken.add(`${r.key}|${r.lang}`);
  }
  for (const r of imp) assert.equal(taken.has(`${r.key}|fi`), false, `${r.key} on jo toisessa tuonnissa`);
  assert.equal(TX.calText('fill_pct', { pct: 80 }, 'fi'), '80 %');
  assert.equal(TX.calText('pv_res_blocked', { n: 3 }, 'fi'), 'Sulkua ei voi tallentaa: ajalla on 3 varausta. Siirrä tai peru ne ensin.');
  assert.equal(TX.calText('fill_aria', { pct: 50, booked: 5, capacity: 10 }, 'fi'), 'Täyttöaste 50 %, 5 / 10 paikkaa. Avaa päivänäkymä.');
  assert.equal(TX.calText('fill_title', null, 'en'), 'Täyttöaste', 'puuttuva EN putoaa FI:hin');
  assert.equal(TX.calText('puuttuu_kokonaan', null, 'fi'), 'puuttuu_kokonaan');
});

test('migraatio 368: vain uusia funktioita, ei datamuutoksia eikä nykyisten muutoksia', () => {
  const m = read(MIG);
  const code = m.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.deepEqual([...code.matchAll(/create function ([a-z_.0-9]+)/g)].map((x) => x[1]).sort(),
    ['booking._capacity_range_core', 'booking.admin_capacity_range', 'booking.admin_preview_block', 'booking.admin_update_block']);
  assert.doesNotMatch(code, /create or replace/i, 'ei korvaa yhtään nykyistä funktiota');
  assert.doesNotMatch(code, /\balter (table|function)\b|\bdrop\b|\btruncate\b|\bcreate (table|trigger|index)\b/i);
  assert.doesNotMatch(code, /insert into|delete from/i, 'ei dataa');
  // vain yksi kirjoitus: admin_update_block päivittää space_blocks-rivin
  assert.deepEqual([...code.matchAll(/\bupdate ([a-z_.]+) set/g)].map((x) => x[1]), ['booking.space_blocks']);
  assert.doesNotMatch(code, /closure_(events|calendars|exports|outbox|event_rules)|schedule_rules\s+set|product_price_variants/i, 'ei sulku-, hinta- tai sääntödataa');
  assert.match(code, /perform booking\._require_permission\('blocks\.manage'\)/);
  assert.match(code, /closure_managed/); assert.match(code, /event_managed/); assert.match(code, /has_reservations/);
  assert.doesNotMatch(code, /grant execute on function booking\._capacity_range_core[^;]*(anon|authenticated)/);
  for (const sig of ['admin_capacity_range(date, date)', 'admin_preview_block(bigint, timestamptz, timestamptz, bigint)', 'admin_update_block(bigint, timestamptz, timestamptz, text)']) {
    assert.ok(code.includes(`revoke all on function booking.${sig} from public, anon`), sig);
  }
  const r = read(ROLL);
  assert.equal([...r.matchAll(/^drop function /gm)].length, 4);
  assert.doesNotMatch(r.split('\n').filter((l) => !l.startsWith('--')).join('\n'), /delete|\bupdate\b|truncate/i);
  assert.ok(existsSync(href('../supabase/tests/t368_calendar_capacity_block_edit.sql')));
  assert.match(m, /Rollback: rollbacks\/20261203180000_booking_368_ROLLBACK\.sql/);
});

test('migraatio 368 ei kosketa Tapion eikä sulkujen nykyisiä polkuja', () => {
  const migs = readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.includes('booking_368'));
  assert.equal(migs.length, 1);
  const code = read(MIG).split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  for (const name of ['shift_offer_ensure_closure', 'admin_create_block', 'admin_delete_block', 'apply_closure_events', 'space_blocks_managed_guard', 'closure_blocks_outbox_trg', '_sessions']) {
    assert.doesNotMatch(code, new RegExp(`(create|alter|drop)\\s+(or replace\\s+)?(function|trigger)\\s+[a-z_.]*\\b${name}\\b`, 'i'), name);
  }
  assert.doesNotMatch(code, /svc_/);
});

test('kalenteri: täyttöaste linkkinä päivään, sulkujen lajit palvelimelta, muokkaus vain käsin tehdyille', () => {
  const c = read('../admin/views/calendar.js');
  assert.match(c, /admin_capacity_range/);
  assert.match(c, /dayHref\(ds\)/);
  assert.match(c, /data-testid': 'cal-fill'/);
  assert.match(c, /data-testid': 'cal-open-day'/);
  assert.match(c, /blockEditable\(kinds\.get\(Number\(b\.id\)\)\)/);
  assert.match(c, /ctx\.can\?\.\('blocks\.manage'\)/);
  assert.match(c, /blockDialog\(state\.sel, refs/);
  assert.doesNotMatch(c, /innerHTML/);
  // nykyiset haut säilyvät
  for (const rpcName of ['admin_list_reservations', 'admin_upcoming_shifts', 'admin_calendar_space_blocks', 'admin_event_list']) assert.match(c, new RegExp(rpcName));
  const b = read('../admin/views/blocks.js');
  assert.match(b, /admin_preview_block/); assert.match(b, /admin_update_block/); assert.match(b, /admin_create_block/); assert.match(b, /admin_delete_block/);
  assert.match(b, /export function blockList/); assert.match(b, /export function blockDialog/); assert.match(b, /export function blockEditDialog/);
  assert.match(b, /if \(cal \|\| evt \|\| !canManage\) ?\? ?null|cal \|\| evt \|\| !canManage \? null/, 'kalenteri- ja tapahtumasulut eivät saa muokkaus- tai poistopainiketta');
  assert.doesNotMatch(b, /innerHTML/);
  // vanhat kutsujat toimivat ilman muutoksia
  assert.match(read('../admin/views/day.js'), /blockList\(view\.blocks, refs, \(\) => \{ dlg\?\.close\(\); reload\(\); \}, 'Ei sulkuja\.'\)/);
  assert.match(read('../admin/views/resources.js'), /blockList\(blocks, refs, reload, 'Ei tulevia sulkuja\.'\)/);
});

test('build ja työnkulku: uudet tiedostot mukana', () => {
  const bp = readRoot('scripts/build-pages.mjs');
  for (const f of ['calendar-fill-logic.js', 'calendar-texts.js', 'views/blocks.js']) assert.ok(bp.includes(`'${f}'`), f);
  assert.match(readRoot('.github/workflows/pages.yml'), /node --test booking\/tests\/kalenteri-368\.test\.mjs/);
});

// ---- mock-RPC:t ----
const mkMock = ({ perms = ['blocks.manage'], reservations = [] } = {}) => {
  const now = new Date('2026-12-03T12:00:00Z');
  const resources = [{ id: 1, code: 'savusauna', name: 'Savusauna', kind: 'space' }, { id: 2, code: 'rauni', name: 'Rauni', kind: 'space' }];
  const st = { perms, products: [{ id: 5, name: 'Yleinen vuoro', active: true }], reservations };
  const h = viewsMockHandlers({ st, need: (p) => { if (!st.perms.includes(p)) throw Object.assign(new Error('forbidden'), { code: 'forbidden' }); }, err: (code, msg) => Object.assign(new Error(msg), { code }), now, resources });
  return { st, h };
};
test('mock: täyttöaste, esikatselu ja muokkaus', () => {
  const { st, h } = mkMock({ reservations: [{ reservation_id: 9, order_no: 'T-9', status: 'confirmed', persons: 2, starts_at: '2026-12-04T14:00:00.000Z', ends_at: '2026-12-04T15:00:00.000Z', customer_name: 'Testi', product_name: 'Yleinen', space_code: 'savusauna' }] });
  const cap = h.admin_capacity_range({ p_from: '2026-12-01', p_to: '2026-12-10' });
  assert.equal(cap.days.length, 10);
  assert.ok(cap.days.every((d) => d.fill_pct === null || (d.fill_pct >= 0 && d.fill_pct <= 100)));
  assert.ok(cap.blocks.every((b) => ['manual', 'calendar', 'event'].includes(b.kind)));
  const pv = h.admin_preview_block({ p_space_id: 1, p_starts_at: '2026-12-04T13:00:00.000Z', p_ends_at: '2026-12-04T16:00:00.000Z' });
  assert.equal(pv.can_save, false);
  assert.equal(pv.reservations[0].order_no, 'T-9');
  const ok = h.admin_preview_block({ p_space_id: 1, p_starts_at: '2026-12-05T13:00:00.000Z', p_ends_at: '2026-12-05T16:00:00.000Z' });
  assert.equal(ok.can_save, true);
  const id = h.admin_create_block({ p_space_id: 1, p_starts_at: '2026-12-05T13:00:00.000Z', p_ends_at: '2026-12-05T16:00:00.000Z', p_reason: 'x' }).id;
  assert.equal(h.admin_update_block({ p_id: id, p_starts_at: '2026-12-05T13:00:00.000Z', p_ends_at: '2026-12-05T16:00:00.000Z', p_reason: 'x' }).unchanged, true);
  assert.equal(h.admin_update_block({ p_id: id, p_starts_at: '2026-12-05T13:00:00.000Z', p_ends_at: '2026-12-05T17:00:00.000Z', p_reason: ' y ' }).ok, true);
  assert.equal(st.spaceBlocks.find((b) => b.id === id).reason, 'y');
  assert.throws(() => h.admin_update_block({ p_id: id, p_starts_at: '2026-12-04T13:00:00.000Z', p_ends_at: '2026-12-04T16:00:00.000Z', p_reason: 'y' }), (e) => e.code === 'has_reservations');
  assert.throws(() => h.admin_update_block({ p_id: id, p_starts_at: '2026-12-05T17:00:00.000Z', p_ends_at: '2026-12-05T13:00:00.000Z', p_reason: 'y' }), (e) => e.code === 'bad_range');
  st.spaceBlocks.push({ id: 99, space_id: 1, resource_code: 'savusauna', starts_at: '2026-12-08T10:00:00.000Z', ends_at: '2026-12-08T12:00:00.000Z', reason: 'kal', closure_event_id: 7, active: true });
  assert.throws(() => h.admin_update_block({ p_id: 99, p_starts_at: '2026-12-08T10:00:00.000Z', p_ends_at: '2026-12-08T11:00:00.000Z', p_reason: 'kal' }), (e) => e.code === 'closure_managed');
  assert.equal(h.admin_capacity_range({ p_from: '2026-12-08', p_to: '2026-12-08' }).blocks.find((b) => b.id === 99).kind, 'calendar');
});
test('mock: ilman blocks.manage -oikeutta ei esikatselua eikä muokkausta', () => {
  const { h } = mkMock({ perms: [] });
  assert.throws(() => h.admin_preview_block({ p_space_id: 1, p_starts_at: '2026-12-05T13:00:00.000Z', p_ends_at: '2026-12-05T16:00:00.000Z' }), (e) => e.code === 'forbidden');
  assert.throws(() => h.admin_update_block({ p_id: 1, p_starts_at: '2026-12-05T13:00:00.000Z', p_ends_at: '2026-12-05T16:00:00.000Z' }), (e) => e.code === 'forbidden');
});
