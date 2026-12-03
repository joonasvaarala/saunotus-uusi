// UX-vaihe 3 / osa 9 (HALL-VIESTIT-01, HALL-KAYTTAJAT-01): viestikomponentti (paikkamerkit, esikatselu, arkistointi) ja käyttäjänäkymä (kutsun tila, roolit, nimi).
// Ei verkkoa eikä tietokantaa; mikään ei lähetä viestiä, kutsua tai muuta tunnuksia. SQL-testi t371 ajetaan paikallisessa PG17:ssä.
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import test from 'node:test';

const href = (rel) => new URL(rel, import.meta.url);
const read = (rel) => readFileSync(href(rel), 'utf8');
const readRoot = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const C = await import(href('../admin/message-compose-logic.js'));
const K = await import(href('../admin/kayttajat-logic.js'));
const MX = await import(href('../admin/viestit-texts.js'));
const UX = await import(href('../admin/kayttajat-texts.js'));
const { createAdminMock } = await import(href('../admin/options-mock.js'));

const MIG = '../supabase/migrations/20261203202044_booking_371_messages_users.sql';
const ROLL = '../supabase/rollbacks/20261203202044_booking_371_ROLLBACK.sql';

test('usedPlaceholders: samat tapaukset kuin SQL-testissä C7–C22 (C-järjestys, ei toistoja, sisäkkäiset sulut)', () => {
  assert.deepEqual(C.usedPlaceholders('Hei {asiakas_nimi} {tuote} {asiakas_nimi}', 'Teksti {päivämäärä} {Asiakas_nimi}'), ['Asiakas_nimi', 'asiakas_nimi', 'päivämäärä', 'tuote']);
  assert.deepEqual(C.usedPlaceholders('{{tuote}} ei{ } {a.b} <b>{tuote}</b>'), [' ', 'a.b', 'tuote']);
  assert.deepEqual(C.usedPlaceholders(null, undefined, ''), []);
  assert.deepEqual(C.usedPlaceholders('{' + 'x'.repeat(41) + '}'), [], 'yli 40 merkkiä ei ole paikkamerkki');
  assert.deepEqual(C.usedPlaceholders('{a\nb}'), [], 'rivinvaihto ei kuulu paikkamerkkiin');
});

test('placeholderReport: tuntemattomat, FI/EN-ero ja EN-vara (sama säännöstö kuin admin_message_preview)', () => {
  let r = C.placeholderReport('template', { subject_fi: 'Hei {asiakas_nimi}', body_fi: 'Teksti {tuote} {päivämäärä} {Asiakas_nimi}', subject_en: 'Hi', body_en: 'Text {asiakas_nimi} {tuote}' });
  assert.deepEqual(r.unknown.fi, ['Asiakas_nimi', 'päivämäärä']);
  assert.deepEqual(r.only_in_fi, []); assert.deepEqual(r.only_in_en, []);
  r = C.placeholderReport('template', { subject_fi: 'Hei', body_fi: '{tuote} {saapumisaika}', subject_en: 'Hi', body_en: '{tuote}' });
  assert.deepEqual(r.only_in_fi, ['saapumisaika']); assert.deepEqual(r.only_in_en, []);
  r = C.placeholderReport('template', { subject_fi: 'Hei', body_fi: '{tuote} {saapumisaika}' });
  assert.deepEqual(r.only_in_fi, [], 'EN tyhjä → ei eroa'); assert.deepEqual(r.en_fallback, { subject: true, short: false, body: true });
  r = C.placeholderReport('customer', { subject_fi: 'Muutos: {tuote}', body_fi: 'Hei {asiakkaan nimi}, {päivämäärä} klo {kellonaika}, {henkilömäärä} hlö. {tilauslinkki}', subject_en: 'Change: {tuote}', body_en: 'Hi {asiakkaan nimi}, {päivämäärä} at {kellonaika}' });
  assert.deepEqual(r.unknown, { fi: [], en: [] }); assert.deepEqual(r.only_in_fi, ['henkilömäärä', 'tilauslinkki']);
  r = C.placeholderReport('customer', { subject_fi: 'A {asiakas_nimi}', body_fi: 'B {tuote}' });
  assert.deepEqual(r.unknown.fi, ['asiakas_nimi'], 'pohjan paikkamerkki ei kelpaa asiakasviestissä');
  r = C.placeholderReport('event', { subject_fi: 'Aihe {x}', body_fi: 'Teksti {tuote}' });
  assert.deepEqual(r.unknown.fi, ['tuote', 'x']);
  assert.deepEqual(C.placeholderReport('outo', { body_fi: '{tuote}' }).unknown.fi, ['tuote'], 'tuntematon tyyppi: ei sallittuja');
  assert.deepEqual(C.placeholderReport('template').used, { fi: [], en: [] });
});

