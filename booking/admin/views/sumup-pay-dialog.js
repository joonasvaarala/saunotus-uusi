// KOO-52: Jaettu SumUp Solo -korttipäätemaksuikkuna kaikille hallinnan maksuikkunoille.
// Käyttää samaa sumup-pos Edge-funktiota (start / status / cancel) ja admin_get_sumup_status RPC:tä kuin Pikakassa.
let _sbMod = null;
async function loadSb() {
  if (_sbMod) return _sbMod;
  _sbMod = await import('../sb.js');
  return _sbMod;
}
import { h, dialog, toast, money } from '../ui.js';
import { getLang } from '../talous-i18n.js';
import { sumupAvailability, suStateOf, sumupErrorText } from '../sumup-pos.js';

const POLL_MS = 2000;
const isMock = () => {
  try { return new URLSearchParams(globalThis.location?.search || '').get('mock') === '1'; } catch { return false; }
};
const resolveFn = (customFn) => {
  if (customFn) return customFn;
  if (isMock() && typeof globalThis.__adminMock?.fn === 'function') return globalThis.__adminMock.fn;
  return async (name, body) => (await loadSb()).fn(name, body);
};

/** Hakee SumUp-korttipäätteen tilan ja oletuslukijan. Ei koskaan heitä virhettä. */
export async function fetchSumupAvailability({ rpc } = {}) {
  try {
    const callRpc = rpc || (await loadSb()).rpc;
    const st = await callRpc('admin_get_sumup_status');
    return sumupAvailability(st);
  } catch {
    return sumupAvailability(null);
  }
}

/** Selkeä tilavihje maksuikkunaan, kun SumUp-korttipääte on valittuna. */
export function sumupStatusHint(avail, ctx, lang = getLang()) {
  const en = lang === 'en';
  if (!avail) return null;
  if (avail.ready) {
    const modeNote = avail.mode === 'test' ? (en ? ' (test mode)' : ' (testitila)') : '';
    const name = avail.reader?.name || avail.reader?.reader_id || 'SumUp Solo';
    return h('p', {
      class: 'muted tl-hint',
      'data-testid': 'sumup-reader-info',
      text: en
        ? `Payment will be sent to SumUp reader: ${name}${modeNote}.`
        : `Maksu lähetetään SumUp-lukijalle: ${name}${modeNote}.`,
    });
  }
  if (!avail.enabled) {
    return h('p', {
      class: 'muted tl-hint',
      'data-testid': 'sumup-unavailable-hint',
      text: en
        ? 'SumUp card terminal is not enabled. You can record the payment manually with another method.'
        : 'SumUp-korttipääte ei ole käytössä. Voit kirjata maksun käsin toisella maksutavalla.',
    });
  }
  if (ctx?.can?.('settings.edit')) {
    return h('p', { class: 'muted tl-hint', 'data-testid': 'sumup-no-reader-hint' },
      h('span', { text: en ? 'No default SumUp reader is selected. ' : 'SumUp-oletuslukijaa ei ole valittu. ' }),
      h('a', { href: '#/asetukset/maksut', text: en ? 'Open SumUp settings' : 'Valitse lukija Asetuksissa' }));
  }
  return h('p', {
    class: 'muted tl-hint',
    'data-testid': 'sumup-no-reader-hint',
    text: en
      ? 'No default SumUp reader is paired. Ask an administrator to pair a reader in Settings.'
      : 'SumUp-oletuslukijaa ei ole paritettu. Pyydä ylläpitäjää parittamaan lukija Asetuksissa.',
  });
}

/**
 * Avaa SumUp Solo -veloitusdialogin olemassa olevalle tilaukselle (orderId).
 * Käynnistää veloituksen (start), pollaa tilaa (status), tukee peruutusta (cancel) ja uudelleenyritystä (retry).
 */
