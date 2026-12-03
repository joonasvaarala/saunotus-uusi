// UX-vaihe 3 / osa 8 (HALL-KASSA-01/02): Pikakassan tiskimyynti: QR-linkki ilman sähköpostia, esivalittu maksutapa, erillisellä päätteellä veloitetun maksun kirjaus.
// Ei verkkoa eikä tietokantaa; mikään ei lähetä viestiä, kutsu SumUpia tai liikuta rahaa. SQL-testi t370 ajetaan paikallisessa PG17:ssä.
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import test from 'node:test';

const href = (rel) => new URL(rel, import.meta.url);
const read = (rel) => readFileSync(href(rel), 'utf8');
const readRoot = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
const L = await import(href('../admin/pos-logic.js'));
const TX = await import(href('../admin/pos-texts.js'));
const { createAdminMock } = await import(href('../admin/options-mock.js'));

const MIG = '../supabase/migrations/20261203210000_booking_370_pos_counter_sales.sql';
const ROLL = '../supabase/rollbacks/20261203210000_booking_370_ROLLBACK.sql';
const base = [
  { code: 'payment_link', handler: 'payment_link', channels: ['pos'], active: true, sort_order: 10 },
  { code: 'sumup', handler: 'sumup', channels: ['pos'], active: true, sort_order: 14 },
];

test('counterTenders: QR-linkki seuraa maksulinkkiä; päätekirjaus vain kun palvelin sallii', () => {
  const none = L.counterTenders(base, { external_terminal_enabled: false, can_mark_external: false });
  assert.deepEqual(none.map((t) => t.code), ['payment_link', 'payment_link_qr', 'sumup']);
  assert.deepEqual(L.counterTenders(base, null).map((t) => t.code), ['payment_link', 'payment_link_qr', 'sumup']);
  assert.deepEqual(L.counterTenders(base, { external_terminal_enabled: true, can_mark_external: false }).map((t) => t.code), ['payment_link', 'payment_link_qr', 'sumup']);
  assert.deepEqual(L.counterTenders(base, { external_terminal_enabled: false, can_mark_external: true }).map((t) => t.code), ['payment_link', 'payment_link_qr', 'sumup']);
  assert.deepEqual(L.counterTenders(base, { external_terminal_enabled: true, can_mark_external: true }).map((t) => t.code), ['payment_link', 'payment_link_qr', 'sumup', 'terminal_external']);
  // ei maksulinkkiä → ei QR-linkkiäkään; ei tuplia uudelleenkutsussa
  assert.deepEqual(L.counterTenders([base[1]], null).map((t) => t.code), ['sumup']);
  const once = L.counterTenders(base, { external_terminal_enabled: true, can_mark_external: true });
  assert.equal(L.counterTenders(once, { external_terminal_enabled: true, can_mark_external: true }).length, once.length);
});

test('tenderAvailable: QR-linkki = maksulinkin saatavuus; päätekirjaus vain modes.pos_external_terminal === true', () => {
  const qr = { code: 'payment_link_qr', handler: 'payment_link_qr', active: true };
  assert.equal(L.tenderAvailable(qr, { montonio_mode: 'live' }), true);
  assert.equal(L.tenderAvailable(qr, { montonio_mode: 'off' }), false);
  const ext = { code: 'terminal_external', handler: 'terminal_external', active: true };
  assert.equal(L.tenderAvailable(ext, {}), false);
  assert.equal(L.tenderAvailable(ext, { pos_external_terminal: 'true' }), false);
  assert.equal(L.tenderAvailable(ext, { pos_external_terminal: true }), true);
  assert.equal(L.tenderAvailable(ext, null), false);
  // vanha sääntö: korttipääte (SumUp) vain tiloissa test/live
  assert.equal(L.tenderAvailable(base[1], { sumup_mode: 'off' }), false);
  assert.equal(L.tenderAvailable(base[1], { sumup_mode: 'live' }), true);
});