test('reportWarnings: avaimet ja muuttujat', () => {
  const r = C.placeholderReport('template', { subject_fi: 'Hei {x}', body_fi: '{tuote}', body_en: '{asiakas_nimi}' });
  const w = C.reportWarnings(r);
  assert.deepEqual(w.map((x) => x.key), ['warn_unknown', 'warn_only_fi', 'warn_only_en']);
  assert.equal(w[0].vars.list, '{x}'); assert.equal(w[0].vars.lang, 'FI');
  assert.deepEqual(C.reportWarnings(C.placeholderReport('template', { body_fi: '{tuote}', body_en: '{tuote}' })), []);
  assert.deepEqual(C.reportWarnings(null), []);
  for (const k of ['warn_unknown', 'warn_only_fi', 'warn_only_en']) assert.notEqual(MX.msgxText(k), k);
});

test('readPreview ja previewArgs: virheellinen vastaus → null; tyhjä → null-parametri', () => {
  for (const bad of [null, undefined, {}, { ok: false }, { ok: true }, { ok: true, fi: {} }, 5]) assert.equal(C.readPreview(bad), null);
  const p = C.readPreview({ ok: true, kind: 'template', fi: { subject: 'A', short: 'B', body: 'C' }, en: { subject: 'D', body: 'F' }, unknown: { fi: ['x'] }, only_in_fi: ['y'] });
  assert.equal(p.fi.short, 'B'); assert.equal(p.en.short, ''); assert.deepEqual(p.unknown, { fi: ['x'], en: [] }); assert.deepEqual(p.only_in_fi, ['y']);
  assert.deepEqual(C.previewArgs('template', { subject_fi: 'A', short_fi: '  ', body_fi: 'C', subject_en: '', body_en: undefined }),
    { p_kind: 'template', p_subject_fi: 'A', p_short_fi: null, p_body_fi: 'C', p_subject_en: null, p_short_en: null, p_body_en: null });
  assert.deepEqual(Object.keys(C.previewArgs('event')).sort(), ['p_body_en', 'p_body_fi', 'p_kind', 'p_short_en', 'p_short_fi', 'p_subject_en', 'p_subject_fi']);
});

test('arkistointi: tilat ja virheavaimet', () => {
  assert.equal(C.archiveState(null), 'new'); assert.equal(C.archiveState({}), 'new');
  assert.equal(C.archiveState({ id: 1, active: true }), 'needs_off');
  assert.equal(C.archiveState({ id: 1, active: false }), 'can_archive');
  assert.equal(C.archiveState({ id: 1, active: false, archived_at: '2026-12-03T10:00:00Z' }), 'archived');
  assert.equal(C.archiveState({ id: 1, active: true, archived_at: '2026-12-03T10:00:00Z' }), 'archived');
  assert.equal(C.archiveErrorKey({ details: { details: 'message_active' } }), 'arch_err_active');
  assert.equal(C.archiveErrorKey({ message: 'Arkistoitua viestiä ei voi ottaa käyttöön. Palauta se arkistosta ensin.' }), 'arch_err_archived');
  assert.equal(C.archiveErrorKey({ message: 'Ota viesti ensin pois käytöstä, sitten voit arkistoida sen' }), 'arch_err_active');
  assert.equal(C.archiveErrorKey({ code: 'outo' }), null); assert.equal(C.archiveErrorKey(null), null);
  for (const k of ['arch_err_active', 'arch_err_archived']) assert.notEqual(MX.msgxText(k), k);
});

