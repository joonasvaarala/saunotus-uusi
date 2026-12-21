// Talous › Tilaukset: uusin ensin, haku, lajittelu, suodattimet ja PALVELINPUOLEN sivutus (12 000+ tilausta). Rivi avaa tilausnäkymän v3: leveällä yhteenvedon listan viereen (./order-summary.js), kapealla koko tilauksen (#/tilaukset/<nro>, ./order-view.js).
// Datan muoto: ../talous-api.js (admin_list_orders / admin_get_order). Dialogit (lisäosto, maksulinkki, maksun kirjaus) ovat tässä, hyvitys ja peruutus: ./refunds.js.
import { h, dialog, toast } from '../ui.js';
import { icon } from '../icons.js';
import { t, fmt, getLang } from '../talous-i18n.js';
import { SUMUP_METHOD, formatCardMethodLabel, sumupMethodLabel } from '../sumup-pos.js';
import { fetchSumupAvailability, sumupStatusHint, openSumupChargeDialog } from './sumup-pay-dialog.js';
import { formatWhenRange, spansDays } from '../when-range.js';
import { RPC, absLink } from '../talous-api.js';
import { redeemFields, redeemSubmit } from './talous-giftcards.js';
import { SOURCES, sourceLabel, payBadge, sourceBadge, loading, emptyBox, errorBox, pager, pageSizeSelect, selectFld, dateFld, searchFld, doneToast, formDialog, methodLabel, linkEmailControl } from './talous-ui.js';
import { countActive, filterDrawer } from '../filter-drawer.js';
import { effectivePaymentFilters, isDefaultPaymentFilters, isUnpaidRow, normalizePaymentFilters, togglePaymentFilter, DEFAULT_PAYMENT_FILTERS, PAYMENT_FILTERS } from '../orders-filter.js';
import { orderText } from '../orders-texts.js';
import { openRefundDialog } from './refunds.js';
import { showAnnualCardDialog } from './annual-card-panel.js';
import { invoiceLockReason, orderInvoiceLocked } from '../addon-lock-logic.js';
import { alt } from '../addon-lock-texts.js';
import { linkDeadlineControl } from './link-deadline.js';
import { linkValidityText, linkSubmitOnce } from '../payment-link-logic.js';
import { orderInvoiceCaption } from '../order-invoice-label.js';
import { isWide, stepIndex } from '../order-view-logic.js';
import { archivedBadge } from '../order-delete-logic.js';
import { deleteText } from '../order-delete-texts.js';
import { formatOrderItemsSummary, formatCompactCreated, formatOrderReservationWhen, orderRowIcon, isOrderStatusException } from '../orders-card-summary.js';

export const ORDER_SORTS = ['created', 'order_no', 'total', 'payment_status', 'first_reservation'];
const VAT_CHOICES = [25.5, 13.5, 0];

// Tilausnäkymä v3 (PR 1): listan tila talteen, kun mobiilissa / "Avaa koko tilaus" siirrytään #/tilaukset/<nro>; paluussa palautetaan.
let resumeState = null;
export const takeOrdersResume = () => { const r = resumeState; resumeState = null; return r; };
export const hasOrdersResume = () => resumeState != null;

