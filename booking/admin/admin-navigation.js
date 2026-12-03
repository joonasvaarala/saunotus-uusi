// Puhtaat reitti- ja käyttöliittymäapufunktiot: node --test ilman DOM:ia. Tekstit: nav-texts.js (ui.admin.nav.*).
import { navText } from './nav-texts.js';

// Päänavigaation ryhmät. Polku on ryhmän kanoninen osoite; välilehden oma polku (esim. #/pikakassa) ohjautuu ryhmään.
// any: sama oikeuslista kuin entisellä nav-kohdalla. Puuttuva any = kaikille henkilökunnalle.
// HALL-KUORI-01: yhdeksän pääkohtaa työn mukaan, enintään kaksi tasoa. Pikakassa on yläpalkin pikatoiminto (#/pikakassa), ei ryhmän välilehti.
// Ryhmä aukeaa tärkeimpään välilehteensä (ensimmäinen sallittu). Vanhat ryhmäosoitteet: LEGACY_GROUP_PATHS.
// Koulutukset (#/koulutukset) on oma pääkohtansa admin.js:n ROUTES-listassa (Joonas 14.11.2026), ei Tarjonta-välilehti.
export const NAV_GROUPS = [
  { id: 'gifts', path: 'lahjakortit', labelKey: 'ui.admin.nav.gifts_codes', tabs: [
    { id: 'lahjakortit', path: 'lahjakortit', labelKey: 'ui.admin.nav.giftcards', view: 'lahjakortit', any: ['giftcards.manage'] },
    { id: 'alennuskoodit', path: 'alennuskoodit', labelKey: 'ui.admin.nav.discounts', view: 'discounts', any: ['catalog.edit', 'annual_cards.manage'] },
  ] },
  { id: 'offering', path: 'tarjonta', labelKey: 'ui.admin.nav.offering', tabs: [
    { id: 'tuotteet', path: 'tuotteet', labelKey: 'ui.admin.nav.products', view: 'products' },
    { id: 'tapahtumat', path: 'tapahtumat', labelKey: 'ui.admin.nav.events', view: 'events' },
    { id: 'hiljaiset-ajat', path: 'hiljaiset-ajat', labelKey: 'ui.admin.nav.quiet_hours', view: 'quiet', any: ['catalog.edit', 'settings.edit'] },
    // UX-vaihe 3 / osa 5: viikkopohja, poikkeuspäivät, kertavuorot ja vuoron muutos voimassa alkaen (luku kaikille, muokkaus rules.edit).
    { id: 'aukiolot', path: 'aukiolot', labelKey: 'ui.admin.nav.opening_hours', view: 'opening-hours' },
    { id: 'resurssit', path: 'resurssit', labelKey: 'ui.admin.nav.resources', view: 'resources' },
    { id: 'sulkukalenterit', path: 'sulkukalenterit', labelKey: 'ui.admin.nav.closures', view: 'closures', any: ['blocks.manage'] },
  ] },
  { id: 'cash', path: 'talous', labelKey: 'ui.admin.nav.finance', tabs: [
    { id: 'talous', path: 'talous', labelKey: 'ui.admin.nav.finance', view: 'talous', any: ['payments.manage', 'giftcards.manage'] },
    { id: 'laskut', path: 'laskut', labelKey: 'ui.admin.nav.invoices', view: 'invoices', any: ['invoices.manage'] },
  ],
  // Joonas 21.11.2026: Pikakassa myös Talous-valikosta. Pelkkä linkki samaan reittiin (#/pikakassa), ei välilehti eikä kopio.
  links: [{ id: 'pikakassa', path: 'pikakassa', labelKey: 'ui.admin.nav.pos', any: ['pos.use'] }] },
  { id: 'settings', path: 'asetukset', labelKey: 'ui.admin.nav.settings', tabs: [
    { id: 'asetukset', path: 'asetukset', labelKey: 'ui.admin.nav.settings', view: 'settings', any: ['settings.edit'] },
    { id: 'kayttajat', path: 'kayttajat', labelKey: 'ui.admin.nav.users', view: 'users', any: ['staff.manage'] },
    // UX-vaihe 3 / osa 1: sähköpostien, kaupan ja sivuston tekstit (hyväksyjille: manager, admin).
    { id: 'tekstit', path: 'tekstit', labelKey: 'ui.admin.nav.texts', view: 'texts', any: ['texts.approve', 'texts.approve_protected', 'texts.manage'] },
  ] },
];
/** Poistuneet ryhmäosoitteet → uusi välilehti (kirjanmerkit). */
export const LEGACY_GROUP_PATHS = { tilat: 'resurssit', kassa: 'pikakassa' };   // #/kassa avasi ennen Pikakassan
// HALL-AVOIMET-01: Seurattavat maksut ja Hyvitysten seuranta ovat yksi jono, Tilaukset › Avoimet maksut. Vanhat osoitteet (kirjanmerkit) toimivat.
export const LEGACY_ORDER_TABS = { 'seurattavat-maksut': 'open-payments', 'hyvitysten-seuranta': 'open-payments' };
const GROUP_BY_ID = new Map(NAV_GROUPS.map((g) => [g.id, g]));
const GROUP_BY_CHILD = new Map(NAV_GROUPS.flatMap((g) => g.tabs.map((t) => [t.path, { group: g, tab: t }])));
const GROUP_BY_PATH = new Map(NAV_GROUPS.map((g) => [g.path, g]));

