// Talous › Päivän tilitys (UX-vaihe 3 / osa 13, HALL-TALOUS-02). Päivän myynti maksutavoittain, SumUp-erä, erotus, selitys, "Sulje päivä" ja PDF (selaimen tulostus).
// Luvut tulevat palvelimelta (admin_day_closing_get) samasta laskennasta kuin Raportit › Maksutavat. Sulkeminen ei kirjaa maksuja eikä muuta raportteja.
import { h, toast, errMsg, todayHel, addDays, dialog, alertBox, emptyState, skeleton } from '../ui.js';
import { fmt } from '../talous-i18n.js';
import { methodLabel } from './talous-ui.js';
import { FeatureNotReady } from '../closing-api.js';
import { closingText as X } from '../closing-texts.js';
import { readClosing, parseAmount, differenceState, explanationNeeded, closeCheck, r2 } from '../closing-logic.js';

const M = (n) => fmt.money(n);
const btn = (text, onclick, testid, cls = 'btn') => h('button', { type: 'button', class: cls, text, onclick, 'data-testid': testid });
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

export function createClosingTab({ api }) {
  const node = h('section', { class: 'cl', 'data-testid': 'closing' });
  const today = todayHel();
  const q0 = new URLSearchParams((typeof location !== 'undefined' ? location.hash || '' : '').split('?')[1] || '');
  let date = isDay(q0.get('day')) && q0.get('day') <= today ? q0.get('day') : today;
  let seq = 0, model = null, listing = null, batchText = '', explanation = '';

  const notReady = () => node.replaceChildren(h('p', { class: 'muted tl-empty', role: 'status', 'data-testid': 'closing-not-ready', text: X('not_ready') }));
  const failed = (e) => node.replaceChildren(h('div', { class: 'tl-error', role: 'alert', 'data-testid': 'closing-error' }, h('p', { class: 'err', text: `${X('load_failed')} ${errMsg(e)}` }), btn(X('retry'), () => load(), 'closing-retry')));

  function setDate(d) {
    date = d; batchText = ''; explanation = '';
    if (typeof history !== 'undefined' && typeof location !== 'undefined') {
      const hq = new URLSearchParams((location.hash || '').split('?')[1] || ''); hq.set('tab', 'closing'); hq.set('day', d);
      history.replaceState(null, '', `#/talous?${hq.toString()}`);
    }
    load();
  }
  async function load({ keepInput = false } = {}) {
    const my = ++seq;
    node.replaceChildren(skeleton(X('title'), 4));
    try {
      const [res, lst] = await Promise.all([api.get(date), api.list(addDays(today, -30), today).catch(() => null)]);
      if (my !== seq) return;
      model = readClosing(res); listing = lst && lst.ok ? lst : null;
      if (!model) throw new Error('Virheellinen vastaus');
      if (!keepInput && model.closing) { batchText = model.closing.batch == null ? '' : String(model.closing.batch).replace('.', ','); explanation = model.closing.explanation; }
      draw();
    } catch (e) {
      if (my !== seq) return;
      if (e instanceof FeatureNotReady) notReady(); else failed(e);
    }
  }

  function controls() {
    const input = h('input', { type: 'date', value: date, max: today, 'aria-label': X('date'), 'data-testid': 'closing-date', onchange: (e) => { if (isDay(e.target.value) && e.target.value <= today) setDate(e.target.value); } });
    return h('div', { class: 'cl-controls tl-noprint' },
      btn('‹', () => setDate(addDays(date, -1)), 'closing-prev', 'btn ghost'), h('label', { class: 'fld' }, h('span', { text: X('date') }), input),
      btn('›', () => setDate(addDays(date, 1)), 'closing-next', 'btn ghost'), btn(X('today'), () => setDate(today), 'closing-today', 'btn ghost'));
  }
  const prevBtnFix = (root) => { const p = root.querySelector('[data-testid="closing-prev"]'), n = root.querySelector('[data-testid="closing-next"]'); if (p) p.setAttribute('aria-label', X('prev_day')); if (n) { n.setAttribute('aria-label', X('next_day')); if (date >= today) n.disabled = true; } };

  function statusBox() {
    const c = model.closing;
    if (!c) return alertBox('info', h('span', { 'data-testid': 'closing-status', text: X('status_open') }));
    const line = h('span', { 'data-testid': 'closing-status', text: X('status_closed', { when: fmt.dt(c.closedAt), who: c.closedBy || X('none') }) });
    return c.changed ? h('div', {}, alertBox('ok', line), alertBox('warn', h('span', { 'data-testid': 'closing-changed', text: X('status_changed') }))) : alertBox('ok', line);
  }
  function methodsTable() {
    const rows = model.methods;
    if (!rows.length) return h('p', { class: 'muted tl-empty', 'data-testid': 'closing-methods-empty', text: X('methods_none') });
    const head = [X('col_method'), X('col_payments'), X('col_gross'), X('col_refunds'), X('col_net')];
    const sum = (k) => r2(rows.reduce((s, x) => s + x[k], 0));
    return h('table', { class: 'tl-table', 'data-testid': 'closing-methods' },
      h('thead', {}, h('tr', {}, head.map((c, i) => h('th', { scope: 'col', class: i ? 'r' : '', text: c })))),
      h('tbody', {}, rows.map((m) => h('tr', { 'data-method': m.method }, h('th', { scope: 'row', text: methodLabel(m.method, m.label) }), h('td', { class: 'r', text: fmt.int(m.payments) }), h('td', { class: 'r', text: M(m.gross) }), h('td', { class: 'r', text: M(m.refunds) }), h('td', { class: 'r', text: M(m.net) })))),
      h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', text: X('row_total') }), h('td', { class: 'r', text: fmt.int(model.methods.reduce((s, x) => s + x.payments, 0)) }), h('td', { class: 'r', text: M(sum('gross')) }), h('td', { class: 'r', text: M(sum('refunds')) }), h('td', { class: 'r', 'data-testid': 'closing-net', text: M(sum('net')) }))));
  }

  function sumupSection() {
    const c = model.closing, sug = model.suggestion;
    const sec = h('section', { class: 'tl-sec cl-sumup', 'data-testid': 'closing-sumup' }, h('h3', { text: X('sec_sumup') }));
    const dl = h('dl', { class: 'cl-facts' }, h('div', {}, h('dt', { text: X('card_system') }), h('dd', { 'data-testid': 'closing-card', text: M(c ? c.card : model.cardSystem) })));
    sec.append(dl);
    if (c) {   // suljettu: vain luku
      const ds = c.difference == null ? { state: 'unknown' } : differenceState(c.card, c.batch);
      dl.append(h('div', {}, h('dt', { text: X('batch_label') }), h('dd', { 'data-testid': 'closing-batch-ro', text: c.batch == null ? X('none') : M(c.batch) })),
        h('div', {}, h('dt', { text: X('difference') }), h('dd', { 'data-testid': 'closing-diff', 'data-state': ds.state, text: diffText(ds) })));
      if (c.explanation) dl.append(h('div', {}, h('dt', { text: X('explanation') }), h('dd', { 'data-testid': 'closing-expl-ro', text: c.explanation })));
      return sec;
    }
    // avoin: syöte, ehdotus, erotus, selitys
    if (sug.items > 0) sec.append(h('p', { class: 'muted', 'data-testid': 'closing-suggestion' }, X('suggestion', { amount: M(sug.amount), items: sug.items, batches: sug.batches.join(', ') }), ' ',
      btn(X('suggestion_use'), () => { batchText = String(sug.amount).replace('.', ','); input.value = batchText; refresh(); }, 'closing-suggestion-use', 'btn ghost tl-noprint')));
    else sec.append(h('p', { class: 'muted', 'data-testid': 'closing-suggestion-none', text: X('suggestion_none') }));
    if (sug.pending > 0) sec.append(h('p', { class: 'muted', 'data-testid': 'closing-pending', text: X('pending_settlement', { n: sug.pending }) }));
    const err = h('p', { class: 'err', role: 'alert', 'data-testid': 'closing-input-error', hidden: true });
    const input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: batchText, 'aria-describedby': 'closing-batch-help', 'data-testid': 'closing-batch', oninput: (e) => { batchText = e.target.value; refresh(); } });
    const diffOut = h('p', { class: 'cl-diff', role: 'status', 'aria-live': 'polite', 'data-testid': 'closing-diff' });
    const expl = h('textarea', { rows: 3, maxlength: '1000', 'aria-describedby': 'closing-expl-help', 'data-testid': 'closing-explanation', oninput: (e) => { explanation = e.target.value; refresh(); } });
    expl.value = explanation;
    const explLabel = h('span', { text: X('explanation') });
    function refresh() {
      const b = parseAmount(batchText), ds = differenceState(model.cardSystem, Number.isNaN(b) ? null : b), need = explanationNeeded(model.cardSystem, Number.isNaN(b) ? null : b);
      diffOut.dataset.state = Number.isNaN(b) ? 'invalid' : ds.state;
      diffOut.textContent = Number.isNaN(b) ? X('batch_invalid') : `${X('difference')}: ${diffText(ds)}`;
      explLabel.textContent = need ? X('explanation') : X('explanation_optional');
      expl.dataset.required = need ? 'true' : 'false';
      if (need) expl.setAttribute('aria-required', 'true'); else expl.removeAttribute('aria-required');
      err.hidden = true;
    }
    sec.append(h('label', { class: 'fld' }, h('span', { text: X('batch_label') }), input), h('p', { class: 'muted', id: 'closing-batch-help', text: X('batch_help') }), diffOut,
      h('label', { class: 'fld' }, explLabel, expl), h('p', { class: 'muted', id: 'closing-expl-help', text: X('explanation_help') }), err);
    sec.err = err;
    refresh();
    return sec;
  }
  function diffText(ds) { return ds.state === 'unknown' ? X('diff_unknown') : ds.state === 'ok' ? X('diff_ok') : X('diff_nonzero', { amount: `${ds.diff > 0 ? '+' : ''}${M(ds.diff)}` }); }

  function confirmClose(sec) {
    const chk = closeCheck({ model, batchText, explanation });
    if (!chk.ok) {
      sec.err.textContent = chk.code === 'batch_invalid' ? X('batch_invalid') : chk.code === 'explanation_required' ? X('explanation_required') : X('no_perm_close');
      sec.err.hidden = false;
      (chk.code === 'explanation_required' ? sec.querySelector('[data-testid="closing-explanation"]') : sec.querySelector('[data-testid="closing-batch"]'))?.focus();
      return;
    }
    const yes = btn(X('close_confirm_yes'), async () => {
      yes.disabled = true;
      try { await api.close({ date, batch: chk.batch, explanation: explanation.trim() }); d.close(); toast(X('closed_toast')); await load(); }
      catch (e) { yes.disabled = false; toast(errMsg(e), 'err'); }
    }, 'closing-confirm-yes', 'btn primary');
    const d = dialog(X('close_confirm_title', { date: fmt.date(date) }), h('div', { class: 'stack' }, h('p', { text: X('close_confirm_body') }),
      h('p', { 'data-testid': 'closing-confirm-summary', text: `${X('card_system')}: ${M(model.cardSystem)} · ${X('batch_label')}: ${chk.batch == null ? X('none') : M(chk.batch)}` }),
      h('div', { class: 'row wrap' }, yes, btn(X('cancel'), () => d.close(), 'closing-confirm-no', 'btn ghost'))));
  }
  function confirmReopen() {
    const reason = h('textarea', { rows: 3, maxlength: '500', 'data-testid': 'closing-reopen-reason', 'aria-describedby': 'closing-reopen-help' });
    const err = h('p', { class: 'err', role: 'alert', hidden: true, 'data-testid': 'closing-reopen-error' });
    const yes = btn(X('reopen_yes'), async () => {
      if (reason.value.trim().length < 3) { err.textContent = X('reopen_reason_help'); err.hidden = false; reason.focus(); return; }
      yes.disabled = true;
      try { await api.reopen(date, reason.value.trim()); d.close(); toast(X('reopened_toast')); batchText = ''; explanation = ''; await load(); }
      catch (e) { yes.disabled = false; toast(errMsg(e), 'err'); }
    }, 'closing-reopen-yes', 'btn primary');
    const d = dialog(X('reopen_title', { date: fmt.date(date) }), h('div', { class: 'stack' }, h('label', { class: 'fld' }, h('span', { text: X('reopen_reason') }), reason), h('p', { class: 'muted', id: 'closing-reopen-help', text: X('reopen_reason_help') }), err,
      h('div', { class: 'row wrap' }, yes, btn(X('cancel'), () => d.close(), 'closing-reopen-no', 'btn ghost'))));
  }

  function historyBox() {
    if (!model.history.length) return null;
    return h('section', { class: 'tl-sec', 'data-testid': 'closing-history' }, h('h3', { text: X('history_title') }),
      h('ul', {}, model.history.map((x) => h('li', { text: X('history_row', { when: fmt.dt(x.closedAt), who: x.closedBy || X('none'), diff: x.difference == null ? X('none') : M(x.difference), rwhen: fmt.dt(x.reopenedAt), rwho: x.reopenedBy || X('none'), reason: x.reason }) }))));
  }
  function listBox() {
    if (!listing) return null;
    const open = listing.open_days || [], closed = listing.closed || [];
    return h('section', { class: 'tl-sec tl-noprint', 'data-testid': 'closing-list' }, h('h3', { text: X('list_title') }),
      h('h4', { text: X('open_days') }),
      open.length ? h('ul', { class: 'cl-days', 'data-testid': 'closing-open-days' }, open.map((o) => h('li', {}, h('span', { text: X('open_day_row', { date: fmt.date(o.date), n: o.receipts }) }), ' ', btn(X('open_btn'), () => setDate(o.date), `closing-open-${o.date}`, 'btn ghost'))))
        : h('p', { class: 'muted', 'data-testid': 'closing-open-days-none', text: X('open_days_none') }),
      h('h4', { text: X('closed_days') }),
      closed.length ? h('table', { class: 'tl-table', 'data-testid': 'closing-closed-days' },
        h('thead', {}, h('tr', {}, [X('col_date'), X('col_closed_by'), X('col_card'), X('col_batch'), X('col_diff')].map((c, i) => h('th', { scope: 'col', class: i > 1 ? 'r' : '', text: c })))),
        h('tbody', {}, closed.map((c) => h('tr', {}, h('th', { scope: 'row' }, btn(fmt.date(c.date), () => setDate(c.date), `closing-closed-${c.date}`, 'btn ghost')), h('td', { text: c.closed_by_name || X('none') }), h('td', { class: 'r', text: M(c.card_system) }),
          h('td', { class: 'r', text: c.sumup_batch == null ? X('none') : M(c.sumup_batch) }), h('td', { class: 'r', text: c.difference == null ? X('none') : M(c.difference) })))))
        : h('p', { class: 'muted', text: X('closed_days_none') }));
  }

  function draw() {
    const sec = sumupSection();
    const actions = h('div', { class: 'row wrap tl-noprint cl-actions' },
      model.closed ? (model.canReopen ? btn(X('reopen'), confirmReopen, 'closing-reopen', 'btn') : null)
        : (model.canClose ? btn(X('close_day'), () => confirmClose(sec), 'closing-close', 'btn primary') : h('span', { class: 'muted', 'data-testid': 'closing-no-perm', text: X('no_perm_close') })),
      btn(X('pdf'), () => { const old = document.title; document.title = `${X('title')} ${date}`; window.print(); document.title = old; }, 'closing-pdf', 'btn'));
    const root = h('div', { class: 'stack' }, controls(), h('h2', { class: 'cl-title', 'data-testid': 'closing-heading', text: `${X('title')} ${fmt.date(date)}` }), statusBox(),
      h('section', { class: 'tl-sec' }, h('h3', { text: X('sec_methods') }), methodsTable(),
        model.methods.length ? h('p', { 'data-testid': 'closing-money', text: `${X('money_received')}: ${M(model.moneyReceived)}` }) : null, h('p', { class: 'muted', text: X('methods_note') })),
      sec, actions, historyBox(), listBox());
    prevBtnFix(root);
    node.replaceChildren(root);
  }
  return { node, load, get date() { return date; }, setDate };
}