export function createOrdersTab({ api, ctx, gift = null, rpc = null, onAfterChange = null, orderView = true }) {
  let resume = onAfterChange ? null : takeOrdersResume();
  const st = { search: '', paymentFilters: [...DEFAULT_PAYMENT_FILTERS], source: '', native: '', dateField: '', from: '', to: '', sortBy: 'created', sortDir: 'desc', limit: 25, offset: 0, ...(resume?.st || {}) };
  const list = h('ul', { class: 'tl-list orders', 'data-testid': 'orders-list' }), count = h('p', { class: 'muted tl-count orders-count-bar', role: 'status', 'data-testid': 'orders-count' }), pagers = [h('div', { class: 'tl-pager-top' }), h('div', { class: 'tl-pager-bottom' })];
  let lastTotal = null, drawerRef = null;
  let seq = 0, reopen = null, autoOpen = false;
  // Työpöydän yhteenvetopaneeli (≥ 1200 px): rivi avaa yhteenvedon listan viereen; kapealla rivi avaa koko tilauksen.
  const viewOn = orderView && !onAfterChange && typeof document !== 'undefined' && typeof globalThis.matchMedia === 'function';
  let summary = null;
  const ensureSummary = async () => {
    if (summary) return summary;
    const { createSummaryPanel } = await import('./order-summary.js');
    summary = createSummaryPanel({ ctx, rpc: rpc || undefined, api, dialogs, onOpenFull: (m) => gotoFull(m), onClose: () => markRow(null) });
    listWrap.append(summary.node);
    return summary;
  };
  function markRow(id) {
    for (const li of list.children) { if (li.dataset) li.classList.toggle('is-selected', id != null && String(li.dataset.orderId) === String(id)); }
    listWrap.classList.toggle('has-summary', id != null);
  }
  function gotoFull(o) {
    resumeState = { st: { ...st }, scrollY: globalThis.scrollY || 0, orderId: o.order_id };
    location.hash = `#/tilaukset/${encodeURIComponent(o.order_no)}`;
  }
  async function openSummary(o) {
    const p = await ensureSummary();
    markRow(o.order_id);
    rowsNow = rowsNow.length ? rowsNow : [o];
    return p.show(o);
  }
  let rowsNow = [];
  if (viewOn) document.addEventListener('keydown', (e) => {
    if (!summary?.isOpen() || !node.isConnected || document.querySelector('dialog[open]')) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '') || e.target?.isContentEditable) return;
    if (e.key === 'Escape') { e.preventDefault(); summary.close(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const i = rowsNow.findIndex((x) => String(x.order_id) === String(summary.current?.order_id));
    const j = stepIndex(i, e.key === 'ArrowDown' ? 1 : -1, rowsNow.length);
    if (j < 0 || j === i) return;
    e.preventDefault();
    openSummary(rowsNow[j]);
    list.querySelector(`[data-order-id="${rowsNow[j].order_id}"]`)?.scrollIntoView?.({ block: 'nearest' });
  });
  async function load() {
    const my = ++seq;
    if (reopen == null && summary?.isOpen()) summary.close();   // suodatin tai sivu vaihtui → yhteenveto kiinni
    list.replaceChildren(loading()); list.setAttribute('aria-busy', 'true');
    try {
      const r = await api.listOrders({ ...st, paymentFilters: effectivePaymentFilters(st) });
      if (my !== seq) return;
      list.setAttribute('aria-busy', 'false');
      if (st.offset >= r.total && r.total > 0) { st.offset = Math.max(0, Math.floor((r.total - 1) / st.limit) * st.limit); return load(); }
      lastTotal = r.total;
      count.textContent = r.total ? t('orders.count', { from: fmt.int(st.offset + 1), to: fmt.int(Math.min(st.offset + st.limit, r.total)), total: fmt.int(r.total) }) : '';
      paintSummary();
      list.replaceChildren(...(r.rows.length ? r.rows.map(orderRow) : [emptyBox(t('orders.none'))]));
      rowsNow = r.rows;
      if (summary?.isOpen()) markRow(summary.current?.order_id);
      if (resume) { const y = resume.scrollY; const back = resume.orderId; resume = null; if (y != null) globalThis.requestAnimationFrame?.(() => globalThis.scrollTo?.(0, y)); if (back != null) list.querySelector(`[data-order-id="${back}"] .tl-head`)?.focus?.({ preventScroll: true }); }
      if (reopen != null) { const hit = r.rows.find((x) => String(x.order_id) === String(reopen)); if (hit) openCard(hit); reopen = null; }
      if (autoOpen) { autoOpen = false; if (r.rows.length === 1) { const row = list.firstElementChild; if (row) { row.style.scrollMarginTop = '70px'; row.scrollIntoView({ block: 'start' }); } openCard(r.rows[0]); } }   // syvälinkki (#/talous?order=<tilausnro> tai #/tilaukset?order=): ainoa osuma avataan
      const mk = () => (r.total > st.limit ? pager({ total: r.total, offset: st.offset, limit: st.limit, onPage: (o) => { st.offset = o; load(); document.querySelector('[data-testid=orders-count]')?.scrollIntoView({ block: 'nearest' }); } }) : h('span'));
      pagers[0].replaceChildren(mk()); pagers[1].replaceChildren(mk());
    } catch (e) { if (my === seq) { list.replaceChildren(errorBox(e, load)); count.textContent = ''; pagers.forEach((p) => p.replaceChildren()); } }
  }
  // Maksutilanapit suodatinpaneelin sisällä (monivalinta, OR). Oletuksena piilossa Suodattimet-napin takana.
  // Kaikki valitsee vain itsensä. Kun viimeisenkin tilan ottaa pois, näytetään kaikki tilaukset ja Kaikki syttyy.
  const payBtns = PAYMENT_FILTERS.map((code) => h('button', { type: 'button', class: 'filter-chip pay-chip', 'data-testid': `orders-pay-btn-${code}`, 'data-filter': code, 'aria-pressed': 'false',
    onclick: () => change({ paymentFilters: togglePaymentFilter(st.paymentFilters, code) }) }));
  const payChips = h('div', { class: 'pay-chips', role: 'group', 'data-testid': 'orders-pay-chips' }, ...payBtns);
  const payHeading = h('span', { class: 'orders-filter-lab' });
  const paySection = h('div', { class: 'orders-filter-pay' }, payHeading, payChips);
  const searchNote = h('p', { class: 'muted filter-search-note', 'data-testid': 'orders-search-scope', hidden: true });
  const filterSummary = h('button', { type: 'button', class: 'orders-filter-summary', 'data-testid': 'orders-filter-summary',
    onclick: () => drawerRef?.setOpen(drawerRef.button.getAttribute('aria-expanded') !== 'true') });
  const applyBtn = h('button', { type: 'button', class: 'btn primary orders-filter-apply', 'data-testid': 'orders-filters-apply',
    onclick: () => drawerRef?.setOpen(false) });
  function activeFilterCount() {
    const sel = new Set(normalizePaymentFilters(st.paymentFilters));
    const payN = sel.has('all') ? 0 : sel.size;
    return payN + countActive(st, { source: '', native: '', dateField: '', from: '', to: '', sortBy: 'created', sortDir: 'desc', limit: 25 });
  }
  function paintSummary() {
    const en = getLang() === 'en';
    const sel = normalizePaymentFilters(st.paymentFilters);
    const labels = sel.map((code) => orderText(`ui.admin.orders.pay_${code}`));
    const extraParts = [];
    if (st.source) extraParts.push(sourceLabel(st.source));
    if (st.native) extraParts.push(t(`nat.${st.native}`));
    if (st.from || st.to) extraParts.push([st.from, st.to].filter(Boolean).join('–'));
    const filterPart = [...labels, ...extraParts].join(', ');
    const totalPart = lastTotal != null
      ? (en ? `${fmt.int(lastTotal)} ${lastTotal === 1 ? 'order' : 'orders'}` : `${fmt.int(lastTotal)} ${lastTotal === 1 ? 'tilaus' : 'tilausta'}`)
      : '';
    filterSummary.replaceChildren(
      totalPart ? h('span', { class: 'orders-summary-total', text: totalPart }) : null,
      totalPart && filterPart ? h('span', { class: 'orders-summary-sep', 'aria-hidden': 'true', text: ' · ' }) : null,
      h('span', { class: 'orders-summary-filters', text: filterPart }),
    );
    applyBtn.textContent = lastTotal != null
      ? (en ? `Show ${fmt.int(lastTotal)} ${lastTotal === 1 ? 'order' : 'orders'}` : `Näytä ${fmt.int(lastTotal)} ${lastTotal === 1 ? 'tilaus' : 'tilausta'}`)
      : (en ? 'Close' : 'Sulje');
  }
  function paintPay() {
    const sel = new Set(normalizePaymentFilters(st.paymentFilters));
    const filterLab = orderText('ui.admin.orders.pay_filter');
    payHeading.textContent = filterLab;
    payChips.setAttribute('aria-label', filterLab);
    payChips.setAttribute('data-filters', [...sel].join(','));
    for (const b of payBtns) {
      const code = b.getAttribute('data-filter'), label = orderText(`ui.admin.orders.pay_${code}`);
      b.textContent = label;
      b.setAttribute('aria-pressed', sel.has(code) ? 'true' : 'false');
      b.setAttribute('aria-label', orderText('ui.admin.orders.pay_showing', { label }));
    }
    const widened = !!String(st.search || '').trim() && isDefaultPaymentFilters(st.paymentFilters);
    searchNote.hidden = !widened;
    searchNote.textContent = widened ? orderText('ui.admin.orders.search_all') : '';
    paintSummary();
    drawerRef?.refresh();
  }
  const change = (patch) => { Object.assign(st, patch, { offset: 0 }); paintPay(); load(); };
  // Oikea (ei mock) kirjoitus onnistui → lista + avoin tilaus haetaan uudelleen; Maksut/Raportit-välilehdet merkitään vanhentuneiksi (api.changed)
  const afterChange = (res, orderId) => {
    if (res?.mock) return;
    if (onAfterChange) { api.changed(); onAfterChange(orderId); return; }   // koko tilausnäkymä (views/order-view.js) päivittää itse
    reopen = orderId; api.changed(); load();
  };

  // ---- rivi (v3: erilliset kortit + tilaustyypin ikoni + tila vain poikkeuksissa; desktopilla 6-sarakkeinen taulukko) ----
  function orderRow(o) {
    const lang = getLang();
    const inv = orderInvoiceCaption(o);
    const summary = formatOrderItemsSummary(o, lang);
    const rowIcon = orderRowIcon(o, summary);
    const whenText = o.first_reservation_at ? formatOrderReservationWhen(o.first_reservation_at, lang) : '';
    const hasExc = isOrderStatusException(o);
    const customerLabel = [o.customer_name || '–', o.customer_company].filter(Boolean).join(' · ');
    const typeIcoEl = h('span', { class: 'tl-type-ico', 'data-testid': 'order-type-icon', 'data-icon': rowIcon, 'aria-hidden': 'true' }, icon(rowIcon, 14));
    const itemsEl = h('span', { class: 'tl-items', 'data-testid': 'order-items' },
      h('span', { class: 'tl-item-name', text: summary ? summary.text : customerLabel }),
      summary?.extraText ? h('span', { class: 'tl-item-extra', text: summary.extraText }) : null);
    const excEl = hasExc
      ? h('span', { class: 'tl-exc-badge', 'data-testid': 'order-exception-badge' },
          archivedRowBadge(o) || payBadge(o.payment_status))
      : null;
    const hasRow2 = !!(whenText || excEl);
    const row2El = hasRow2
      ? h('span', { class: 'tl-c tl-row2' },
          h('span', { class: 'tl-when', 'data-testid': 'order-when', text: whenText }),
          excEl)
      : null;
    const bodyEl = h('span', { class: 'tl-c tl-body' }, itemsEl);
    const head = [
      typeIcoEl,
      h('span', { class: 'tl-c tl-main' },
        h('span', { class: 'tl-main-line' },
          h('span', { class: 'tl-name', text: customerLabel }),
          h('span', { class: 'tl-ordno-sep', 'aria-hidden': 'true', text: ' · ' }),
          h('span', { class: 'tl-ordno', text: `#${o.order_no}` }),
          o.johku_order_no ? h('small', { class: 'tl-johku', text: ` Johku #${o.johku_order_no}` }) : null,
          inv ? h('small', { class: 'tl-invoice', 'data-testid': 'order-invoice', text: ` ${inv}` }) : null),
        summary ? h('span', { class: 'tl-main-sub' }, summary.text, summary.extraText ? ` ${summary.extraText}` : '') : null),
      bodyEl,
      row2El,
      h('span', { class: 'tl-c tl-date' },
        h('span', { class: 'tl-date-full', text: fmt.dt(o.created_at) }),
        h('span', { class: 'tl-date-short', text: formatCompactCreated(o.created_at, lang) })),
      h('span', { class: 'tl-c tl-first' }, h('span', { text: o.first_reservation_at ? fmt.date(o.first_reservation_at) : '–' })),
      h('span', { class: 'tl-c tl-sum' }, h('span', { class: 'tl-sum-val', text: fmt.money(o.total_gross) })),
      h('span', { class: 'tl-c tl-badges' }, payBadge(o.payment_status), sourceBadge(o.source_channel), archivedRowBadge(o)),
    ];
    const btn = h('button', { type: 'button', class: hasRow2 ? 'tl-head has-row2' : 'tl-head', 'data-testid': 'order-head', onclick: () => openCard(o) }, head, h('span', { class: 'tl-chev', 'aria-hidden': 'true' }, icon('chev', 18)));
    const row = h('li', { class: isUnpaidRow(o) ? 'tl-row is-unpaid' : 'tl-row', 'data-testid': 'order', 'data-exception': hasExc ? '1' : null }, btn);
    row.dataset.orderId = o.order_id;
    return row;
  }
  function openCard(o) {
    // v3: leveällä näytöllä yhteenveto listan viereen, kapealla koko tilaus suoraan (Joonas t38u/t41u). Ei tilausnumeroa → ei avata.
    if (o?.order_no == null) { toast(orderText('ui.admin.orders.reservation_open_failed'), 'warn'); return; }
    if (viewOn && isWide(globalThis.innerWidth || 0)) openSummary(o).catch(() => gotoFull(o)); else gotoFull(o);
  }
  // booking_279: poistettu (arkistoitu) maksamaton tilaus; myöhäinen maksu → varoitusmerkintä
  function archivedRowBadge(o) {
    const kind = archivedBadge(o);
    if (!kind) return null;
    return h('span', { class: `badge ${kind === 'late_paid' ? 'st-cancelled' : 'st-pending'}`, 'data-testid': 'order-archived-badge', 'data-kind': kind,
      text: kind === 'late_paid' ? deleteText('archived_late_paid') : deleteText('archived', { date: fmt.date(o.archived_at) }) });
  }
  // ---- dialogit ----
  const fld = (label, ...kids) => h('label', { class: 'fld' }, h('span', { text: label }), ...kids);
  async function addDialog(o) {
    if (orderInvoiceLocked(o)) { toast(invoiceLockReason(o, alt), 'warn'); return; }
    let addons = []; try { addons = await api.listAddons(); } catch { /* lisäpalveluluettelo puuttuu → vain mukautettu rivi */ }
    const vatChoices = VAT_CHOICES;
    const en = getLang() === 'en';
    const type = h('select', { name: 'type', 'data-testid': 'add-type' }, ...(o.reservations.length && addons.length ? [h('option', { value: 'addon', text: t('add.addon') })] : []),
      h('option', { value: 'custom', text: t('add.custom'), disabled: api.isMock('addToOrder') || ctx.can('bookings.override') ? null : true }));
    const resSel = h('select', { name: 'reservation' }, o.reservations.map((r) => h('option', { value: r.reservation_id, text: `${r.product_name} · ${spansDays(r.starts_at, r.ends_at) ? formatWhenRange(r.starts_at, r.ends_at, getLang()) : fmt.dt(r.starts_at)}` })));
    const addonSel = h('select', { name: 'addon' }, addons.map((a) => h('option', { value: a.code, text: `${en ? a.name_en : a.name} · ${fmt.money(a.price)}` })));
    const addonBox = h('div', { class: 'stack', 'data-testid': 'add-addon-box' }, fld(t('add.reservation'), resSel), fld(t('add.addonName'), addonSel));
    const customBox = h('div', { class: 'stack', 'data-testid': 'add-custom-box', hidden: true }, fld(t('add.desc'), h('input', { name: 'desc', maxlength: 120 })),
      fld(t('add.amount'), h('input', { name: 'amount', type: 'number', step: '0.01', inputmode: 'decimal' })),
      fld(t('add.vat'), h('select', { name: 'vat' }, vatChoices.map((v) => h('option', { value: v, text: fmt.pct(v) })))));
    const sync = () => { addonBox.hidden = type.value !== 'addon'; customBox.hidden = type.value !== 'custom'; };
    type.onchange = sync; sync();
    formDialog(t('btn.addToOrder'), [h('p', { class: 'muted', text: api.isMock('addToOrder') ? t('mock.note') : t('live.note') }), fld(t('add.what'), type), addonBox, customBox,
      fld(t('add.qty'), h('input', { name: 'qty', type: 'number', min: 1, max: 99, value: 1, inputmode: 'numeric' })),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'link' }), ` ${t('add.link')}`), h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'email' }), ` ${t('add.email')}`),
      fld(t('add.note'), h('input', { name: 'note', maxlength: 200 }))], t('add.submit'),
    async (fd) => {
      const qty = Math.max(1, Math.trunc(+fd.get('qty')) || 1);
      let item;
      if (fd.get('type') === 'custom') { const amount = +fd.get('amount'); if (!fd.get('desc')?.trim() || !Number.isFinite(amount) || amount === 0) throw new Error(t('add.badCustom')); item = { type: 'custom', description: fd.get('desc').trim(), amount, vat_rate: +fd.get('vat'), quantity: qty }; }
      else item = { type: 'addon', reservation_id: +fd.get('reservation'), code: fd.get('addon'), quantity: qty };
      const res = await api.addToOrder({ orderId: o.order_id, items: [item], createLink: fd.get('link') === 'on', sendEmail: fd.get('email') === 'on', note: fd.get('note') || null });
      doneToast(res, RPC.addToOrder); afterChange(res, o.order_id);
    });
  }
  function linkDialog(o) {
    if (orderInvoiceLocked(o)) { toast(invoiceLockReason(o, alt), 'warn'); return; }
    const deadline = linkDeadlineControl();
    const mail = linkEmailControl(o);
    formDialog(t('btn.linkTitle'), [
      h('p', { class: 'muted', text: api.isMock('createPaymentLink') ? t('mock.note') : t('live.note') }),
      h('p', { text: t('link.amount', { sum: fmt.money(o.balance.unpaid) }), 'data-testid': 'link-amount' }),
      deadline.nodes,
      mail.nodes,
    ], mail.submit, linkSubmitOnce((fd) => deadline.read(fd), async (expiresDays, sent) => {
      const sendEmail = mail.wants(sent);
      const res = await api.createPaymentLink({ orderId: o.order_id, sendEmail, expiresDays });
      mail.report(res, sendEmail, RPC.createPaymentLink); afterChange(res, o.order_id);
      const url = absLink(res.link_path, o);
      if (url) dialog(t('link.created'), h('div', { class: 'stack' },
        res.mock ? h('p', { class: 'muted', text: t('mock.note') }) : null,
        h('input', { readonly: true, value: url, 'aria-label': t('link.created'), 'data-testid': 'link-url', onfocus: (e) => e.target.select() }),
        h('p', { class: 'muted', text: linkValidityText(res, orderText, fmt.date) }),
        h('p', { class: 'muted', text: res.online_payment_enabled ? t('link.online') : t('link.onsite') })));
    }));
  }
  const MANUAL = ['card_terminal', 'mobilepay', 'bank_transfer', 'invoice', 'other'];
  function recordDialog(o) {
    if (orderInvoiceLocked(o)) { toast(invoiceLockReason(o, alt), 'warn'); return; }
    const fromRefs = (ctx.refs?.methods || []).filter((m) => m.is_manual && m.active && m.code !== 'pay_later' && m.code !== 'gift_card' && m.code !== 'cash');
    const methods = fromRefs.length ? fromRefs.map((m) => ({ code: m.code, label: m.label })) : MANUAL.map((c) => ({ code: c, label: null }));
    const amount = h('input', { name: 'amount', type: 'number', step: '0.01', min: '0.01', max: o.balance.unpaid, value: o.balance.unpaid, inputmode: 'decimal', required: true, 'data-testid': 'record-amount' });
    const lang = getLang();
    let suAvail = null;
    const suHintBox = h('div', { hidden: true, 'data-testid': 'record-sumup-hint' });
    // Lahjakortti (sopimus §13.0): admin_record_payment hylkää gift_card-tavan → oma lunastus (admin_redeem_gift_card). Vaatii payments.manage; näkyy vain kun lahjakorttirajapinta on käytössä.
    const sel = h('select', { name: 'method', 'data-testid': 'record-method' },
      h('option', { value: SUMUP_METHOD, text: sumupMethodLabel(lang) }),
      methods.map((m) => h('option', { value: m.code, text: formatCardMethodLabel(m.code, methodLabel(m.code, m.label), lang) })),
      gift && ctx.can('payments.manage') ? h('option', { value: 'gift_card', text: methodLabel('gift_card') }) : null);
    if (methods.length) sel.value = methods[0].code;
    const noteInput = h('input', { name: 'note', maxlength: 200 });
    // Tuntematon koodi (§13.12): oikotie maksutapaan Kumppanin lahjakortti (ei kuittia); muistiinpanoon maskattu koodi
    // booking_173: myyjäkohtainen maksutapa (Lahjakortti – Kokemuskauppa / Offerilla / Elämyslahjat), muuten vanha partner_voucher
    const usePartner = ({ note, source }) => {
      const want = [source ? `partner_voucher_${source}` : null, 'partner_voucher'].filter(Boolean);
      const opt = want.map((c) => [...sel.options].find((x) => x.value === c)).find(Boolean);
      if (!opt) { toast(t('gc.o.partnerOff'), 'warn'); return; }
      sel.value = opt.value; sync(); if (!noteInput.value) noteInput.value = note; amount.focus();
    };
    const rf = gift ? redeemFields({ gift, order: o, amountInput: amount, onPartner: usePartner }) : null;
    if (rf) rf.node.hidden = true;
    const submitBtn = () => dlg?.querySelector('button[type=submit]');
    const full = String(amount.value);
    const noteFld = fld(t('record.note'), noteInput);
    const sync = () => {
      const g = sel.value === 'gift_card', su = sel.value === SUMUP_METHOD;
      if (rf) rf.node.hidden = !g;
      hintP.hidden = g || su;
      noteFld.hidden = su;
      suHintBox.hidden = !su;
      suHintBox.replaceChildren(...(su ? [sumupStatusHint(suAvail, ctx, lang)].filter(Boolean) : []));
      amount.required = !g; if (g) { if (amount.value === full) amount.value = ''; } else if (amount.value === '') amount.value = full;   // lahjakortti: tyhjä summa = palvelin käyttää pienempää kortin saldosta ja maksamattomasta
      const btn = submitBtn();
      if (btn) {
        btn.disabled = (g && (!!rf?.isOff() || !!rf?.isUnknown())) || (su && !suAvail?.ready);
        btn.textContent = su ? (lang === 'en' ? 'Charge on SumUp reader' : 'Lähetä SumUp-päätteelle') : t('record.submit');
      }
    };
    const hintP = h('p', { class: 'muted tl-hint', text: t('record.hint') });
    sel.addEventListener('change', sync); rf?.node.addEventListener('redeem-off', sync); rf?.node.addEventListener('redeem-unknown', sync);
    const dlg = formDialog(t('btn.recordTitle'), [h('p', { class: 'muted', text: api.isMock('recordPayment') ? t('mock.note') : t('live.note') }),
      fld(t('record.method'), sel), suHintBox, ...(rf ? [rf.node] : []), fld(t('record.amount'), amount),
      noteFld, hintP], t('record.submit'),
    async (fd) => {
      const amt = Math.round(+fd.get('amount') * 100) / 100;
      if (fd.get('method') === SUMUP_METHOD) {
        if (!suAvail?.ready) throw new Error(lang === 'en' ? 'SumUp reader is not ready.' : 'SumUp-korttipääte ei ole valmis.');
        if (!(amt > 0) || amt > o.balance.unpaid + 0.005) throw new Error(t('refund.badAmount'));
        setTimeout(() => {
          openSumupChargeDialog({
            orderId: o.order_id,
            orderNo: o.order_no,
            amount: amt,
            reader: suAvail.reader,
            lang,
            onPaid: () => {
              toast(lang === 'en' ? 'SumUp payment confirmed' : 'SumUp-maksu vahvistettu');
              afterChange({ ok: true }, o.order_id);
              if (api.annualCardForOrder) api.annualCardForOrder(o.order_id).then((ac) => showAnnualCardDialog(ac)).catch(() => {});
            },
          });
        }, 0);
        return;
      }
      if (fd.get('method') === 'gift_card') {
        if (!(amt > 0) && fd.get('amount') !== '') throw new Error(t('gc.o.badAmount'));
        const res = await redeemSubmit({ gift, order: o, code: rf.code(), amount: amt > 0 ? amt : undefined, note: String(fd.get('note') || '').trim() || undefined });
        afterChange(res, o.order_id); return;
      }
      if (!(amt > 0) || amt > o.balance.unpaid + 0.005) throw new Error(t('refund.badAmount'));
      const res = await api.recordPayment({ orderId: o.order_id, method: fd.get('method'), amount: amt, note: String(fd.get('note') || '').trim() || null });
      doneToast(res, RPC.recordPayment); afterChange(res, o.order_id);
      // booking_146: maksu loi vuosikortin → koodi heti näkyviin (iso koodi, kopiointi, voimassaolo, sähköpostin tila)
      if (api.annualCardForOrder) api.annualCardForOrder(o.order_id).then((ac) => showAnnualCardDialog(ac)).catch(() => {});
    });
    fetchSumupAvailability().then((av) => {
      suAvail = av;
      if (av.ready && sel.value === methods[0]?.code) sel.value = SUMUP_METHOD;
      sync();
    });
  }
  // ---- työkalupalkki ----
  const sortSel = h('select', { 'data-testid': 'orders-sort', onchange: (e) => { st.sortBy = e.target.value; if (st.sortBy === 'payment_status') st.sortDir = 'desc'; syncDir(); change({}); } }, ORDER_SORTS.map((k) => h('option', { value: k, text: t(`sort.${k}`) })));
  const dirBtn = h('button', { type: 'button', class: 'btn ghost tl-dir', 'data-testid': 'orders-dir', onclick: () => { st.sortDir = st.sortDir === 'desc' ? 'asc' : 'desc'; syncDir(); change({}); } });
  // sopimuksessa ei ole maksutila-lajittelua: "Maksutila" = unpaid_desc (maksamattomat ensin), suunta lukittu
  const syncDir = () => { dirBtn.replaceChildren(h('span', { class: st.sortDir === 'desc' ? 'tl-down' : 'tl-up', 'aria-hidden': 'true' }, icon('chev', 20)), h('span', { class: 'tl-dirtxt', text: t(`dir.${st.sortDir}`) })); dirBtn.setAttribute('aria-label', `${t('sort.dir')}: ${t(`dir.${st.sortDir}`)}`); dirBtn.dataset.dir = st.sortDir; dirBtn.disabled = st.sortBy === 'payment_status'; };
  syncDir();
  const sortFld = h('div', { class: 'fld tl-sort' }, h('span', { text: t('sort.label') }), h('div', { class: 'tl-sortrow' }, sortSel, dirBtn));
  const reset = h('button', { type: 'button', class: 'btn ghost orders-filter-reset', 'data-testid': 'orders-reset', onclick: () => { Object.assign(st, { search: '', paymentFilters: [...DEFAULT_PAYMENT_FILTERS], source: '', native: '', dateField: '', from: '', to: '' }); paintPay(); buildToolbar(); load(); } }, t('filters.reset'));
  const panelActions = h('div', { class: 'orders-filter-actions' }, reset, applyBtn);
  let toolbar; buildToolbar();
  function buildToolbar() {
    const ss = searchFld(t('orders.searchPh'), 'orders-search', (v) => change({ search: v })); ss.input.value = st.search;
    const drawer = filterDrawer({
      search: ss.node,
      status: [filterSummary, searchNote],
      testid: 'orders-filters',
      className: 'orders-drawer',
      compact: true,
      compactLabel: () => (getLang() === 'en' ? 'Filters' : 'Suodattimet'),
      toggleIcon: 'sliders',
      activeCount: activeFilterCount,
      filters: [paySection, sortFld,
        selectFld(t('filters.source'), 'orders-f-src', SOURCES, sourceLabel, st.source, (v) => change({ source: v })),
        selectFld(t('filters.native'), 'orders-f-native', ['native', 'imported'], (c) => t(`nat.${c}`), st.native, (v) => change({ native: v })),
        selectFld(t('filters.dateField'), 'orders-f-datefield', ['start'], (c) => t(`df.${c}`), st.dateField, (v) => change({ dateField: v }), t('df.created')),
        dateFld(t('filters.from'), 'orders-f-from', st.from, (v) => change({ from: v })), dateFld(t('filters.to'), 'orders-f-to', st.to, (v) => change({ to: v })),
        pageSizeSelect(st.limit, (n) => change({ limit: n })), panelActions],
    });
    drawerRef = drawer;
    const next = h('form', { class: 'tl-toolbar orders-toolbar', role: 'search', onsubmit: (e) => e.preventDefault() }, drawer.node);
    if (toolbar?.parentNode) toolbar.replaceWith(next);   // parentNode: myös ennen kuin välilehti on liitetty sivulle (syvälinkki)
    toolbar = next; paintPay(); return next;
  }
  sortSel.value = st.sortBy;
  const cols = h('div', { class: 'tl-cols', 'aria-hidden': 'true' }, h('span', { text: t('col.order') }), h('span', { text: t('col.created') }), h('span', { text: t('col.first') }), h('span', { class: 'r', text: t('col.sum') }), h('span', { text: t('col.status') }), h('span'));
  const listWrap = h('div', { class: 'ov-listwrap' }, h('div', { class: 'ov-listcol' }, cols, list, pagers[1]));
  const node = h('div', { class: 'tl-tab', 'data-testid': 'tab-orders' }, toolbar, count, pagers[0], listWrap);
  // v3: koko tilausnäkymä käyttää samoja dialogeja (lisäosto, maksulinkki, maksun kirjaus lahjakortteineen, hyvitys).
  const dialogs = {
    add: (o) => addDialog(o), link: (o) => linkDialog(o), record: (o) => recordDialog(o),
    refund: (o, refundable, opts) => { if (refundable?.length && (api.isMock('refund') || ctx.can('payments.refund'))) openRefundDialog({ api, ctx, o, refundable, suggest: opts?.suggest ?? null, afterChange }); },
  };
  return { node, load, dialogs, setSearch(q, { open = false } = {}) { st.search = q; st.offset = 0; autoOpen = open; buildToolbar(); load(); } };
}