test('defaultTender: viimeksi käytetty tai ainoa; ei koskaan päätekirjausta', () => {
  const all = L.counterTenders(base, { external_terminal_enabled: true, can_mark_external: true });
  const modes = { montonio_mode: 'live', sumup_mode: 'live', pos_external_terminal: true };
  assert.equal(L.defaultTender(all, modes, 'sumup'), 'sumup');
  assert.equal(L.defaultTender(all, modes, 'payment_link_qr'), 'payment_link_qr');
  assert.equal(L.defaultTender(all, modes, 'terminal_external'), null, 'päätekirjausta ei esivalita muistista');
  assert.equal(L.defaultTender(all, modes, null), null, 'useampi vaihtoehto eikä muistia → ei esivalintaa');
  assert.equal(L.defaultTender(all, { ...modes, sumup_mode: 'off', montonio_mode: 'off' }, null), null, 'ainoa jäljellä on päätekirjaus → ei esivalintaa');
  assert.equal(L.defaultTender(all, { ...modes, montonio_mode: 'off' }, null), 'sumup', 'ainoa käytettävissä oleva (ilman päätekirjausta)');
  assert.equal(L.defaultTender(all, { ...modes, sumup_mode: 'off' }, 'sumup'), null, 'muistettu mutta ei enää käytettävissä');
  assert.equal(L.defaultTender([], modes, 'sumup'), null);
  assert.equal(L.defaultTender(null, modes, null), null);
});

test('externalErrorKey ja tekstit kattavat palvelimen virhekoodit', () => {
  assert.equal(L.externalErrorKey({ details: { details: 'amount_mismatch' } }), 'ext_err_amount_mismatch');
  assert.equal(L.externalErrorKey({ code: 'payment_in_progress' }), 'ext_err_payment_in_progress');
  assert.equal(L.externalErrorKey({ message: 'Ei oikeutta tähän toimintoon (pos.use)' }), 'ext_err_forbidden');
  assert.equal(L.externalErrorKey({ code: 'outo' }), null);
  assert.equal(L.externalErrorKey(null), null);
  for (const c of L.EXTERNAL_ERROR_CODES) assert.notEqual(TX.posText(`ext_err_${c}`, 'fi'), `ext_err_${c}`, c);
});