const resolved = (path, legacyReservations, groupId, tabId) => ({ path, legacyReservations, groupId, tabId });
// Vanha Talous › Lahjakortit / Lahjakoodit ohjautuu Lahjakortit-valikkoon (yksi paikka).
export function legacyFinanceGiftTarget(path, query) {
  if (path !== 'talous') return null;
  const tab = query?.get?.('tab') || '';
  if (tab !== 'giftcards' && tab !== 'vouchers') return null;
  const q = new URLSearchParams(query);
  q.set('tab', tab === 'vouchers' ? 'lunastukset' : 'omat');
  return `#/lahjakortit?${q.toString()}`;
}
export function resolveAdminPath(path) {
  if (path === 'varaukset') return resolved('tilaukset', true, null, null);
  if (LEGACY_ORDER_TABS[path]) return resolved('tilaukset', false, null, LEGACY_ORDER_TABS[path]);
  if (LEGACY_GROUP_PATHS[path]) path = LEGACY_GROUP_PATHS[path];
  const child = GROUP_BY_CHILD.get(path);
  if (child) return resolved(child.group.path, false, child.group.id, child.tab.id);
  const group = GROUP_BY_PATH.get(path);
  if (group) return resolved(group.path, false, group.id, null);
  return resolved(path, false, null, null);
}
export function navGroupById(id) { return GROUP_BY_ID.get(id) || null; }
export function tabAllowed(tab, can) { return !tab.any || tab.any.some((p) => can(p)); }
export function visibleGroupTabs(group, can) { return group ? group.tabs.filter((t) => tabAllowed(t, can)) : []; }
/** Ryhmän lisälinkit muihin reitteihin (esim. Talous › Pikakassa). Eivät ohjaa reititystä eivätkä vaikuta ryhmän näkyvyyteen. */
export function visibleGroupLinks(group, can) { return group?.links ? group.links.filter((l) => tabAllowed(l, can)) : []; }
export function groupAllowed(group, can) { return visibleGroupTabs(group, can).length > 0; }
export function selectGroupTab(group, tabId, can) {
  const tabs = visibleGroupTabs(group, can);
  return tabs.find((t) => t.id === tabId) || tabs[0] || null;
}
function eventElement(target) {
  if (!target) return null;
  return target.nodeType === 1 ? target : target.parentElement || null;
}
// Laajennettu mobiilipalkki sulkeutuu, kun napautus osuu sisältöön. Itse palkki ja nuoli eivät sulje tästä.
export function shouldCollapseMobileNav(target, { expanded = false, mobile = false, nav = null, toggle = null } = {}) {
  if (!mobile || !expanded) return false;
  const el = eventElement(target);
  if (!el) return true;
  if (nav && (el === nav || nav.contains?.(el))) return false;
  if (toggle && (el === toggle || toggle.contains?.(el))) return false;
  return true;
}
// Nav-linkin napautus sulkee laajennetun palkin (työpöydällä ei).
export function shouldCollapseOnNavLink(target, { expanded = false, mobile = false, nav = null } = {}) {
  if (!mobile || !expanded) return false;
  const el = eventElement(target);
  if (!el || !nav?.contains?.(el)) return false;
  return typeof el.closest === 'function' && !!el.closest('a[href]');
}
export function initialOrdersTab({ legacyReservations = false, query = new URLSearchParams(), canOrders = true, canOpenPayments = false, tabId = null } = {}) {
  if (canOpenPayments && !legacyReservations && (tabId === 'open-payments' || query.get('tab') === 'open-payments')) return 'open-payments';
  if (legacyReservations || query.get('tab') === 'reservations' || !canOrders) return 'reservations';
  return 'orders';
}
export function compactIdentity(email = '', role = '', fallback = navText('ui.admin.nav.user_fallback')) {
  const local = String(email).split('@')[0] || fallback;
  const name = local.replace(/[._-]+/g, ' ').trim().split(/\s+/)[0];
  const initial = Array.from(name)[0]?.toUpperCase() || Array.from(fallback)[0] || '?';
  return { name: name[0]?.toUpperCase() + name.slice(1), initial, role: String(role || '') };
}
export function toggleMobileNav(shell, button, force) {
  const expanded = force === undefined ? button.getAttribute('aria-expanded') !== 'true' : !!force;
  shell.classList.toggle('nav-expanded', expanded);
  button.setAttribute('aria-expanded', String(expanded));
  button.setAttribute('aria-label', navText(expanded ? 'ui.admin.nav.collapse' : 'ui.admin.nav.expand'));
  return expanded;
}