test('käyttäjät: kutsun tila, yhteenvedon luku, roolinvaihdon suunta ja nimen tarkistus', () => {
  assert.equal(K.statusKey({ invite_status: 'invited' }), 'status_invited');
  assert.equal(K.statusKey({ invite_status: 'blocked' }), 'status_blocked');
  assert.equal(K.statusKey({ active: false }), 'status_inactive', 'ei tilatietoa + ei aktiivinen');
  assert.equal(K.statusKey({}), 'status_active', 'vanha kanta ilman tilaa');
  assert.equal(K.statusKey({ invite_status: 'outo', active: true }), 'status_active');
  assert.equal(K.statusBadgeKind({ invite_status: 'invited' }), 'warn'); assert.equal(K.statusBadgeKind({ invite_status: 'blocked' }), 'err'); assert.equal(K.statusBadgeKind({ invite_status: 'active' }), 'ok');
  for (const k of Object.values(K.STATUS_KEYS)) assert.notEqual(UX.usrxText(k), k);
  for (const bad of [null, {}, { ok: false }, { ok: true, staff: 'x', roles: [] }, { ok: true, staff: [], roles: 'x' }]) assert.equal(K.readOverview(bad), null);
  const ov = K.readOverview({ ok: true, invite_resend_available: false, staff: [{ user_id: 'u1', name: 'A', role: 'staff', active: true, invite_status: 'invited' }, { nope: 1 }, null],
    roles: [{ code: 'admin', label: 'Admin', description: 'D', permissions: ['a', 'b'] }, { code: 'manager', label: 'Mgr', permissions: ['a'] }, { code: 'staff', label: 'St', permissions: [] }, { label: 'ilman koodia' }] });
  assert.equal(ov.staff.length, 1); assert.equal(ov.roles.length, 3); assert.equal(ov.invite_resend_available, false);
  const roles = ov.roles;
  assert.equal(K.roleChange(roles, 'staff', 'manager').direction, 'up');
  assert.equal(K.roleChange(roles, 'admin', 'staff').direction, 'down');
  assert.equal(K.roleChange(roles, 'staff', 'staff').changes, false);
  const toAdmin = K.roleChange(roles, 'manager', 'admin');
  assert.equal(toAdmin.toIsAdmin, true); assert.deepEqual(toAdmin.permissionsGained, ['b']); assert.equal(toAdmin.toDescription, 'D');
  assert.deepEqual(K.roleChange(roles, 'admin', 'manager').permissionsLost, ['b']);
  assert.equal(K.roleChange(roles, 'outo', 'staff').direction, 'same'); assert.equal(K.roleChange(null, 'a', 'b').direction, 'same');
  assert.deepEqual(K.validateStaffName('  Aino   Uusi  '), { ok: true, value: 'Aino Uusi' });
  assert.equal(K.validateStaffName('').ok, false); assert.equal(K.validateStaffName('   ').ok, false); assert.equal(K.validateStaffName('x'.repeat(101)).ok, false);
  assert.equal(K.validateStaffName('x'.repeat(100)).ok, true); assert.equal(K.validateStaffName('ä'.repeat(100)).ok, true);
  assert.equal(K.validateStaffName('a<b').ok, false); assert.equal(K.validateStaffName('a>b').ok, false); assert.equal(K.validateStaffName(null).ok, false);
});

