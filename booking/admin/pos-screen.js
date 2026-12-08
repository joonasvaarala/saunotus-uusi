// Pikakassa: pikapainikkeet ensin, maksurivit ja yhteensä niiden alla, muokkaus sivun lopussa.
// Maksutapa, summa ja vahvistus avautuvat erilliseen ikkunaan. Hintoja ei lähetetä palvelimelle: kassalta lähtee tuote, määrä sekä persons / hours / price_variant_id, ja palvelin laskee hinnan (booking_392).
import { h, toast, money, errMsg } from './ui.js';
import { icon } from './icons.js';
import { loadPosTexts, posText as tx } from './pos-texts.js';
import { getLang } from './talous-i18n.js';
import { confirmAsk } from './confirm.js';
import { searchSaleProducts, saleOptions, moveHi, enterTarget, needsSalePanel, cartAddSale, saleNote, checkUnbookedNote, saleErrorKey, saleInputs, todayHelsinki, priceCounter, cartAdd, cartAddCustom, cartLineKey, cartSetQty, cartTotal, cartVatBreakdown, checkoutItems, parseEuroInput, validateCustomLine, bookVatWarning, applyBookPreset, BOOK_VAT, posSheetTenders, tenderAvailable, joinUrl, posCandidates, filterProducts, tillEditorOpen, moveSort, validEmail, posCustomerHits, counterTenders, defaultTender, externalErrorKey } from './pos-logic.js';
import { pricingText } from './pos-pricing.js';
import { stepper } from './stepper.js';
import { searchCustomers } from './customer-hits.js';
import { qrSvgElement } from './qrsvg.js';
import { suEnabled, defaultReader, savePending as suSavePending, readPending as suReadPending, clearPending as suClearPending, suStateOf, suErrorKey } from './sumup-pos.js';
import { cxEnabled, readTerminal, saveTerminal, pickTerminal, savePending, readPending, clearPending, openAppLink, cxStateOf, cxErrorKey, CX_REGISTER_TTL_MS } from './checkoutx-pos.js';

// booking_295: CheckoutX on piilotettu Pikakassasta (koodi ja data jäävät, ei tilakyselyjä). Palautus: true + migraatio, joka palauttaa checkoutx-rivin admin_pos_tenders-listaan.
const CX_VISIBLE = false;
const EXT_CODE = 'terminal_external';
const MOCK = () => new URLSearchParams(location.search).get('mock') === '1';

