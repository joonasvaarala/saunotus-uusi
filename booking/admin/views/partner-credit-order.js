// booking_385: tilausnäkymän kumppanisaldo-osat maksukortilla.
//   - "Siirretty saldoksi – Elämyslahjat 25 €" -rivit (refunds.provider_status = partner_credit_keep, ei rahahyvitys)
//   - "Siirrä saldoksi" (admin_partner_credit_release): esikatselu → summa ja varoitukset → syy → vahvistus. reservation_used → valinta "Asiakas ei käyttänyt vuoroa".
//   - "Käytä kumppanisaldo" (admin_partner_credit_apply): koodi, summa (valinnainen), muistiinpano.
// Oikeus payments.manage; palvelin tarkistaa oikeudet, summat ja lukot. Ei viestejä asiakkaalle.
import { h, dialog, toast } from '../ui.js';
import { fmt } from '../talous-i18n.js';
import { pcrText, hasPcr } from '../partner-credit-texts.js';
import { canReleaseCredit, canApplyCredit, creditKeptRows, releasePreview, validateNote, parseAmount, errKey, createPartnerCreditApi, PCR_NOTE_MAX } from '../partner-credit-logic.js';

const money = (n) => fmt.money(n);
const errText = (e) => pcrText(errKey(e?.code, hasPcr), { error: e?.message || String(e || '') });
const errP = () => h('p', { class: 'err', role: 'alert', hidden: true, 'data-testid': 'pcr-err' });
const showErr = (el, text) => { el.textContent = text; el.hidden = !text; };

/** Maksukortin lisäosa (null, jos ei mitään näytettävää). env = { ctx, rpc, reload } */
export function partnerCreditBlock(m, env) {
  const kept = creditKeptRows(m?.payments);
  const can = env?.ctx?.can;
  const release = canReleaseCredit(m, can), apply = canApplyCredit(m, can);
  if (!kept.rows.length && !release && !apply) return null;
  const api = createPartnerCreditApi(env.rpc);
  return h('div', { class: 'ov-stack', 'data-testid': 'ov-pcr' },
    kept.rows.length ? h('ul', { class: 'ov-methods', 'data-testid': 'ov-pcr-kept' }, kept.rows.map((r) => h('li', { class: 'ov-method', 'data-testid': 'ov-pcr-kept-row' },
      h('span', { class: 'ov-method-name', text: pcrText('kept_item', { source: r.source_label, amount: money(r.amount) }) })))) : null,
    release ? h('button', { type: 'button', class: 'btn ghost ov-wide', 'data-testid': 'ov-pcr-release', text: pcrText('act.release'), onclick: () => openReleaseDialog(m, api, env) }) : null,
    apply ? h('button', { type: 'button', class: 'btn ghost ov-wide', 'data-testid': 'ov-pcr-apply', text: pcrText('act.apply'), onclick: () => openApplyDialog(m, api, env) }) : null);
}

