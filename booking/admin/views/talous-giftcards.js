// Talous › Lahjakortit (sopimus §13): lista + haku + suodattimet, kortin tiedot ja tapahtumahistoria, luonti/myynti, voimassaolon muutos, saldokorjaus, mitätöinti/uudelleenaktivointi.
// + "Lisää maksu → Lahjakortti" (redeemFields/redeemSubmit, käytössä talous-orders.js:ssä) → admin_redeem_gift_card. Datakerros: ../giftcards-api.js (mock kun ?mock=1).
// Oikeudet: välilehti giftcards.manage; saldokorjaus/mitätöinti/aktivointi giftcards.admin; maksulla myynti ja lunastus payments.manage.
import { h, dialog, toast, badge } from '../ui.js';
import { icon } from '../icons.js';
import { t, fmt, getLang, has } from '../talous-i18n.js';
import { deliveryErrors, SERVER_FIELD, deliverMaxDate, helsinkiNow, coverState, COVER_MAX, giftExtendDate } from '../giftcards-delivery.js';
import { GC_STATUSES, GC_SORTS, GC_PAY_METHODS, GC_GREETING_MAX, normalizeGiftCode, formatGiftCode, giftCodeValid } from '../giftcards-api.js';
import { reportText } from '../reports-texts.js';
import { loading, emptyBox, errorBox, pager, selectFld, searchFld, expandRow, actionBtn, formDialog, friendly, methodLabel } from './talous-ui.js';
import { countActive, filterDrawer } from '../filter-drawer.js';
import { GC_MODE_LINK, GC_MODE_SUMUP, isSumupMode, GC_LOCALES, gcLocale, createCardAndLink, tryLink, linkState, step1Error } from '../giftcards-sale-logic.js';
import { formatCardMethodLabel, sumupMethodLabel } from '../sumup-pos.js';
import { fetchSumupAvailability, sumupStatusHint, openSumupChargeDialog } from './sumup-pay-dialog.js';
import { absLink } from '../talous-api.js';

const fld = (label, ...kids) => h('label', { class: 'fld' }, h('span', { text: label }), ...kids);
const STATUS_BADGE = { active: 'pay-paid', used: 'muted', expired: 'pay-refunded', cancelled: 'pay-failed', pending_verification: 'pay-pending', pending_payment: 'pay-pending', suspended: 'pay-pending' };
export const gcStatusLabel = (c) => t(`gcst.${c}`);
export const gcStatusBadge = (c) => { const b = badge(STATUS_BADGE[c] || 'muted', gcStatusLabel(c)); b.dataset.status = c; return b; };
const fmtDay = (d) => (d ? fmt.date(d) : '–');
const centsOk = (n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
const doneToast = (api, rpc) => (api.isMock() ? toast(t('mock.done', { rpc }), 'warn') : toast(t('done', { rpc }), 'ok'));

// ---- "Lisää maksu → Lahjakortti" (tilauksen maksulomake) ----
// Palauttaa { node, submit(order) , hint } – node = koodikenttä + haku + yhteenveto; summa ja muistiinpano ovat maksulomakkeen omat kentät.
export function redeemFields({ gift, order, amountInput, onCard, onPartner }) {
  const code = h('input', { name: 'gc_code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 32, placeholder: 'HHXX-XXXX-XXXX', 'data-testid': 'redeem-code', 'aria-describedby': 'gc-code-hint' });
  const info = h('p', { class: 'tl-hint', role: 'status', 'data-testid': 'redeem-info' });
  const off = h('p', { class: 'tl-banner', role: 'status', hidden: true, 'data-testid': 'redeem-off', text: t('gc.o.off') });
  const unk = h('div', { class: 'stack tl-vc-unknown', role: 'status', hidden: true, 'data-testid': 'redeem-unknown' });
  let card = null, unknown = null;
  const setUnknown = (u) => { unknown = u; unk.hidden = !u; if (!u) unk.replaceChildren(); node.dataset.unknown = u ? '1' : ''; node.dispatchEvent(new CustomEvent('redeem-unknown', { bubbles: true })); };
  // Yksi kenttä (§13.12): ensin oma kortti (admin_get_gift_card); jos ei löydy → public_resolve_gift_code luokittelee (unknown + ehdotettu myyjä) → ohje: asiakkaan lunastuspyyntö tai maksutapa Kumppanin lahjakortti
  const lookup = async () => {
    const n = normalizeGiftCode(code.value);
    card = null; info.textContent = ''; info.classList.remove('err'); setUnknown(null);
    if (!giftCodeValid(n)) { info.textContent = t('gc.o.badCode'); info.classList.add('err'); return null; }
    try {
      const d = await gift.get({ code: n });
      card = d.card; if (n.length === 12) code.value = formatGiftCode(n);
      info.textContent = t('gc.o.cardInfo', { balance: fmt.money(card.balance), valid: card.valid_to ? fmtDay(card.valid_to) : t('gc.noValid'), status: gcStatusLabel(card.effective_status) });
      const unpaid = +order.balance?.unpaid || 0, want = Math.round(Math.min(unpaid, card.balance) * 100) / 100;
      if (amountInput && want > 0) { amountInput.value = want; }
      onCard?.(card);
    } catch (e) {
      if (e?.code !== 'gift_card_not_found') { info.textContent = friendly(e); info.classList.add('err'); return null; }
      let r = null; try { r = await gift.resolve({ code: n }); } catch { r = null; }
      if (r?.kind === 'own') { info.textContent = friendly(e); info.classList.add('err'); return null; }
      const guess = r?.suggested_source ? t(`vcl.src.${r.suggested_source}`) : null, mask = `…${n.slice(-4)}`;
      info.textContent = t('gc.o.unknown');
      unk.append(h('p', { class: 'tl-hint', text: t('gc.o.unknownHow') }), guess ? h('p', { class: 'tl-hint', 'data-testid': 'redeem-guess', text: t('gc.o.unknownGuess', { source: guess }) }) : null,
        onPartner ? h('button', { type: 'button', class: 'btn', 'data-testid': 'redeem-partner', onclick: () => onPartner({ source: r?.suggested_source || null, note: t('gc.o.partnerNote', { source: guess || t('vcl.src.partner_other'), mask }) }) }, icon('tag', 18), h('span', { text: t('gc.o.usePartner') })) : null);
      setUnknown({ source: r?.suggested_source || null, mask });
    }
    return card;
  };
  const btn = h('button', { type: 'button', class: 'btn', 'data-testid': 'redeem-lookup', onclick: lookup }, icon('eye', 18), h('span', { text: t('gc.o.lookup') }));
  gift.settings().then((s) => { if (s && !s.redeem_enabled) { off.hidden = false; node.dataset.redeemOff = '1'; node.dispatchEvent(new CustomEvent('redeem-off', { bubbles: true })); } });
  const node = h('div', { class: 'stack', 'data-testid': 'redeem-box' }, fld(t('gc.o.code'), code, h('small', { id: 'gc-code-hint', text: t('gc.o.codeHint') })), btn, info, unk, h('p', { class: 'muted tl-hint', text: t('gc.o.amountHint') }), off);
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } });
  code.addEventListener('input', () => { if (unknown) setUnknown(null); });
  return { node, lookup, isOff: () => !off.hidden, isUnknown: () => !!unknown, code: () => normalizeGiftCode(code.value) };
}
export async function redeemSubmit({ gift, order, code, amount, note }) {
  if (!giftCodeValid(code)) throw Object.assign(new Error(t('gc.o.badCode')), { code: undefined });
  const res = await gift.redeem({ orderId: order.order_id, code, amount, note });
  doneToast(gift, 'admin_redeem_gift_card');
  const lines = [t('gc.o.done', { amount: fmt.money(res.amount), balance: fmt.money(res.gift_card?.balance) })];
  if (res.accounted === false) lines.push(t('gc.o.notAccounted'));
  else if (res.receipt_no) lines.push(t('gc.o.receipt', { no: res.receipt_no }));
  toast(lines.join(' '), 'ok');
  return res;
}