test('tekstit: FI-sanakirjat = tuonti 212; ei HTML:ää, ei viestien paikkamerkkejä, ei päällekkäisyyttä', () => {
  const imp = JSON.parse(readRoot('content/site-texts.pending-import-212.json'));
  const dict = { ...MX.MSGX_TEXTS_FI, ...UX.USRX_TEXTS_FI };
  assert.equal(imp.length, Object.keys(dict).length);
  assert.equal(Object.keys(dict).length, Object.keys(MX.MSGX_TEXTS_FI).length + Object.keys(UX.USRX_TEXTS_FI).length, 'MSGX ja USRX eivät törmää');
  const seen = new Set();
  for (const r of imp) {
    assert.equal(r.lang, 'fi', r.key); assert.equal(r.class, 'normal', r.key); assert.equal(r.kind, 'plain', r.key);
    assert.equal(r.text, dict[r.key], r.key);
    assert.ok(r.max_len >= r.text.length, r.key);
    const ph = [...r.text.matchAll(/\{\{var:[a-z_]+\}\}/g)].map((m) => m[0]);
    assert.deepEqual([...r.placeholders].sort(), [...new Set(ph)].sort(), `${r.key}: paikkamerkkilista`);
    assert.doesNotMatch(r.text.replace(/\{\{var:[a-z_]+\}\}/g, ''), /[{}<>]|&[a-z]+;/, `${r.key}: ei HTML:ää eikä yksittäisiä aaltosulkeita`);
    assert.doesNotMatch(r.text, /\d+[,.]\d{2}\s*€/, r.key);
    assert.equal(seen.has(r.key), false, r.key); seen.add(r.key);
    assert.ok(r.key.startsWith('ui.admin.msgx.') || r.key.startsWith('ui.admin.usrx.'), r.key);
  }
  const taken = new Set();
  for (const f of readdirSync(new URL('../../content/', import.meta.url))) {
    if (!/^site-texts\..*\.json$/.test(f) || f === 'site-texts.pending-import-212.json') continue;
    let j; try { j = JSON.parse(readRoot(`content/${f}`)); } catch { continue; }
    for (const r of Array.isArray(j) ? j : j.texts || []) if (r?.key) taken.add(`${r.key}|${r.lang}`);
  }
  for (const r of imp) assert.equal(taken.has(`${r.key}|fi`), false, `${r.key} on jo toisessa tuonnissa`);
  assert.equal(MX.msgxText('ph_title', null, 'en'), 'Paikkamerkit', 'puuttuva EN putoaa FI:hin');
  assert.equal(UX.usrxText('role_confirm_body', { name: 'A', from: 'B', to: 'C' }), 'Käyttäjän A rooli vaihtuu: B → C.');
  assert.equal(UX.usrxText('last_login', {}), 'Viimeksi kirjautunut ', 'puuttuva muuttuja → tyhjä');
});