export function openReleaseDialog(m, api, env) {
  const body = h('div', { class: 'stack', 'data-testid': 'pcr-release' });
  const d = dialog(pcrText('release_title'), body);
  let allow = false;
  const preview = async () => {
    body.replaceChildren(h('p', { class: 'muted', role: 'status', text: pcrText('preview_loading') }));
    try {
      const res = await api.release({ orderId: m.order_id, preview: true, allowCheckedIn: allow });
      paint(releasePreview(res));
    } catch (e) {
      if (e?.code === 'reservation_used' && !allow) return paintUsed();
      body.replaceChildren(h('p', { class: 'muted', text: pcrText('release_lead') }), h('p', { class: 'err', role: 'alert', 'data-testid': 'pcr-err', 'data-code': e?.code || '', text: errText(e) }));
    }
  };
  // Käynti merkitty: arvoa ei siirretä ilman erillistä valintaa (esim. tilaus 15174, Joonaksen päätös)
  function paintUsed() {
    const cb = h('input', { type: 'checkbox', 'data-testid': 'pcr-allow-checked-in' });
    const go = h('button', { type: 'button', class: 'btn', disabled: true, 'data-testid': 'pcr-allow-go', text: pcrText('used_continue'), onclick: () => { allow = true; preview(); } });
    cb.addEventListener('change', () => { go.disabled = !cb.checked; });
    body.replaceChildren(h('p', { class: 'muted', text: pcrText('release_lead') }), h('p', { class: 'ux-alert ux-alert--warn', role: 'status', 'data-testid': 'pcr-used', text: pcrText('used_hint') }),
      h('label', { class: 'row' }, cb, h('span', { text: pcrText('allow_checked_in') })), h('div', { class: 'row wrap' }, go));
  }
  function paint(pv) {
    const note = h('textarea', { rows: 3, maxlength: PCR_NOTE_MAX, 'data-testid': 'pcr-note', required: true });
    const err = errP();
    const ok = h('button', { type: 'submit', class: 'btn primary', 'data-testid': 'pcr-confirm', text: pcrText('confirm_release') });
    const form = h('form', { class: 'stack', novalidate: true, onsubmit: async (ev) => {
      ev.preventDefault();
      const bad = validateNote(note.value, true);
      if (bad) { showErr(err, pcrText(`err.${bad}`)); note.focus(); return; }
      ok.disabled = true; showErr(err, '');
      try {
        const res = await api.release({ orderId: m.order_id, preview: false, note: note.value, allowCheckedIn: allow });
        toast(pcrText('release_done', { amount: money(res?.total) }), 'ok'); d.close(); env.reload?.();
      } catch (e) { showErr(err, errText(e)); ok.disabled = false; }
    } },
    h('label', { class: 'fld' }, h('span', { text: pcrText('note_label') }), note, h('small', { text: pcrText('note_hint') })), err, h('div', { class: 'row wrap' }, ok));
    body.replaceChildren(
      h('p', { class: 'muted', text: pcrText('release_lead') }),
      h('p', { class: 'ov-paybox-value', 'data-testid': 'pcr-total', text: pcrText('preview_total', { amount: money(pv.total) }) }),
      h('ul', { class: 'ov-methods', 'data-testid': 'pcr-rows' }, pv.payments.map((p) => h('li', { class: 'ov-method', text: pcrText('preview_row', { source: p.source_label, code: p.code_masked, amount: money(p.amount), balance: money(p.balance_after), date: fmt.date(p.valid_to_after) }) }))),
      pv.warnings.length ? h('ul', { class: 'ux-alert ux-alert--warn', 'data-testid': 'pcr-warnings' }, pv.warnings.map((w) => h('li', { 'data-code': w.code, text: hasPcr(`warn.${w.code}`) ? pcrText(`warn.${w.code}`) : w.code }))) : null,
      form);
  }
  preview();
  return d;
}

export function openApplyDialog(m, api, env) {
  const code = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 40, required: true, 'data-testid': 'pcr-code' });
  const amount = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'data-testid': 'pcr-amount' });
  const note = h('input', { type: 'text', maxlength: PCR_NOTE_MAX, 'data-testid': 'pcr-apply-note' });
  const err = errP();
  const ok = h('button', { type: 'submit', class: 'btn primary', 'data-testid': 'pcr-apply-confirm', text: pcrText('confirm_apply') });
  const form = h('form', { class: 'stack', novalidate: true, 'data-testid': 'pcr-apply', onsubmit: async (ev) => {
    ev.preventDefault(); showErr(err, '');
    if (String(code.value).replace(/[^A-Za-z0-9]/g, '').length < 6) { showErr(err, pcrText('err.invalid_code')); code.focus(); return; }
    const a = parseAmount(amount.value);
    if (a.error) { showErr(err, pcrText(`err.${a.error}`)); amount.focus(); return; }
    const bad = validateNote(note.value, false);
    if (bad) { showErr(err, pcrText(`err.${bad}`)); return; }
    ok.disabled = true;
    try {
      const res = await api.apply({ orderId: m.order_id, code: code.value, amount: a.value, note: note.value });
      const g = res?.gift_card || {};
      toast(pcrText('apply_done', { source: g.source_label || '', amount: money(res?.amount), balance: money(g.balance) }), 'ok'); d.close(); env.reload?.();
    } catch (e) { showErr(err, errText(e)); ok.disabled = false; }
  } },
  h('p', { class: 'muted', text: pcrText('apply_lead') }),
  h('label', { class: 'fld' }, h('span', { text: pcrText('code_label') }), code),
  h('label', { class: 'fld' }, h('span', { text: pcrText('amount_label') }), amount, h('small', { text: pcrText('amount_hint') })),
  h('label', { class: 'fld' }, h('span', { text: pcrText('apply_note_label') }), note),
  err, h('div', { class: 'row wrap' }, ok));
  const d = dialog(pcrText('apply_title'), form);
  return d;
}