// ---- välilehti ----
export const GC_PAGE = 20;   // Joonas: tiheät rivit, 20 kerrallaan (palvelimen sivutus)
const prodOf = (c) => c.product_name || c.package_name || '';   // booking_145: product_name = paketti / Johkun tuote / malli
export function createGiftcardsTab({ api, gift, pay = null, ctx, onOpenOrder = () => {}, searchFirst = false, initialSearch = '', browse = false }) {
  const st = { search: initialSearch || '', status: '', source: '', package: '', sort: 'created_desc', balance: '', expiring: '', unverified: '', limit: GC_PAGE, offset: 0, browse: !!(searchFirst && browse) };   // booking_145: 20 korttia kerrallaan
  const listed = () => !searchFirst || st.browse || String(st.search || '').trim() !== '' || st.status || st.source || st.package || st.balance || st.expiring || st.unverified;
  const canAdmin = !!ctx.can('giftcards.admin'), canPay = !!ctx.can('payments.manage');
  const list = h('ul', { class: 'tl-list gc', 'data-testid': 'gc-list' }), count = h('p', { class: 'muted tl-count', role: 'status', 'data-testid': 'gc-count' }), pagers = [h('div'), h('div')];
  const sums = h('p', { class: 'muted tl-count', 'data-testid': 'gc-sums' }), switches = h('div', { class: 'gc-switches', 'data-testid': 'gc-switches' });
  let seq = 0, packages = [], reopen = null;
  const afterChange = (id) => { reopen = id; api?.changed?.(); load(); };

  async function loadSettings() {
    try {
      const r = await gift.packages(); packages = r.packages;
      const pill = (key, on) => h('li', { class: `gc-sw ${on ? 'on' : 'off'}`, 'data-testid': `gc-sw-${key}`, 'data-on': String(on) }, h('span', { class: 'gc-sw-dot', 'aria-hidden': 'true' }), h('span', { text: `${t(`gc.set.${key}`)}: ${t(on ? 'gc.set.on' : 'gc.set.off')}` }));
      switches.replaceChildren(h('ul', { class: 'gc-sw-list', 'aria-label': t('gc.set.title') }, pill('sale', r.settings.sale_enabled), pill('redeem', r.settings.redeem_enabled), pill('johku', r.settings.johku_cards_redeemable)), h('p', { class: 'muted tl-hint', text: t('gc.set.hint') }));
      pkgSel?.replaceWith(buildPkgSel());
    } catch (e) { switches.replaceChildren(errorBox(e)); }
  }
  async function load() {
    if (browseBtn) browseBtn.hidden = !searchFirst || !!st.browse;
    if (!listed()) {
      seq += 1;
      list.setAttribute('aria-busy', 'false');
      count.textContent = ''; sums.textContent = '';
      pagers.forEach((p) => p.replaceChildren());
      list.replaceChildren(emptyBox(t('gc.prompt')));
      return;
    }
    const my = ++seq;
    list.replaceChildren(loading()); list.setAttribute('aria-busy', 'true');
    try {
      const r = await gift.list({ search: st.search, status: st.status, source: st.source, package: st.package, sort: st.sort, limit: st.limit, offset: st.offset,
        hasBalance: st.balance === 'yes' ? true : st.balance === 'no' ? false : undefined, expiringDays: st.expiring, unverified: st.unverified === 'yes' });
      if (my !== seq) return;
      list.setAttribute('aria-busy', 'false');
      if (st.offset >= r.total && r.total > 0) { st.offset = Math.max(0, Math.floor((r.total - 1) / st.limit) * st.limit); return load(); }
      count.textContent = r.total ? t('gc.count', { from: fmt.int(st.offset + 1), to: fmt.int(Math.min(st.offset + st.limit, r.total)), total: fmt.int(r.total) }) : '';
      sums.textContent = r.total ? t('gc.sums', { balance: fmt.money(r.sum_balance), redeemable: fmt.money(r.sum_balance_redeemable), initial: fmt.money(r.sum_initial) }) : '';
      list.replaceChildren(...(r.rows.length ? r.rows.map(cardRow) : [emptyBox(t('gc.none'))]));
      const mk = () => (r.total > st.limit ? pager({ total: r.total, offset: st.offset, limit: st.limit, onPage: (o) => { st.offset = o; load(); } }) : h('span'));
      pagers[0].replaceChildren(mk()); pagers[1].replaceChildren(mk());
      if (reopen != null) { const row = list.querySelector(`[data-card-id="${reopen}"] .tl-head`); reopen = null; row?.click(); }
    } catch (e) { if (my === seq) { list.replaceChildren(errorBox(e, load)); count.textContent = ''; sums.textContent = ''; pagers.forEach((p) => p.replaceChildren()); } }
  }
  const who = (c) => c.recipient_name || c.buyer_name || t('gc.noName');
  function deliveryBadge(c) { const s = deliveryStatus(c); return s && s[0] !== 'waiting' ? Object.assign(badge(s[0] === 'delivered' ? 'muted' : 'pay-pending', t(`gc.row.${s[0]}`)), { title: s[1] }) : null; }
  function cardRow(c) {
    const st2 = c.effective_status;
    // Tiheä rivi (booking_145): koodi · saaja/ostaja · tuote · saldo/arvo · voimassa · tila · lähde. Kapealla 3 riviä, leveällä yksi.
    const nm = who(c), prod = prodOf(c) || '–';
    const head = [
      h('span', { class: 'tl-c tl-main' }, h('strong', { class: 'gc-code', text: c.code })),
      h('span', { class: 'tl-c gc-who', title: nm }, h('small', { class: 'tl-lab', text: `${t('gc.col.who')}: ` }), h('span', { class: 'tl-name', text: nm })),
      h('span', { class: 'tl-c gc-prod', title: prod }, h('small', { class: 'tl-lab', text: `${t('gc.col.product')}: ` }), h('span', { text: prod })),
      h('span', { class: 'tl-c tl-sum' }, h('small', { class: 'tl-lab', text: `${t('gc.col.balance')}: ` }), h('strong', { text: fmt.money(c.balance) }), h('small', { class: 'muted', text: ` / ${fmt.money(c.initial_amount)}` })),
      h('span', { class: 'tl-c tl-date' }, h('small', { class: 'tl-lab', text: `${t('gc.col.valid')}: ` }), h('span', { text: c.valid_to ? t('gc.validTo', { date: fmtDay(c.valid_to) }) : t('gc.noValid') })),
      h('span', { class: 'tl-c tl-badges' }, gcStatusBadge(st2), !c.balance_verified ? badge('pay-pending', t('gc.verified.no')) : null, deliveryBadge(c)),
      h('span', { class: 'tl-c gc-src', 'data-source': c.source }, h('small', { class: 'tl-lab', text: `${t('gc.col.source')}: ` }), c.source === 'johku' ? badge('src-johku', t('gcsrc.johku')) : h('span', { class: 'gc-src-own', text: t('gcsrc.native') })),
    ];
    const row = expandRow({ id: `gc${c.id}`, head, testid: 'gc', build: () => detail(c.id) });
    row.dataset.cardId = String(c.id); row.dataset.status = st2;
    return row;
  }
  // Toimitus (§13.11): valinta, ajankohta, saateteksti, tila (Toimitettu / Ajastettu / Odottaa lähetystä)
  const deliverWhen = (c) => `${fmtDay(c.deliver_on)} ${t('gc.d.atTime', { time: (c.deliver_time || '09:00').replace(/^0/, '') })}`;
  function deliveryStatus(c) { return c.delivery_to !== 'recipient' ? null : c.delivered_at ? ['delivered', t('gc.d.delivered', { when: fmt.dt(c.delivered_at) })] : c.deliver_on ? ['scheduled', t('gc.d.scheduled', { when: deliverWhen(c) })] : ['waiting', t('gc.d.dlvWaiting')]; }
  function deliveryRows(c) {
    const s = deliveryStatus(c);
    return [[t('gc.d.delivery'), t(`gc.d.dlv.${c.delivery_to}`)], s && [t('gc.d.dlvStatus'), s[1]], c.delivery_to === 'recipient' && !c.delivered_at && c.deliver_on && [t('gc.d.deliverAt'), deliverWhen(c)], c.cover_message && [t('gc.d.cover'), c.cover_message]].filter(Boolean);
  }
  async function detail(id) {
    const d = await gift.get({ id }), c = d.card;
    const dl = (rows) => h('dl', { class: 'gc-dl' }, rows.filter(Boolean).flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]));
    const codeBtn = h('button', { type: 'button', class: 'btn tl-rc-btn', 'data-testid': 'gc-copy', onclick: async () => { try { await navigator.clipboard.writeText(c.code); toast(t('gc.d.copied'), 'ok'); } catch { /* leikepöytä ei käytössä */ } } }, icon('copy', 18), h('span', { text: t('gc.d.copy') }));
    const buyer = [c.buyer_name, c.buyer_email].filter(Boolean).join(' · '), rec = [c.recipient_name, c.recipient_email].filter(Boolean).join(' · ');
    const info = h('section', { class: 'tl-sec' }, h('h3', { text: t('gc.d.info') }),
      h('p', { class: 'gc-bigcode', 'data-testid': 'gc-detail-code' }, h('strong', { text: c.code }), codeBtn),
      dl([[t('gc.d.balance'), `${fmt.money(c.balance)} / ${fmt.money(c.initial_amount)}`], [t('gc.d.package'), prodOf(c) || '–'], [t('gc.d.kind'), t(`gc.kind.${c.kind}`)], [t('gc.d.valid'), c.valid_from || c.valid_to ? `${fmtDay(c.valid_from)} – ${fmtDay(c.valid_to)}` : '–'],
        buyer && [t('gc.d.buyer'), buyer], rec && [t('gc.d.recipient'), rec], c.greeting && [t('gc.d.greeting'), c.greeting], ...deliveryRows(c), c.note && [t('gc.d.note'), c.note],
        [t('gc.d.vat'), t(`gc.vat.${c.vat_treatment || 'at_sale'}`)], [t('gc.d.origin'), t(`gcsrc.${c.source}`)], c.single_order && [t('gc.single'), '✓'],
        [t('gc.d.created'), fmt.dt(c.created_at)], c.activated_at && [t('gc.d.activated'), fmt.dt(c.activated_at)], c.last_used_at && [t('gc.d.lastUsed'), fmt.dt(c.last_used_at)]]),
      !c.balance_verified ? h('p', { class: 'tl-johku-note', role: 'note', text: t('gc.verified.no') }) : null,
      d.purchase_order?.order_no ? h('p', {}, h('button', { type: 'button', class: 'btn', 'data-testid': 'gc-open-order', onclick: () => onOpenOrder(d.purchase_order.order_no) }, t('gc.d.openOrder', { no: d.purchase_order.order_no }))) : null);
    const sub = (title, items, none, tid) => h('section', { class: 'tl-sec' }, h('h3', { text: title }), items.length ? h('ul', { class: 'tl-sub', 'data-testid': tid }, items) : emptyBox(none));
    const ledger = sub(t('gc.d.ledger'), [...d.ledger].reverse().map((x) => h('li', {},
      h('span', { class: 'tl-sub-main' }, h('strong', { text: t(`gc.led.${x.reason}`) }), x.order_no ? ` · #${x.order_no}` : ''),
      h('span', { class: 'tl-sub-meta', text: [fmt.dt(x.at), x.reason === 'expiry_change' ? t('gc.d.expiryRow', { from: fmtDay(x.old_valid_to), to: fmtDay(x.new_valid_to) }) : t('gc.d.balanceAfter', { balance: fmt.money(x.balance_after) }), x.note].filter(Boolean).join(' · ') }),
      h('span', { class: `tl-sub-sum${x.delta < 0 ? ' tl-refund' : ''}`, text: x.reason === 'expiry_change' ? '' : `${x.delta > 0 ? '+' : ''}${fmt.money(x.delta)}` }))), t('gc.d.noLedger'), 'gc-ledger');
    const expiry = sub(t('gc.d.expiry'), d.expiry_log.map((x) => h('li', {}, h('span', { class: 'tl-sub-main', text: t('gc.d.expiryRow', { from: fmtDay(x.old_valid_to), to: fmtDay(x.new_valid_to) }) }),
      h('span', { class: 'tl-sub-meta', text: [fmt.dt(x.at), x.by, x.note].filter(Boolean).join(' · ') }), h('span', { class: 'tl-sub-sum' }))), t('gc.d.noExpiry'), 'gc-expiry');
    const pays = sub(t('gc.d.payments'), d.payments.map((p) => h('li', {}, h('span', { class: 'tl-sub-main' }, h('button', { type: 'button', class: 'btn ghost gc-link', onclick: () => onOpenOrder(p.order_no) }, `#${p.order_no}`)),
      h('span', { class: 'tl-sub-meta', text: [fmt.dt(p.paid_at), p.accounted === false ? t('gc.d.notAccounted') : t('gc.d.accounted'), p.refunded_amount ? `−${fmt.money(p.refunded_amount)}` : null].filter(Boolean).join(' · ') }), h('span', { class: 'tl-sub-sum', text: fmt.money(p.amount) }))), t('gc.d.noPayments'), 'gc-payments');
    // "Avaa PDF" (sopimus §13.9): vain jos kortilla on public_token; avautuu uuteen välilehteen (verify_jwt=false). Maksamaton/mitätöity kortti → PDF palauttaisi 409, joten nappi on silloin pois käytöstä.
    const pdfHref = gift.pdfUrl(c.public_token, getLang()), pdfReady = ['active', 'used', 'expired'].includes(c.status);
    const pdfBox = pdfHref ? h('div', { class: 'gc-pdfbox', 'data-testid': 'gc-pdfbox' },
      pdfReady ? h('a', { class: 'btn tl-btn tl-rc-btn', href: pdfHref, target: '_blank', rel: 'noopener noreferrer', 'data-testid': 'gc-pdf', title: t('gc.d.pdfOpens') }, icon('download', 18), h('span', { text: t('gc.d.pdf') }))
        : h('button', { type: 'button', class: 'btn tl-btn tl-rc-btn', disabled: true, 'data-testid': 'gc-pdf', title: t('gc.d.pdfNotReady') }, icon('download', 18), h('span', { text: t('gc.d.pdf') })),
      h('span', { class: 'tl-hint', 'data-testid': 'gc-pdf-note', text: !pdfReady ? t('gc.d.pdfNotReady') : !c.balance_verified ? t('gc.d.pdfUnverified') : t('gc.d.pdfNote') })) : null;
    const noRight = t('gc.a.noRight');
    const extendBlocked = c.status === 'cancelled' || c.status === 'pending_payment';
    const today = helsinkiNow().date;
    const quick = h('div', { class: 'gc-quick', role: 'group', 'aria-label': t('gc.a.extGroup'), 'data-testid': 'gc-quick-extend' },
      [1, 3, 6].map((n) => {
        const date = giftExtendDate(c.valid_to, n, today);
        const b = actionBtn({ key: `ext${n}`, label: t('gc.a.ext', { n }), testid: `gc-btn-ext-${n}`, extraDisabled: extendBlocked || !date ? t('gc.a.extBlocked') : null, onClick: async () => {
          await gift.setExpiry({ id: c.id, validTo: date, note: t('gc.a.extNote', { n }) });
          doneToast(gift, 'admin_set_gift_card_expiry');
          toast(t('gc.a.extDone', { date: fmt.date(date) }), 'ok');
          afterChange(c.id);
        } });
        if (date && !extendBlocked) b.title = t('gc.a.extTitle', { n, date: fmt.date(date) });
        return b;
      }));
    const actions = h('div', { class: 'tl-actions', 'data-testid': 'gc-actions' },
      quick,
      actionBtn({ key: 'expiry', label: t('gc.a.expiry'), ico: 'calendar', testid: 'gc-btn-expiry', extraDisabled: extendBlocked ? t('gc.a.extBlocked') : null, onClick: () => expiryDialog(c) }),
      actionBtn({ key: 'adjust', label: t('gc.a.adjust'), ico: 'euro', testid: 'gc-btn-adjust', extraDisabled: canAdmin ? null : noRight, onClick: () => adjustDialog(c) }),
      c.status === 'cancelled' ? null : actionBtn({ key: 'deactivate', label: t('gc.a.deactivate'), ico: 'lock', testid: 'gc-btn-deactivate', extraDisabled: canAdmin ? null : noRight, onClick: () => reasonDialog(c, 'deactivate') }),
      actionBtn({ key: 'reactivate', label: t('gc.a.reactivate'), ico: 'undo', testid: 'gc-btn-reactivate', extraDisabled: !canAdmin ? noRight : c.status === 'pending_payment' ? t('gc.a.unpaidNoReact') : c.status === 'cancelled' || c.status === 'used' || c.status === 'expired' ? null : t('gc.a.noneNeeded'), onClick: () => reasonDialog(c, 'reactivate') }));
    return h('div', { class: 'tl-detail', 'data-testid': 'gc-detail' }, info, pdfBox, d.ledger_consistent ? null : h('p', { class: 'tl-error', role: 'alert', text: t('gc.d.ledgerBad') }), actions, ledger, expiry, pays);
  }

  // ---- dialogit ----
  function expiryDialog(c) {
    const date = h('input', { type: 'date', name: 'valid_to', value: c.valid_to || '', required: true, 'data-testid': 'gc-expiry-date' });
    formDialog(t('gc.expiry.title'), [h('p', { class: 'muted tl-hint', text: t('gc.expiry.past') }), fld(t('gc.expiry.date'), date), fld(t('gc.expiry.note'), h('input', { name: 'note', maxlength: 200 }))], t('gc.expiry.submit'), async (fd) => {
      if (!fd.get('valid_to')) throw new Error(t('gc.expiry.bad'));
      await gift.setExpiry({ id: c.id, validTo: fd.get('valid_to'), note: String(fd.get('note') || '').trim() || undefined });
      doneToast(gift, 'admin_set_gift_card_expiry'); afterChange(c.id);
    });
  }
  function adjustDialog(c) {
    formDialog(t('gc.adj.title'), [fld(t('gc.adj.delta'), h('input', { name: 'delta', type: 'number', step: '0.01', inputmode: 'decimal', required: true, 'data-testid': 'gc-adj-delta' })),
      fld(t('gc.adj.reason'), h('input', { name: 'reason', maxlength: 500, required: true, 'data-testid': 'gc-adj-reason' })),
      c.source === 'johku' || !c.balance_verified ? h('label', { class: 'chk' }, h('input', { type: 'checkbox', name: 'verified', checked: !c.balance_verified ? true : null }), h('span', { text: t('gc.adj.verify') })) : null], t('gc.adj.submit'), async (fd) => {
      const delta = Math.round(+fd.get('delta') * 100) / 100, reason = String(fd.get('reason') || '').trim();
      if (!delta || reason.length < 3) throw new Error(t('gc.adj.bad'));
      if (c.balance + delta < -0.005) throw new Error(t('gc.adj.below'));
      await gift.adjust({ id: c.id, delta, reason, markVerified: fd.get('verified') === 'on' });
      doneToast(gift, 'admin_adjust_gift_card'); afterChange(c.id);
    });
  }
  function reasonDialog(c, kind) {
    formDialog(t(kind === 'deactivate' ? 'gc.deact.title' : 'gc.react.title'), [h('p', { class: 'muted', text: t(kind === 'deactivate' ? 'gc.deact.text' : 'gc.react.text') }), fld(t('gc.reason'), h('input', { name: 'reason', maxlength: 500, required: true, 'data-testid': 'gc-reason' }))],
      t(kind === 'deactivate' ? 'gc.deact.submit' : 'gc.react.submit'), async (fd) => {
      const reason = String(fd.get('reason') || '').trim(); if (reason.length < 3) throw new Error(t('gc.reason.bad'));
      await gift[kind]({ id: c.id, reason }); doneToast(gift, kind === 'deactivate' ? 'admin_deactivate_gift_card' : 'admin_reactivate_gift_card'); afterChange(c.id);
    });
  }
  // Uusi lahjakortti: maksuton myöntö (syy pakollinen) tai myynti maksutavalla (payments.manage)
  async function createDialog() {
    if (!packages.length) { try { packages = (await gift.packages()).packages; } catch (e) { toast(friendly(e), 'err'); return; } }
    const suAvail = canPay ? await fetchSumupAvailability() : null;
    const lang = getLang();
    const pk = (code) => packages.find((p) => p.code === code);
    const mode = h('select', { name: 'mode', 'data-testid': 'gc-new-mode' }, h('option', { value: 'free', text: t('gc.n.free') }),
      pay ? h('option', { value: GC_MODE_LINK, text: t('gc.n.mode.link'), disabled: canPay ? null : true }) : null,
      h('option', { value: GC_MODE_SUMUP, text: sumupMethodLabel(lang), disabled: canPay ? null : true }),
      ...GC_PAY_METHODS.map((m) => h('option', { value: m, text: formatCardMethodLabel(m, methodLabel(m), lang), disabled: canPay ? null : true })));
    const suHintBox = h('div', { hidden: true, 'data-testid': 'gc-sumup-hint' });
    const pkgs = packages.filter((p) => p.active !== false);
    const pkg = h('select', { name: 'package', 'data-testid': 'gc-new-package' }, pkgs.map((p) => h('option', { value: p.code, text: p.is_open ? p.name : `${p.name} · ${fmt.money(p.price)}` })));
    const amount = h('input', { name: 'amount', type: 'number', step: '0.01', inputmode: 'decimal', 'data-testid': 'gc-new-amount' }), amountHint = h('small', {});
    const qty = h('input', { name: 'quantity', type: 'number', min: 1, max: 10, value: 1, inputmode: 'numeric', 'data-testid': 'gc-new-qty' });
    const note = h('input', { name: 'note', maxlength: 200, 'data-testid': 'gc-new-note' }), noteLab = h('span', {});
    const greeting = h('textarea', { name: 'greeting', rows: 3, maxlength: GC_GREETING_MAX + 50, 'data-testid': 'gc-new-greeting' }), counter = h('small', { 'data-testid': 'gc-new-counter', text: t('gc.n.counter', { n: 0 }) });
    greeting.addEventListener('input', () => { counter.textContent = t('gc.n.counter', { n: [...greeting.value].length }); counter.classList.toggle('gc-over', [...greeting.value].length > GC_GREETING_MAX); });
    const buyerBox = h('div', { class: 'stack', 'data-testid': 'gc-new-buyer', hidden: true }, fld(t('gc.n.buyerName'), h('input', { name: 'buyer_name', maxlength: 120, autocomplete: 'off' })), fld(t('gc.n.buyerEmail'), h('input', { name: 'buyer_email', type: 'email', autocomplete: 'off' })), fld(t('gc.n.buyerPhone'), h('input', { name: 'buyer_phone', type: 'tel', autocomplete: 'off' })));
    const hint = h('p', { class: 'muted tl-hint', 'data-testid': 'gc-new-hint' });
    // --- toimitusvalinta (§13.11): ostajalle / suoraan saajalle; ajankohta + saateteksti vain saajalle ---
    const errs = {}, errEl = (key) => (errs[key] = h('small', { class: 'gc-ferr', role: 'alert', 'data-testid': `gc-new-err-${key}` }));
    const setErr = (key, msg) => { const e = errs[key]; if (!e) return; e.textContent = msg || ''; const ctl = e.parentElement?.querySelector('input,textarea'); if (ctl) { if (msg) ctl.setAttribute('aria-invalid', 'true'); else ctl.removeAttribute('aria-invalid'); } };
    const radio = (name, val, label, checked) => h('label', { class: 'gc-radio' }, h('input', { type: 'radio', name, value: val, checked: checked ? true : null, 'data-testid': `gc-new-${name}-${val}` }), h('span', { text: label }));
    const dlvBox = h('fieldset', { class: 'gc-dlv', 'data-testid': 'gc-new-dlv' }, h('legend', { text: t('gc.n.dlv') }), h('div', { class: 'gc-radios' }, radio('dlv', 'buyer', t('gc.n.dlv.buyer'), true), radio('dlv', 'recipient', t('gc.n.dlv.recipient'))), h('small', { class: 'muted', 'data-testid': 'gc-new-dlv-hint' }), errEl('deliveryTo'));
    const recEmail = h('input', { name: 'recipient_email', type: 'email', autocomplete: 'off', 'data-testid': 'gc-new-rec-email' }), recEmailLab = h('span', { text: t('gc.n.recEmail') });
    const recEmailFld = h('label', { class: 'fld', hidden: true }, recEmailLab, recEmail, errEl('recipientEmail'));
    const deliverOn = h('input', { name: 'deliver_on', type: 'date', autocomplete: 'off', 'data-testid': 'gc-new-deliver-on' }), deliverOnHint = h('small', { class: 'muted' });
    const deliverTime = h('input', { name: 'deliver_time', type: 'time', autocomplete: 'off', 'data-testid': 'gc-new-deliver-time' });
    const whenFields = h('div', { class: 'gc-when-fields stack', hidden: true, 'data-testid': 'gc-new-when-fields' }, h('label', { class: 'fld' }, h('span', { text: t('gc.n.deliverOn') }), deliverOn, deliverOnHint, errEl('deliverOn')), h('label', { class: 'fld' }, h('span', { text: t('gc.n.deliverTime') }), deliverTime, h('small', { class: 'muted', text: t('gc.n.deliverTimeHint') }), errEl('deliverTime')));
    const whenBox = h('fieldset', { class: 'gc-dlv', hidden: true, 'data-testid': 'gc-new-when' }, h('legend', { text: t('gc.n.when') }), h('div', { class: 'gc-radios' }, radio('when', 'now', t('gc.n.when.now'), true), radio('when', 'later', t('gc.n.when.later'))), whenFields);
    const cover = h('textarea', { name: 'cover_message', rows: 4, maxlength: COVER_MAX + 200, 'data-testid': 'gc-new-cover' }), coverCounter = h('small', { 'data-testid': 'gc-new-cover-counter', text: t('gc.n.coverCounter', { n: 0, max: COVER_MAX }) });
    const coverFld = h('label', { class: 'fld', hidden: true }, h('span', { text: t('gc.n.cover') }), cover, coverCounter, errEl('cover'));
    cover.addEventListener('input', () => { const s = coverState(cover.value); coverCounter.textContent = t('gc.n.coverCounter', { n: s.n, max: COVER_MAX }); coverCounter.classList.toggle('gc-over', s.over); setErr('cover', s.over ? t('err.invalid_cover_message') : ''); });
    const sel = (name) => dlvBox.closest('form')?.querySelector(`input[name=${name}]:checked`)?.value;
    const vat = h('select', { name: 'vat', 'data-testid': 'gc-new-vat' });
    const vatHint = h('p', { class: 'muted tl-hint', 'data-testid': 'gc-new-vat-hint' });
    const vatFld = fld(t('gc.n.vat'), vat);
    const channel = h('select', { name: 'channel' }, ['admin', 'phone', 'email', 'walk_in', 'other'].map((c) => h('option', { value: c, text: t(`gc.n.ch.${c}`) })));
    const monthsInput = h('input', { name: 'months', type: 'number', min: 1, max: 36, inputmode: 'numeric' });
    const locale = h('select', { name: 'locale', 'data-testid': 'gc-new-locale' }, GC_LOCALES.map((l) => h('option', { value: l, text: t(`gc.n.locale.${l}`) })));
    const sync = () => {
      const p = pk(pkg.value), free = mode.value === 'free', link = mode.value === GC_MODE_LINK, su = isSumupMode(mode.value);
      vat.replaceChildren(h('option', { value: '', text: t('gc.n.vatDefault') }));
      vatFld.hidden = true;
      vatHint.textContent = reportText(free ? 'ui.admin.giftcards.vat_free' : 'ui.admin.giftcards.vat_paid');
      amount.disabled = !p?.is_open; amount.required = !!p?.is_open; if (!p?.is_open) amount.value = '';
      amountHint.textContent = !p ? '' : p.is_open ? t('gc.n.range', { min: p.min_amount, max: p.max_amount }) : t('gc.n.fixed', { price: fmt.money(p.price) });
      noteLab.textContent = free ? t('gc.n.noteFree') : t('gc.n.note'); note.required = free; buyerBox.hidden = free; channel.closest('label').hidden = free;
      hint.textContent = su
        ? (lang === 'en' ? 'Gift card is activated and emailed only after the SumUp terminal payment succeeds (0% VAT).' : 'Lahjakortti aktivoituu ja lähetetään vasta SumUp-korttipäätemaksun onnistuttua (ALV 0 %).')
        : t(free ? 'gc.n.freeHint' : link ? 'gc.n.linkHint' : 'gc.n.payHint') + (canPay ? '' : ` ${t('gc.n.needPay')}`);
      suHintBox.hidden = !su;
      suHintBox.replaceChildren(...(su ? [sumupStatusHint(suAvail, ctx, lang)].filter(Boolean) : []));
      if (submitBtn) {
        submitBtn.disabled = su && !suAvail?.ready;
        submitBtn.textContent = su ? (lang === 'en' ? 'Charge on SumUp reader' : 'Lähetä SumUp-päätteelle') : t('gc.n.submit');
      }
      const rec = sel('dlv') === 'recipient', later = rec && sel('when') === 'later', months = Math.min(12, Math.trunc(+monthsInput.value) || p?.valid_months || 6), today = helsinkiNow().date;
      dlvBox.querySelector('[data-testid=gc-new-dlv-hint]').textContent = t(rec ? 'gc.n.dlv.recipientHint' : 'gc.n.dlv.buyerHint');
      recEmailFld.hidden = !rec; whenBox.hidden = !rec; whenFields.hidden = !later; coverFld.hidden = !rec;
      deliverOn.min = today; deliverOn.max = deliverMaxDate(today, months); deliverOnHint.textContent = t('gc.n.deliverOnHint', { max: fmtDay(deliverOn.max), months });
    };
    dlvBox.addEventListener('change', () => sync()); whenBox.addEventListener('change', () => sync());
    mode.addEventListener('change', sync); pkg.addEventListener('change', sync); monthsInput.addEventListener('input', sync);
    // Kaksi vaihetta samassa dialogissa: 1 Kortti ja maksu → 2 Toimitus ja tervehdys (HALL-LAHJAKORTIT-01). Vaiheet ovat saman lomakkeen osia, joten arvot säilyvät edestakaisin.
    const step1 = h('div', { class: 'stack', 'data-testid': 'gc-new-step1', 'data-step': '1' }, fld(t('gc.n.mode'), mode), suHintBox, fld(t('gc.n.package'), pkg), h('label', { class: 'fld' }, h('span', { text: t('gc.n.amount') }), amount, amountHint), fld(t('gc.n.qty'), qty),
      buyerBox, fld(t('gc.n.locale'), locale), h('small', { class: 'muted', text: t('gc.n.localeHint') }), hint);
    const step2 = h('div', { class: 'stack', 'data-testid': 'gc-new-step2', 'data-step': '2', hidden: true }, fld(t('gc.n.recName'), h('input', { name: 'recipient_name', maxlength: 120, 'data-testid': 'gc-new-rec-name' })), dlvBox, recEmailFld, whenBox,
      h('label', { class: 'fld' }, h('span', { text: t('gc.n.greetingCard') }), greeting, counter, errEl('greeting')), coverFld, vatFld, vatHint, fld(t('gc.n.months'), monthsInput),
      h('label', { class: 'fld' }, noteLab, note), fld(t('gc.n.channel'), channel));
    const stepNo = h('p', { class: 'muted tl-hint', 'data-testid': 'gc-new-stepno', role: 'status' });
    let step = 1, submitBtn = null;
    const nextBtn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'gc-new-next', onclick: () => goStep(2) }, t('gc.n.next'));
    const backBtn = h('button', { type: 'button', class: 'btn', 'data-testid': 'gc-new-back', hidden: true, onclick: () => goStep(1) }, t('gc.n.back'));
    const goStep = (n) => {
      if (n === 2) {   // vaiheen 1 tarkistus ennen siirtymistä
        const p = pk(pkg.value), free = mode.value === 'free', form = step1.closest('form');
        const e1 = step1Error({ pkg: p, amount: Math.round(+amount.value * 100) / 100, centsOk: centsOk(+amount.value), free, buyerName: form.elements.buyer_name?.value, buyerEmail: form.elements.buyer_email?.value });
        if (e1) { toast(t(e1 === 'amount' ? 'gc.n.bad.amount' : 'gc.n.bad.buyer', { min: p?.min_amount, max: p?.max_amount }), 'err'); return; }
      }
      step = n; step1.hidden = n !== 1; step2.hidden = n !== 2; nextBtn.hidden = n !== 1; backBtn.hidden = n !== 2; if (submitBtn) submitBtn.hidden = n !== 2;
      stepNo.textContent = t('gc.n.stepNo', { n, title: t(n === 1 ? 'gc.n.step1' : 'gc.n.step2') });
      (n === 1 ? mode : step2.querySelector('input,textarea,select'))?.focus();
    };
    const d = formDialog(t('gc.n.title'), [stepNo, step1, step2, h('div', { class: 'row wrap' }, backBtn, nextBtn)], t('gc.n.submit'), async (fd) => {
      if (step === 1) { goStep(2); throw Object.assign(new Error('step'), { handled: true }); }   // Enter vaiheessa 1 = Seuraava
      const chosenMode = fd.get('mode');
      if (isSumupMode(chosenMode) && !suAvail?.ready) {
        throw new Error(lang === 'en' ? 'SumUp reader is not ready.' : 'SumUp-korttipääte ei ole valmis.');
      }
      const p = pk(fd.get('package')), free = fd.get('mode') === 'free', amt = p?.is_open ? Math.round(+fd.get('amount') * 100) / 100 : undefined;
      if (p?.is_open && (!(amt >= p.min_amount && amt <= p.max_amount) || !centsOk(+fd.get('amount')))) throw new Error(t('gc.n.bad.amount', { min: p.min_amount, max: p.max_amount }));
      const note2 = String(fd.get('note') || '').trim();
      if (free && note2.length < 3) throw new Error(t('gc.n.bad.note'));
      const bn = String(fd.get('buyer_name') || '').trim(), be = String(fd.get('buyer_email') || '').trim();
      if (!free && (!bn || !be)) throw new Error(t('gc.n.bad.buyer'));
      const gr = String(fd.get('greeting') || '').trim();
      // toimitusvalinta: kenttäkohtaiset virheet (sama tarkistus kuin palvelimella); 'buyer' ei lähetä saajan sähköpostia, saatetta eikä ajankohtaa
      const to = fd.get('dlv') === 'recipient' ? 'recipient' : 'buyer', later = to === 'recipient' && fd.get('when') === 'later', months = Math.min(12, Math.trunc(+fd.get('months')) || p.valid_months || 6);
      const re = String(fd.get('recipient_email') || '').trim(), cv = String(fd.get('cover_message') || '');
      const fe = deliveryErrors({ to, recipientEmail: re, cover: cv, later, on: later ? fd.get('deliver_on') : '', time: later ? fd.get('deliver_time') : '', months });
      if ([...gr].length > GC_GREETING_MAX) fe.greeting = 'invalid_greeting';
      const text = (code) => t(`err.${code}`, { months });
      for (const k of Object.keys(errs)) setErr(k, fe[k] ? text(fe[k]) : '');
      if (Object.keys(fe).length) { dlvBox.closest('form').querySelector('[aria-invalid=true]')?.focus(); throw Object.assign(new Error('fields'), { handled: true }); }
      let out;
      try {
        out = await createCardAndLink({ mode: fd.get('mode'), createLink: (orderId) => pay.createPaymentLink({ orderId, sendEmail: true }), create: (paymentMethod) => gift.create({ package: p.code, amount: amt, quantity: Math.max(1, Math.trunc(+fd.get('quantity')) || 1), buyer: free ? undefined : { name: bn, email: be, phone: String(fd.get('buyer_phone') || '').trim() },
          recipientName: String(fd.get('recipient_name') || '').trim(), recipientEmail: to === 'recipient' ? re : undefined, greeting: gr, paymentMethod: free ? undefined : paymentMethod,
          validMonths: fd.get('months') ? Math.trunc(+fd.get('months')) : undefined, locale: gcLocale(fd.get('locale')), note: note2 || undefined, channel: free ? undefined : fd.get('channel'),
          deliveryTo: to, coverMessage: to === 'recipient' ? cv : undefined, deliverOn: later ? String(fd.get('deliver_on') || '') : undefined, deliverTime: later ? String(fd.get('deliver_time') || '') : undefined }) });
      } catch (e) {   // palvelimen toimitusvirhe (BK001, koodi = e.code) → kenttäkohtaisesti
        const key = SERVER_FIELD[e?.code];
        if (key && errs[key]) { setErr(key, text(e.code)); dlvBox.closest('form').querySelector('[aria-invalid=true]')?.focus(); throw Object.assign(e, { handled: true }); }
        throw e;
      }
      if (isSumupMode(chosenMode) && out?.res?.order_id) {
        const ordId = out.res.order_id, ordNo = out.res.order_no, tot = Number(out.res.total || 0);
        setTimeout(() => {
          openSumupChargeDialog({
            orderId: ordId,
            orderNo: ordNo,
            amount: tot,
            reader: suAvail.reader,
            lang,
            subtitle: lang === 'en'
              ? 'Gift card will be activated and sent once the payment is confirmed.'
              : 'Lahjakortti aktivoituu ja lähetetään, kun maksu on vahvistettu.',
            onPaid: () => {
              toast(lang === 'en' ? 'SumUp payment confirmed — gift card activated.' : 'SumUp-maksu vahvistettu — lahjakortti aktivoitu.');
              load();
              resultDialog({ ...out, res: { ...out.res, paid: true } }, be);
            },
            onCancel: () => {
              load();
              toast(lang === 'en'
                ? 'SumUp payment was not completed. Gift card stays pending and can be paid later from Orders.'
                : 'SumUp-maksu jäi kesken. Lahjakorttia ei aktivoitu — tilauksen voi veloittaa myöhemmin Tilaukset-näkymästä.', 'warn');
            },
          });
        }, 0);
        return;
      }
      doneToast(gift, 'admin_create_gift_card'); load(); resultDialog(out, be);
    });
    submitBtn = d.querySelector('form button[type=submit]');
    d.querySelector('form').querySelector('.row.wrap')?.append(submitBtn);   // Takaisin · Seuraava · Luo samalle riville
    sync(); goStep(1); return d;
  }
  // Tulosdialogi: kortit, tilaus (linkki tilaukseen) ja maksulinkin tila. Linkin epäonnistuminen ei peru korttia: "Luo maksulinkki uudelleen" käyttää samaa tilausta (ei tuplakorttia).
  function resultDialog(out, buyerEmail = '') {
    const res = out.res, cards = res.cards || [], one = cards.length === 1, state = { v: out };
    const status = res.complimentary ? t('gc.r.free') : res.paid ? t('gc.r.paid') : t('gc.r.pending');
    const linkBox = h('div', { class: 'stack', 'data-testid': 'gc-result-link' });
    const drawLink = () => {
      const o = state.v, ls = linkState(o);
      linkBox.dataset.state = ls;
      if (ls === 'none') { linkBox.replaceChildren(); return; }
      const url = o.link?.link_path ? absLink(o.link.link_path, null) : '';
      const kids = [h('p', { role: 'status', class: ls === 'failed' ? 'tl-error' : null, 'data-testid': 'gc-result-link-status', text: ls === 'failed' ? t('gc.r.link.failed', { reason: o.linkError?.code && has(`err.${o.linkError.code}`) ? t(`err.${o.linkError.code}`) : o.linkError?.message || '' })
        : ls === 'sent' ? t('gc.r.link.sent', { email: buyerEmail }) : o.link?.mock ? t('gc.r.link.mock') : t('gc.r.link.created') })];
      if (url) kids.push(h('input', { readonly: true, value: url, 'aria-label': t('gc.r.link.url'), 'data-testid': 'gc-result-link-url', onfocus: (e) => e.target.select() }));
      if (ls !== 'sent') kids.push(h('button', { type: 'button', class: 'btn', 'data-testid': 'gc-result-link-retry', onclick: async (ev) => {
        const b = ev.currentTarget; b.disabled = true;
        state.v = { ...state.v, ...(await tryLink(state.v.orderId, (id) => pay.createPaymentLink({ orderId: id, sendEmail: true }))) }; drawLink();
      } }, t(ls === 'failed' ? 'gc.r.link.retry' : 'gc.r.link.resend')));
      linkBox.replaceChildren(...kids);
    };
    drawLink();
    const orderBtn = res.order_no ? h('button', { type: 'button', class: 'btn', 'data-testid': 'gc-result-order', onclick: () => { document.querySelector('dialog[open]')?.close(); onOpenOrder(res.order_no); } }, icon('eye', 18), h('span', { text: t('gc.r.openOrder', { no: res.order_no }) })) : null;
    dialog(t(one ? 'gc.r.title' : 'gc.r.titleN', { n: cards.length }), h('div', { class: 'stack', 'data-testid': 'gc-result' }, h('p', { text: status }), res.order_no ? h('p', { class: 'muted', text: t('gc.r.order', { no: res.order_no }) }) : null, linkBox,
      h('ul', { class: 'tl-sub' }, cards.map((c) => h('li', {}, h('span', { class: 'tl-sub-main' }, h('strong', { class: 'gc-code', 'data-testid': 'gc-result-code', text: c.code })), h('span', { class: 'tl-sub-meta', text: [c.package_name, c.recipient_name, deliveryStatus(c)?.[1]].filter(Boolean).join(' · ') }), h('span', { class: 'tl-sub-sum', text: fmt.money(c.initial_amount) })))),
      orderBtn, h('p', { class: 'muted tl-hint', text: t('gc.r.codes') })));
  }

  // ---- työkalupalkki ----
  let toolbar, pkgSel;
  const change = (patch) => { Object.assign(st, patch, { offset: 0 }); load(); };
  const buildPkgSel = () => { const el = selectFld(t('gc.f.package'), 'gc-f-package', packages.map((p) => p.code), (c) => packages.find((p) => p.code === c)?.name || c, st.package, (v) => change({ package: v })); pkgSel = el; return el; };
  const simple = (label, testid, opts, key) => { const el = h('label', { class: 'fld' }, h('span', { text: label }), h('select', { 'data-testid': testid, onchange: (e) => change({ [key]: e.target.value }) }, opts.map(([v, tx]) => h('option', { value: v, text: tx })))); el.querySelector('select').value = st[key] || ''; return el; };
  function buildToolbar() {
    const ss = searchFld(t('gc.search'), 'gc-search', (v) => change({ search: v })); ss.input.value = st.search;
    const sort = h('label', { class: 'fld gc-sort' }, h('span', { text: t('gc.f.sort') }), h('select', { 'data-testid': 'gc-f-sort', onchange: (e) => change({ sort: e.target.value }) }, GC_SORTS.map((s) => h('option', { value: s, text: t(`gcsort.${s}`) }))));
    sort.querySelector('select').value = st.sort;
    const drawer = filterDrawer({
      search: ss.node,
      status: sort,   // järjestys näkyy aina (uusin ensin / aakkoset / vanhin ensin)
      testid: 'gc-filters',
      activeCount: () => countActive(st, { status: '', source: '', package: '', sort: 'created_desc', balance: '', expiring: '', unverified: '', limit: GC_PAGE }),
      filters: [
        selectFld(t('gc.f.status'), 'gc-f-status', GC_STATUSES, gcStatusLabel, st.status, (v) => change({ status: v })),
        selectFld(t('gc.f.source'), 'gc-f-source', ['native', 'johku'], (c) => t(`gcsrc.${c}`), st.source, (v) => change({ source: v })), buildPkgSel(),
        simple(t('gc.f.balance'), 'gc-f-balance', [['', t('gc.f.balance.any')], ['yes', t('gc.f.balance.yes')], ['no', t('gc.f.balance.no')]], 'balance'),
        simple(t('gc.f.expiring'), 'gc-f-expiring', [['', t('gc.f.expiring.any')], ['30', t('gc.f.expiring.30')], ['90', t('gc.f.expiring.90')]], 'expiring'),
        simple(t('gc.f.unverified'), 'gc-f-unverified', [['', t('gc.f.unverified.any')], ['yes', t('gc.f.unverified.yes')]], 'unverified'),
        h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'gc-reset', onclick: () => { const keep = st.browse; Object.assign(st, { search: '', status: '', source: '', package: '', sort: 'created_desc', balance: '', expiring: '', unverified: '', browse: keep }); buildToolbar(); load(); } }, t('filters.reset')),
      ],
    });
    const next = h('form', { class: 'tl-toolbar', role: 'search', onsubmit: (e) => e.preventDefault() }, drawer.node);
    if (toolbar?.isConnected) toolbar.replaceWith(next);
    toolbar = next; return next;
  }
  buildToolbar();
  const newBtn = h('button', { type: 'button', class: 'btn primary gc-new', 'data-testid': 'gc-new', onclick: () => createDialog().catch((e) => toast(friendly(e), 'err')) }, icon('gift', 20), h('span', { text: t('gc.new') }));
  const browseBtn = searchFirst ? h('button', { type: 'button', class: 'btn', 'data-testid': 'gc-browse', hidden: st.browse || null, onclick: () => { st.browse = true; load(); } }, t('gc.browse')) : null;
  const cols = h('div', { class: 'tl-cols gc', 'aria-hidden': 'true' }, ...[['code'], ['who'], ['product'], ['balance', 'r'], ['valid'], ['status'], ['source']].map(([k, cl]) => h('span', { class: cl || null, text: t(`gc.col.${k}`) })), h('span'));
  const lead = searchFirst ? h('p', { class: 'muted tl-hint', 'data-testid': 'gc-lead', text: t('gc.lead') }) : null;
  const node = h('div', { class: 'tl-tab', 'data-testid': 'tab-giftcards' }, lead, toolbar, browseBtn, h('div', { class: 'row between wrap gc-top' }, switches, newBtn), count, sums, pagers[0], cols, list, pagers[1]);
  return { node, load() { loadSettings(); return load(); }, setSearch(q) { st.search = q; st.offset = 0; buildToolbar(); load(); }, focusSearch() { toolbar?.querySelector('[data-testid=gc-search]')?.focus(); } };
}