export async function renderPos({ ctx, rpc, fn }) {
  const store = (() => { try { return globalThis.localStorage || null; } catch { return null; } })();
  // HALL-KASSA-01: kieli yhteisestä valinnasta (FI/EN-kytkin), luetaan joka haulla.
  const t = (k) => tx(k, getLang());
  // HALL-KASSA-01: ≥ 800 px kori on aina näkyvissä sivupaneelina.
  const wideMq = (() => { try { return typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia('(min-width:800px)') : null; } catch { return null; } })();
  const isWide = () => !!wideMq?.matches;
  const canEdit = ctx.can('pos.use') || ctx.can('catalog.edit') || ctx.can('settings.edit');
  let catalog = [];
  let allProducts = [];
  // HALL-KASSA-02: myynnin hakukenttä (tila säilyy uudelleenpiirrossa) ja valintapaneeli (booking_392: henkilöt, tunnit, hintavaihtoehto).
  const sale = { q: '', hi: -1, opts: [], focus: false };
  let sp = null;
  let tenders = [];
  let modes = { mobilepay_mode: 'off', vismapay_mode: 'off', site_base_url: '' };
  let editing = false;
  let find = '';
  let cart = [];
  let showLines = false;
  let customOpen = false;
  let customForm = { description: '', quantity: '1', price: '', vat_rate: '' };
  let customError = '';
  let vatRates = [];
  let tender = null;
  let tenderChosenByUser = false;
  let extRef = '';
  let counterOpts = { external_terminal_enabled: false, can_mark_external: false };
  let email = '';
  const suggest = { items: [], hi: -1, gen: 0, req: 0, timer: null };
  let mail = null;
  let mailError = '';
  let receiptMail = null;
  let receiptMailError = '';
  let order = null;
  let phase = 'cart';
  let payInfo = null;
  let linkCancelAsk = false;   // t1818u: Peru linkkitilaus -vahvistus auki
  let pollTimer = null;
  let payOpen = false;
  let busy = false;
  let payError = '';
  let returnFocus = null;
  let modalWasOpen = false;
  let keyHandler = null;
  // booking_286: kortti puhelimella (CheckoutX). Näkyy vain, kun palvelin kertoo tilan test.
  const cx = { terminals: [], terminal: null, state: null, failure: null, reg: null, regTimer: null, regLabel: '', configureLink: null, simulated: false };
  let visHandler = null;
  // booking_295: korttipääte (SumUp Solo, Cloud API). Näkyy vain, kun palvelin kertoo tilan test tai live.
  // t1865u: korttimaksu käyttää aina oletuslukijaa. Lukijan valinta ja paritus: Asetukset › Maksut ja laskutus › SumUp-korttipääte.
  const su = { readers: [], reader: null, state: null, simulated: false, noDefault: false };

  const root = h('div', { class: 'pos', 'data-testid': 'pos' });

  function stopPoll() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }

  function unbindKey() {
    if (!keyHandler) return;
    document.removeEventListener('keydown', keyHandler);
    keyHandler = null;
  }

  function lockScroll() {
    const body = document.body;
    const html = document.documentElement;
    if (!body || body.classList.contains('pos-modal-open')) return;
    body.dataset.posOverflow = body.style.overflow || '';
    if (html) html.dataset.posOverflow = html.style.overflow || '';
    body.style.overflow = 'hidden';
    if (html) html.style.overflow = 'hidden';
    body.classList.add('pos-modal-open');
    if (html) html.classList.add('pos-modal-open');
  }

  function releaseScroll() {
    const body = document.body;
    const html = document.documentElement;
    if (!body || !body.classList.contains('pos-modal-open')) return;
    body.style.overflow = body.dataset.posOverflow || '';
    if (html) html.style.overflow = html.dataset.posOverflow || '';
    body.classList.remove('pos-modal-open');
    if (html) html.classList.remove('pos-modal-open');
  }

  function stopSuggest() {
    suggest.gen += 1;
    suggest.req += 1;
    suggest.items = [];
    suggest.hi = -1;
    clearTimeout(suggest.timer);
    suggest.timer = null;
  }

  function customerListOpen() {
    const list = document.getElementById('pos-customer-list');
    return !!(list && !list.hidden && list.getAttribute('hidden') == null && list.querySelector('[role="option"]'));
  }

  function closeCustomerList() {
    const open = customerListOpen();
    suggest.items = [];
    suggest.hi = -1;
    const list = document.getElementById('pos-customer-list');
    if (list) {
      list.hidden = true;
      list.setAttribute('hidden', '');
      list.replaceChildren();
    }
    const inp = document.getElementById('pos-customer-input');
    if (inp) {
      inp.setAttribute('aria-expanded', 'false');
      inp.removeAttribute('aria-activedescendant');
    }
    return open;
  }

  function teardown() {
    payOpen = false;
    modalWasOpen = false;
    stopSuggest();
    unbindKey();
    releaseScroll();
    document.getElementById('pos-pay-overlay')?.remove();
    stopPoll();
    stopRegister();
    if (visHandler) { document.removeEventListener?.('visibilitychange', visHandler); visHandler = null; }
  }

  function stopRegister() { if (cx.regTimer) clearInterval(cx.regTimer); cx.regTimer = null; }

  function focusables(dlg) {
    if (!dlg?.querySelectorAll) return [];
    return [...dlg.querySelectorAll('button, input, select, textarea, [href]')].filter((el) => {
      if (el.disabled || el.getAttribute('disabled') != null) return false;
      if (el.getAttribute('hidden') != null || el.hidden) return false;
      if (el.closest && el.closest('[hidden]')) return false;
      return true;
    });
  }

  function onModalKey(e) {
    if (!root.isConnected) { teardown(); return; }
    if (e.key === 'Escape') {
      if (closeCustomerList()) { e.preventDefault?.(); return; }
      e.preventDefault?.(); closePay(); return;
    }
    if (e.key !== 'Tab') return;
    const dlg = document.getElementById('pos-pay-dialog');
    if (!dlg) return;
    const items = focusables(dlg);
    if (!items.length) { e.preventDefault?.(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = dlg.contains ? dlg.contains(active) : false;
    if (e.shiftKey) {
      if (!inside || active === first || active === dlg) { e.preventDefault?.(); last.focus?.(); }
    } else if (!inside || active === last || active === dlg) {
      e.preventDefault?.();
      first.focus?.();
    }
  }

  function closePay() {
    if (!payOpen) return;
    payOpen = false;
    const back = returnFocus;
    returnFocus = null;
    modalWasOpen = false;
    draw();
    const restore = () => {
      if (!root.isConnected) return;
      const trigger = back && back.isConnected && root.contains(back) ? back : null;
      const live = trigger || root.querySelector('[data-testid="pos-pay"], [data-testid="pos-next"]');
      if (live && live !== document.body) live.focus();
    };
    restore();
    setTimeout(restore, 0);
    setTimeout(restore, 40);
  }

  function openPay() {
    if (busy) return;
    if (phase === 'paying') {
      if (!returnFocus || !returnFocus.isConnected) returnFocus = document.activeElement;
      payOpen = true;
      draw();
      return;
    }
    if (!cart.length) { toast(t('empty')); return; }
    returnFocus = document.activeElement;
    payOpen = true;
    draw();
  }

  function syncModal() {
    document.getElementById('pos-pay-overlay')?.remove();
    unbindKey();
    if (!payOpen) { releaseScroll(); modalWasOpen = false; return; }
    document.body.append(payDialog());
    lockScroll();
    keyHandler = onModalKey;
    document.addEventListener('keydown', keyHandler);
    if (!modalWasOpen) {
      modalWasOpen = true;
      document.getElementById('pos-pay-dialog')?.focus?.();
    }
  }

  async function load() {
    await loadPosTexts(rpc);
    const [cat, ten, products, vatRes] = await Promise.all([
      rpc('admin_pos_catalog'),
      rpc('admin_pos_tenders'),
      canEdit ? rpc('admin_list_products').catch(() => []) : Promise.resolve([]),
      rpc('admin_list_vat_rates').catch(() => null),
    ]);
    catalog = Array.isArray(cat) ? cat : [];
    modes = ten || modes;
    const rates = Array.isArray(vatRes?.rates) ? vatRes.rates.filter((r) => r && r.active) : [];
    vatRates = rates.map((r) => Number(r.rate)).filter((n) => Number.isFinite(n));
    if (!customForm.vat_rate && vatRates.length) {
      customForm = { ...customForm, vat_rate: String(vatRates.includes(25.5) ? 25.5 : vatRates[vatRates.length - 1]) };
    }
    try {
      const st = await rpc('admin_get_montonio_status');
      if (st && st.mode) modes = { ...modes, montonio_mode: st.mode };
    } catch { /* pos.use ilman settings.edit: maksulinkki käyttää vismapay_mode-varaa */ }
    // booking_370: pelkkä QR-linkki ja (kytkimen takana) erillisen päätteen kirjaus. Virhe → ei lisävaihtoehtoja.
    try { counterOpts = await rpc('admin_pos_counter_options') || counterOpts; } catch { counterOpts = { external_terminal_enabled: false, can_mark_external: false }; }
    modes = { ...modes, pos_external_terminal: counterOpts.can_mark_external === true && counterOpts.external_terminal_enabled === true };
    tenders = counterTenders(posSheetTenders(ten?.tenders || []).filter((x) => x.handler !== 'sumup' || suEnabled(modes)), counterOpts);
    if (suEnabled(modes)) {
      try {
        const st = await rpc('admin_get_sumup_status');
        su.readers = Array.isArray(st?.readers) ? st.readers : [];
        su.simulated = st?.simulated === true;
      } catch { su.readers = []; }
      su.reader = defaultReader(su.readers);
    }
    if (CX_VISIBLE && cxEnabled(modes)) {
      try {
        const st = await rpc('admin_get_checkoutx_status');
        cx.terminals = Array.isArray(st?.terminals) ? st.terminals : [];
        cx.simulated = st?.simulated === true;
      } catch { cx.terminals = []; }
      cx.terminal = pickTerminal(readTerminal(store), cx.terminals);
    }
    allProducts = Array.isArray(products) ? products : [];
    editing = tillEditorOpen(catalog.length, editing);
    // booking_370: esivalinta (viimeksi käytetty tai ainoa käytettävissä oleva). Ei esivalitse erillisen päätteen kirjausta; veloitus alkaa vasta vahvistuspainikkeesta.
    if (!tenderChosenByUser && (!tender || !tenders.some((x) => x.code === tender && tenderAvailable(x, modes)))) {
      let remembered = null;
      try { remembered = store?.getItem('pos.lastTender') || null; } catch { remembered = null; }
      tender = defaultTender(tenders, modes, remembered);
    }
  }

  async function voidOpen() {
    if (!order || phase === 'paid') return;
    const id = order.order_id;
    if (payInfo?.kind === 'checkoutx' && payInfo.payment_id && cx.state !== 'failed' && cx.state !== 'cancelled') {
      // Surfboardin tilaus perutaan ensin. Jos asiakas ehti maksaa, kassatilausta ei peruta.
      try {
        const r = await fn('checkoutx-pos', { action: 'cancel', payment_id: payInfo.payment_id });
        if (cxStateOf(r) === 'paid') { toast(t('cx_already_paid')); watch(id); return; }
      } catch (e) { toast(errMsg(e), 'err'); }
    }
    if (payInfo?.kind === 'sumup' && payInfo.payment_id && su.state !== 'failed' && su.state !== 'cancelled') {
      // Lukijan checkout keskeytetään (terminate) ennen kassatilauksen perumista. Jos asiakas ehti maksaa, tilausta ei peruta.
      try {
        const r = await fn('sumup-pos', { action: 'cancel', payment_id: payInfo.payment_id });
        if (suStateOf(r) === 'paid') { toast(t('su_already_paid')); watch(id); return; }
      } catch (e) { toast(errMsg(e), 'err'); }
    }
    cx.state = null; cx.failure = null; su.state = null;
    clearPending(store); suClearPending(store);
    order = null; phase = 'cart'; payInfo = null; mail = null; stopPoll();
    try { await rpc('admin_pos_void', { p_order_id: id }); } catch (e) { toast(errMsg(e)); }
  }

  // t1818u, booking_323: pikakassan maksulinkillä ei ole takarajaa (link_expires_at null, paylink no_deadline). Kun linkki on luotu/lähetetty, kassan seuraava toimenpide EI peru tilausta:
  // kassa vapautuu uuteen myyntiin (tyhjä kori) ja linkki jää voimaan. Peruminen vain erillisellä Peru-napilla vahvistuksen kanssa.
  // Korttimaksun (CheckoutX) käytös ennallaan: kesken oleva maksu perutaan ensin Surfboardissa (voidOpen).
  const withOrderNo = (text, no) => String(text).replace(/\{\{var:order_no\}\}|\{order_no\}/g, String(no ?? ''));
  const linkPending = () => phase === 'paying' && payInfo?.kind === 'link' && !!order;
  function releaseLink() {
    if (!linkPending()) return false;
    const no = order.order_no;
    stopPoll();
    order = null; phase = 'cart'; payInfo = null; mail = null; mailError = ''; receiptMail = null; receiptMailError = ''; payError = ''; linkCancelAsk = false;
    cart = []; email = '';
    stopSuggest();
    toast(withOrderNo(t('link_released'), no));
    return true;
  }
  async function cancelLinkOrder() {
    if (busy || !linkPending()) return;
    busy = true; draw();
    const no = order.order_no;
    try {
      await voidOpen();
      linkCancelAsk = false; cart = []; email = ''; payOpen = false;
      toast(withOrderNo(t('link_cancelled'), no));
    } finally { busy = false; draw(); }
  }

  function watch(orderId) {
    stopPoll();
    const tick = async () => {
      if (payInfo?.kind === 'checkoutx' && phase === 'paying' && payInfo.payment_id && !cx.state) {
        try {
          const r = await fn('checkoutx-pos', { action: 'status', payment_id: payInfo.payment_id });
          const s = cxStateOf(r);
          if (s === 'failed' || s === 'cancelled') {
            cx.state = s; cx.failure = r?.failure_reason || null;
            stopPoll(); payOpen = true; draw();
            return;
          }
        } catch { /* seuraava kysely */ }
      }
      if (payInfo?.kind === 'sumup' && phase === 'paying' && payInfo.payment_id && !su.state) {
        try {
          const r = await fn('sumup-pos', { action: 'status', payment_id: payInfo.payment_id });
          const s = suStateOf(r);
          if (s === 'failed' || s === 'cancelled') {
            su.state = s;
            stopPoll(); payOpen = true; draw();
            return;
          }
        } catch { /* seuraava kysely */ }
      }
      try {
        const st = await rpc('admin_pos_status', { p_order_id: orderId });
        if (st?.payment_status === 'paid') {
          stopPoll();
          clearPending(store); suClearPending(store);
          phase = 'paid';
          payInfo = { ...(payInfo || {}), receipt: st.receipts?.[0] || null, order_no: st.order_no };
          cart = [];
          try { receiptMail = await rpc('admin_pos_receipt_status', { p_order_id: orderId }); } catch { receiptMail = null; }
          receiptMailError = '';
          draw();
        }
      } catch { /* seuraava kysely */ }
      if (payInfo?.kind === 'link' && !payInfo.qrOnly && phase === 'paying') {
        try {
          const em = await rpc('admin_pos_email_status', { p_order_id: orderId });
          const changed = ['status', 'attempts', 'sent_at', 'last_error', 'masked_to'].some((k) => (mail?.[k] ?? null) !== (em?.[k] ?? null));
          mail = em;
          if (changed) draw();
        } catch { /* seuraava kysely */ }
      }
    };
    pollTimer = setInterval(tick, 2500);
    tick();
    if (payInfo?.kind === 'checkoutx' && !visHandler && document.addEventListener) {
      // CheckoutX tuo selaimen takaisin samaan välilehteen: näkyviin tulo = tarkista heti (Surfboardin ohje).
      visHandler = () => { if (!document.hidden && pollTimer && root.isConnected) tick(); };
      document.addEventListener('visibilitychange', visHandler);
    }
  }

  // booking_392: palvelimen hinnoitteluvirheet (BK001-koodi) selkeällä suomella; muut virheet kuten ennen.
  const payErrText = (e) => { const k = saleErrorKey(e); return k ? t(k) : errMsg(e); };
  // Hakuriveillä palvelimen laskema summa on ratkaiseva. Jos se poikkeaa kassan esikatselusta, maksua ei aloiteta (asiakas ei saa maksaa summaa, jota myyjä ei nähnyt).
  const saleMismatch = (res) => cart.some((r) => r.kind === 'sale') && Math.abs(Number(res?.total) - cartTotal(cart)) > 0.005;
  function showPayError(e) {
    payError = payErrText(e);
    payOpen = true;
    toast(payError, 'err');
  }

  async function pay() {
    if (busy) return;
    busy = true;
    try {
      if (!cart.length) { toast(t('empty')); return; }
      if (!tender || !tenderAvailable(tenders.find((x) => x.code === tender), modes)) { payOpen = true; toast(t('choose_method')); return; }
      const chosen = tenders.find((x) => x.code === tender);
      if (!chosen || (chosen.handler !== 'payment_link' && chosen.handler !== 'checkoutx' && chosen.handler !== 'sumup' && chosen.handler !== 'payment_link_qr' && chosen.handler !== 'terminal_external')) { payOpen = true; toast(t('choose_method')); return; }
      try { if (chosen.handler !== 'terminal_external') store?.setItem('pos.lastTender', chosen.code); } catch { /* ei tallennusta */ }
      if (chosen.handler === 'terminal_external') { await payExternal(); return; }
      if (chosen.handler === 'sumup') {
        await reloadReaders();
        su.noDefault = !su.reader;
        if (!su.reader) { payError = t('su_no_default'); payOpen = true; toast(payError, 'err'); return; }
      }
      if (chosen.handler === 'checkoutx' && !cx.terminal) { payError = t('cx_no_terminal'); payOpen = true; toast(payError, 'err'); return; }
      let mailTo = null;
      let receiptTo = null;
      if (chosen.handler === 'payment_link') {
        mailTo = String(email || '').trim();
        if (!mailTo) { payError = t('email_required'); payOpen = true; toast(payError, 'err'); return; }
        if (!validEmail(mailTo)) { payError = t('email_invalid'); payOpen = true; toast(payError, 'err'); return; }
        receiptTo = mailTo;
      } else if (chosen.handler === 'sumup') {
        const raw = String(email || '').trim();
        if (raw && !validEmail(raw)) { payError = t('email_invalid'); payOpen = true; toast(payError, 'err'); return; }
        receiptTo = raw || null;
      }
      payError = '';
      draw();
      const items = checkoutItems(cart, getLang());
      // Asiakkaalle lähtevä viesti pysyy suomenkielisenä riippumatta hallinnan kielestä (maksuvirta ennallaan).
      const res = await rpc('admin_pos_checkout', { p_items: items, p_locale: 'fi', p_email: mailTo });
      order = res;
      if (saleMismatch(res)) {
        const serverTotal = Number(res.total);
        await voidOpen();
        payError = `${t('sale_mismatch')} (${money(serverTotal)} / ${money(cartTotal(cart))})`;
        payOpen = true;
        toast(payError, 'err');
        return;
      }
      phase = 'paying';
      try {
        if (chosen.handler === 'payment_link') {
          await rpc('admin_pos_set_receipt_email', { p_order_id: res.order_id, p_email: receiptTo });
          const link = await rpc('admin_pos_send_link', { p_order_id: res.order_id, p_email: mailTo });
          const url = joinUrl(modes.site_base_url, link.link_path);
          payInfo = { kind: 'link', url, amount: link.amount };
          mail = { status: link.outbox_status || 'pending', masked_to: link.masked_to || null, attempts: null, max_attempts: null, sent_at: null, last_error: null };
          mailError = '';
          if (MOCK() && new URLSearchParams(location.search).get('mocklink') !== 'wait') await rpc('admin_pos_mock_tender', { p_order_id: res.order_id });   // ?mocklink=wait: linkki jää maksamatta (demo)
          watch(res.order_id);
        } else if (chosen.handler === 'payment_link_qr') {
          // booking_370: pelkkä QR-koodi. Ei asiakasta, ei sähköpostia, ei outbox-riviä.
          const link = await rpc('admin_pos_link_qr', { p_order_id: res.order_id });
          const url = joinUrl(modes.site_base_url, link.link_path);
          payInfo = { kind: 'link', qrOnly: true, url, amount: link.amount };
          mail = null; mailError = '';
          if (MOCK() && new URLSearchParams(location.search).get('mocklink') !== 'wait') await rpc('admin_pos_mock_tender', { p_order_id: res.order_id });
          watch(res.order_id);
        } else if (chosen.handler === 'checkoutx') {
          await startCheckoutx(res.order_id);
        } else if (chosen.handler === 'sumup') {
          if (receiptTo) await rpc('admin_pos_set_receipt_email', { p_order_id: res.order_id, p_email: receiptTo });
          await startSumup(res.order_id);
        }
        payOpen = true;
      } catch (e) {
        if (chosen.handler === 'sumup') { if (e?.code) e.message = t(suErrorKey(e.code)); payInfo = null; }
        if (chosen.handler === 'checkoutx') { cx.configureLink = e?.details?.configure_link || null; if (e?.code) e.message = t(cxErrorKey(e.code)); payInfo = null; }
        await voidOpen();
        phase = 'cart';
        payInfo = null;
        order = null;
        stopPoll();
        showPayError(e);
      }
    } catch (e) {
      showPayError(e);
    } finally {
      busy = false;
      draw();
    }
  }

  // booking_370: "Maksettu erillisellä päätteellä". Ei veloita korttia eikä lähetä viestiä. Vahvistus ensin; tilaus luodaan ja kirjataan maksetuksi vasta vahvistuksen jälkeen.
  async function payExternal() {
    const total = cartTotal(cart);
    const ok = await confirmAsk([t('ext_confirm_body'), `${t('ext_confirm_amount')}: ${money(total)}`], { title: t('ext_confirm_title'), yes: t('ext_confirm_yes'), no: t('ext_confirm_no'), testid: 'pos-ext-confirm' });
    if (!ok) return;
    payError = '';
    let created = null;
    try {
      created = await rpc('admin_pos_checkout', { p_items: checkoutItems(cart, getLang()), p_locale: 'fi', p_email: null });
      if (saleMismatch(created)) throw Object.assign(new Error(`${t('sale_mismatch')} (${money(Number(created.total))} / ${money(total)})`), { code: 'sale_mismatch' });
      const done = await rpc('admin_pos_mark_paid_terminal', { p_order_id: created.order_id, p_amount: created.total, p_reference: String(extRef || '').trim() || null });
      order = created;
      phase = 'paid';
      payInfo = { kind: 'external', receipt: done?.receipt_no ? { receipt_no: done.receipt_no, token: done.receipt_token } : null, order_no: created.order_no };
      cart = [];
      extRef = '';
      payOpen = true;
      try { receiptMail = await rpc('admin_pos_receipt_status', { p_order_id: created.order_id }); } catch { receiptMail = null; }
      toast(t('ext_done'));
    } catch (e) {
      // Kirjaus ei onnistunut: avoin kassatilaus perutaan, jotta mitään ei jää puolittain maksetuksi.
      if (created?.order_id) { try { await rpc('admin_pos_void', { p_order_id: created.order_id }); } catch { /* tila näytetään alla */ } }
      order = null; phase = 'cart'; payInfo = null;
      const key = externalErrorKey(e);
      payError = key ? t(key) : payErrText(e);
      payOpen = true;
      toast(created?.order_id && e?.code !== 'sale_mismatch' ? t('ext_failed') : payError, 'err');
    }
  }

  function externalBox() {
    if (!(tender === EXT_CODE && phase === 'cart')) return null;
    return h('div', { class: 'fld pos-external', 'data-testid': 'pos-external' },
      h('p', { class: 'muted', 'data-testid': 'pos-ext-help', text: t('ext_help') }),
      h('label', { for: 'pos-ext-ref', text: t('ext_reference') }),
      h('input', { id: 'pos-ext-ref', type: 'text', maxlength: '120', autocomplete: 'off', 'data-testid': 'pos-ext-ref', value: extRef, 'aria-describedby': 'pos-ext-ref-help', oninput: (e) => { extRef = e.target.value; } }),
      h('small', { id: 'pos-ext-ref-help', class: 'muted', text: t('ext_reference_help') }));
  }

  async function startCheckoutx(orderId) {
    cx.state = null; cx.failure = null;
    const r = await fn('checkoutx-pos', { action: 'start', order_id: orderId, terminal_id: cx.terminal.terminal_id, return: 'chrome' });
    payInfo = { kind: 'checkoutx', payment_id: r.payment_id, deep_link: r.deep_link, configure_link: r.configure_link || null, amount: r.amount, simulated: r.simulated === true };
    cx.configureLink = r.configure_link || null;
    savePending(store, { order_id: orderId, payment_id: r.payment_id });
    openAppLink(r.deep_link);
    watch(orderId);
  }

  async function retryCheckoutx() {
    if (busy || !order || phase !== 'paying') return;
    busy = true; payError = ''; draw();
    try { await startCheckoutx(order.order_id); }
    catch (e) { payError = e?.code ? t(cxErrorKey(e.code)) : errMsg(e); cx.configureLink = e?.details?.configure_link || cx.configureLink; toast(payError, 'err'); }
    finally { busy = false; draw(); }
  }

  async function startSumup(orderId) {
    su.state = null;
    const r = await fn('sumup-pos', { action: 'start', order_id: orderId, reader_id: su.reader.reader_id });
    payInfo = { kind: 'sumup', payment_id: r.payment_id, amount: r.amount, simulated: r.simulated === true };
    suSavePending(store, { order_id: orderId, payment_id: r.payment_id });
    watch(orderId);
  }

  async function retrySumup() {
    if (busy || !order || phase !== 'paying') return;
    busy = true; payError = ''; draw();
    try { await startSumup(order.order_id); }
    catch (e) { payError = e?.code ? t(suErrorKey(e.code)) : errMsg(e); toast(payError, 'err'); }
    finally { busy = false; draw(); }
  }

  async function reloadReaders() {
    try {
      const st = await rpc('admin_get_sumup_status');
      su.readers = Array.isArray(st?.readers) ? st.readers : su.readers;
      su.simulated = st?.simulated === true;
    } catch { /* käytetään viimeksi ladattua listaa */ }
    su.reader = defaultReader(su.readers);
  }

  // Ei oletuslukijaa: selkeä ohje Asetuksiin (settings.edit) tai ylläpitäjälle.
  function sumupNoDefault() {
    if (tender !== 'sumup' || phase !== 'cart' || !su.noDefault) return null;
    return ctx.can('settings.edit')
      ? h('a', { class: 'btn ghost', href: '#/asetukset/maksut', 'data-testid': 'pos-su-open-settings', text: t('su_open_settings') })
      : h('p', { class: 'muted', 'data-testid': 'pos-su-ask-admin', text: t('su_pair_admin') });
  }

  // Välilehti saattoi latautua uudelleen lukijan odottaessa korttia: kesken jäänyt maksu jatkuu.
  async function restoreSumup() {
    if (!suEnabled(modes)) return;
    const p = suReadPending(store);
    if (!p) return;
    try {
      const st = await rpc('admin_pos_status', { p_order_id: p.order_id });
      if (st?.status !== 'pending' || !['unpaid', 'pending'].includes(st?.payment_status)) { suClearPending(store); return; }
      order = { order_id: st.order_id, order_no: st.order_no, total: st.total };
      phase = 'paying';
      payInfo = { kind: 'sumup', payment_id: p.payment_id };
      payOpen = true;
      watch(st.order_id);
    } catch { suClearPending(store); }
  }

  async function registerPhone() {
    if (busy) return;
    busy = true; payError = ''; draw();
    try {
      const r = await fn('checkoutx-pos', { action: 'register_start', return: 'chrome' });
      cx.reg = { code: r.registration_code, until: Date.now() + CX_REGISTER_TTL_MS };
      openAppLink(r.deep_link);
      stopRegister();
      const check = async () => {
        if (!cx.reg || !root.isConnected) { stopRegister(); return; }
        if (Date.now() > cx.reg.until) { stopRegister(); cx.reg = null; payError = t('cx_register_expired'); draw(); return; }
        try {
          const c = await fn('checkoutx-pos', { action: 'register_check', registration_code: cx.reg.code, label: cx.regLabel || t('cx_phone') });
          if (c?.registered) {
            stopRegister(); cx.reg = null;
            cx.terminal = saveTerminal(store, { terminal_id: c.terminal_id, label: c.label || cx.regLabel });
            try { const st = await rpc('admin_get_checkoutx_status'); cx.terminals = Array.isArray(st?.terminals) ? st.terminals : cx.terminals; } catch { /* lista päivittyy seuraavalla latauksella */ }
            toast(t('cx_register_done'));
            draw();
          }
        } catch { /* seuraava kysely */ }
      };
      cx.regTimer = setInterval(check, 3000);
    } catch (e) {
      payError = e?.code ? t(cxErrorKey(e.code)) : errMsg(e);
      toast(payError, 'err');
    } finally { busy = false; draw(); }
  }

  function checkoutxBox() {
    if (tender !== 'checkoutx' || phase !== 'cart') return null;
    const box = h('div', { class: 'fld pos-cx', 'data-testid': 'pos-cx' });
    box.append(h('p', { class: 'muted', 'data-testid': 'pos-cx-test-note', text: t(cx.simulated ? 'cx_simulated' : 'cx_test_note') }));
    if (cx.terminals.length) {
      const sel = h('select', {
        'data-testid': 'pos-cx-terminal', 'aria-label': t('cx_pick'),
        onchange: (e) => {
          const row = cx.terminals.find((x) => x.terminal_id === e.target.value);
          cx.terminal = row ? saveTerminal(store, row) : null;
          draw();
        },
      }, h('option', { value: '', text: t('cx_pick') }),
      ...cx.terminals.map((x) => h('option', { value: x.terminal_id, text: x.label || x.terminal_id, selected: cx.terminal?.terminal_id === x.terminal_id || null })));
      box.append(h('label', { class: 'fld' }, h('span', { text: t('cx_phone') }), sel));
    }
    if (!cx.terminal) box.append(h('p', { 'data-testid': 'pos-cx-no-terminal', text: t('cx_no_terminal') }));
    if (ctx.can('settings.edit')) {
      if (cx.reg) box.append(h('p', { role: 'status', 'data-testid': 'pos-cx-register-wait', text: t('cx_register_wait') }));
      const label = h('input', { type: 'text', maxlength: '60', value: cx.regLabel, 'data-testid': 'pos-cx-label' });
      label.addEventListener('input', () => { cx.regLabel = String(label.value || ''); });
      box.append(h('label', { class: 'fld' }, h('span', { text: t('cx_register_label') }), label),
        h('button', { type: 'button', class: 'btn', 'data-testid': 'pos-cx-register', text: t('cx_register'), disabled: busy || null, onclick: () => registerPhone() }));
    } else if (!cx.terminal) {
      box.append(h('p', { class: 'muted', text: t('cx_register_admin') }));
    }
    if (cx.configureLink) {
      box.append(h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-cx-configure', text: t('cx_configure'), onclick: () => openAppLink(cx.configureLink) }));
    }
    return box;
  }

  // Selain saattoi pudottaa välilehden CheckoutX:n ollessa edessä: kesken jäänyt maksu jatkuu (Surfboardin ohje).
  async function restoreCheckoutx() {
    if (!CX_VISIBLE || !cxEnabled(modes)) return;
    const p = readPending(store);
    if (!p) return;
    try {
      const st = await rpc('admin_pos_status', { p_order_id: p.order_id });
      if (st?.status !== 'pending' || !['unpaid', 'pending'].includes(st?.payment_status)) { clearPending(store); return; }
      order = { order_id: st.order_id, order_no: st.order_no, total: st.total };
      phase = 'paying';
      payInfo = { kind: 'checkoutx', payment_id: p.payment_id, deep_link: null };
      payOpen = true;
      watch(st.order_id);
    } catch { clearPending(store); }
  }

  function nextCustomer() {
    cx.state = null; cx.failure = null; clearPending(store); su.state = null; suClearPending(store);
    order = null; phase = 'cart'; payInfo = null; cart = [];
    email = ''; extRef = ''; mail = null; mailError = ''; receiptMail = null; receiptMailError = '';
    stopSuggest();
    payOpen = false; returnFocus = null; modalWasOpen = false;
    stopPoll();
    draw();
  }

  async function resend() {
    if (busy || !order || phase !== 'paying') return;
    busy = true;
    mailError = '';
    draw();
    try {
      const link = await rpc('admin_pos_send_link', { p_order_id: order.order_id, p_email: String(email || '').trim(), p_resend: true });
      mail = { ...(mail || {}), status: link.outbox_status || 'pending', masked_to: link.masked_to || mail?.masked_to || null };
    } catch (e) {
      mailError = errMsg(e);
      toast(mailError, 'err');
    } finally {
      busy = false;
      draw();
    }
  }

  function mailLabel(status) {
    if (status === 'sent') return t('mail_sent');
    if (status === 'dry_run') return t('mail_dry_run');
    if (status === 'failed' || status === 'dead') return t('mail_failed');
    if (status === 'skipped') return t('mail_off');
    return t('mail_pending');
  }

  async function sendReceiptEmail() {
    if (busy || !order || phase !== 'paid') return;
    const raw = String(email || '').trim();
    if (!raw || !validEmail(raw)) { receiptMailError = t('email_invalid'); payOpen = true; toast(receiptMailError, 'err'); draw(); return; }
    busy = true;
    receiptMailError = '';
    draw();
    try {
      await rpc('admin_pos_set_receipt_email', { p_order_id: order.order_id, p_email: raw });
      try { receiptMail = await rpc('admin_pos_receipt_status', { p_order_id: order.order_id }); } catch { /* osoite tallennettiin */ }
      toast(t('receipt_queued'));
    } catch (e) {
      receiptMailError = errMsg(e);
      toast(receiptMailError, 'err');
    } finally {
      busy = false;
      draw();
    }
  }

  function receiptBox() {
    if (phase !== 'paid') return null;
    const box = h('div', { class: 'fld pos-receipt-mail', 'data-testid': 'pos-receipt-mail' });
    if (receiptMail?.receipt_email_set && receiptMail.masked_to) {
      box.append(h('p', { 'data-testid': 'pos-receipt-to', text: `${t('receipt_sent_to')} ${receiptMail.masked_to}` }));
    }
    if (receiptMail?.status) {
      box.append(h('p', { 'data-testid': 'pos-receipt-status', text: mailLabel(receiptMail.status) }));
      if (receiptMail.sent_at) box.append(h('p', { 'data-testid': 'pos-receipt-sent-at', class: 'muted', text: String(receiptMail.sent_at) }));
      if (receiptMail.receipt_no) box.append(h('p', { 'data-testid': 'pos-receipt-no', text: receiptMail.receipt_no }));
      if (receiptMail.last_error && ['failed', 'dead'].includes(receiptMail.status)) {
        box.append(h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-receipt-error', text: receiptMail.last_error }));
      }
    }
    const inp = h('input', {
      type: 'email', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      value: email, 'data-testid': 'pos-receipt-send-email', 'aria-label': t('receipt_email'),
      oninput: (e) => { email = String(e.target.value || ''); },
    });
    box.append(
      h('label', { class: 'fld' }, h('span', { text: t('receipt_email') }), inp),
      receiptMailError ? h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-receipt-send-error', text: receiptMailError }) : null,
      h('button', {
        type: 'button', class: 'btn', 'data-testid': 'pos-receipt-send',
        text: busy ? t('wait') : t('receipt_send'), disabled: busy || null,
        onclick: () => sendReceiptEmail(),
      }),
    );
    return box;
  }

  function methodBox() {
    const box = h('div', { class: 'pos-methods', role: 'radiogroup', 'aria-label': t('method'), 'data-testid': 'pos-methods' });
    for (const m of tenders) {
      const available = tenderAvailable(m, modes);
      const on = available && phase === 'cart';
      const label = m.handler === 'payment_link' ? t('method_link') : m.handler === 'checkoutx' ? t('method_checkoutx') : m.handler === 'sumup' ? t('method_sumup') : m.handler === 'payment_link_qr' ? t('method_link_qr') : m.handler === 'terminal_external' ? t('method_external') : m.code;
      box.append(h('label', { class: 'pos-method' + (available ? '' : ' is-off') },
        h('input', { type: 'radio', name: 'tender', value: m.code, disabled: !on || null, checked: tender === m.code || null, onchange: () => { tender = m.code; tenderChosenByUser = true; payError = ''; su.noDefault = false; draw(); } }),
        h('span', { text: label }),
        !available && m.handler === 'payment_link' ? h('small', { text: t('vismapay_off'), 'data-testid': 'pos-vismapay-off' }) : null));
    }
    return box;
  }

  function emailBox() {
    const forLink = tender === 'payment_link' && phase === 'cart';
    const forSumup = tender === 'sumup' && phase === 'cart';
    if (!forLink && !forSumup) return null;
    const gen = ++suggest.gen;
    clearTimeout(suggest.timer);
    suggest.timer = null;
    suggest.items = [];
    suggest.hi = -1;
    const list = h('ul', {
      id: 'pos-customer-list', class: 'pos-suggest', role: 'listbox', hidden: true,
      'aria-label': t('customer_list'),
    });
    const inp = h('input', {
      id: 'pos-customer-input', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
      role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'pos-customer-list',
      'aria-labelledby': 'pos-customer-label', 'aria-describedby': 'pos-customer-hint',
      value: email, 'data-testid': 'pos-email',
    });

    function paint(hits) {
      suggest.items = hits;
      suggest.hi = -1;
      if (!hits.length) { closeCustomerList(); return; }
      list.hidden = false;
      list.removeAttribute('hidden');
      inp.setAttribute('aria-expanded', 'true');
      inp.removeAttribute('aria-activedescendant');
      list.replaceChildren(...hits.map((hit, i) => {
        const id = `pos-cust-opt-${i}`;
        const label = hit.name ? `${hit.name}, ${hit.email}` : hit.email;
        return h('li', { role: 'presentation' }, h('button', {
          type: 'button', id, role: 'option', class: 'pos-hit', 'aria-selected': 'false', 'aria-label': label,
          'data-testid': 'pos-customer-hit',
          onmousedown: (e) => { e.preventDefault(); choose(hit); },
          onclick: () => choose(hit),
        }, h('span', { text: hit.name || hit.email }), hit.name ? h('small', { text: hit.email }) : null));
      }));
    }

    function mark() {
      const buttons = [...list.querySelectorAll('[role="option"]')];
      buttons.forEach((b, i) => {
        const on = i === suggest.hi;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) inp.setAttribute('aria-activedescendant', b.id || b.getAttribute('id'));
      });
      if (suggest.hi < 0) inp.removeAttribute('aria-activedescendant');
      if (suggest.hi >= 0 && buttons[suggest.hi]?.scrollIntoView) buttons[suggest.hi].scrollIntoView({ block: 'nearest' });
    }

    function choose(hit) {
      email = hit.email;
      inp.value = hit.email;
      closeCustomerList();
    }

    async function load(q, my) {
      let rows = [];
      try { rows = await searchCustomers(q, rpc); } catch { rows = []; }
      if (!Array.isArray(rows)) rows = [];
      if (my !== suggest.req || gen !== suggest.gen || !list.isConnected) return;
      if (String(inp.value || '').trim() !== q) return;
      paint(posCustomerHits(rows, 8));
    }

    function schedule() {
      const q = String(inp.value || '').trim();
      clearTimeout(suggest.timer);
      const my = ++suggest.req;
      if (q.length < 2) { closeCustomerList(); return; }
      suggest.timer = setTimeout(() => { void load(q, my); }, 250);
    }

    inp.addEventListener('input', () => { email = String(inp.value || ''); schedule(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!customerListOpen()) {
          if (e.key === 'ArrowDown') schedule();
          return;
        }
        e.preventDefault?.();
        const n = suggest.items.length;
        if (!n) return;
        suggest.hi = e.key === 'ArrowDown' ? (suggest.hi + 1) % n : (suggest.hi <= 0 ? n - 1 : suggest.hi - 1);
        mark();
        return;
      }
      if (e.key === 'Enter' && customerListOpen() && suggest.hi >= 0 && suggest.items[suggest.hi]) {
        e.preventDefault?.();
        choose(suggest.items[suggest.hi]);
        return;
      }
      if (e.key === 'Escape' && customerListOpen()) {
        e.preventDefault?.();
        e.stopPropagation?.();
        closeCustomerList();
      }
    });
    inp.addEventListener('blur', () => {
      setTimeout(() => {
        if (!list.isConnected) return;
        const active = document.activeElement;
        if (active && list.contains(active)) return;
        if (customerListOpen()) closeCustomerList();
      }, 200);
    });

    return h('div', { class: 'fld pos-customer', 'data-testid': forSumup ? 'pos-receipt-email' : 'pos-customer' },
      h('label', { id: 'pos-customer-label', for: 'pos-customer-input', text: forSumup ? t('receipt_email') : t('customer') }),
      inp,
      list,
      h('small', { id: 'pos-customer-hint', class: 'muted', text: forSumup ? t('receipt_email_help') : t('customer_help') }));
  }

  function statusBlock() {
    const box = h('div', { class: 'pos-status', 'data-testid': 'pos-status' });
    if (phase === 'paying' && payInfo?.kind === 'link') {
      if (payInfo.qrOnly) box.append(h('p', { class: 'muted', 'data-testid': 'pos-link-qr-help', text: t('link_qr_help') }));
      if (!payInfo.qrOnly) box.append(h('p', { 'data-testid': 'pos-mail', text: mailLabel(mail?.status) }));
      if (!payInfo.qrOnly && mail?.masked_to) box.append(h('p', { 'data-testid': 'pos-mail-to', text: `${t('link_sent_to')} ${mail.masked_to}` }));
      if (!payInfo.qrOnly && mailError) box.append(h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-mail-error', text: mailError }));
      if (!payInfo.qrOnly && ['failed', 'dead', 'skipped'].includes(mail?.status)) {
        box.append(h('button', {
          type: 'button', class: 'btn', 'data-testid': 'pos-mail-resend',
          text: t('mail_resend'), disabled: busy || null, onclick: () => resend(),
        }));
      }
      if (payInfo.url) box.append(h('p', { class: 'muted', text: t('link_help') }), h('p', { class: 'pos-url', text: payInfo.url }), qrSvgElement(payInfo.url, { size: payInfo.qrOnly ? 260 : 220, label: payInfo.qrOnly ? t('method_link_qr') : t('method_link') }));
      box.append(h('p', { class: 'muted', 'data-testid': 'pos-link-valid', text: t('link_valid_help') }),
        h('div', { class: 'pos-link-actions' },
          h('button', { type: 'button', class: 'btn primary', 'data-testid': 'pos-link-new', text: t('link_new_sale'), disabled: busy || null, onclick: () => { releaseLink(); payOpen = false; draw(); } }),
          linkCancelAsk ? null : h('button', { type: 'button', class: 'btn danger', 'data-testid': 'pos-link-cancel', text: t('link_cancel'), disabled: busy || null, onclick: () => { linkCancelAsk = true; draw(); } })));
      if (linkCancelAsk) {
        box.append(h('div', { class: 'pos-link-confirm', role: 'group', 'aria-labelledby': 'pos-link-confirm-q', 'data-testid': 'pos-link-confirm' },
          h('p', { id: 'pos-link-confirm-q', role: 'alert', text: t('link_cancel_confirm') }),
          h('button', { type: 'button', class: 'btn danger', 'data-testid': 'pos-link-cancel-yes', text: busy ? t('wait') : t('link_cancel_yes'), disabled: busy || null, onclick: () => cancelLinkOrder() }),
          h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-link-cancel-no', text: t('link_cancel_no'), disabled: busy || null, onclick: () => { linkCancelAsk = false; draw(); } })));
      }
    }
    if (phase === 'paying' && payInfo?.kind === 'checkoutx') {
      if (cx.state === 'failed' || cx.state === 'cancelled') {
        box.append(h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-cx-failed', text: t(cx.state === 'failed' ? 'cx_failed' : 'cx_cancelled') + (cx.failure ? ` (${cx.failure})` : '') }));
        if (payError) box.append(h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-pay-error', text: payError }));
        box.append(
          h('button', { type: 'button', class: 'btn primary', 'data-testid': 'pos-cx-retry', text: busy ? t('wait') : t('cx_retry'), disabled: busy || null, onclick: () => retryCheckoutx() }),
          h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-cx-cancel', text: t('cx_cancel'), disabled: busy || null, onclick: () => voidOpen().then(() => { payOpen = true; draw(); }) }));
        if (cx.configureLink) box.append(h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-cx-configure', text: t('cx_configure'), onclick: () => openAppLink(cx.configureLink) }));
        return box;
      }
      if (payInfo.simulated) box.append(h('p', { class: 'muted', 'data-testid': 'pos-cx-simulated', text: t('cx_simulated') }));
      box.append(h('p', { class: 'muted', 'data-testid': 'pos-cx-help', text: t('cx_waiting_help') }),
        payInfo.deep_link ? h('button', { type: 'button', class: 'btn primary', 'data-testid': 'pos-cx-open', text: t('cx_open'), onclick: () => openAppLink(payInfo.deep_link) }) : null,
        h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-cx-cancel', text: t('cx_cancel'), disabled: busy || null, onclick: () => voidOpen().then(() => { payOpen = true; draw(); }) }));
    }
    if (phase === 'paying' && payInfo?.kind === 'sumup') {
      if (su.state === 'failed' || su.state === 'cancelled') {
        box.append(h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-su-failed', 'data-state': su.state, text: t(su.state === 'failed' ? 'su_failed' : 'su_cancelled') }));
        if (payError) box.append(h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-pay-error', text: payError }));
        box.append(
          h('button', { type: 'button', class: 'btn primary', 'data-testid': 'pos-su-retry', text: busy ? t('wait') : t('su_retry'), disabled: busy || null, onclick: () => retrySumup() }),
          h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-su-cancel', text: t('su_cancel'), disabled: busy || null, onclick: () => voidOpen().then(() => { payOpen = true; draw(); }) }));
        return box;
      }
      if (payInfo.simulated) box.append(h('p', { class: 'muted', 'data-testid': 'pos-su-simulated', text: t('su_simulated') }));
      box.append(h('p', { class: 'muted', 'data-testid': 'pos-su-help', text: t('su_waiting_help') }),
        h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-su-cancel', text: t('su_cancel'), disabled: busy || null, onclick: () => voidOpen().then(() => { payOpen = true; draw(); }) }));
    }
    if (phase === 'paying') box.append(h('p', { text: t('waiting') }));
    if (phase === 'paid') {
      box.append(h('div', { class: 'pos-paid', 'data-testid': 'pos-paid-dialog' },
        h('p', { text: t('paid') }),
        payInfo?.receipt ? h('p', { text: payInfo.receipt.receipt_no || '' }) : null,
        receiptBox(),
        h('button', { type: 'button', class: 'btn primary pos-pay', 'data-testid': 'pos-next-dialog', text: t('next'), onclick: () => nextCustomer() })));
    }
    return box;
  }

  function payDialog() {
    const total = cartTotal(cart);
    const shown = money(order && phase !== 'cart' ? order.total : total);
    const dialog = h('div', {
      id: 'pos-pay-dialog',
      class: 'pos-dialog',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'pos-pay-title',
      tabindex: '-1',
      'data-testid': 'pos-pay-dialog',
    },
      h('div', { class: 'pos-dialog-head' },
        h('h2', { id: 'pos-pay-title', text: t('pay_title') }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('close'), 'data-testid': 'pos-pay-close', onclick: () => closePay() }, icon('close', 22))),
      h('p', { class: 'pos-total-label', text: t('amount') }),
      h('p', { class: 'pos-amount', 'data-testid': 'pos-amount', text: shown }));
    const bd = breakdownBlock();
    if (bd) dialog.append(bd);
    if (phase !== 'paid') {
      dialog.append(h('h2', { text: t('method') }));
      dialog.append(methodBox());
      const mailField = emailBox();
      if (mailField) dialog.append(mailField);
      const cxField = checkoutxBox();
      if (cxField) dialog.append(cxField);
      const extField = externalBox();
      if (extField) dialog.append(extField);
    }
    if (phase === 'cart') {
      dialog.append(h('p', { class: 'muted pos-legal', text: t('pay_legal') }));
      if (payError) dialog.append(h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-pay-error', text: payError }));
      const suHint = sumupNoDefault();
      if (suHint) dialog.append(suHint);
      dialog.append(h('button', {
        type: 'button', class: 'btn primary pos-pay', 'data-testid': 'pos-confirm',
        text: busy ? t('wait') : (tender === EXT_CODE ? t('ext_button') : t('confirm')),
        disabled: busy || null,
        onclick: () => pay().catch((e) => toast(errMsg(e), 'err')),
      }));
    } else dialog.append(statusBlock());
    const overlay = h('div', { id: 'pos-pay-overlay', class: 'pos-overlay', 'data-testid': 'pos-pay-overlay' }, dialog);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closePay(); });
    return overlay;
  }

  // ---- HALL-KASSA-02 / booking_392: myynnin haku ja valintapaneeli ----
  const saleItem = (c) => {
    const full = allProducts.find((x) => Number(x.id) === Number(c.product_id)) || { id: c.product_id, name: c.name, name_en: c.name_en, price: c.price, price_type: 'per_unit', vat_rate: c.vat_rate, active: true, category: c.category, config: { age_restricted: c.age_restricted }, variants: [] };
    return { product_id: Number(c.product_id), name: full.name, name_fi: full.name, name_en: full.name_en || null, price: Number(full.price), price_type: full.price_type || 'per_unit', vat_rate: full.vat_rate, age_restricted: !!full.config?.age_restricted, pos: true, sellable: true, product: full };
  };

  // Hallittu lisäys koriin: kuten pikapainikkeet (lähetetty linkki vapautetaan, avoin maksu perutaan ensin).
  function withCartChange(go) {
    if (releaseLink()) go();
    else if (phase === 'paying') voidOpen().then(go);
    else go();
  }

  // Pikapainike: yksinkertainen kappaletuote menee suoraan koriin; henkilö-, tunti- ja vaihtoehtohintainen avaa paneelin.
  function pickCatalog(c) {
    const it = saleItem(c);
    if (needsSalePanel(it)) { openSalePanel(it); return; }
    withCartChange(() => { cart = cartAdd(cart, c); draw(); });
  }

  function clearSale() { sale.q = ''; sale.hi = -1; sale.opts = []; }

  function openCustom(text) {
    clearSale();
    sp = null;
    customOpen = true;
    customError = '';
    customForm = { ...customForm, description: String(text || '') };
    draw();
    queueMicrotask(() => {
      const el = document.getElementById(text ? 'pos-custom-price' : 'pos-custom-description');
      el?.scrollIntoView?.({ block: 'center' });
      el?.focus?.();
    });
  }

  function chooseSale(opt, { keyboard = false } = {}) {
    if (!opt) return;
    if (opt.type === 'custom') { openCustom(opt.text); return; }
    const it = opt.item;
    clearSale();
    sale.focus = keyboard;
    openSalePanel(it);
  }

  function openSalePanel(it) {
    sp = { item: it, persons: null, hours: null, variantId: null, node: null };
    draw();
    queueMicrotask(() => { sp?.node?.scrollIntoView?.({ block: 'nearest' }); document.getElementById(it.sellable ? 'pos-sale-focus' : 'pos-sale-variable-go')?.focus?.(); });
  }

  function closeSalePanel() { sp = null; draw(); }

  function saleBox() {
    const results = () => searchSaleProducts({ products: allProducts, catalog, lang: getLang() }, sale.q);
    const list = h('ul', { id: 'pos-sale-list', class: 'pos-suggest pos-sale-list', role: 'listbox', 'aria-label': t('sale_results'), 'data-testid': 'pos-sale-list', hidden: true });
    const inp = h('input', {
      id: 'pos-sale-input', type: 'text', inputmode: 'search', class: 'pos-sale-input', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search',
      role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'pos-sale-list', 'aria-label': t('sale_search'),
      placeholder: t('sale_placeholder'), value: sale.q, 'data-testid': 'pos-sale-input',
    });
    const clear = h('button', { type: 'button', class: 'btn ghost pos-sale-clear', 'aria-label': t('sale_clear'), 'data-testid': 'pos-sale-clear', hidden: true,
      onclick: () => { clearSale(); paint(); inp.value = ''; inp.focus?.(); } }, icon('close', 20));

    function mark() {
      const buttons = [...list.querySelectorAll('[role="option"]')];
      buttons.forEach((b, i) => b.setAttribute('aria-selected', i === sale.hi ? 'true' : 'false'));
      if (sale.hi >= 0 && buttons[sale.hi]) { inp.setAttribute('aria-activedescendant', buttons[sale.hi].id || buttons[sale.hi].getAttribute('id')); buttons[sale.hi].scrollIntoView?.({ block: 'nearest' }); }
      else inp.removeAttribute('aria-activedescendant');
    }

    function paint() {
      sale.opts = saleOptions(results(), sale.q);
      clear.hidden = !sale.q;
      if (!sale.q) clear.setAttribute('hidden', ''); else clear.removeAttribute('hidden');
      if (!sale.opts.length) {
        list.hidden = true; list.setAttribute('hidden', ''); list.replaceChildren();
        inp.setAttribute('aria-expanded', 'false'); inp.removeAttribute('aria-activedescendant');
        return;
      }
      list.hidden = false; list.removeAttribute('hidden');
      inp.setAttribute('aria-expanded', 'true');
      const nProducts = sale.opts.filter((o) => o.type === 'product').length;
      list.replaceChildren(...sale.opts.map((o, i) => {
        const id = `pos-sale-opt-${i}`;
        if (o.type === 'custom') {
          return h('li', { role: 'presentation' }, h('button', {
            type: 'button', id, role: 'option', class: 'pos-hit pos-sale-hit pos-sale-custom', 'aria-selected': 'false', 'data-testid': 'pos-sale-custom',
            onclick: () => chooseSale(o),
          }, h('span', { class: 'pos-sale-name' }, h('strong', { text: t('sale_custom') }), ' ', h('span', { text: `”${o.text}”` })),
          !nProducts ? h('small', { class: 'muted', text: t('sale_none') }) : null));
        }
        const it = o.item;
        const price = !it.sellable ? t('sale_variable') : (it.price_type === 'from' ? `${money(it.price)} →` : money(it.price));
        return h('li', { role: 'presentation' }, h('button', {
          type: 'button', id, role: 'option', class: 'pos-hit pos-sale-hit', 'aria-selected': 'false', 'data-testid': 'pos-sale-hit', 'data-product': String(it.product_id),
          onclick: () => chooseSale(o),
        }, h('span', { class: 'pos-sale-name' }, h('span', { text: it.name }),
          !it.pos && it.sellable ? h('small', { class: 'pos-sale-badge', text: t('unbooked') }) : null,
          it.age_restricted ? h('small', { class: 'pos-age', text: t('age') }) : null),
        h('strong', { class: 'pos-sale-price', text: price })));
      }));
      mark();
    }

    inp.addEventListener('input', () => { sale.q = String(inp.value || ''); sale.hi = -1; paint(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!sale.opts.length) return;
        e.preventDefault?.();
        sale.hi = moveHi(sale.hi, e.key === 'ArrowDown' ? 1 : -1, sale.opts.length);
        mark();
        return;
      }
      if (e.key === 'Enter') {
        const target = enterTarget(sale.opts, sale.hi);
        if (!target) return;
        e.preventDefault?.();
        chooseSale(target, { keyboard: true });
        return;
      }
      if (e.key === 'Escape' && sale.q) {
        e.preventDefault?.();
        e.stopPropagation?.();
        clearSale(); inp.value = ''; paint();
      }
    });
    paint();
    return h('div', { class: 'fld pos-sale', 'data-testid': 'pos-sale' },
      h('label', { for: 'pos-sale-input', text: t('sale_search') }),
      h('div', { class: 'pos-sale-row' }, inp, clear),
      list,
      h('small', { class: 'muted pos-sale-help', text: t('sale_help') }));
  }

  // Rivin nimi ja hintaerittely korissa.
  function lineName(r) {
    if (r.kind !== 'sale') return h('span', { class: 'grow', text: r.name });
    const detail = [pricingText(r.pricing, { lang: getLang(), fmt: money }), r.unbooked ? t('unbooked') : '', r.unbooked ? saleNote({ ...r, persons: null, hours: null, variant_label: '' }, getLang()) : ''].filter(Boolean).join(' · ');
    return h('span', { class: 'grow' }, r.name, detail ? h('small', { class: 'muted pos-line-note', 'data-testid': 'pos-line-note', text: detail }) : null);
  }

  // Palvelimen palauttama hinnoittelu (lines[].pricing) maksuikkunassa: näytetään, mitä palvelin laski.
  function breakdownBlock() {
    const rows = (order && phase !== 'cart' && Array.isArray(order.lines) ? order.lines : []).filter((l) => l && l.pricing);
    if (!rows.length) return null;
    return h('div', { class: 'pos-bd-wrap', 'data-testid': 'pos-breakdown' },
      h('p', { class: 'muted', text: t('sale_breakdown') }),
      h('ul', { class: 'pos-bd' }, ...rows.map((l) => h('li', { 'data-testid': 'pos-breakdown-line' },
        h('span', { text: l.name || l.product_name || '' }),
        h('strong', { text: money(l.line_total) }),
        h('small', { class: 'muted', text: pricingText(l.pricing, { lang: getLang(), fmt: money }) || `${l.quantity} × ${money(l.unit_price)}` })))));
  }

  // Valintapaneeli: luodaan kerran (ei piirretä joka näppäilyllä), jotta kenttien kohdistus säilyy.
  function salePanel() {
    if (!sp) return null;
    const b = sp;
    if (b.node) return b.node;   // sama paneeli säilyy uudelleenpiirroissa, jotta kirjoitetut kentät eivät katoa
    const it = b.item;
    const p = it.product;
    const today = todayHelsinki();
    const unbooked = !it.pos;
    const head = h('div', { class: 'pos-book-head' },
      h('h2', { id: 'pos-sale-title', text: `${t('sale_title')}: ${it.name}` }),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': t('sale_cancel'), 'data-testid': 'pos-sale-close', onclick: () => closeSalePanel() }, icon('close', 22)));
    if (!it.sellable) {
      // Muuttuva hinta: palvelin ei hinnoittele, käytetään vapaata riviä.
      const node = h('section', { class: 'card pos-book', role: 'group', 'aria-labelledby': 'pos-sale-title', 'data-testid': 'pos-sale-panel' }, head,
        h('p', { class: 'muted', 'data-testid': 'pos-sale-variable', text: t('sale_variable_help') }),
        h('div', { class: 'pos-book-actions' },
          h('button', { id: 'pos-sale-variable-go', type: 'button', class: 'btn primary', 'data-testid': 'pos-sale-variable-go', text: t('sale_variable_go'), onclick: () => openCustom(it.name_fi || it.name) }),
          h('button', { type: 'button', class: 'btn ghost', text: t('sale_cancel'), onclick: () => closeSalePanel() })));
      node.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault?.(); closeSalePanel(); } });
      b.node = node;
      return node;
    }
    const fields = h('div', { class: 'pos-book-fields' });
    const preview = h('div', { class: 'pos-book-preview', 'aria-live': 'polite', 'data-testid': 'pos-sale-preview' });
    const errBox = h('p', { id: 'pos-sale-error', class: 'err pos-book-error', role: 'alert', 'data-testid': 'pos-sale-error', hidden: true });
    const addBtn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'pos-sale-add', text: unbooked ? t('sale_add_unbooked') : t('sale_add'), onclick: () => addSale() });
    const showErr = (msg) => { errBox.textContent = msg || ''; errBox.hidden = !msg; };

    const parseHours = (raw) => {
      const v = String(raw ?? '').trim().replace(',', '.');
      if (!/^\d{1,2}([.]\d{1,2})?$/.test(v)) return null;
      const n = Number(v);
      return n > 0 && n <= 24 ? n : null;
    };
    const currentOpts = () => {
      const inp = saleInputs(p, today, b.variantId);
      return {
        inp,
        persons: inp.persons ? (b.persons ?? inp.personsDefault) : null,
        hours: inp.hours ? (b.hours ?? 1) : null,
      };
    };
    function paintPreview() {
      const o = currentOpts();
      const calc = priceCounter(p, { persons: o.persons, hours: o.hours, variantId: b.variantId }, today);
      preview.replaceChildren();
      if (!calc.ok) {
        const msg = calc.code === 'variant_required' ? t('sale_variant_required') : calc.message;
        preview.append(h('p', { class: 'muted', text: msg }));
        addBtn.disabled = true;
        return null;
      }
      addBtn.disabled = false;
      preview.append(h('p', { class: 'muted', text: t('sale_preview') }), h('strong', { 'data-testid': 'pos-sale-price', text: money(calc.pricing.package_price) }),
        h('p', { class: 'muted', 'data-testid': 'pos-sale-breakdown', text: pricingText(calc.pricing, { lang: getLang(), fmt: money }) }),
        h('p', { class: 'muted', text: t('sale_preview_note') }));
      return calc;
    }
    function paintFields() {
      const o = currentOpts();
      const kids = [];
      const act = (p.variants || []).filter((v) => v.active !== false && (!v.valid_to || String(v.valid_to) >= today));
      if (o.inp.variant) {
        if (o.inp.variantRequired) {
          const dow = new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
          const sorted = [...act].sort((x, y) => Number(!(!x.weekdays || !x.weekdays.length || x.weekdays.includes(dow))) - Number(!(!y.weekdays || !y.weekdays.length || y.weekdays.includes(dow))) || Number(x.id) - Number(y.id));
          const sel = h('select', { id: 'pos-sale-focus', 'data-testid': 'pos-sale-variant', 'aria-label': t('sale_variant'),
            onchange: (e) => { b.variantId = e.target.value ? Number(e.target.value) : null; b.persons = null; paintFields(); paintPreview(); showErr(''); } },
          h('option', { value: '', text: t('sale_variant_pick') }),
          ...sorted.map((v) => h('option', { value: String(v.id), selected: Number(b.variantId) === Number(v.id) ? '' : null, text: `${v.label} – ${money(v.price)}` })));
          kids.push(h('div', { class: 'fld' }, h('label', { class: 'fld-lab', for: 'pos-sale-focus', text: t('sale_variant') }), sel));
        } else if (act[0]) {
          kids.push(h('p', { class: 'muted', 'data-testid': 'pos-sale-variant-fixed', text: `${t('sale_variant')}: ${act[0].label} – ${money(act[0].price)}` }));
        }
      }
      if (o.inp.persons) {
        const st = stepper({ label: t('sale_persons'), value: o.persons, min: 1, max: 200, inputName: 'pos-sale-persons', size: 'lg', onChange: (n) => { b.persons = n; paintPreview(); showErr(''); } });
        if (!o.inp.variant || !o.inp.variantRequired) st.input.id = 'pos-sale-focus';
        kids.push(h('div', { class: 'fld', 'data-testid': 'pos-sale-persons' }, h('span', { class: 'fld-lab', text: t('sale_persons') }), st.node));
      }
      if (o.inp.hours) {
        kids.push(h('div', { class: 'fld' }, h('label', { class: 'fld-lab', for: 'pos-sale-focus', text: t('sale_hours') }),
          h('input', { id: 'pos-sale-focus', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'data-testid': 'pos-sale-hours', value: String(b.hours ?? 1).replace('.', ','),
            oninput: (e) => { const n = parseHours(e.target.value); b.hours = n; b.hoursBad = n == null; if (n != null) { paintPreview(); showErr(''); } else { addBtn.disabled = true; preview.replaceChildren(h('p', { class: 'err', text: t('sale_hours_invalid') })); } } })));
      }
      fields.replaceChildren(...kids);
    }
    function addSale() {
      showErr('');
      const o = currentOpts();
      if (o.inp.hours && (b.hoursBad || o.hours == null)) { showErr(t('sale_hours_invalid')); return; }
      const note = String(document.getElementById('pos-sale-note')?.value || '');
      const date = String(document.getElementById('pos-sale-date')?.value || '');
      const calc = priceCounter(p, { persons: o.persons, hours: o.hours, variantId: b.variantId }, today);
      if (!calc.ok) { showErr(calc.code === 'variant_required' ? t('sale_variant_required') : calc.message); return; }
      const draft = { persons: o.persons, hours: o.hours, price_variant_id: b.variantId, variant_label: calc.pricing.variant_label || '', date, note };
      if (unbooked) {
        const chk = checkUnbookedNote(note.trim());
        const full = chk.ok ? checkUnbookedNote(saleNote(draft, getLang())) : chk;
        if (!full.ok) { showErr(t(full.error === 'note_lt' ? 'sale_err_lt' : 'sale_err_len')); return; }
      }
      const res = cartAddSale(cart, { product: p, pos: it.pos, ...draft, quantity: 1 }, today);
      if (!res.ok) { showErr(saleErrorKey({ code: res.code }) ? t(saleErrorKey({ code: res.code })) : res.message); return; }
      sp = null;
      withCartChange(() => { cart = res.cart; showLines = true; draw(); });
    }
    paintFields();
    paintPreview();
    const node = h('section', { class: 'card pos-book', role: 'group', 'aria-labelledby': 'pos-sale-title', 'data-testid': 'pos-sale-panel' }, head,
      unbooked ? h('p', { class: 'muted', 'data-testid': 'pos-sale-help-unbooked', text: t('sale_unbooked_help') }) : null,
      fields, preview,
      unbooked ? h('div', { class: 'fld' }, h('label', { class: 'fld-lab', for: 'pos-sale-date', text: t('sale_day_opt') }), h('input', { type: 'date', id: 'pos-sale-date', 'data-testid': 'pos-sale-date', value: '' })) : null,
      unbooked ? h('div', { class: 'fld' }, h('label', { class: 'fld-lab', for: 'pos-sale-note', text: t('sale_note') }),
        h('input', { type: 'text', id: 'pos-sale-note', 'data-testid': 'pos-sale-note', maxlength: 200, autocomplete: 'off', placeholder: t('sale_note_ph'), value: '' })) : null,
      errBox,
      h('div', { class: 'pos-book-actions' }, addBtn, h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-sale-cancel', text: t('sale_cancel'), onclick: () => closeSalePanel() })));
    node.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault?.(); closeSalePanel(); } });
    b.node = node;
    return node;
  }

  function draw() {
    const hadSaleFocus = sale.focus || document.activeElement?.id === 'pos-sale-input';
    sale.focus = false;
    const total = cartTotal(cart);
    const grid = h('div', { class: 'pos-grid', 'data-testid': 'pos-grid' });
    if (!catalog.length) {
      grid.append(h('div', { class: 'pos-empty', 'data-testid': 'pos-empty' },
        h('p', { text: t('no_products') }),
        h('p', { class: 'muted', text: t('empty_help') }),
        canEdit ? h('button', { type: 'button', class: 'btn primary lg pos-edit', 'data-testid': 'pos-add', text: t('add'), onclick: () => { editing = true; draw(); } }) : null));
    }
    for (const p of catalog) {
      grid.append(h('button', { type: 'button', class: 'pos-btn', 'data-testid': `pos-product-${p.product_id}`, onclick: () => pickCatalog(p) },
        h('span', { class: 'pos-name', text: p.name }),
        p.age_restricted ? h('small', { class: 'pos-age', text: t('age') }) : null,
        h('strong', { class: 'pos-price', text: money(p.price) })));
    }

    const wide = isWide();
    const lines = h('div', { class: 'pos-panel', 'data-testid': 'pos-panel' });
    const lineQty = cart.reduce((n, r) => n + r.quantity, 0);
    if (!wide) lines.append(h('button', {
      type: 'button', class: 'pos-lines-btn', 'data-testid': 'pos-lines',
      'aria-expanded': showLines ? 'true' : 'false',
      'aria-label': `${t('cart')} ${lineQty}`,
      onclick: () => { showLines = !showLines; draw(); },
    },
      h('span', { class: 'pos-lines-label', text: t('cart') }),
      h('span', { class: 'pos-lines-count', text: String(lineQty) })));
    if (showLines || wide) {
      if (!cart.length) lines.append(h('p', { class: 'muted', text: t('empty') }));
      const locked = linkPending();   // t1818u: lähetetyn linkin rivit eivät ole muokattavissa (muutos ei peru tilausta)
      if (locked) lines.append(h('p', { class: 'muted', 'data-testid': 'pos-link-locked', text: t(payInfo?.qrOnly ? 'link_qr_locked' : 'link_locked') }));
      for (const r of cart) {
        const key = cartLineKey(r);
        if (locked) {
          lines.append(h('div', { class: 'pos-line', 'data-testid': r.kind === 'custom' ? 'pos-custom-line' : 'pos-product-line' },
            lineName(r), h('span', { class: 'pos-qty', text: String(r.quantity) }), h('strong', { text: money(r.unit_price * r.quantity) })));
          continue;
        }
        lines.append(h('div', { class: 'pos-line', 'data-testid': r.kind === 'custom' ? 'pos-custom-line' : 'pos-product-line' },
          lineName(r),
          h('button', { type: 'button', class: 'btn pos-step', 'aria-label': t('qty_less'), text: '−', onclick: () => { cart = cartSetQty(cart, key, r.quantity - 1); if (phase === 'paying') voidOpen(); draw(); } }),
          h('span', { class: 'pos-qty', text: String(r.quantity) }),
          h('button', { type: 'button', class: 'btn pos-step', 'aria-label': t('qty_more'), text: '+', onclick: () => { cart = cartSetQty(cart, key, r.quantity + 1); if (phase === 'paying') voidOpen(); draw(); } }),
          h('strong', { text: money(r.unit_price * r.quantity) }),
          h('button', { type: 'button', class: 'btn ghost', text: t('remove'), onclick: () => { cart = cartSetQty(cart, key, 0); if (phase === 'paying') voidOpen(); draw(); } })));
      }
      const vatRows = cartVatBreakdown(cart);
      if (vatRows.length) {
        const box = h('div', { class: 'pos-vat', 'data-testid': 'pos-vat-breakdown', 'aria-label': t('vat_breakdown') });
        for (const v of vatRows) {
          box.append(h('p', { class: 'muted pos-vat-row', text: `${t('custom_vat')} ${String(v.vat_rate).replace('.', ',')} %: ${money(v.vat)}` }));
        }
        lines.append(box);
      }
    }


    function submitCustom() {
      const parsedPrice = parseEuroInput(customForm.price);
      const qty = Number.parseInt(String(customForm.quantity || '1'), 10);
      const check = validateCustomLine({
        description: customForm.description,
        quantity: qty,
        unit_price: parsedPrice,
        vat_rate: customForm.vat_rate,
      }, vatRates);
      if (!check.ok) { customError = t(check.error); draw(); return; }
      customError = '';
      if (!releaseLink() && phase === 'paying') voidOpen();
      cart = cartAddCustom(cart, check);
      showLines = true;
      customOpen = false;
      customForm = { description: '', quantity: '1', price: '', vat_rate: customForm.vat_rate || (vatRates.includes(25.5) ? '25.5' : String(vatRates[0] || '')) };
      draw();
    }

    const customBox = h('div', { class: 'pos-custom', 'data-testid': 'pos-custom' });
    if (!customOpen) {
      customBox.append(h('button', {
        type: 'button', class: 'btn ghost pos-custom-toggle', 'data-testid': 'pos-custom-add',
        text: t('custom_add'),
        onclick: () => { customOpen = true; customError = ''; draw(); queueMicrotask(() => document.getElementById('pos-custom-description')?.focus?.()); },
      }));
    } else {
      const vatSelect = h('select', {
        id: 'pos-custom-vat', 'data-testid': 'pos-custom-vat', 'aria-label': t('custom_vat'),
        onchange: (e) => { customForm = { ...customForm, vat_rate: e.target.value }; syncBookHint(); },
      });
      // booking_346 (K3): kirjan ALV 13,5 % – pikavalinta ja varoitus
      const bookHint = h('p', { class: 'muted pos-book-vat-hint', role: 'status', 'data-testid': 'pos-custom-book-hint', text: t('custom_vat_book_hint') });
      function syncBookHint() { bookHint.hidden = !bookVatWarning(customForm.description, customForm.vat_rate, vatRates); }
      syncBookHint();
      const bookPreset = vatRates.includes(BOOK_VAT) ? h('button', {
        type: 'button', class: 'btn ghost sm pos-book-preset', 'data-testid': 'pos-custom-book', text: t('custom_preset_book'),
        onclick: () => { const f = applyBookPreset(customForm, vatRates, t('custom_preset_book_desc')); if (f) { customForm = f; customError = ''; draw(); } },
      }) : null;
      for (const rate of vatRates) {
        const opt = h('option', { value: String(rate), text: rate === BOOK_VAT ? t('custom_vat_opt_book') : `${String(rate).replace('.', ',')} %` });
        if (String(rate) === String(customForm.vat_rate)) opt.selected = true;
        vatSelect.append(opt);
      }
      customBox.append(
        h('h2', { class: 'pos-custom-title', text: t('custom_title') }),
        bookPreset,
        h('label', { class: 'fld', for: 'pos-custom-description' }, h('span', { text: t('custom_description') }),
          h('input', {
            id: 'pos-custom-description', type: 'text', maxlength: '200', autocomplete: 'off',
            'data-testid': 'pos-custom-description', 'aria-label': t('custom_description'),
            value: customForm.description,
            oninput: (e) => { customForm = { ...customForm, description: e.target.value }; syncBookHint(); },
          })),
        h('div', { class: 'pos-custom-row' },
          h('label', { class: 'fld', for: 'pos-custom-qty' }, h('span', { text: t('custom_qty') }),
            h('input', {
              id: 'pos-custom-qty', type: 'number', min: '1', max: '20', step: '1', inputmode: 'numeric',
              'data-testid': 'pos-custom-qty', 'aria-label': t('custom_qty'), value: customForm.quantity,
              oninput: (e) => { customForm = { ...customForm, quantity: e.target.value }; },
            })),
          h('label', { class: 'fld', for: 'pos-custom-price' }, h('span', { text: t('custom_price') }),
            h('input', {
              id: 'pos-custom-price', type: 'text', inputmode: 'decimal', autocomplete: 'off',
              'data-testid': 'pos-custom-price', 'aria-label': t('custom_price'), value: customForm.price,
              oninput: (e) => { customForm = { ...customForm, price: e.target.value }; },
            })),
          h('label', { class: 'fld', for: 'pos-custom-vat' }, h('span', { text: t('custom_vat') }), vatSelect)),
        bookHint,
        customError ? h('p', { role: 'alert', class: 'err', 'data-testid': 'pos-custom-error', text: customError }) : null,
        h('div', { class: 'pos-custom-actions' },
          h('button', { type: 'button', class: 'btn primary', 'data-testid': 'pos-custom-save', text: t('custom_save'), onclick: () => submitCustom() }),
          h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'pos-custom-cancel', text: t('custom_cancel'),
            onclick: () => { customOpen = false; customError = ''; draw(); } })),
      );
    }
    if (!wide) lines.append(customBox);

    const side = h('aside', { class: 'pos-side', 'data-testid': 'pos-side' });
    if (wide) side.append(h('h2', { class: 'pos-cart-title', text: t('cart') }), lines);
    side.append(
      h('p', { class: 'pos-total-label', text: t('total') }),
      h('p', { class: 'pos-total', 'data-testid': 'pos-total', 'aria-live': 'polite', 'aria-atomic': 'true', text: money(order && phase !== 'cart' ? order.total : total) }));
    if (phase === 'paid') {
      side.append(h('div', { class: 'pos-paid', 'data-testid': 'pos-paid' },
        h('p', { text: t('paid') }),
        payInfo?.receipt ? h('p', { text: payInfo.receipt.receipt_no || '' }) : null,
        receiptBox(),
        h('button', { type: 'button', class: 'btn primary pos-pay', 'data-testid': 'pos-next', text: t('next'), onclick: () => nextCustomer() })));
    } else {
      side.append(h('button', {
        type: 'button', class: 'btn primary pos-pay', 'data-testid': 'pos-pay',
        text: busy ? t('wait') : (phase === 'paying' ? t('waiting') : t('pay')),
        disabled: busy || null,
        onclick: () => openPay(),
      }));
      if (linkPending()) side.append(h('button', { type: 'button', class: 'btn pos-link-new-side', 'data-testid': 'pos-link-new-side', text: t('link_new_sale'), disabled: busy || null, onclick: () => { releaseLink(); draw(); } }));
    }

    const editBtn = canEdit ? h('button', {
      type: 'button', class: 'pos-edit-link', 'data-testid': 'pos-edit',
      'aria-expanded': editing ? 'true' : 'false', 'aria-controls': 'pos-editor',
      text: editing ? t('done') : t('edit'),
      onclick: () => { editing = !editing; draw(); },
    }) : null;
    const tools = canEdit ? h('div', { class: 'pos-tools', 'data-testid': 'pos-tools' }, editBtn, editing ? editor() : null) : null;

    const kids = [
      h('h1', { text: t('title') }),
      h('div', { class: 'pos-layout', 'data-testid': 'pos-layout' }, h('div', { class: 'pos-main' }, saleBox(), salePanel(), grid, wide ? customBox : lines), side),
    ];
    if (tools) kids.push(tools);
    root.replaceChildren(...kids);
    syncModal();
    if (hadSaleFocus && !payOpen) document.getElementById('pos-sale-input')?.focus?.();
  }

  function editor() {
    const onTill = new Set(catalog.map((p) => p.product_id));
    const search = h('input', { type: 'search', value: find, 'aria-label': t('search'), 'data-testid': 'pos-search' });
    const hits = h('div', { class: 'stack', 'data-testid': 'pos-picker' });
    const paintHits = () => {
      const candidates = filterProducts(posCandidates(allProducts), find);
      hits.replaceChildren(...candidates.map((p) => {
        const inTill = onTill.has(p.id);
        return h('div', { class: 'pos-line' },
          h('span', { class: 'grow' }, h('strong', { text: p.name }), h('small', { text: ` ${money(p.price)}` }), p.config?.shop_visible === false ? h('small', { text: ` · ${t('not_shop')}` }) : null),
          inTill
            ? h('button', { type: 'button', class: 'btn danger', 'data-testid': `pos-remove-${p.id}`, text: t('remove'), onclick: () => setPos(p.id, false, p.config?.pos_sort ?? 100, 'removed_pos') })
            : h('button', { type: 'button', class: 'btn primary', 'data-testid': `pos-add-${p.id}`, text: t('add'), onclick: () => setPos(p.id, true, (catalog.length + 1) * 10, 'added') }));
      }));
    };
    search.addEventListener('input', () => { find = search.value; paintHits(); });
    paintHits();
    const orderBox = h('div', { class: 'stack', 'data-testid': 'pos-order' });
    for (const p of catalog) {
      orderBox.append(h('div', { class: 'pos-line' },
        h('span', { class: 'grow', text: p.name }),
        h('button', { type: 'button', class: 'btn pos-step', 'aria-label': t('up'), text: '↑', onclick: () => reorder(p.product_id, -1) }),
        h('button', { type: 'button', class: 'btn pos-step', 'aria-label': t('down'), text: '↓', onclick: () => reorder(p.product_id, 1) })));
    }
    return h('section', { id: 'pos-editor', class: 'pos-editor card', 'data-testid': 'pos-editor' },
      h('h2', { text: t('edit') }),
      h('label', { class: 'fld' }, h('span', { text: t('search') }), search),
      hits,
      orderBox);
  }

  function setPos(productId, enabled, sort, toastKey) {
    rpc('admin_set_pos_product', { p_product_id: productId, p_enabled: enabled, p_sort: sort })
      .then(async () => { toast(t(toastKey)); await load(); draw(); })
      .catch((e) => toast(errMsg(e)));
  }

  function reorder(productId, dir) {
    const next = moveSort(catalog, productId, dir);
    Promise.all(next.map((r) => rpc('admin_set_pos_product', { p_product_id: r.product_id, p_enabled: true, p_sort: r.pos_sort })))
      .then(async () => { await load(); draw(); })
      .catch((e) => toast(errMsg(e)));
  }

  await load();
  await restoreCheckoutx();
  await restoreSumup();
  draw();
  // Leveys ylittää 800 px tai alittaa sen (tabletin kääntö): piirretään uudelleen, ei kesken maksun.
  if (wideMq?.addEventListener) {
    let lastWide = isWide();
    wideMq.addEventListener('change', () => {
      if (!root.isConnected || lastWide === isWide()) return;
      lastWide = isWide();
      if (!payOpen) draw();
    });
  }
  // Tarkkailija vasta kun näkymä on kiinnitetty. load()in aikana root ei ole vielä sivulla,
  // ja irtoaminen silloin purkaisi kuuntelijan ennen kuin näkymä ehtii näkyviin.
  queueMicrotask(() => queueMicrotask(() => {
    if (!root.isConnected || typeof MutationObserver !== 'function') return;
    const mo = new MutationObserver(() => {
      if (!root.isConnected) { mo.disconnect(); teardown(); }
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }));
  return root;
}