test('tekstit: FI-sanakirja = tuonti 211; ei HTML:ää, ei summia, ei päällekkäisyyttä muiden avainten kanssa', () => {
  const imp = JSON.parse(readRoot('content/site-texts.pending-import-211.json'));
  const keys = Object.keys(TX.POS_COUNTER_TEXTS.fi);
  assert.equal(imp.length, keys.length);
  assert.deepEqual(imp.map((r) => r.key).sort(), keys.map((k) => `ui.pos.${k}`).sort());
  const seen = new Set();
  for (const r of imp) {
    assert.equal(r.lang, 'fi', r.key); assert.equal(r.class, 'normal'); assert.equal(r.kind, 'plain');
    assert.equal(r.text, TX.POS_COUNTER_TEXTS.fi[r.key.replace('ui.pos.', '')], r.key);
    assert.ok(r.max_len >= r.text.length, r.key); assert.deepEqual(r.placeholders, [], r.key);
    assert.doesNotMatch(r.text, /<|&[a-z]+;|\{\{/, `${r.key}: ei HTML:ää eikä paikkamerkkejä`);
    assert.doesNotMatch(r.text, /\d+[,.]\d{2}\s*€/, `${r.key}: ei kiinteää summaa`);
    assert.equal(seen.has(r.key), false, r.key); seen.add(r.key);
  }
  // avaimet eivät törmää muihin pikakassan sanakirjoihin eikä muihin tuontitiedostoihin
  for (const [name, dict] of Object.entries(TX)) {
    if (name === 'POS_COUNTER_TEXTS' || !name.startsWith('POS_') || !dict || typeof dict !== 'object') continue;
    for (const lang of ['fi', 'en']) for (const k of Object.keys(dict[lang] || {})) assert.equal(keys.includes(k), false, `${k} on jo ${name}:ssa`);
    for (const k of Object.keys(dict)) if (typeof dict[k] === 'string') assert.equal(keys.includes(k), false, `${k} on jo ${name}:ssa`);
  }
  const taken = new Set();
  for (const f of readdirSync(new URL('../../content/', import.meta.url))) {
    if (!/^site-texts\.(pending-import-|imported)/.test(f) || f === 'site-texts.pending-import-211.json' || !f.endsWith('.json')) continue;
    const j = JSON.parse(readRoot(`content/${f}`));
    for (const r of Array.isArray(j) ? j : j.texts || []) taken.add(`${r.key}|${r.lang}`);
  }
  for (const r of imp) assert.equal(taken.has(`${r.key}|fi`), false, `${r.key} on jo toisessa tuonnissa`);
  assert.equal(TX.posText('ext_button', 'fi'), 'Maksettu päätteellä');
  assert.equal(TX.posText('ext_button', 'en'), 'Maksettu päätteellä', 'puuttuva EN putoaa FI:hin');
});

test('migraatio 370: 3 uutta funktiota + uusi kytkin (false), ei muutoksia olemassa olevaan', () => {
  const m = read(MIG);
  const code = m.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.deepEqual([...code.matchAll(/create function ([a-z_.0-9]+)/g)].map((x) => x[1]).sort(), ['booking.admin_pos_counter_options', 'booking.admin_pos_link_qr', 'booking.admin_pos_mark_paid_terminal']);
  assert.doesNotMatch(code, /create or replace/i);
  assert.doesNotMatch(code, /\balter (table|function)\b|\bdrop\b|\btruncate\b|\bcreate (table|trigger|index)\b|delete from/i);
  // ainoat kirjoitukset: kytkin (oletus false), payments-rivi, orders.internal_note, audit_log
  assert.deepEqual([...code.matchAll(/insert into ([a-z_.]+)/g)].map((x) => x[1]).sort(), ['booking.audit_log', 'booking.payments', 'booking.settings']);
  assert.deepEqual([...code.matchAll(/\bupdate ([a-z_.]+) set/g)].map((x) => x[1]), ['booking.orders']);
  assert.match(code, /'pos_external_terminal_enabled', 'false'::jsonb/);
  assert.match(code, /on conflict \(key\) do nothing/);
  // QR-linkki: ei sähköpostia, ei asiakasta
  const qr = code.slice(code.indexOf('create function booking.admin_pos_link_qr'), code.indexOf('create function booking.admin_pos_mark_paid_terminal'));
  assert.doesNotMatch(qr, /_enqueue_email|email_outbox|customers|insert into|update /i, 'QR-linkki ei kirjoita muuta kuin _create_link_payment');
  assert.match(qr, /_create_link_payment\(o\.id, null, 'pikakassa'\)/);
  // päätekirjaus: kytkin, oikeus, summa, avoin maksu, olemassa oleva maksupolku; ei rahaliikennettä eikä viestejä
  const ext = code.slice(code.indexOf('create function booking.admin_pos_mark_paid_terminal'), code.indexOf('revoke all'));
  assert.match(ext, /_require_permission\('pos\.use'\)/);
  assert.match(ext, /_flag_on\('pos_external_terminal_enabled'\)/);
  assert.match(ext, /amount_mismatch/); assert.match(ext, /payment_in_progress/);
  assert.match(ext, /booking\.payment_mark_paid\('manual'/);
  assert.match(ext, /'card_terminal', 'manual'/);
  assert.doesNotMatch(ext, /_enqueue_email|email_outbox|sumup|montonio|_do_refunds|admin_refund|http|net\./i, 'ei viestejä, maksupalveluita tai hyvityksiä');
  assert.doesNotMatch(code, /space_blocks|closure_|receipt_auto_send|call_button_enabled|annual_card_sale_enabled|procountor|daily_prepare|export_mark|dispatch/i);
  for (const sig of ['admin_pos_counter_options()', 'admin_pos_link_qr(bigint)', 'admin_pos_mark_paid_terminal(bigint, numeric, text)']) {
    assert.ok(code.includes(`revoke all on function booking.${sig} from public, anon`), sig);
    assert.ok(code.includes(`grant execute on function booking.${sig} to authenticated, service_role`), sig);
  }
  const r = read(ROLL);
  assert.equal([...r.matchAll(/^drop function /gm)].length, 3);
  assert.match(r, /delete from booking\.settings where key = 'pos_external_terminal_enabled' and value = 'false'::jsonb/);
  assert.ok(existsSync(href('../supabase/tests/t370_pos_counter_sales.sql')));
  assert.match(m, /Rollback: rollbacks\/20261203210000_booking_370_ROLLBACK\.sql/);
  assert.equal(readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.includes('booking_370')).length, 1);
});

test('käyttöliittymä: ei sähköpostia QR-polussa, vahvistus ennen päätekirjausta, ei SumUp-kutsuja kirjauksessa', () => {
  const s = read('../admin/pos-screen.js');
  const qr = s.slice(s.indexOf("chosen.handler === 'payment_link_qr') {"), s.indexOf("chosen.handler === 'checkoutx') {\n          await startCheckoutx"));
  assert.match(qr, /admin_pos_link_qr/);
  assert.doesNotMatch(qr, /admin_pos_send_link|admin_pos_set_receipt_email|p_email/, 'QR-polku ei lähetä eikä tallenna sähköpostia');
  const ext = s.slice(s.indexOf('async function payExternal()'), s.indexOf('function externalBox()'));
  assert.match(ext, /confirmAsk\(/);
  assert.ok(ext.indexOf('confirmAsk(') < ext.indexOf("rpc('admin_pos_checkout'"), 'vahvistus ennen tilauksen luontia');
  assert.match(ext, /admin_pos_mark_paid_terminal/);
  assert.match(ext, /p_email: null/);
  assert.doesNotMatch(ext, /sumup-pos|fn\(|admin_pos_send_link|admin_pos_set_receipt_email|refund/i);
  assert.match(ext, /admin_pos_void/, 'epäonnistunut kirjaus peruu avoimen kassatilauksen');
  assert.match(s, /admin_pos_counter_options/);
  assert.match(s, /pos\.lastTender/);
  assert.match(s, /if \(chosen\.handler === 'terminal_external'\) \{ await payExternal\(\); return; \}/);
  assert.match(s, /!payInfo\.qrOnly && phase === 'paying'/, 'sähköpostitilan kysely ohitetaan QR-polussa');
  for (const f of ['admin_pos_counter_options', 'admin_pos_link_qr', 'admin_pos_mark_paid_terminal']) assert.match(read('../admin/options-mock.js'), new RegExp(`${f}:`));
});

test('mock: QR-linkki ei luo asiakasta eikä sähköpostia; päätekirjaus vaatii kytkimen, summan ja vahvistetun tilan', async () => {
  const mock = createAdminMock({ delay: 0, sumup: true });
  const call = (name, args) => mock.rpc(name, args);
  const o = await call('admin_pos_checkout', { p_items: [{ product_id: 101, quantity: 1 }], p_locale: 'fi', p_email: null });
  const mail0 = (await call('admin_pos_email_status', { p_order_id: o.order_id }).catch(() => null));
  const link = await call('admin_pos_link_qr', { p_order_id: o.order_id });
  assert.equal(link.qr_only, true); assert.equal(link.email_queued, false); assert.match(link.link_path, /\?p=/);
  assert.equal((await call('admin_pos_status', { p_order_id: o.order_id })).payment_status, 'pending');
  assert.equal(mail0?.status ?? null, null);
  // päätekirjaus pois (oletus)
  const opts = await call('admin_pos_counter_options');
  assert.equal(opts.external_terminal_enabled, false); assert.equal(opts.can_mark_external, false);
  const o2 = await call('admin_pos_checkout', { p_items: [{ product_id: 101, quantity: 1 }], p_locale: 'fi', p_email: null });
  await assert.rejects(() => call('admin_pos_mark_paid_terminal', { p_order_id: o2.order_id, p_amount: o2.total, p_reference: null }), (e) => e.code === 'external_terminal_disabled' || /ei ole käytössä/.test(e.message));
  // päällä
  const on = createAdminMock({ delay: 0, sumup: true, posExternal: true });
  const o3 = await on.rpc('admin_pos_checkout', { p_items: [{ product_id: 101, quantity: 2 }], p_locale: 'fi', p_email: null });
  assert.deepEqual(await on.rpc('admin_pos_counter_options').then((r) => [r.external_terminal_enabled, r.can_mark_external]), [true, true]);
  await assert.rejects(() => on.rpc('admin_pos_mark_paid_terminal', { p_order_id: o3.order_id, p_amount: o3.total - 1, p_reference: null }), (e) => e.code === 'amount_mismatch');
  const done = await on.rpc('admin_pos_mark_paid_terminal', { p_order_id: o3.order_id, p_amount: o3.total, p_reference: 'slip 1' });
  assert.equal(done.payment_status, 'paid'); assert.equal(done.status, 'confirmed'); assert.ok(done.receipt_no);
  await assert.rejects(() => on.rpc('admin_pos_mark_paid_terminal', { p_order_id: o3.order_id, p_amount: o3.total, p_reference: null }), (e) => e.code === 'order_not_editable');
});

test('build ja CI tuntevat uuden testin', () => {
  assert.match(readRoot('.github/workflows/pages.yml'), /kassa-tiski-370\.test\.mjs/);
});
