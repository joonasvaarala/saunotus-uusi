// Hallinnan kuori: kirjautuminen (Supabase Auth), reititys (hash), roolien mukainen valikko. Näkymät ovat tiedostoissa views/*.js.
import { signIn, signOut, getSession, onAuthChange, rpc, select, adoptSessionFromHash, setPassword, setRpcOverride, setMockSession } from './sb.js';
import { startDayAutoRefresh, isEditingElement } from './day-refresh.js';
import { startOrderBlingWatch } from './order-bling.js';
import { h, toast, errMsg, todayHel, closeDialogs, skeleton, leaveAllowed, setLeaveGuard } from './ui.js';
import { icon } from './icons.js';
import { loadFilterTexts } from './filter-texts.js';
import { primeSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';
import { needsManualRoute, parseAdminHash } from './reservation-query.js';
import { resolveAdminPath, legacyFinanceGiftTarget, compactIdentity, toggleMobileNav, navGroupById, groupAllowed, selectGroupTab, shouldCollapseMobileNav, shouldCollapseOnNavLink } from './admin-navigation.js';
import { setupQuickSearch } from './quick-search.js';
import { loadNavTexts, navText } from './nav-texts.js';
import { reviewAttentionCount } from './review-logic.js';
import { loadOpenPaymentCounts, OPEN_PAYMENTS_EVENT } from './open-payments-logic.js';
import { VCR_RPC } from './voucher-redeem-logic.js';
import { startHallintaPwa } from './pwa.js';
import { getVersionController, startHallintaVersionWatch } from './version-check.js';

const $ = (id) => document.getElementById(id);
// Kokeilutila: osoite /hallinta/?mock=1 → keinoistunto + selaimen oma mock-data (options-mock.js). EI verkkokutsuja eikä kirjautumista; mikään ei tallennu. Ilman parametria ennallaan.
const MOCK = new URLSearchParams(location.search).get('mock') === '1';
// Kokeilutilassa Pikakassan "Korttipääte (SumUp Solo)" on simuloitu (booking_295): ei SumUpia, ei rahaa; ?su=decline hylkää ensimmäisen yrityksen. CheckoutX on piilotettu.
if (MOCK) {
  const mockRole = new URLSearchParams(location.search).get('role');
  const role = ['admin', 'manager', 'staff'].includes(mockRole) ? mockRole : 'manager';
  const staffPerms = ['blocks.manage', 'bookings.manage', 'customers.manage', 'giftcards.manage', 'payments.manage', 'pos.use', 'reports.daily', 'shifts.view'];
  // Kokeilutilan mock-data (options-mock.js + sen apumoduulit) ladataan vain tässä tilassa, ei tuotannon ensilataukseen.
  const { createAdminMock } = await import(new URL('./options-mock.js' + new URL(import.meta.url).search, import.meta.url).href);
  const mock = createAdminMock({ delay: 60, latePaymentScenario: new URLSearchParams(location.search).get('late-paid') === '1', sumup: true, posExternal: new URLSearchParams(location.search).get('pos_ext') === '1', role, perms: role === 'staff' ? staffPerms : undefined });
  setRpcOverride((fn, args) => mock.rpc(fn, args));
  setMockSession({ access_token: 'mock', refresh_token: 'mock', expires_at: 4102444800, user: { email: 'kokeilu@example.com' } });
  window.__adminMock = mock;
  if (new URLSearchParams(location.search).get('shot') === '1') document.body.classList.add('shot');
}
// perms: roolin oikeudet (booking.role_permissions) palvelimelta; can(oikeus) piilottaa/lukitsee kenttiä. Oikeudet pakotetaan silti tietokannassa.
export const ctx = { role: null, roleLabel: '', name: '', perms: [], can: (p) => ctx.perms.includes(p), refs: null };

// Versiotunnus: scripts/build-pages.mjs korvaa tämän rivin (esim. '?v=ab12cd34ef') ja lisää saman tunnuksen kaikkiin importteihin ja index.html:n
// resursseihin, jolloin selaimen välimuistissa oleva vanha moduuli ei sekoitu uuteen julkaisuun. Kehityksessä tyhjä.
const ASSET_VER = '';
const viewUrl = (name, bust) => `./views/${name}.js${ASSET_VER}${bust ? `${ASSET_VER ? '&' : '?'}r=${Date.now()}` : ''}`;
// Näkymämoduulin lataus: epäonnistunut dynaaminen import jää selaimessa muistiin samalle osoitteelle, joten yksi uusinta tehdään
// cache-bust-parametrilla. Jos sekin epäonnistuu, tarkistetaan version.json. Uusi julkaisu ladataan heti uudelleen (virhepalkin sijaan).
// Muuten näytetään selkeä virhe ja "Lataa uudelleen" -painike (ks. route()).
async function loadView(name) {
  try { return await import(viewUrl(name)); } catch (e1) {
    console.warn(`Näkymän ${name} lataus epäonnistui, yritetään uudelleen`, e1);
    try { return await import(viewUrl(name, true)); } catch (e2) {
      const ctrl = getVersionController();
      if (ctrl) {
        try {
          const action = await ctrl.check('load-fail');
          if (action === 'reload') return new Promise(() => {});
        } catch { /* versiotarkistus ei saa peittää varsinaista virhettä */ }
      }
      throw Object.assign(new Error(`Näkymän ${name} lataus epäonnistui`), { loadFailed: true, cause: e2 });
    }
  }
}
const loadErrorView = () => h('div', { class: 'pad', role: 'alert' },
  h('p', { class: 'err', text: 'Näkymän lataus epäonnistui. Syynä on yleensä hetkellinen verkkovirhe tai selaimen välimuistissa oleva vanha versio. Tarkista yhteys ja lataa sivu uudelleen.' }),
  h('button', { class: 'btn primary', type: 'button', onclick: () => location.reload() }, 'Lataa uudelleen'));

const ROUTES = [
  { path: '', label: 'Päivä', icon: 'day', mod: () => loadView('day') },
  { path: 'kalenteri', label: 'Kalenteri', icon: 'calendar', mod: () => loadView('calendar') },
  { path: 'tilaukset', label: 'Tilaukset', labelFn: () => navText('ui.admin.nav.orders'), icon: 'list', mod: () => loadView('orders') },
  { path: 'asiakkaat', label: 'Asiakkaat', icon: 'users', mod: () => loadView('customers') },
  { path: 'lahjakortit', label: 'Lahjakortit ja koodit', labelFn: () => navText('ui.admin.nav.gifts_codes'), icon: 'gift', groupId: 'gifts', mod: () => loadView('nav-group') },
  { path: 'tarjonta', label: 'Tarjonta', labelFn: () => navText('ui.admin.nav.offering'), icon: 'tag', groupId: 'offering', mod: () => loadView('nav-group') },
  { path: 'koulutukset', label: 'Koulutukset', labelFn: () => navText('ui.admin.nav.trainings'), icon: 'school', mod: () => loadView('koulutukset') },   // Joonas 14.11.2026 (t1752u): taas oma pääkohta (Lauran työtila), ei Tarjonta-välilehti
  { path: 'talous', label: 'Talous', labelFn: () => navText('ui.admin.nav.finance'), icon: 'euro', groupId: 'cash', mod: () => loadView('nav-group') },
  { path: 'viestit', label: 'Viestit', icon: 'mail', any: ['messages.edit'], mod: () => loadView('messages') },
  { path: 'asetukset', label: 'Asetukset', labelFn: () => navText('ui.admin.nav.settings'), icon: 'sliders', groupId: 'settings', mod: () => loadView('nav-group') },
  // Yläpalkin + ja tarkistusmerkki. Eivät ole sivupalkissa, mutta osoitteet #/uusi ja #/tarkista toimivat.
  { path: 'pikakassa', label: 'Pikakassa', labelFn: () => navText('ui.admin.nav.pos'), icon: 'till', rail: false, any: ['pos.use'], mod: () => loadView('pos') },   // HALL-KUORI-01: yläpalkin Kassa
  { path: 'uusi', label: 'Uusi varaus', icon: 'plus', rail: false, mod: () => loadView('newbooking') },
  { path: 'tarkista', label: 'Tarkista', icon: 'check', rail: false, mod: () => loadView('review') },
];

// Viitedata (tuotteet, maksutavat, resurssit), ladataan kerran istuntoa kohti
export async function refs(force = false) {
  if (ctx.refs && !force) return ctx.refs;
  const [products, methods, resources] = await Promise.all([rpc('admin_list_products'), select('payment_methods', { select: 'code,label,is_manual,active', order: 'sort_order.asc' }), select('resources', { select: '*', order: 'id.asc' })]);
  ctx.refs = { products, methods, resources, productById: new Map(products.map((p) => [p.id, p])) };
  return ctx.refs;
}

const allowed = (r) => (r.groupId ? groupAllowed(navGroupById(r.groupId), (p) => ctx.can(p)) : !r.any || r.any.some((p) => ctx.can(p)));
function drawNav(current) {
  const pos = $('quick-pos');   // HALL-KUORI-01: Kassa yhden napautuksen päässä joka näkymästä
  if (pos) { pos.hidden = !ctx.can('pos.use'); pos.setAttribute('aria-current', current === 'pikakassa' ? 'page' : 'false'); }
  $('nav').replaceChildren(...ROUTES.filter((r) => r.rail !== false && allowed(r)).map((r) => h('a', { href: `#/${r.path}`, 'aria-label': r.labelFn ? r.labelFn() : r.label, title: r.labelFn ? r.labelFn() : r.label, 'aria-current': r.path === current ? 'page' : null }, h('span', { class: 'ico', 'aria-hidden': 'true' }, icon(r.icon)), h('span', { class: 'lbl', text: r.labelFn ? r.labelFn() : r.label }))));
  // Pystypalkissa aktiivinen navigaatiolinkki pysyy näkyvillä ilman vaakavieritystä.
  const nav = $('nav'), cur = nav.querySelector('[aria-current]');
  if (cur && !nav.contains(document.activeElement)) cur.scrollIntoView?.({ block: 'nearest' });
}
let dayModule = null;
let lastPath = null;   // toisesta näkymästä Päivään palattaessa päivänippu haetaan aina tuoreena (muutokset muissa näkymissä)
let routeSeq = 0;   // nopea navigointi: vain viimeisin reitti saa piirtää näkymän (vanhentuneet vastaukset hylätään)
let lastHash = null;   // HALL-TUOTTEET-01: edellinen osoite, johon palataan, jos käyttäjä jää korjaamaan tallentamattomia muutoksia
async function route() {
  if (!getSession()) return;
  if (lastHash !== null && location.hash !== lastHash && !(await leaveAllowed(location.hash))) { history.replaceState(null, '', lastHash || '#/'); return; }
  setLeaveGuard(null);   // näkymä rekisteröi oman vahtinsa uudelleen renderöidessään
  lastHash = location.hash;
  const version = getVersionController();
  // Palkki jäi tallentamattoman lomakkeen takia: seuraava siirtymä lataa uuden julkaisun ennen näkymää.
  if (version?.onNavigate()) return;
  const seq = ++routeSeq;
  if (version) {
    try {
      const action = await version.check('route');
      if (seq !== routeSeq || action === 'reload' || version.reloading) return;
    } catch { /* versiotarkistus ei saa estää näkymää */ }
  }
  const { path, rest, query } = parseAdminHash(location.hash);
  const jump = legacyFinanceGiftTarget(path, query);
  if (jump && jump !== location.hash) { location.replace(jump); return; }
  const resolved = resolveAdminPath(path);
  const r = ROUTES.find((x) => x.path === resolved.path && allowed(x)) || ROUTES[0];
  if (r.path !== lastPath) closeDialogs();   // YHT-06: toiseen näkymään siirryttäessä vanhan näkymän dialogi ei jää auki
  drawNav(r.path);
  const view = $('view');
  view.replaceChildren(skeleton());   // YHT-02: latausrunko
  try {
    const m = await r.mod();
    if (r.path === '') { dayModule = m; if (lastPath !== null && lastPath !== '') m.clearDayBundleCache?.(); }
    const prevPath = lastPath;
    lastPath = r.path;
    await refs();
    const group = resolved.groupId ? navGroupById(resolved.groupId) : null;
    const tab = group ? selectGroupTab(group, resolved.tabId, (p) => ctx.can(p)) : null;
    const out = await m.render({ ctx, refs: ctx.refs, reload: () => { dayModule?.clearDayBundleCache?.(); route(); }, query, rest, legacyReservations: resolved.legacyReservations, groupId: resolved.groupId, tabId: resolved.tabId, loadView });
    if (seq !== routeSeq) return;
    view.replaceChildren(...[].concat(out).filter(Boolean));
    const title = tab ? navText(tab.labelKey) : (r.labelFn ? r.labelFn() : r.label);
    document.title = `${title} – hallinta`;
    // Määrämerkki: ensimmäinen lataus + Tarkista-sivulle tulo/lähtö (kuittauksen jälkeen luku päivittyy).
    if (prevPath === null || r.path === 'tarkista' || prevPath === 'tarkista') void refreshReviewBadge();
    // Viereisten päivien nippua ei enää esihaeta avauksessa (3 raskasta kutsua → 1). Päivänäkymä esihakee
    // edellisen/seuraavan päivän vasta, kun ‹/›-painiketta osoitetaan, kosketetaan tai se saa fokuksen (views/day.js).
  } catch (e) {
    if (seq !== routeSeq) return;
    console.warn(e);
    view.replaceChildren(e?.loadFailed ? loadErrorView() : h('p', { class: 'err pad', role: 'alert', text: errMsg(e) }));
  }
}
// HALL-PAIVA-04: vastaanoton tabletti. Päivänäkymä päivittyy hiljaa minuutin välein, kun välilehti on näkyvissä
// eikä käyttäjä ole kesken (dialogi auki, kenttä kohdistettuna, saapumisen kirjaus kesken). Ei runkoa, ei vieritysmuutosta;
// virhe jättää vanhan näkymän paikalleen ja yritetään uudelleen seuraavalla kierroksella.
let dayRefreshBusy = false;
let printing = false;
async function refreshDaySilently() {
  const { path, rest, query } = parseAdminHash(location.hash);
  if (resolveAdminPath(path).path !== '' || lastPath !== '' || !dayModule) return;
  dayRefreshBusy = true;
  const seq = routeSeq;   // ei kasvateta: oikea reitinvaihto (routeSeq++) hylkää tämän tuloksen
  try {
    dayModule.clearDayBundleCache?.();
    const view = $('view');
    const out = await dayModule.render({ ctx, refs: ctx.refs, reload: () => { dayModule?.clearDayBundleCache?.(); route(); }, query, rest, loadView });
    // Käyttäjä ehti navigoida, avata dialogin tai alkaa kirjoittaa: hylkää tulos.
    if (seq !== routeSeq || lastPath !== '' || document.querySelector('dialog[open]') || isEditingElement(document.activeElement) || view.querySelector('[aria-busy="true"]')) return;
    const openDetails = [...view.querySelectorAll('details')].map((d) => d.open);
    const x = window.scrollX, y = window.scrollY;
    view.replaceChildren(...[].concat(out).filter(Boolean));
    [...view.querySelectorAll('details')].forEach((d, i) => { if (openDetails[i]) d.open = true; });
    window.scrollTo(x, y);
  } finally { dayRefreshBusy = false; }
}
const dayAutoRefresh = startDayAutoRefresh({
  state: () => ({
    onDayRoute: lastPath === '' && !!getSession() && !$('shell').hidden,
    busy: dayRefreshBusy,
    printing,
    dialogOpen: !!document.querySelector('dialog[open]'),
    editing: isEditingElement(document.activeElement),
    pendingAction: !!$('view').querySelector('[aria-busy="true"]'),
  }),
  refresh: refreshDaySilently,
});
window.addEventListener('beforeprint', () => { printing = true; });
window.addEventListener('afterprint', () => { printing = false; });
window.addEventListener('hashchange', () => dayAutoRefresh.markFresh());
if (MOCK) window.__dayAutoRefresh = dayAutoRefresh;   // kokeilutila/testit: tick(true) pakottaa kierroksen
const orderBlingWatch = startOrderBlingWatch({
  rpc,
  isActive: () => !!getSession() && !$('shell').hidden,
});
if (MOCK) window.__orderBlingWatch = orderBlingWatch;

async function enter() {
  const s = getSession();
  $('login-screen').hidden = !!s; $('shell').hidden = !s;
  if (!s) return;
  try {
    const { query } = parseAdminHash(location.hash);
    const date = /^\d{4}-\d\d-\d\d$/.test(query.get('d') || '') ? query.get('d') : todayHel();
    // Yksi SQL-RPC hakee myös roolin, käyttöoikeudet, tuotteet, maksutavat ja resurssit.
    // Import ja tietokantakutsu käynnistyvät samaan aikaan, eivät peräkkäin.
    const viewJob = loadView('day').then((m) => { dayModule = m; return m; }).catch(() => null);
    const bootstrapJob = rpc('admin_day_bundle', { p_date: date }).then((bundle) => ({ bundle }), (error) => ({ error }));
    const [dm, boot] = await Promise.all([viewJob, bootstrapJob]);
    const bundle = boot.bundle;
    if (boot.error) dm?.rememberDayBundleError?.(boot.error);
    let role, me;
    if (bundle && bundle.role && Array.isArray(bundle.products) && Array.isArray(bundle.resources)
        && Array.isArray(bundle.payment_methods) && bundle.permissions) {
      role = bundle.role;
      me = bundle.permissions;
      const products = bundle.products;
      ctx.refs = { products, methods: bundle.payment_methods, resources: bundle.resources,
        productById: new Map(products.map((p) => [p.id, p])) };
      dm?.primeDayBundle?.(date, bundle);
      primeSiteTexts(bundle.site_texts);
      await Promise.all([loadFilterTexts(rpc), loadNavTexts(rpc)]);  // muistissa oleva vastaus: ei verkkokutsua
    } else {
      // Vanha kanta tai mock ilman bootstrappia: kolme vanhaa hakua yhtä aikaa.
      [role, me] = await Promise.all([rpc('current_staff_role'), rpc('admin_my_permissions'),
        refs(), loadFilterTexts(rpc), loadNavTexts(rpc)]);
      if (bundle) dm?.primeDayBundle?.(date, bundle);
    }
    if (!role) { signOut(); showLogin('Tällä tunnuksella ei ole oikeutta hallintaan (ei henkilökuntaa).'); return; }
    ctx.role = role; ctx.name = s.user?.email || ''; ctx.perms = me?.permissions || []; ctx.roleLabel = me?.role_label || role;
    const identity = compactIdentity(ctx.name, ctx.roleLabel);
    $('who').textContent = MOCK ? 'Kokeilutila: esimerkkidata, mikään ei tallennu' : `${ctx.name} · ${ctx.roleLabel}`;
    $('who').classList.toggle('is-mock', MOCK);
    $('user-short').textContent = identity.name;
    $('user-initial').textContent = identity.initial;
    $('user-role').textContent = identity.role;
    $('user-email').textContent = ctx.name;
    $('user-role-full').textContent = navText('ui.admin.nav.role', { role: ctx.roleLabel });
    paintTopBarTexts();
    document.body.dataset.role = role;
    orderBlingWatch.sync();
    void route();
  } catch (e) { signOut(); showLogin(errMsg(e)); }
}
function showLogin(msg) {
  $('login-screen').hidden = false; $('shell').hidden = true;
  const el = $('login-err'); el.hidden = !msg; el.textContent = msg || '';
}
$('login').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = ev.target.querySelector('button'); btn.disabled = true; showLogin('');
  try { await signIn($('email').value.trim(), $('password').value); await enter(); } catch (e) { showLogin(errMsg(e)); } finally { btn.disabled = false; }
});
// Yläpalkin ja sivupalkin painikkeiden ikonit (icons.js, currentColor) ja tekstit (nav-texts.js, ui.admin.nav.*).
for (const el of document.querySelectorAll('#shell [data-icon]')) el.replaceChildren(icon(el.dataset.icon, el.closest('.nav-toggle') ? 26 : 20));

