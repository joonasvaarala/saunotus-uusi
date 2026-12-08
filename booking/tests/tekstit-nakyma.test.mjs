// UX-vaihe 3 / osa 1: Asetukset › Tekstit. Puhdas logiikka, sanakirja + tuontitiedosto, navigaatio, kokeilutilan RPC:t ja näkymän lähdekooditarkistukset. Ei verkkoa eikä kantaa.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(new URL('../..', import.meta.url).pathname);
const rd = (p) => readFileSync(join(root, p), 'utf8');
const imp = (p) => import(pathToFileURL(join(root, p)));
const L = await imp('booking/admin/texts-logic.js');
const T = await imp('booking/admin/texts-texts.js');
const N = await imp('booking/admin/admin-navigation.js');
const { createAdminMock } = await imp('booking/admin/options-mock.js');
const view = rd('booking/admin/views/texts.js');

test('alueet: jokainen asiakasnäkyvä avainperhe kuuluu täsmälleen yhteen alueeseen, hallinnan avaimet ei mihinkään', () => {
  for (const k of ['email.order.confirmation.subject', 'ui.shop.cta.book', 'ui.order.x.y', 'ui.checkout.a_b', 'ui.gift.x.y', 'ui.vismapay.x.y', 'page.front.hero.cta1', 'seo.front.title', 'nav.brand', 'ui.site.skip', 'ui.card.x.y', 'ui.alt.x.y',
    'product.7.name', 'addon.pyyhe.name', 'giftpkg.a.b', 'faq.a.b', 'policy.a.b', 'hours.a.b', 'location.a.b', 'business.a.b', 'event.a.b', 'schedule.a.b', 'ui.articles.a.b', 'ui.drinks.a.b', 'ui.footer.a.b']) assert.ok(L.areaOfKey(k), k);
  for (const k of ['ui.admin.nav.orders', 'admin.x.y', 'ui.pos.x.y', 'ui.upsell.x.y']) assert.equal(L.areaOfKey(k), null, k);
  assert.equal(L.areaOfKey('ui.shop.cta.book'), 'shop'); assert.equal(L.areaOfKey('email.a.b'), 'email'); assert.equal(L.areaOfKey('page.a.b'), 'site');
  const all = L.AREAS.flatMap((a) => a.families.flatMap((f) => f.prefixes));
  assert.equal(new Set(all).size, all.length, 'prefiksit eivät toistu');
  assert.deepEqual(L.prefixesFor('shop', 'gift'), ['ui.gift.']);
  assert.ok(L.prefixesFor('site', 'all').length > 10);
});

test('whereShown: sähköposti, kauppa ja luettelo heti; sivusto vain build-merkityt; muut julkaisussa; ei listaa = ei väitetä', () => {
  const live = L.liveKeySets({ keys: { fi: ['page.a.b'], en: [] } });
  assert.equal(L.whereShown('email.a.b'), 'email');
  assert.equal(L.whereShown('ui.shop.a'), 'live'); assert.equal(L.whereShown('product.7.name'), 'live');
  assert.equal(L.whereShown('page.a.b', 'fi', live), 'live'); assert.equal(L.whereShown('page.a.b', 'en', live), 'release');
  assert.equal(L.whereShown('seo.a.b', 'fi', live), 'release'); assert.equal(L.whereShown('seo.a.b', 'fi', null), 'unknown');
  assert.equal(L.liveKeySets({}), null); assert.equal(L.liveKeySets({ keys: { fi: 1 } }), null);
});

