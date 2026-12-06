// Tarkista-lista (admin_review_list): vain huomiota vaativat osiot; nollat yhdelle Kunnossa-riville.
// booking_173: lunastamattomat kumppanilahjakortit (admin_unredeemed_voucher_claims; views/voucher-redeem.js).
// Tyhjä lista on hyvä uutinen; rivistä pääsee päivänäkymään tai varauksen tietoihin.
import { rpc } from '../sb.js';
import { h, fmtDay, fmtTime, errMsg, badge, sourceBadge, toast, run } from '../ui.js';
import { resName, SKILL_FI } from './legs.js';
import { grantButton } from './therapist.js';
import { loadReviewTexts, reviewText as rt } from '../review-texts.js';
import { unredeemedSection } from './voucher-redeem.js';
import {
  canAckBlockConflict, conflictReason, nextAckStep, nextUnackStep, ackArgs, unackArgs,
  reviewAttentionCount, reviewAttentionSections, attentionKeysEmpty, ATTENTION_LABELS_FI, latePaymentAckNoteOk, latePaymentAckArgs,
} from '../review-logic.js';
import { op } from '../open-payments-texts.js';
import { loadOpenPaymentCounts, canSeeOpenPayments } from '../open-payments-logic.js';
import { autoFallbackCode, openCancelRequests, lateAttempts } from '../cancel-inbox-logic.js';

const day = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
const when = (iso) => `${fmtDay(iso)} ${fmtTime(iso)}`;