/** Yläpalkin Tarkista-määrämerkki: avoimet tarkistettavat (+ lunastamattomat kumppanikortit). Virhe/puuttuva migraatio → piiloon. */
async function refreshReviewBadge() {
  const el = $('quick-review-count');
  const link = $('quick-review');
  if (!el || !link) return;
  try {
    // HALL-AVOIMET-01: myös toimenpidettä vaativat maksulinkit ja hyvitykset (palvelimen koko määrä, oikeuksien mukaan)
    const [list, vouchers, open] = await Promise.all([
      rpc('admin_review_list').catch(() => null),
      rpc(VCR_RPC.unredeemed, { p_limit: 1 }).catch(() => null),
      loadOpenPaymentCounts(rpc, (p) => ctx.can(p), ctx.role).catch(() => ({ total: 0 })),
    ]);
    let voucherN = 0;
    if (vouchers && typeof vouchers === 'object') {
      voucherN = Number(vouchers.total);
      if (!Number.isFinite(voucherN)) {
        voucherN = Object.values(vouchers.counts || {}).reduce((s, n) => s + (Number(n) || 0), 0);
      }
    }
    const n = reviewAttentionCount(list || {}, voucherN + open.total);
    if (n > 0) {
      el.textContent = String(n);
      el.hidden = false;
      link.setAttribute('aria-label', `${navText('ui.admin.nav.review')} (${n})`);
    } else {
      el.textContent = '';
      el.hidden = true;
      link.setAttribute('aria-label', navText('ui.admin.nav.review'));
    }
  } catch {
    el.hidden = true;
  }
}