export function openSumupChargeDialog({
  orderId,
  orderNo = '',
  amount,
  reader,
  fn,
  onPaid,
  onCancel,
  title,
  subtitle = '',
  lang = getLang(),
}) {
  const callFn = resolveFn(fn);
  const en = lang === 'en';
  const readerName = reader?.name || reader?.reader_id || 'SumUp Solo';
  const heading = title || (en ? 'SumUp card terminal payment' : 'SumUp-korttipäätemaksu');

  let phase = 'starting'; // starting | pending | paid | failed | cancelled | error
  let paymentId = null;
  let errText = '';
  let timer = null;
  let closed = false;
  let settled = false;
  let busy = false;

  const stopPoll = () => { if (timer) { clearTimeout(timer); timer = null; } };

  const statusEl = h('p', { class: 'sumup-pay-status', role: 'status', 'aria-live': 'polite', 'data-testid': 'sumup-pay-status' });
  const errEl = h('p', { class: 'err', role: 'alert', 'data-testid': 'sumup-pay-error', hidden: true });
  const actionsEl = h('div', { class: 'row wrap', 'data-testid': 'sumup-pay-actions' });

  const info = h('dl', { class: 'kv' },
    orderNo ? h('dt', { text: en ? 'Order' : 'Tilaus' }) : null,
    orderNo ? h('dd', { text: `#${orderNo}` }) : null,
    h('dt', { text: en ? 'Amount' : 'Summa' }),
    h('dd', {}, h('strong', { text: money(Number(amount) || 0) })),
    h('dt', { text: en ? 'Reader' : 'Lukija' }),
    h('dd', { text: readerName }),
  );

  const body = h('div', { class: 'stack', 'data-testid': 'sumup-pay-dialog' },
    subtitle ? h('p', { class: 'muted', text: subtitle }) : null,
    info,
    statusEl,
    errEl,
    actionsEl,
  );

  const dlg = dialog(heading, body, {
    onClose: () => {
      closed = true;
      stopPoll();
      if (!settled && phase !== 'paid') onCancel?.({ state: phase, paymentId });
    },
  });

  function draw() {
    if (closed) return;
    const texts = {
      starting: en ? 'Sending payment to SumUp reader…' : 'Lähetetään maksua SumUp-päätteelle…',
      pending: en ? 'Waiting for card on SumUp reader…' : 'Odottaa korttia SumUp-päätteellä…',
      paid: en ? 'Payment confirmed!' : 'Maksu vahvistettu!',
      failed: en ? 'Payment was declined or failed.' : 'Maksu hylättiin tai epäonnistui.',
      cancelled: en ? 'Payment was cancelled.' : 'Maksu peruttiin.',
      error: en ? 'Could not start payment.' : 'Maksun käynnistys epäonnistui.',
    };
    statusEl.textContent = texts[phase] || '';
    statusEl.className = phase === 'paid' ? 'sumup-pay-status ok' : 'sumup-pay-status';
    if (errText) { errEl.textContent = errText; errEl.hidden = false; }
    else { errEl.textContent = ''; errEl.hidden = true; }

    actionsEl.replaceChildren();
    if (phase === 'starting' || phase === 'pending') {
      actionsEl.append(
        h('button', {
          type: 'button',
          class: 'btn ghost',
          'data-testid': 'sumup-pay-cancel',
          disabled: busy || !paymentId || null,
          text: en ? 'Cancel on reader' : 'Peruuta maksu päätteellä',
          onclick: () => cancelPayment(),
        }),
      );
    } else if (phase === 'failed' || phase === 'cancelled' || phase === 'error') {
      actionsEl.append(
        h('button', {
          type: 'button',
          class: 'btn primary',
          'data-testid': 'sumup-pay-retry',
          disabled: busy || null,
          text: en ? 'Try again' : 'Yritä uudelleen',
          onclick: () => startPayment(),
        }),
        h('button', {
          type: 'button',
          class: 'btn ghost',
          'data-testid': 'sumup-pay-close',
          disabled: busy || null,
          text: en ? 'Close' : 'Sulje',
          onclick: () => dlg.close(),
        }),
      );
    } else if (phase === 'paid') {
      actionsEl.append(
        h('button', {
          type: 'button',
          class: 'btn primary',
          'data-testid': 'sumup-pay-done',
          text: en ? 'Done' : 'Valmis',
          onclick: () => dlg.close(),
        }),
      );
    }
  }

  async function finishPaid(res) {
    if (settled) return;
    settled = true;
    stopPoll();
    phase = 'paid';
    errText = '';
    draw();
    try { await onPaid?.({ ...res, order_id: orderId, payment_id: paymentId, amount }); } catch { /* onPaid ilmoittaa oman virheensä */ }
  }

  async function pollOnce() {
    if (closed || phase !== 'pending' || !paymentId) return;
    try {
      const r = await callFn('sumup-pos', { action: 'status', payment_id: paymentId });
      if (closed) return;
      const st = suStateOf(r);
      if (st === 'paid') { await finishPaid(r); return; }
      if (st === 'failed' || st === 'cancelled') {
        stopPoll();
        phase = st;
        draw();
        return;
      }
    } catch {
      // Tilapäinen verkkovirhe: jatketaan pollausta
    }
    if (!closed && phase === 'pending') {
      timer = setTimeout(pollOnce, POLL_MS);
    }
  }

  async function startPayment() {
    if (closed || busy) return;
    stopPoll();
    busy = true;
    phase = 'starting';
    errText = '';
    paymentId = null;
    draw();
    try {
      const payload = { action: 'start', order_id: orderId, reader_id: reader.reader_id };
      if (amount != null && Number(amount) > 0) payload.amount = Math.round(Number(amount) * 100) / 100;
      const r = await callFn('sumup-pos', payload);
      if (closed) return;
      paymentId = r?.payment_id ?? null;
      phase = 'pending';
      busy = false;
      draw();
      timer = setTimeout(pollOnce, POLL_MS);
    } catch (e) {
      if (closed) return;
      busy = false;
      phase = 'error';
      errText = sumupErrorText(e?.code, e?.message, lang);
      draw();
    }
  }

  async function cancelPayment() {
    if (closed || busy || !paymentId) return;
    stopPoll();
    busy = true;
    draw();
    try {
      const r = await callFn('sumup-pos', { action: 'cancel', payment_id: paymentId });
      if (closed) return;
      busy = false;
      const st = suStateOf(r);
      if (st === 'paid') {
        toast(en ? 'Payment was already completed on the reader.' : 'Maksu ehdittiin jo maksaa päätteellä.');
        await finishPaid(r);
        return;
      }
      phase = st === 'failed' ? 'failed' : 'cancelled';
      draw();
    } catch (e) {
      if (closed) return;
      busy = false;
      errText = sumupErrorText(e?.code, e?.message, lang);
      draw();
    }
  }

  draw();
  startPayment();
  return dlg;
}
