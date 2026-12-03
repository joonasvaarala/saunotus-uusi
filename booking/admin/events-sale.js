// Tapahtumien ja koulutusten verkkomyynnin kytkin (booking_365, HALL-TAPAHTUMAT-01). Asetus events.sale_enabled (nyt päällä).
// Tallennus kulkee samaa admin_save_settings-polkua kuin muut asetukset (osio events_sale), ja muutos vaatii aina vahvistuksen:
// ensin käyttäjän kyllä-valinta tässä, sitten palvelimen confirm = true -tarkistus. Vaatii settings.edit-oikeuden (manager, admin).
import { rpc as sbRpc } from './sb.js';
import { h, toast, errMsg, badge } from './ui.js';
import { settingsText as st } from './settings-texts.js';
import { confirmAsk } from './confirm.js';
import { salePlan, saleRequest } from './events-sale-logic.js';

// Omat pienet apurit (ei settings-widgets.js:ää, joka vetäisi mukaan koko asetuslogiikan ja laskutustarkistuksen).
const tx = (key) => st(`ui.admin.settings.${key}`);
const onOff = (on) => badge(on ? 'ok' : '', on ? tx('on') : tx('off'));
const card = (title, help, ...kids) => h('section', { class: 'card' }, h('h2', { text: title }), help ? h('p', { class: 'muted', text: help }) : null, ...kids);

/**
 * Kortti tapahtumat-näkymään. on = nykyinen tila (true/false), canChange = settings.edit, onChanged(uusiTila) kutsutaan onnistuneen tallennuksen jälkeen.
 */
export function eventsSaleCard({ on, canChange, rpc = sbRpc, onChanged = null } = {}) {
  const state = h('span', { 'data-testid': 'events-sale-state', 'data-on': String(on === true) }, onOff(on === true));
  const stateText = h('b', { 'data-testid': 'events-sale-state-text', text: on === true ? tx('events_sale_state_on') : tx('events_sale_state_off') });
  const plan = salePlan(on);
  const button = h('button', { type: 'button', class: 'btn', 'data-testid': 'events-sale-toggle', text: tx(plan.button), disabled: canChange ? null : true });
  const note = h('p', { class: 'muted', 'data-testid': 'events-sale-note', text: canChange ? tx('events_sale_where') : tx('events_sale_no_perm') });
  button.addEventListener('click', async () => {
    if (!canChange) return;
    const ok = await confirmAsk(tx(plan.confirm), { title: tx('events_sale_title'), yes: tx(plan.yes), no: tx('events_sale_cancel'), testid: 'events-sale-confirm' });
    if (!ok) return;
    button.disabled = true;
    try {
      await rpc('admin_save_settings', saleRequest(plan.next));
      toast(tx(plan.saved));
      onChanged?.(plan.next);
    } catch (e) {
      button.disabled = false;
      toast(errMsg(e), 'err');
    }
  });
  return card(tx('events_sale_title'), tx('events_sale_help'),
    h('div', { class: 'row wrap' }, state, stateText, button), note);
}