test('validateText peilaa palvelinta: tyhjä, pituus, HTML, linkkimerkintä, paikkamerkit (täsmälleen sallitut)', () => {
  const row = { kind: 'plain', max_len: 40, placeholders: ['{{price:7}}'] };
  const codes = (t, r = row) => L.validateText(t, r).errors.map((e) => e.code);
  assert.deepEqual(codes('Hinta {{price:7}}'), []);
  assert.deepEqual(codes('  '), ['empty', 'placeholder_mismatch']);
  assert.deepEqual(codes('x'.repeat(41) + ' {{price:7}}'), ['too_long']);
  assert.ok(codes('<b>x</b> {{price:7}}').includes('html')); assert.ok(codes('javascript:x {{price:7}}').includes('html')); assert.ok(codes('a onclick="x" {{price:7}}').includes('html'));
  assert.ok(codes('[a](http://x) {{price:7}}').includes('markup'));
  assert.deepEqual(codes('[a](http://x) {{price:7}}', { ...row, kind: 'lite', max_len: 99 }), []);
  assert.deepEqual(codes('<b>x</b> {{price:7}}', { ...row, kind: 'rich', max_len: 99 }), [], 'rich: palvelin tarkistaa rakenteen');
  assert.deepEqual(codes('ilman'), ['placeholder_mismatch']);
  assert.deepEqual(codes('{{price:8}} {{price:7}}'), ['placeholder_mismatch']);
  assert.deepEqual(codes('{{Price}} {{price:7}}'), ['placeholder_invalid']);
  assert.deepEqual(codes('{{ ei {{price:7}}'), ['placeholder_invalid']);
  assert.deepEqual(codes('a\u0001b {{price:7}}'), ['control']);
});

test('escalation: numerot, hinta, aika, linkki ym. kuten palvelin; pelkkä sanamuoto ei', () => {
  assert.deepEqual(L.escalation('Hinta 49 €', 'Hinta 59 €'), ['numbers']);
  assert.deepEqual(L.escalation('Hinta 49 €', 'Hinta 49 euroa'), ['currency']);
  assert.deepEqual(L.escalation('Alkaa 10:00', 'Alkaa 11:00').includes('time'), true);
  assert.deepEqual(L.escalation('Kiitos', 'Kiitoksia'), []);
  assert.deepEqual(L.escalation('a', 'a https://x.fi'), ['link']);
  assert.deepEqual(L.escalation('Soita 040 1234567', 'Soita 040 7654321').includes('phone'), true);
  assert.deepEqual(L.escalation('a@b.fi', 'c@b.fi'), ['email']);
});

test('savePlan: locked ei, manager ehdottaa suojatun, admin julkaisee, itsehyväksyntä vaatii approve_protected/approve_own', () => {
  const can = (...p) => (x) => p.includes(x);
  const admin = can('texts.propose', 'texts.approve', 'texts.approve_protected', 'texts.manage'), mgr = can('texts.propose', 'texts.approve'), own = can('texts.propose', 'texts.approve', 'texts.approve_own');
  assert.equal(L.savePlan({ can: admin, cls: 'locked' }).mode, 'none');
  assert.equal(L.savePlan({ can: admin, cls: 'normal' }).mode, 'publish');
  assert.equal(L.savePlan({ can: admin, cls: 'protected' }).mode, 'publish');
  assert.equal(L.savePlan({ can: admin, cls: 'normal', esc: ['numbers'] }).mode, 'publish');
  assert.deepEqual([L.savePlan({ can: mgr, cls: 'normal' }).mode, L.savePlan({ can: mgr, cls: 'normal' }).reason], ['propose', 'self_approval']);
  assert.deepEqual([L.savePlan({ can: mgr, cls: 'protected' }).mode, L.savePlan({ can: mgr, cls: 'protected' }).reason], ['propose', 'needs_admin']);
  assert.deepEqual([L.savePlan({ can: mgr, cls: 'normal', esc: ['link'] }).mode, L.savePlan({ can: mgr, cls: 'normal', esc: ['link'] }).reason], ['propose', 'needs_admin']);
  assert.equal(L.savePlan({ can: own, cls: 'normal' }).mode, 'publish');
  assert.equal(L.savePlan({ can: can(), cls: 'normal' }).mode, 'none');
});