test('migraatio 371: uudet kohteet vain lisäyksinä, ei lähetystä, ei tunnusten eikä oikeuksien muutoksia', () => {
  const m = read(MIG);
  const code = m.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.deepEqual([...code.matchAll(/create function ([a-z_.0-9]+)/g)].map((x) => x[1]).sort(),
    ['booking._messages_archived_guard', 'booking.admin_archive_message', 'booking.admin_list_messages_ex', 'booking.admin_message_preview', 'booking.admin_staff_overview', 'booking.admin_update_staff']);
  assert.deepEqual([...code.matchAll(/create table ([a-z_.]+)/g)].map((x) => x[1]), ['booking.message_archive']);
  assert.deepEqual([...code.matchAll(/create trigger ([a-z_]+) (before|after) update of active on ([a-z_.]+)/g)].map((x) => `${x[1]}|${x[3]}`), ['messages_archived_guard|booking.messages']);
  assert.doesNotMatch(code, /create or replace/i);
  assert.doesNotMatch(code, /\balter table\b(?! booking\.message_archive enable)|\bdrop\b|\btruncate\b|delete from booking\.(messages|staff|roles|role_permissions|settings)/i);
  assert.deepEqual([...code.matchAll(/insert into ([a-z_.]+)/g)].map((x) => x[1]).sort(), ['booking.audit_log', 'booking.audit_log', 'booking.message_archive']);
  assert.deepEqual([...code.matchAll(/\bupdate ([a-z_.]+) set/g)].map((x) => x[1]), ['booking.staff']);
  assert.match(code, /update booking\.staff set name = v_name where user_id = p_user_id/);
  assert.doesNotMatch(code, /_enqueue_email|email_outbox|messages_dispatch|admin_save_message|admin_event_message_send|admin_customer_message_send|admin_set_staff_role|svc_staff|insert into booking\.(messages|settings|staff)/i);
  assert.doesNotMatch(code, /(update|insert into|delete from) auth\./i, 'auth.users vain luetaan');
  assert.doesNotMatch(code.replace("'invite_resend_available', false", ''), /resend|receipt_auto_send|procountor|annual_card_sale|call_button/i);
  assert.match(code, /from booking\.staff s\s+left join booking\.roles r on r\.code = s\.role\s+left join auth\.users u on u\.id = s\.user_id/);
  assert.doesNotMatch(code.slice(code.indexOf('create function booking.admin_staff_overview')), /encrypted_password|raw_user_meta_data|confirmation_token|recovery_token/i);
  for (const sig of ['admin_archive_message(bigint, boolean)', 'admin_list_messages_ex(boolean)', 'admin_message_preview(text, text, text, text, text, text, text)', 'admin_staff_overview()', 'admin_update_staff(uuid, text)']) {
    assert.ok(code.includes(`revoke all on function booking.${sig} from public, anon`), sig);
    assert.ok(code.includes(`grant execute on function booking.${sig} to authenticated, service_role`), sig);
  }
  assert.match(code, /revoke all on table booking\.message_archive from public, anon, authenticated/);
  assert.match(code, /alter table booking\.message_archive enable row level security/);
  assert.match(code, /_require_permission\('staff\.manage'\)[\s\S]*_require_permission\('staff\.manage'\)/);
  assert.equal([...code.matchAll(/_require_permission\('messages\.edit'\)/g)].length, 3);
  assert.match(m, /Rollback: rollbacks\/20261203202044_booking_371_ROLLBACK\.sql/);
  const r = read(ROLL);
  assert.equal([...r.matchAll(/^drop function /gm)].length, 6); assert.match(r, /drop trigger if exists messages_archived_guard on booking\.messages/); assert.match(r, /drop table if exists booking\.message_archive/);
  assert.ok(existsSync(href('../supabase/tests/t371_messages_users.sql')));
  assert.equal(readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.includes('booking_371')).length, 1);
});