export async function render({ ctx, refs, reload }) {
  await loadReviewTexts(rpc);
  let v;
  try { v = await rpc('admin_review_list'); } catch (e) {
    return [h('h1', { text: 'Tarkista' }), h('p', { class: 'err', role: 'alert', text: `Tarkista-listaa ei saatu haettua: ${errMsg(e)}` })];
  }
  v = v && !Array.isArray(v) ? v : {};
  let reqList = null;
  try { reqList = await rpc('admin_list_order_requests', { p_status: 'open' }); } catch { reqList = null; }
  const cancelReqs = openCancelRequests(reqList);
  const lateRows = lateAttempts(v).concat(lateAttempts(reqList));
  const fallbackLabel = (code) => {
    if (!code) return '';
    const key = `ui.admin.review.auto_fallback.${code}`;
    const named = rt(key);
    return rt('ui.admin.review.auto_fallback', { reason: named && named !== key ? named : code });
  };
  const orderLink = (no, label) => h('a', { class: 'rv-link', href: `#/tilaukset/${no}`, text: label || `tilaus #${no}` });
  const link = (id, iso, label) => h('a', { class: 'rv-link', href: `#/?d=${day(iso)}` }, h('strong', { text: `varaus #${id}` }), ` · ${label || when(iso)}`);
  const days = (n) => (n === 0 ? 'tänään' : n === 1 ? 'huomenna' : n > 1 ? `${n} pv päästä` : n < 0 ? 'käynnissä/mennyt' : '');
  const resourceBit = (x) => (x.resource_id ? ` · ${resName(refs, refs?.resources?.find((r) => r.id === x.resource_id)?.code)}` : '');
  const reasonBit = (x) => {
    const reason = conflictReason(x);
    return reason ? h('span', { class: 'review-block-reason', 'data-testid': 'block-reason', text: rt('ui.admin.review.block_reason', { reason }) }) : null;
  };
  const ackForm = (x) => {
    if (!canAckBlockConflict(ctx?.can)) return null;
    const note = h('input', { type: 'text', maxlength: '300', value: rt('ui.admin.review.ack_note_default'), 'data-testid': 'ack-note', 'aria-label': rt('ui.admin.review.ack_note_label') });
    const label = h('input', { type: 'text', maxlength: '200', placeholder: rt('ui.admin.review.ack_label_placeholder'), 'data-testid': 'ack-label', 'aria-label': rt('ui.admin.review.ack_label_label') });
    const err = h('p', { class: 'err', role: 'alert', hidden: true, 'data-testid': 'ack-err' });
    const confirm = h('p', { class: 'muted', hidden: true, 'data-testid': 'ack-confirm', text: rt('ui.admin.review.ack_confirm') });
    const btn = h('button', { type: 'button', class: 'btn', 'data-testid': 'ack-btn', text: rt('ui.admin.review.ack_button') });
    const cancel = h('button', { type: 'button', class: 'btn ghost', hidden: true, 'data-testid': 'ack-cancel', text: rt('ui.admin.review.ack_cancel') });
    let phase = 'edit';
    const sync = () => {
      const on = phase === 'confirm';
      btn.textContent = on ? rt('ui.admin.review.ack_confirm_button') : rt('ui.admin.review.ack_button');
      btn.dataset.phase = phase;
      confirm.hidden = !on;
      cancel.hidden = !on;
    };
    note.addEventListener('input', () => { phase = 'edit'; err.hidden = true; sync(); });
    cancel.addEventListener('click', () => { phase = 'edit'; err.hidden = true; sync(); });
    btn.addEventListener('click', () => {
      const step = nextAckStep(phase, note.value);
      if (step.error) {
        err.textContent = rt('ui.admin.review.ack_note_required');
        err.hidden = false;
        phase = 'edit';
        sync();
        note.focus();
        return;
      }
      if (!step.submit) { phase = 'confirm'; err.hidden = true; sync(); btn.focus(); return; }
      run(btn, async () => {
        const out = await rpc('admin_ack_block_conflict', ackArgs(x, note.value, label.value));
        toast(out?.already ? rt('ui.admin.review.ack_already') : rt('ui.admin.review.ack_done'));
        reload();
      });
    });
    return h('div', { class: 'review-ack' },
      h('div', { class: 'row wrap' }, h('label', { class: 'fld' }, h('span', { text: rt('ui.admin.review.ack_note_label') }), note), h('label', { class: 'fld' }, h('span', { text: rt('ui.admin.review.ack_label_label') }), label)),
      confirm, err, h('div', { class: 'row wrap' }, btn, cancel));
  };
  const unackForm = (x) => {
    if (!canAckBlockConflict(ctx?.can)) return null;
    const confirm = h('p', { class: 'muted', hidden: true, 'data-testid': 'unack-confirm', text: rt('ui.admin.review.unack_confirm') });
    const btn = h('button', { type: 'button', class: 'btn', 'data-testid': 'unack-btn', text: rt('ui.admin.review.unack_button') });
    const cancel = h('button', { type: 'button', class: 'btn ghost', hidden: true, 'data-testid': 'unack-cancel', text: rt('ui.admin.review.ack_cancel') });
    let phase = 'edit';
    const sync = () => {
      const on = phase === 'confirm';
      btn.textContent = on ? rt('ui.admin.review.unack_confirm_button') : rt('ui.admin.review.unack_button');
      btn.dataset.phase = phase;
      confirm.hidden = !on;
      cancel.hidden = !on;
    };
    cancel.addEventListener('click', () => { phase = 'edit'; sync(); });
    btn.addEventListener('click', () => {
      const step = nextUnackStep(phase);
      if (!step.submit) { phase = 'confirm'; sync(); btn.focus(); return; }
      run(btn, async () => {
        await rpc('admin_unack_block_conflict', unackArgs(x));
        toast(rt('ui.admin.review.unack_done'));
        reload();
      });
    });
    return h('div', { class: 'review-ack' }, confirm, h('div', { class: 'row wrap' }, btn, cancel));
  };
  const ackedMeta = (x) => h('small', { text: rt('ui.admin.review.acked_meta', { by: x.acked_by_label ? ` (${x.acked_by_label})` : '', reason: x.ack_reason || '' }) });
  const lateAckForm = (x) => {
    if (!ctx?.can?.('payments.manage')) return null;
    const note = h('textarea', { maxlength: '1000', 'data-testid': 'late-payment-note', 'aria-label': rt('ui.admin.review.late_note_label'), placeholder: rt('ui.admin.review.late_note_placeholder', { min: 3, max: 1000 }) });
    const error = h('p', { class: 'err', role: 'alert', hidden: true });
    const confirm = h('p', { hidden: true, text: rt('ui.admin.review.late_confirm') });
    const btn = h('button', { type: 'button', class: 'btn', 'data-testid': 'late-payment-ack', text: rt('ui.admin.review.late_button') });
    let ready = false;
    note.addEventListener('input', () => { ready = false; confirm.hidden = true; error.hidden = true; btn.textContent = rt('ui.admin.review.late_button'); });
    btn.addEventListener('click', () => {
      if (!latePaymentAckNoteOk(note.value)) { error.textContent = rt('ui.admin.review.late_note_required', { min: 3, max: 1000 }); error.hidden = false; return; }
      if (!ready) { ready = true; confirm.hidden = false; btn.textContent = rt('ui.admin.review.late_confirm_button'); return; }
      run(btn, async () => {
        await rpc('admin_ack_archived_late_payment', latePaymentAckArgs(x, note.value));
        toast(rt('ui.admin.review.late_done'));
        reload();
      });
    });
    return h('div', { class: 'review-ack' }, note, error, confirm, btn);
  };
  const SECTIONS = [
    ['archived_late_payments', rt('ui.admin.review.late_title'),
      rt('ui.admin.review.late_hint'),
      (x) => [h('a', { class: 'rv-link', href: `#/talous?tab=orders&order=${x.order_no}`, text: rt('ui.admin.review.late_order', { no: x.order_no }) }),
        ` · maksu #${x.payment_id} · ${Number(x.amount).toFixed(2)} € · ${x.customer_name || ''} · ${when(x.paid_at)}`], { extra: lateAckForm }],
    ['missing_therapist', ATTENTION_LABELS_FI.missing_therapist, 'Varaus on tehty, mutta työvuoroissa ei ole vapaata saunottajaa. Lisää saunottaja työvuoroon tai myönnä poikkeus perustelulla.',
      (x) => [link(x.reservation_id, x.starts_at), ` · ${x.product_name || ''}${x.persons ? ` · ${x.persons} hlö` : ''}${x.order_no ? ` · tilaus #${x.order_no}` : ''}`, sourceBadge(x) ? [' ', sourceBadge(x)] : null,
        x.days_to_start != null ? [' ', badge(x.days_to_start <= 2 ? 'warn' : 'muted', days(x.days_to_start))] : null, ' ',
        grantButton({ ...x, therapist_missing: true }, { ctx, onDone: () => reload() })]],
    ['therapist_conflicts', ATTENTION_LABELS_FI.therapist_conflicts, 'Varaus tarvitsee saunottajan, mutta vuoroja tai taitoa ei ole riittävästi (esim. vuoro muuttui varauksen jälkeen).',
      (x) => [link(x.reservation_id, x.starts_at), x.skill ? ` · taito: ${SKILL_FI[x.skill] || x.skill}` : '']],
    ['block_conflicts', ATTENTION_LABELS_FI.block_conflicts, rt('ui.admin.review.block_hint'),
      (x) => [link(x.reservation_id, x.starts_at), resourceBit(x), ' ', reasonBit(x)], { extra: ackForm }],
    ['overrides', ATTENTION_LABELS_FI.overrides, 'Varaukset, jotka on tehty ohittamalla sulku- tai saunottajatarkistus.',
      (x) => [link(x.reservation_id, x.starts_at), h('br'), h('small', { text: `Syy: ${x.reason || '–'}` })]],
    ['orphan_addons', ATTENTION_LABELS_FI.orphan_addons, 'Lisäpalvelun vanhempi (jälkilöyly / yksityisvuoro) on peruttu tai puuttuu.',
      (x) => [link(x.reservation_id, x.starts_at)]],
  ];
  let vouchers = null;
  try { vouchers = await unredeemedSection({ rpc, hideEmpty: true }); } catch { vouchers = null; }
  const voucherCount = vouchers ? Number(vouchers.dataset.count || 0) : 0;
  // HALL-AVOIMET-01: sama määrä kuin yläpalkin merkissä; osio vie Avoimet maksut -jonoon.
  const openPay = canSeeOpenPayments(ctx?.can, ctx?.role) ? await loadOpenPaymentCounts(rpc, ctx.can, ctx.role).catch(() => null) : null;
  const openN = openPay?.total || 0;
  const cancelN = cancelReqs.length;
  const lateN = lateRows.length;
  const total = reviewAttentionCount(v, voucherCount + openN + cancelN + lateN);
  const sectionCount = reviewAttentionSections(v, voucherCount) + (openN > 0 ? 1 : 0) + (cancelN > 0 ? 1 : 0) + (lateN > 0 ? 1 : 0);
  const emptyKeys = attentionKeysEmpty(v);
  // Kunnossa-riville myös lunastamattomat, jos niitä ei ole.
  const okBits = emptyKeys.map((k) => `${ATTENTION_LABELS_FI[k]} 0`);
  if (!voucherCount) okBits.unshift(`${ATTENTION_LABELS_FI.unredeemed_vouchers} 0`);
  if (openPay && !openN) okBits.unshift(`${op('ui.admin.open_payments.review_ok')} 0`);
  if (!cancelN) okBits.unshift(`${rt('ui.admin.review.cancel_requests_title')} 0`);
  if (!lateN) okBits.unshift(`${rt('ui.admin.review.cancel_too_late_title')} 0`);
  const cancelReqSec = cancelN > 0 ? h('section', { class: 'card review-sec has', 'data-testid': 'review-cancel_requests', 'data-count': String(cancelN) },
    h('h2', {}, rt('ui.admin.review.cancel_requests_title'), ' ', badge('warn', `${cancelN} kpl`)),
    h('p', { class: 'muted', text: rt('ui.admin.review.cancel_requests_hint') }),
    h('ul', { class: 'reslist' }, cancelReqs.map((q) => {
      const fb = autoFallbackCode(q);
      return h('li', { class: 'resrow', 'data-testid': 'review-cancel-request', 'data-fallback': fb || '' },
        orderLink(q.order_no, `tilaus #${q.order_no}`),
        q.customer_name ? ` · ${q.customer_name}` : '',
        q.first_start ? ` · ${when(q.first_start)}` : '',
        fb ? h('p', { class: 'muted ov-small', 'data-testid': 'auto-fallback', text: fallbackLabel(fb) }) : null);
    }))) : null;
  const lateSec = lateN > 0 ? h('section', { class: 'card review-sec has', 'data-testid': 'review-cancel_too_late', 'data-count': String(lateN) },
    h('h2', {}, rt('ui.admin.review.cancel_too_late_title'), ' ', badge('warn', `${lateN} kpl`)),
    h('p', { class: 'muted', text: rt('ui.admin.review.cancel_too_late_hint') }),
    h('ul', { class: 'reslist' }, lateRows.map((n) => h('li', { class: 'resrow', 'data-testid': 'review-cancel-too-late' },
      orderLink(n.order_no, `tilaus #${n.order_no}`),
      n.customer_name ? ` · ${n.customer_name}` : '',
      ' ',
      h('span', { class: 'muted', text: rt('ui.admin.review.cancel_too_late_meta', { attempts: n.attempts ?? 1, when: n.last_attempt_at ? when(n.last_attempt_at) : (n.created_at ? when(n.created_at) : '–') }) }))))) : null;
  const openPaySec = openN > 0 ? h('section', { class: 'card review-sec has', 'data-testid': 'review-open_payments', 'data-count': String(openN) },
    h('h2', {}, op('ui.admin.open_payments.review_title'), ' ', badge('warn', `${openN} kpl`)), h('p', { class: 'muted', text: op('ui.admin.open_payments.review_hint') }),
    h('ul', { class: 'reslist' },
      openPay.links > 0 ? h('li', { class: 'resrow', 'data-testid': 'review-open-links' }, op('ui.admin.open_payments.review_links', { n: openPay.links })) : null,
      openPay.refunds > 0 ? h('li', { class: 'resrow', 'data-testid': 'review-open-refunds' }, op('ui.admin.open_payments.review_refunds', { n: openPay.refunds })) : null),
    h('a', { class: 'btn', href: '#/tilaukset?tab=open-payments', 'data-testid': 'review-open-payments-link', text: op('ui.admin.open_payments.review_open') })) : null;
  const statusText = sectionCount
    ? `${sectionCount} asiaa vaatii huomiota. Muut kunnossa.`
    : 'Ei tarkistettavaa – kaikki tulevat varaukset ovat kunnossa.';
  const sec = ([k, title, hint, row, opt = {}]) => {
    const rows = Array.isArray(v[k]) ? v[k] : [];
    if (!rows.length) return null; // nollat → Kunnossa-rivi
    const kind = opt.badge ? opt.badge(rows.length) : 'warn';
    return h('section', { class: `card review-sec has${opt.acked ? ' acked' : ''}`, 'data-testid': `review-${k}`, 'data-count': String(rows.length) },
      h('h2', {}, title, ' ', badge(kind, `${rows.length} kpl`)), h('p', { class: 'muted', text: hint }),
      h('ul', { class: 'reslist' }, rows.map((x) => h('li', { class: 'resrow' }, h('span', {}, ...[].concat(row(x))), opt.extra ? opt.extra(x) : null))));
  };
  const ackedRows = Array.isArray(v.acked_block_conflicts) ? v.acked_block_conflicts : [];
  const ackedSec = ackedRows.length ? h('section', { class: 'card review-sec acked', 'data-testid': 'review-acked_block_conflicts', 'data-count': String(ackedRows.length) },
    h('h2', {}, rt('ui.admin.review.acked_title'), ' ', badge('muted', String(ackedRows.length))),
    h('p', { class: 'muted', text: rt('ui.admin.review.acked_hint') }),
    h('ul', { class: 'reslist' }, ackedRows.map((x) => h('li', { class: 'resrow' },
      h('span', {}, link(x.reservation_id, x.starts_at), resourceBit(x), ' ', reasonBit(x), ' ', ackedMeta(x)),
      unackForm(x))))) : null;
  const okRow = okBits.length ? h('div', { class: 'review-ok', role: 'status', 'data-testid': 'review-ok' },
    h('span', { class: 'review-ok-mark', 'aria-hidden': 'true', text: '✓' }),
    h('span', { text: `Kunnossa: ${okBits.join(' · ')}` })) : null;
  return [h('h1', { text: 'Tarkista' }),
    h('p', { class: 'muted', role: 'status', 'data-testid': 'review-total', 'data-count': String(total), 'data-sections': String(sectionCount), text: statusText }),
    h('button', { type: 'button', class: 'btn ghost sm', text: 'Päivitä', onclick: () => reload() }),
    vouchers,
    openPaySec,
    cancelReqSec,
    lateSec,
    ...SECTIONS.map(sec).filter(Boolean),
    okRow,
    ackedSec];
}