test('versionActions: hyväksy/hylkää ehdotukselle, palauta vanhalle; suojattu vaatii approve_protected; locked ei mitään', () => {
  const mgr = (p) => ['texts.approve'].includes(p), adm = (p) => ['texts.approve', 'texts.approve_protected'].includes(p);
  assert.deepEqual(L.versionActions({ status: 'proposed', protected: false }, { can: mgr, cls: 'normal' }), ['approve', 'reject']);
  assert.deepEqual(L.versionActions({ status: 'proposed', protected: true }, { can: mgr, cls: 'protected' }), ['reject']);
  assert.deepEqual(L.versionActions({ status: 'proposed', protected: true }, { can: adm, cls: 'protected' }), ['approve', 'reject']);
  assert.deepEqual(L.versionActions({ status: 'superseded', can_rollback: true }, { can: mgr, cls: 'normal' }), ['rollback']);
  assert.deepEqual(L.versionActions({ status: 'proposed' }, { can: adm, cls: 'locked' }), []);
});

test('groupRows / flagsOf / matchesFilter / insertAt / previewParts', () => {
  const rows = [
    { key: 'b.x', lang: 'en', text: 'B', class: 'normal', needs_translation: true }, { key: 'a.x', lang: 'fi', text: 'A', class: 'protected', pending_count: 1 }, { key: 'b.x', lang: 'fi', text: '', class: 'normal' },
    { key: 'a.x', lang: 'en', text: 'A en', class: 'protected' }, { key: 'c.x', lang: 'xx', text: '?' }, null,
  ];
  const g = L.groupRows(rows);
  assert.deepEqual(g.map((e) => e.key), ['a.x', 'b.x']);
  assert.deepEqual(L.flagsOf(g[0]), ['protected', 'pending']);
  assert.deepEqual(L.flagsOf(g[1]), ['en_stale', 'missing']);
  assert.equal(L.matchesFilter(g[1], 'missing'), true); assert.equal(L.matchesFilter(g[0], 'missing'), false); assert.equal(L.matchesFilter(g[0], 'all'), true);
  assert.deepEqual(L.insertAt('ab', '{{x}}', 1, 1), { text: 'a{{x}}b', caret: 6 });
  assert.deepEqual(L.previewParts('a {{price:7}} b').map((p) => p.t), ['text', 'ph', 'text']);
});