test('käyttöliittymä: esikatselu vain luku, ei lähetysreittejä; roolinvaihto vahvistetaan; ei kutsun uudelleenlähetystä', () => {
  const comp = read('../admin/message-compose.js');
  assert.deepEqual([...comp.matchAll(/rpc\('([a-z_]+)'/g)].map((x) => x[1]), ['admin_message_preview']);
  assert.doesNotMatch(comp, /innerHTML|_send|fn\(|test_send|admin-users/);
  const msg = read('../admin/views/messages.js');
  assert.doesNotMatch(msg, /innerHTML/);
  assert.doesNotMatch(msg, /admin_customer_message_send|admin_event_message_send|messages_dispatch|test_send/);
  assert.match(msg, /admin_list_messages_ex/); assert.match(msg, /admin_archive_message/); assert.match(msg, /messageCompose\(\{ kind: 'template'/);
  const arch = msg.slice(msg.indexOf("data-testid': 'message-archive'"), msg.indexOf("async function edit(row)"));
  assert.ok(arch.indexOf('confirmAsk(') < arch.indexOf('act(true)'), 'vahvistus ennen arkistointia');
  const usr = read('../admin/views/users.js');
  assert.doesNotMatch(usr, /innerHTML/);
  assert.ok(usr.indexOf('confirmAsk(body') < usr.indexOf("rpc('admin_set_staff_role'"), 'vahvistus ennen roolinvaihtoa');
  assert.match(usr, /admin_update_staff/); assert.match(usr, /admin_staff_overview/);
  assert.deepEqual([...usr.matchAll(/action: ([^,}]+)/g)].map((x) => x[1].trim()).sort(), ["'invite'", "s.active ? 'deactivate' : 'reactivate'"].sort(), 'admin-users-toiminnot ennallaan, ei uudelleenlähetystä');
  assert.doesNotMatch(usr, /action: 'resend|resend_invite/);
  assert.match(usr, /\.catch\(\(\) => null\)/, 'vanha kanta ilman uusia funktioita toimii entiseen tapaan');
  assert.doesNotMatch(read('../supabase/functions/admin-users/index.ts'), /resend/i, 'Edge Functionia ei muutettu');
});

test('mock: arkistointi, esikatselu, käyttäjäyhteenveto ja nimen vaihto', async () => {
  const m = createAdminMock({ delay: 0, role: 'admin' });
  const rpc = (n, a) => m.rpc(n, a);
  let list = await rpc('admin_list_messages_ex', { p_include_archived: false });
  assert.equal(list.messages.length, 1); assert.equal(list.archived_count, 0);
  await assert.rejects(() => rpc('admin_archive_message', { p_id: 999 }), (e) => e.code === 'not_found');
  const id = list.messages[0].id;
  assert.equal((await rpc('admin_archive_message', { p_id: id })).archived, true);
  list = await rpc('admin_list_messages_ex', { p_include_archived: false });
  assert.equal(list.messages.length, 0); assert.equal(list.archived_count, 1);
  assert.equal((await rpc('admin_list_messages_ex', { p_include_archived: true })).messages[0].archived_at != null, true);
  assert.equal((await rpc('admin_archive_message', { p_id: id, p_archived: false })).changed, true);
  const pv = await rpc('admin_message_preview', { p_kind: 'template', p_subject_fi: 'Hei {asiakas_nimi}', p_body_fi: '{tuote} {outo}', p_body_en: '{tuote}' });
  assert.equal(pv.fi.subject, 'Hei Matti Meikäläinen'); assert.equal(pv.fi.body, 'Savusauna {outo}'); assert.equal(pv.en.body, 'Smoke sauna'); assert.deepEqual(pv.unknown.fi, ['outo']);
  await assert.rejects(() => rpc('admin_message_preview', { p_kind: 'outo' }), (e) => e.code === 'invalid_kind');
  const ov = await rpc('admin_staff_overview');
  assert.equal(ov.invite_resend_available, false); assert.equal(ov.staff.find((s) => s.user_id === 'mock-3').invite_status, 'invited'); assert.equal(ov.staff.find((s) => s.user_id === 'mock-4').invite_status, 'inactive');
  assert.deepEqual(ov.roles.map((r) => r.code), ['admin', 'manager', 'staff']);
  assert.ok(K.readOverview(ov));
  assert.equal((await rpc('admin_update_staff', { p_user_id: 'mock-2', p_name: '  Uusi   Nimi ' })).name, 'Uusi Nimi');
  await assert.rejects(() => rpc('admin_update_staff', { p_user_id: 'mock-2', p_name: 'a<b' }), (e) => e.code === 'invalid_name');
  const mgr = createAdminMock({ delay: 0, role: 'manager' });
  await assert.rejects(() => mgr.rpc('admin_staff_overview'), (e) => e.code === 'forbidden');
});

test('CI tuntee uuden testin', () => {
  assert.match(readRoot('.github/workflows/pages.yml'), /viestit-kayttajat-371\.test\.mjs/);
});