// Avoimet maksut -näkymän toimenpide (uudelleenlähetys, kuittaus, hyvityksen kirjaus) päivittää Tarkista-merkin heti.
window.addEventListener(OPEN_PAYMENTS_EVENT, () => { void refreshReviewBadge(); });

function paintTopBarTexts() {
  const tn = (k) => navText(`ui.admin.nav.${k}`);
  const attr = (id, a, k) => $(id)?.setAttribute(a, tn(k));
  attr('quick-search-toggle', 'aria-label', 'search_open');
  attr('quick-search-input', 'placeholder', 'search_placeholder'); attr('quick-search-input', 'aria-label', 'search_label');
  attr('quick-search-results', 'aria-label', 'search_results');
  document.querySelector('label[for=quick-search-input]').textContent = tn('search_label');
  for (const [id, k] of [['quick-new', 'new_reservation'], ['quick-pos', 'pos_quick'], ['quick-review', 'review']]) { attr(id, 'aria-label', k); $(id).querySelector('.action-label').textContent = tn(k); }
  attr('user-menu-toggle', 'aria-label', 'user_menu');
  $('open-shop-label').textContent = tn('open_shop'); $('open-shop-hint').textContent = tn('new_tab');
  const nt = $('nav-toggle'); nt.setAttribute('aria-label', tn(nt.getAttribute('aria-expanded') === 'true' ? 'collapse' : 'expand'));
}
const mobileToggle = $('nav-toggle');
const mobileNavQuery = window.matchMedia('(max-width: 899px)');
mobileToggle.addEventListener('click', () => toggleMobileNav($('shell'), mobileToggle));
const navState = () => ({ expanded: $('shell').classList.contains('nav-expanded'), mobile: mobileNavQuery.matches, nav: $('nav'), toggle: mobileToggle });
$('nav').addEventListener('click', (ev) => { if (shouldCollapseOnNavLink(ev.target, navState())) toggleMobileNav($('shell'), mobileToggle, false); });
document.addEventListener('click', (ev) => { if (shouldCollapseMobileNav(ev.target, navState())) toggleMobileNav($('shell'), mobileToggle, false); });
const userToggle = $('user-menu-toggle'), userDropdown = $('user-dropdown');
function setUserOpen(open) {
  userToggle.setAttribute('aria-expanded', String(open));
  userDropdown.hidden = !open;
}
userToggle.addEventListener('click', () => setUserOpen(userDropdown.hidden));
document.addEventListener('click', (e) => {
  if (!e.target?.closest?.('.user-menu')) setUserOpen(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { setUserOpen(false); }
});
setupQuickSearch({ input: $('quick-search-input'), panel: $('quick-search-results'),
  toggle: $('quick-search-toggle'), box: $('quick-search-box'), ctx, rpc });
$('logout').addEventListener('click', () => { if (MOCK) { location.href = location.pathname; return; }
   signOut(); ctx.refs = null; ctx.role = null; ctx.perms = []; orderBlingWatch.reset(); dayModule?.clearDayBundleCache?.(); clearSiteTextsCache(); showLogin(''); });
window.addEventListener('hashchange', route);
// Sama fragmentti (esim. muistutuslinkki kun lista on jo auki samalla suodattimella) ei laukaise hashchangea,
// jolloin näkymä jäisi piirtämättä ("ei avaa mitään"). Eri fragmentti vaihtuu selaimen hashchange-tapahtumalla.
document.addEventListener('click', (ev) => {
  if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  const el = ev.target instanceof Element ? ev.target : ev.target?.parentElement;
  const a = el?.closest?.('a[href^="#"]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (!href || href === '#') return;
  if (needsManualRoute(location.hash, href)) { ev.preventDefault(); route(); }
});
onAuthChange((s) => { if (!s) { orderBlingWatch.reset(); dayModule?.clearDayBundleCache?.(); clearSiteTextsCache(); showLogin(''); } });
startHallintaVersionWatch({ running: ASSET_VER });
startHallintaPwa();
// Kutsulinkki (#access_token=…&type=invite): istunto otetaan käyttöön ja käyttäjä asettaa salasanan ennen hallintaan siirtymistä
if (adoptSessionFromHash()) {
  $('login-screen').hidden = true; $('shell').hidden = true; $('setpw-screen').hidden = false;
  $('setpw').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const a = $('pw1').value, b = $('pw2').value, err = $('setpw-err'); err.hidden = true;
    if (a.length < 8) { err.textContent = 'Salasanassa pitää olla vähintään 8 merkkiä.'; err.hidden = false; return; }
    if (a !== b) { err.textContent = 'Salasanat eivät täsmää.'; err.hidden = false; return; }
    const btn = ev.target.querySelector('button'); btn.disabled = true;
    try { await setPassword(a); $('setpw-screen').hidden = true; location.hash = '#/'; await enter(); } catch (e) { err.textContent = errMsg(e); err.hidden = false; } finally { btn.disabled = false; }
  });
} else enter();
