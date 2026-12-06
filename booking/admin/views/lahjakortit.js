// Lahjakortit: Omat lahjakortit (haku + voimassaolon pikajatko) ja Lunastuspyynnöt.
// Oikeus sama kuin aiemmin Talous › Lahjakortit: giftcards.manage. Toiminnot ovat talous-giftcards.js ja talous-vouchers.js.
import { rpc, functionUrl } from '../sb.js';
import { h, tabs as tabList } from '../ui.js';
import { createGiftApi } from '../giftcards-api.js';
import { createTalousApi } from '../talous-api.js';
import { createVoucherApi } from '../vouchers-api.js';
import { t, getLang, setLang, LANGS } from '../talous-i18n.js';
import { navText } from '../nav-texts.js';
import { createGiftcardsTab } from './talous-giftcards.js';
import { createVouchersTab } from './talous-vouchers.js';
import { giftSettingsPanel } from '../settings-cards.js';
import { createPartnerCreditsTab } from './partner-credits.js';
import { createPartnerCreditApi } from '../partner-credit-logic.js';
import { loadPcrTexts } from '../partner-credit-texts.js';

// booking_385: Kumppanisaldot (kumppanilahjakorttien käyttämätön arvo saldona; admin_list_partner_credits vaatii vain henkilökunnan oikeuden)
const BASE_TABS = [['omat', 'ui.admin.nav.giftcards_own'], ['lunastukset', 'ui.admin.nav.giftcards_claims'], ['kumppanisaldot', 'ui.admin.nav.giftcards_partner_credits']];
// HALL-ASETUKSET-01: lahjakorttien kytkimet ja rajat asuvat täällä (settings.edit), ei enää Asetuksissa.
const SETTINGS_TAB = ['asetukset', 'ui.admin.nav.giftcards_settings'];

export async function render({ ctx, query }) {
  const gift = createGiftApi({ rpc, io: { functionUrl } });
  const pay = createTalousApi({ rpc, io: { functionUrl } });   // maksulinkki heti kortin luonnin jälkeen (admin_create_payment_link)
  const vouchers = createVoucherApi({ rpc });
  const openOrder = (no) => { location.hash = `#/tilaukset?order=${encodeURIComponent(no)}`; };
  const TABS = ctx.can('settings.edit') ? [...BASE_TABS, SETTINGS_TAB] : BASE_TABS;
  const asked = query.get('tab');
  let tab = asked === 'vouchers' || asked === 'lunastukset' ? 'lunastukset' : asked === 'kumppanisaldot' ? 'kumppanisaldot' : asked === 'asetukset' && ctx.can('settings.edit') ? 'asetukset' : 'omat';
  const panels = {}, buttons = {};
  let own = null, claims = null, gsettings = null, credits = null;
  function hrefFor(id) {
    const q = new URLSearchParams(location.hash.split('?')[1] || '');
    q.set('tab', id);
    if (id !== 'omat') { q.delete('code'); q.delete('browse'); }
    return `#/lahjakortit?${q.toString()}`;
  }
  function select(id, focus = false) {
    if (!panels[id]) return;
    tab = id;
    for (const [k] of TABS) {
      const on = k === id;
      buttons[k].setAttribute('aria-selected', String(on));
      buttons[k].tabIndex = on ? 0 : -1;
      panels[k].hidden = !on;
    }
    if (id === 'omat' && !own) {
      own = createGiftcardsTab({ api: null, gift, pay, ctx, onOpenOrder: openOrder, searchFirst: true, initialSearch: (query.get('code') || '').trim(), browse: query.get('browse') === '1' });
      panels.omat.append(own.node);
      own.load();
      if (!query.get('code')) queueMicrotask(() => own.focusSearch());
    }
    if (id === 'lunastukset' && !claims) {
      claims = createVouchersTab({ api: null, vouchers, ctx, onOpenOrder: openOrder });
      panels.lunastukset.append(claims.node);
      claims.load();
    }
    if (id === 'kumppanisaldot' && !credits) {
      credits = true;
      loadPcrTexts(rpc).catch(() => {}).then(() => {
        credits = createPartnerCreditsTab({ api: createPartnerCreditApi(rpc), onOpenOrder: openOrder });
        panels.kumppanisaldot.append(credits.node);
        credits.load();
      });
    }
    if (id === 'asetukset' && !gsettings) {
      gsettings = true;
      giftSettingsPanel({ reload: () => { gsettings = null; panels.asetukset.replaceChildren(); select('asetukset'); } }).then((node) => { gsettings = node; panels.asetukset.replaceChildren(node); });
    }
    const q = new URLSearchParams(location.hash.split('?')[1] || '');
    if (q.get('tab') !== id) history.replaceState(null, '', hrefFor(id));
    if (focus) buttons[id].focus();
  }
  const list = tabList({ label: navText('ui.admin.nav.giftcards'), testid: 'lahjakortit-tabs', idPrefix: 'lahjakortit-tab', selected: tab, onSelect: (id, focus) => select(id, focus),
    items: TABS.map(([id, key]) => ({ id, text: navText(key), controls: `lahjakortit-pnl-${id}`, testid: `lahjakortit-tab-${id}` })) });
  for (const [id] of TABS) buttons[id] = list.button(id);
  for (const [id] of TABS) panels[id] = h('div', { role: 'tabpanel', id: `lahjakortit-pnl-${id}`, 'aria-labelledby': `lahjakortit-tab-${id}`, hidden: true, class: 'tl-panel-wrap' });
  const langs = h('div', { class: 'tl-langs tl-noprint', role: 'group', 'aria-label': t('lang.label') }, LANGS.map((l) => h('button', { type: 'button', class: 'tl-lang', 'aria-pressed': String(getLang() === l), 'data-testid': `lang-${l}`, lang: l,
    onclick: () => { if (getLang() === l) return; setLang(l); location.reload(); } }, l.toUpperCase())));
  const root = h('div', { class: 'tl', lang: getLang(), 'data-testid': 'lahjakortit' },
    h('div', { class: 'row between wrap tl-top tl-noprint' }, h('h1', { text: navText('ui.admin.nav.giftcards') }), langs),
    list, ...TABS.map(([id]) => panels[id]));
  select(tab);
  return root;
}