test('sanakirja: kaikki näkymän tt()-avaimet (myös dynaamiset) löytyvät FI-sanakirjasta ja tuontitiedostosta; paikkamerkit täsmäävät', () => {
  const used = new Set([...view.matchAll(/tt\('([a-z_0-9]+)'/g)].map((m) => m[1]));
  const dyn = [
    ...L.AREAS.map((a) => `area_${a.id}`), 'family_all', ...L.AREAS.flatMap((a) => a.families.map((f) => `family_${f.id}`)),
    ...['all', 'pending', 'review', 'en_stale', 'missing'].map((f) => `filter_${f}`), ...['email', 'live', 'release', 'unknown'].flatMap((w) => [`shown_${w}`, `saved_${w}`]),
    ...['numbers', 'currency', 'percent', 'time', 'phone', 'email', 'link'].map((x) => `esc_${x}`), ...['self_approval', 'no_approve', 'needs_admin', 'no_propose', 'locked'].map((x) => `plan_${x}`),
    ...['empty', 'too_long', 'control', 'html', 'markup', 'placeholder_invalid', 'placeholder_mismatch'].map((x) => `err_${x}`), 'lang_fi', 'lang_en',
    ...['published', 'superseded', 'proposed', 'draft', 'approved', 'rejected', 'stale', 'current'].map((s) => `vs_${s}`),
    ...['locked', 'protected', 'pending', 'en_stale', 'review', 'missing'].map((f) => `flag_${f}`),
  ];
  for (const k of [...used, ...dyn]) assert.ok(T.TEXTS_FI[T.PREFIX + k], `puuttuu: ${k}`);
  const imp203 = [...JSON.parse(rd('content/site-texts.pending-import-203.json')), ...JSON.parse(rd('content/site-texts.pending-import-204.json')), ...JSON.parse(rd('content/site-texts.pending-import-224.json')).filter((r) => r.key.startsWith(T.PREFIX))];   // 204 = osa 2: kynän tekstit; 224 = kynä koko sivustolle
  const mine = imp203.filter((r) => r.key.startsWith(T.PREFIX));
  assert.deepEqual(mine.map((r) => r.key).sort(), Object.keys(T.TEXTS_FI).sort());
  const seen = new Set();
  for (const r of imp203) {
    assert.match(r.key, /^[a-z0-9_]+(\.[a-z0-9_-]+)+$/); assert.ok(['fi', 'en'].includes(r.lang));
    assert.ok(!seen.has(`${r.key}|${r.lang}`), r.key); seen.add(`${r.key}|${r.lang}`);
    assert.ok(r.text.length <= r.max_len && r.max_len >= 80, r.key);
    assert.deepEqual(r.placeholders, [...new Set(r.text.match(/\{\{[^{}]*\}\}/g) || [])].sort(), r.key);
    assert.deepEqual([r.class, r.kind], ['normal', 'plain']);
    if (r.key.startsWith(T.PREFIX)) assert.equal(r.lang, 'fi', 'englanti: Kääntäjä');
  }
  assert.equal(T.tt('count', { shown: 2, total: 9 }), 'Näytetään 2 tekstiä (yhteensä 9 hakuehdoilla)');
  assert.equal(T.tt('ei_ole_olemassa'), 'ei_ole_olemassa', 'ei raakaa ui.admin.-polkua');
  T.primeTextsTexts([{ key: 'ui.admin.texts.title', lang: 'fi', text: 'Tekstit (kanta)' }, { key: 'ui.admin.texts.count', lang: 'fi', text: 'Vain {{var:x}}' }]);
  assert.equal(T.tt('title'), 'Tekstit (kanta)');
  assert.equal(T.tt('count', { shown: 1, total: 2 }), 'Näytetään 1 tekstiä (yhteensä 2 hakuehdoilla)', 'puuttuva paikkamerkki → oletus');
});

test('navigaatio: Tekstit on Asetukset-ryhmän välilehti, vain tekstioikeuksilla; vanha osoite #/tekstit avaa sen', () => {
  const g = N.navGroupById('settings');
  const tab = g.tabs.find((t) => t.id === 'tekstit');
  assert.deepEqual([tab.view, tab.path, tab.labelKey], ['texts', 'tekstit', 'ui.admin.nav.texts']);
  assert.deepEqual(N.resolveAdminPath('tekstit'), { path: 'asetukset', legacyReservations: false, groupId: 'settings', tabId: 'tekstit' });
  const ids = (perms) => N.visibleGroupTabs(g, (p) => perms.includes(p)).map((t) => t.id);
  assert.ok(ids(['texts.approve']).includes('tekstit')); assert.ok(ids(['texts.manage']).includes('tekstit'));
  assert.ok(!ids(['settings.edit', 'staff.manage']).includes('tekstit'), 'ilman tekstioikeutta ei välilehteä');
  assert.equal(N.NAV_GROUPS.length, 4, 'päänavigaatioon ei uusia kohtia');
});

test('näkymän lähde: vain tunnetut RPC:t, ei innerHTML:ää, ei suoria taulukirjoituksia, locked ei muokattavissa', () => {
  const rpcs = new Set([...view.matchAll(/rpc\('([a-z_]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...rpcs].sort(), ['admin_texts_approve', 'admin_texts_list', 'admin_texts_mark_reviewed', 'admin_texts_reject', 'admin_texts_rollback', 'admin_texts_versions', 'texts_propose']);
  assert.doesNotMatch(view, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.doesNotMatch(view, /\.insert\(|\.update\(|\.delete\(|from\('/);
  assert.match(view, /readonly: editable \? null : true/);
  assert.match(view, /row\.class !== 'locked' && can\('texts\.propose'\)/);
  assert.match(view, /p_draft: false/);
});

test('kokeilutila: ehdota → hyväksy → palauta; itsehyväksyntäesto (manager), suojattu (vain admin), locked, virheet', async () => {
  const mk = (role) => createAdminMock({ role });
  const adm = mk('admin'), mgr = mk('manager'), staff = mk('staff');
  assert.ok((await adm.rpc('admin_my_permissions')).permissions.includes('texts.approve_protected'));
  assert.ok(!(await mgr.rpc('admin_my_permissions')).permissions.includes('texts.approve_protected'));
  assert.ok(!(await staff.rpc('admin_my_permissions')).permissions.includes('texts.approve'));
  await assert.rejects(() => staff.rpc('admin_texts_list', {}), /Ei oikeutta/);
  const list = await adm.rpc('admin_texts_list', { p_prefix: 'ui.shop.', p_limit: 50 });
  assert.ok(list.items.length >= 2 && list.items.every((r) => r.key.startsWith('ui.shop.')));
  // admin: ehdota + hyväksy + julkaise
  const p = await adm.rpc('texts_propose', { p_key: 'ui.shop.cta.book', p_lang: 'fi', p_text: 'Varaa sauna', p_reason: 'testi', p_draft: false });
  assert.equal(p.status, 'proposed');
  const a = await adm.rpc('admin_texts_approve', { p_version_id: p.version_id, p_note: null, p_publish: true });
  assert.equal(a.status, 'published');
  let v = await adm.rpc('admin_texts_versions', { p_key: 'ui.shop.cta.book', p_lang: 'fi' });
  assert.equal(v.text.text, 'Varaa sauna'); assert.equal(v.versions[0].is_current, true);
  assert.equal((await adm.rpc('admin_texts_versions', { p_key: 'ui.shop.cta.book', p_lang: 'en' })).text.needs_translation, true, 'suomen muutos merkitsee englannin vanhentuneeksi');
  const rb = await adm.rpc('admin_texts_rollback', { p_key: 'ui.shop.cta.book', p_lang: 'fi', p_to_version: 1, p_note: null });
  assert.equal(rb.status, 'published');
  v = await adm.rpc('admin_texts_versions', { p_key: 'ui.shop.cta.book', p_lang: 'fi' });
  assert.equal(v.text.text, 'Varaa aika');
  // virheet
  await assert.rejects(() => adm.rpc('texts_propose', { p_key: 'ui.shop.cta.book', p_lang: 'fi', p_text: 'Varaa aika' }), /ei eroa/);
  await assert.rejects(() => adm.rpc('texts_propose', { p_key: 'product.7.price', p_lang: 'fi', p_text: '59 €' }), /lukittu/);
  await assert.rejects(() => adm.rpc('texts_propose', { p_key: 'ui.shop.cta.book', p_lang: 'fi', p_text: '<b>x</b>' }), /html/);
  await assert.rejects(() => adm.rpc('texts_propose', { p_key: 'email.order.confirmation.subject', p_lang: 'fi', p_text: 'Ilman paikkamerkkiä' }), /placeholder_mismatch/);
  // manager: oman ehdotuksen hyväksyntä estetty; suojattu vaatii adminin
  const mp = await mgr.rpc('texts_propose', { p_key: 'ui.shop.cta.book', p_lang: 'fi', p_text: 'Varaa nyt' });
  await assert.rejects(() => mgr.rpc('admin_texts_approve', { p_version_id: mp.version_id, p_publish: true }), /itse/);
  const pp = await mgr.rpc('texts_propose', { p_key: 'email.reminder.body', p_lang: 'fi', p_text: 'Muistutus: alkaa {{var:time}}.' });
  assert.equal(pp.protected, true);
  await assert.rejects(() => mgr.rpc('admin_texts_approve', { p_version_id: pp.version_id, p_publish: true }), /approve_protected|itse/);
  // vanhentunut pohja
  const s1 = await adm.rpc('texts_propose', { p_key: 'ui.site.skip', p_lang: 'fi', p_text: 'Hyppää sisältöön' });
  const s2 = await adm.rpc('texts_propose', { p_key: 'ui.site.skip', p_lang: 'fi', p_text: 'Siirry päällekkäin' });
  await assert.rejects(() => adm.rpc('admin_texts_approve', { p_version_id: s1.version_id, p_publish: true }), /bad_state|Vain ehdotetun/);
  assert.equal((await adm.rpc('admin_texts_approve', { p_version_id: s2.version_id, p_publish: true })).status, 'published');
});
