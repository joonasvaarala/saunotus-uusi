// "Lähetä vahvistus uudelleen" (booking_365, HALL-TILAUS-06): vahvistusdialogi tilausnäkymän ⋯-valikosta.
// Henkilökunta painaa Lähetä; vasta sitten kutsutaan admin_resend_confirmation, joka lisää sähköpostijonoon yhden rivin (ei suoraa lähetystä).
// Dialogi kertoo, onko sähköpostin lähetys käytössä, testitilassa vai pois (integration_config.resend.mode), ja tulos näkyy tilauksen aikajanalla.
import { h, dialog, toast, errMsg } from '../ui.js';
import { ov } from '../order-view-texts.js';
import { resendResultKey, resendErrorKey, resendModeKey } from '../order-resend-logic.js';

const T = (key, vars) => ov(`order_view.resend_conf.${key}`, vars);

export function openResendConfirmation({ rpc, api, model: m, onDone }) {
  const email = String(m?.customer?.email || '').trim();
  const modeBox = h('p', { class: 'tl-banner', role: 'status', 'data-testid': 'resend-conf-mode', text: T('mode_unknown') });
  api?.resendMode?.().then((mode) => {
    modeBox.textContent = T(resendModeKey(mode));
    modeBox.dataset.mode = mode || 'unknown';
    if (mode === 'live') modeBox.classList.remove('tl-banner');
  }).catch(() => {});
  const body = h('div', { class: 'stack', 'data-testid': 'resend-conf-dialog' });
  const cancel = h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'resend-conf-cancel', text: T('cancel'), onclick: () => d.close() });
  const submit = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'resend-conf-submit', text: T('submit') });
  submit.addEventListener('click', async () => {
    submit.disabled = true;
    try {
      const res = await rpc('admin_resend_confirmation', { p_order_id: m.order_id });
      const key = resendResultKey(res);
      body.replaceChildren(
        h('p', { class: key === 'queued' ? '' : 'err', role: 'status', 'data-testid': 'resend-conf-result', 'data-result': key, text: T(key) }),
        key === 'queued' ? modeBox : null,
        h('div', { class: 'tl-actions' }, h('button', { type: 'button', class: 'btn primary', 'data-testid': 'resend-conf-close', text: T('close'), onclick: () => d.close() })));
      if (key === 'queued') toast(T('queued'));
      onDone?.(res);
    } catch (e) {
      submit.disabled = false;
      const k = resendErrorKey(e);
      toast(k ? T(k) : errMsg(e), 'err');
    }
  });
  body.replaceChildren(h('p', { 'data-testid': 'resend-conf-text', text: T('confirm', { email }) }), modeBox, h('div', { class: 'tl-actions' }, cancel, submit));
  const d = dialog(T('title'), body);
  return d;
}
