// UX-vaihe 3 / osa 15 (HALL-KALENTERI-02): päivän resurssiaikajana. Tilat ja saunottajat sarakkeina, aika riveinä; varaus siirtyy
// vetämällä kahvasta (osoitin tai näppäimistö) esikatselun ja vahvistuksen kautta. Ristiriidat ja hinnanmuutokset estetään ennen tallennusta.
// Ei lähetä asiakasviestiä, ei tee hyvitystä, ei koske kytkimiin. Puhelimessa (alle 820 px) päivänäkymä pysyy listana.
import { h, dialog, toast, errMsg } from '../ui.js';
import { rpc as sbRpc } from '../sb.js';
import { dtlText as T } from '../day-timeline-texts.js';
import { createTimelineApi } from '../day-timeline-api.js';
import { bookingAction } from '../nb-logic.js';
import { bookingText, noticeText, loadBookingTexts } from '../booking-texts.js';
import { clockIso } from '../day-logic.js';
import { flagChips } from './customer-extras.js';
import { flagFor } from '../customer-extras-logic.js';
import { resName } from './legs.js';
import {
  SNAP_MIN, dayStartMs, minutesFrom, hhmm, timelineColumns, buildTiles, layoutLanes, sessionBands, blockBands, timeRange,
  columnAt, targetMinute, proposeMove, dropColumns, nowMinute,
} from '../day-timeline-logic.js';

export const PX_PER_MIN = 1;   // sama arvo kuin admin.css:n --dtl-hour: 60px
const reasonText = (reason) => T(`rs_${reason}`);
let seq = 0;

/** Vetoyhteys ilman DOM:ia (testattava): osoitin- ja näppäinsyötteestä esikatselu ja pudotus. rects() palauttaa sarakkeiden vaakasuorat rajat. */
export function createDragController({ tile, rects, range, columns, propose, onPreview, onDrop, onCancel, pxPerMin = PX_PER_MIN }) {
  let active = false, x0 = 0, y0 = 0, last = null, kb = null;
  const order = () => columns.map((c) => c.code);
  const centerX = (code) => { const r = rects().find((c) => c.code === code); return r ? (r.left + r.right) / 2 : 0; };
  const emit = (state) => { last = state; onPreview?.(state); return state; };
  return {
    get last() { return last; },
    get active() { return active; },
    begin(x, y) { active = true; x0 = x; y0 = y; last = null; kb = null; },
    /** scrollDy: sivun vieritys vedon alusta (automaattivieritys reunalla), jotta laatta seuraa osoitinta. */
    move(x, y, scrollDy = 0) {
      if (!active) return null;
      const dx = x - x0, dy = y - y0 + scrollDy;
      const col = columnAt(x, rects());
      const startMin = targetMinute({ startMin: tile.startMin, endMin: tile.endMin, dyPx: dy, pxPerMin, range });
      return emit({ dx, dy, col, startMin, proposal: propose({ col, startMin }) });
    },
    /** Näppäimistö: 'up' | 'down' | 'left' | 'right' | 'pageup' | 'pagedown'. */
    nudge(dir) {
      if (!kb) { kb = { col: tile.col, startMin: tile.startMin }; active = true; }
      const idx = order().indexOf(kb.col);
      if (dir === 'left' && idx > 0) kb.col = order()[idx - 1];
      if (dir === 'right' && idx >= 0 && idx < order().length - 1) kb.col = order()[idx + 1];
      const step = dir === 'pageup' || dir === 'pagedown' ? 60 : SNAP_MIN;
      if (dir === 'up' || dir === 'pageup') kb.startMin -= step;
      if (dir === 'down' || dir === 'pagedown') kb.startMin += step;
      kb.startMin = targetMinute({ startMin: kb.startMin, endMin: kb.startMin + (tile.endMin - tile.startMin), dyPx: 0, pxPerMin, range });
      const dx = centerX(kb.col) - centerX(tile.col), dy = (kb.startMin - tile.startMin) * pxPerMin;
      return emit({ dx, dy, col: kb.col, startMin: kb.startMin, proposal: propose({ col: kb.col, startMin: kb.startMin }) });
    },
    end() {
      const l = last; const moved = l && (Math.abs(l.dx) >= 4 || Math.abs(l.dy) >= 4);
      active = false; kb = null; last = null;
      if (!moved) { onCancel?.(); return null; }
      onDrop?.(l); return l;
    },
    cancel() { active = false; kb = null; last = null; onCancel?.(); },
  };
}

const spaceName = (refs, columns, code) => columns.find((c) => c.code === code)?.name || resName(refs, code);
const timeText = (a, b) => `${hhmm(a)}–${hhmm(b)}`;

/**
 * Siirron vahvistusikkuna. Tekee esikatselun, näyttää ilmoitukset ja estää ristiriidat ja hinnanmuutokset.
 * Palauttaa dialogin (testattavuus). env: { api, refs, columns, reload, clearCache, openChange, rpc }.
 */
export function moveDialog(tile, p, env) {
  const { api, refs, columns } = env;
  const isAdmin = !!env.can?.('bookings.override');
  loadBookingTexts(env.rpc).catch(() => {});
  const body = h('div', { class: 'stack dtl-confirm', 'data-testid': 'dtl-confirm', 'aria-busy': 'true' }, h('p', { class: 'muted', text: T('confirm_loading') }));
  const d = dialog(T('confirm_title', { order: tile.orderNo }), body);
  const what = (side) => T('confirm_what', { space: spaceName(refs, columns, side.col), time: timeText(side.startMin, side.endMin) });
  const summary = () => h('div', { class: 'dtl-sum' },
    h('p', {}, h('strong', { text: T('confirm_who', { name: tile.name, persons: tile.persons }) })),
    h('p', { 'data-testid': 'dtl-from', text: T('confirm_from', { what: what(p.from) }) }),
    h('p', { 'data-testid': 'dtl-to', text: T('confirm_to', { what: what(p.to) }) }),
    p.kind === 'session' ? h('p', { class: 'muted', text: T('confirm_session', { label: p.session?.label || '' }) }) : null,
    p.kind === 'time' ? h('p', { class: 'muted', text: T('confirm_time') }) : null);
  const closeBtn = () => h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'dtl-close', text: T('confirm_close'), onclick: () => d.close() });
  const showBlocked = (lines, { openChange = false } = {}) => {
    body.removeAttribute('aria-busy');
    body.replaceChildren(summary(), h('div', { class: 'dtl-blocked', role: 'alert', 'data-testid': 'dtl-blocked' }, h('strong', { text: T('confirm_blocked') }), lines.map((x) => h('p', { text: x }))),
      h('div', { class: 'row wrap dtl-foot' }, openChange ? h('button', { type: 'button', class: 'btn', 'data-testid': 'dtl-open-change', text: T('confirm_open_change'), onclick: () => { d.close(); env.openChange?.(tile); } }) : null, closeBtn()));
  };
  const showAsk = ({ notices = [], action = null }) => {
    body.removeAttribute('aria-busy');
    const reason = p.kind === 'space' ? h('input', { name: 'reason', maxlength: 200, 'data-testid': 'dtl-reason', 'aria-label': T('confirm_reason'), placeholder: T('confirm_reason') }) : null;
    const err = h('p', { class: 'err', role: 'alert', hidden: true, 'data-testid': 'dtl-error' });
    const yes = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'dtl-yes', text: T('confirm_yes') });
    const lines = (action?.shown || []).map((n) => noticeText(n));
    const asks = [action?.allowOverbook ? bookingText('over_ask') : null, action?.allowOff ? bookingText('off_ask') : null].filter(Boolean);
    // replaceChildren muuttaisi null-lapset tekstiksi "null": tyhjät karsitaan.
    body.replaceChildren(...[summary(),
      lines.length || asks.length ? h('div', { class: 'dtl-notices nb-warn', role: 'status', 'data-testid': 'dtl-notices' }, lines.map((x) => h('p', { text: x })), asks.map((x) => h('p', { class: 'dtl-ask', text: x }))) : null,
      reason ? h('label', { class: 'fld' }, h('span', { text: T('confirm_reason') }), reason) : null,
      h('p', { class: 'muted', 'data-testid': 'dtl-no-message', text: T('confirm_no_message') }), err,
      h('div', { class: 'row wrap dtl-foot' }, h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'dtl-no', text: T('confirm_no'), onclick: () => d.close() }), yes)].filter(Boolean));
    yes.addEventListener('click', async () => {
      yes.disabled = true; err.hidden = true;
      try {
        if (p.kind === 'space') await api.moveSpace(tile, p, reason?.value);
        else await api.moveShift(tile, p, { allowOverbook: !!action?.allowOverbook, allowOff: !!action?.allowOff });
        env.clearCache?.();
        toast(p.kind === 'space' ? T('toast_done_space', { space: spaceName(refs, columns, p.to_code) }) : T('toast_done'));
        d.close(); env.reload?.();
      } catch (e) { err.textContent = T('err_generic', { error: errMsg(e) }); err.hidden = false; yes.disabled = false; }
    });
    yes.focus?.();
  };
  (async () => {
    try {
      if (p.kind === 'space') {
        if (p.clash) return showBlocked([T('confirm_space_clash')]);
        return showAsk({});
      }
      const chk = await api.checkShift(tile, p);
      const action = bookingAction(chk.notices, isAdmin);
      const lines = [];
      if (chk.blockedCode) lines.push(T('err_preview', { error: chk.blockedCode }));
      if (action.blocked.length) lines.push(...action.blocked.map((n) => noticeText(n)));
      if (!chk.price.ok) {
        lines.push(chk.price.reason === 'changes' ? T('confirm_price_changes', { old: chk.price.oldTotal.toFixed(2).replace('.', ',') + ' €', new: chk.price.newTotal.toFixed(2).replace('.', ',') + ' €' }) : T('confirm_price_unknown'));
      }
      if (lines.length) return showBlocked(lines, { openChange: !chk.price.ok && !chk.blockedCode });
      return showAsk({ notices: chk.notices, action });
    } catch (e) { showBlocked([T('err_preview', { error: errMsg(e) })]); }
  })();
  return d;
}

/**
 * Aikajana. props: { date, view (admin_day_view), rows (päivän varaukset yhdistettynä: rule_id, product_id, legs, space_code), refs, ctx, custFlags,
 * reload, openOrder(r), openChange(r), clearCache, rpc, todayDate, now, media }. Palauttaa solmun.
 */
export function timelineView(props) {
  const { date, view = {}, rows = [], refs = {}, ctx = {}, custFlags = null, reload, openOrder, openChange, clearCache, rpc = sbRpc, todayDate = null, now = new Date() } = props;
  const can = ctx.can || (() => false);
  const startMs = dayStartMs(date, clockIso);
  const columns = timelineColumns({ resources: refs.resources || [], reservations: rows });
  const tiles = layoutLanes(buildTiles({ reservations: rows, startMs, can, flagFor: custFlags ? (id) => flagFor(custFlags, id) : null }));
  for (const t of tiles) if (!columns.some((c) => c.code === t.col)) columns.push({ code: t.col, name: resName(refs, t.col), kind: t.kind === 'therapist' ? 'person' : 'space' });
  const bands = sessionBands({ sessions: view.sessions || [], reservations: rows, columns, startMs });
  const blocks = blockBands({ blocks: view.blocks || [], startMs });
  const range = timeRange({ tiles, bands, blocks });
  const px = PX_PER_MIN, height = (range.to - range.from) * px;
  const api = createTimelineApi(rpc);
  const env = { api, refs, columns, reload, clearCache, openChange: (t) => openChange?.(t.row), rpc, can };
  const hintId = `dtl-hint-${++seq}`;
  const live = h('p', { class: 'dtl-live muted', role: 'status', 'aria-live': 'polite', 'data-testid': 'dtl-live' });
  const hours = []; for (let m = range.from; m < range.to; m += 60) hours.push(m);
  const axis = h('div', { class: 'dtl-axis', 'aria-hidden': 'true' }, h('div', { class: 'dtl-colhead dtl-axishead', text: T('col_time') }), h('div', { class: 'dtl-axisbody', style: `height:${height}px` }, hours.map((m) => h('span', { class: 'dtl-hour', style: `top:${(m - range.from) * px}px`, text: hhmm(m) }))));
  const colEls = new Map();
  const nowMin = nowMinute(date, todayDate, now, startMs);
  const tileEls = new Map();

  function tileNode(t) {
    const top = (t.startMin - range.from) * px, hgt = Math.max(28, (t.endMin - t.startMin) * px - 2);
    const lanes = t.lanes || 1, lane = t.lane || 0;
    const open = () => openOrder?.(t.row);
    const sp = spaceName(refs, columns, t.col);
    const label = T('tile_label', { name: t.name, persons: t.persons, time: timeText(t.startMin, t.endMin), space: sp });
    const grip = t.movable ? h('button', { type: 'button', class: 'dtl-grip', 'data-testid': 'dtl-grip', 'aria-label': T('grip_label', { name: t.name }), 'aria-describedby': hintId, onclick: (e) => e.stopPropagation() }, h('span', { 'aria-hidden': 'true', text: '⠿' })) : null;
    const chips = t.flags ? flagChips(t.flags, { testid: 'dtl-flags' }) : null;
    const el = h('div', { class: `dtl-tile dtl-${t.kind} dtl-st-${t.status}${t.conflict ? ' dtl-conflict' : ''}${t.movable ? ' dtl-movable' : ''}`, style: `top:${top}px;height:${hgt}px;left:${(lane / lanes) * 100}%;width:${100 / lanes}%`,
      title: label, 'data-testid': 'dtl-tile', 'data-res': String(t.resId), 'data-col': t.col, 'data-start': t.startIso, 'data-kind': t.kind },
      grip,
      h('button', { type: 'button', class: 'dtl-open', 'data-testid': 'dtl-open', 'aria-label': `${label}. ${T('tile_open', { order: t.orderNo })}`, onclick: open },
        h('strong', { class: 'dtl-name', text: t.name }), ' ', h('span', { class: 'dtl-n', text: T('tile_persons', { n: t.persons }) }),
        hgt >= 44 ? h('span', { class: 'dtl-time', text: t.kind === 'therapist' ? `${T('tile_therapist')} · ${timeText(t.startMin, t.endMin)}` : timeText(t.startMin, t.endMin) }) : null,
        hgt >= 64 && t.productName ? h('span', { class: 'dtl-prod', text: t.productName }) : null),
      chips || t.conflict ? h('div', { class: 'dtl-meta' }, chips, t.conflict ? h('span', { class: 'badge err dtl-conflict-badge', 'data-testid': 'dtl-conflict', text: T('conflict_badge') }) : null) : null);
    tileEls.set(t.key, el);
    if (grip) wireDrag(t, el, grip);
    return el;
  }

  function wireDrag(t, el, grip) {
    const rects = () => [...colEls.entries()].map(([code, c]) => { const r = c.getBoundingClientRect(); return { code, left: r.left, right: r.right }; });
    const targets = dropColumns(t, { columns, can });
    const clear = () => { el.style.transform = ''; el.removeAttribute('data-moving'); for (const c of colEls.values()) { c.removeAttribute('data-drop'); } root.removeAttribute('aria-busy'); live.textContent = ''; };
    const ctl = createDragController({
      tile: t, rects, range, columns,
      propose: (target) => proposeMove(t, target, { date, startMs, bands, can, columns, tiles }),
      onPreview: ({ dx, dy, col, startMin, proposal }) => {
        el.style.transform = `translate(${dx}px,${dy}px)`; el.setAttribute('data-moving', '');
        for (const [code, c] of colEls) c.setAttribute('data-drop', targets.includes(code) ? 'ok' : 'no');
        const ok = proposal.kind !== 'none';
        const to = proposal.to || { col: col || t.col, startMin, endMin: startMin + (t.endMin - t.startMin) };
        live.textContent = ok ? T('moving', { space: spaceName(refs, columns, to.col), time: timeText(to.startMin, to.endMin) }) : (proposal.reason === 'no_change' ? '' : `${T('moving_no')}: ${reasonText(proposal.reason)}`);
      },
      onDrop: ({ proposal }) => {
        clear();
        if (proposal.kind === 'none') { if (proposal.reason !== 'no_change') toast(reasonText(proposal.reason), 'err'); return; }
        moveDialog(t, proposal, env);
      },
      onCancel: clear,
    });
    // Pitkä päivä ei mahdu ruutuun: sivu vierii vedon aikana, kun osoitin on ylä- tai alareunassa.
    const scrollNow = () => (typeof window !== 'undefined' && Number.isFinite(window.scrollY) ? window.scrollY : 0);
    let pointer = null, scroll0 = 0, edge = null;
    const stopEdge = () => { if (edge) { clearInterval(edge); edge = null; } };
    const startEdge = () => {
      if (edge || typeof window === 'undefined' || typeof window.scrollBy !== 'function') return;
      edge = setInterval(() => {
        if (!pointer || !ctl.active) return stopEdge();
        const vh = window.innerHeight || 0;
        const dy = pointer.y < 70 ? -14 : vh && pointer.y > vh - 70 ? 14 : 0;
        if (!dy) return;
        window.scrollBy(0, dy); ctl.move(pointer.x, pointer.y, scrollNow() - scroll0);
      }, 30);
    };
    grip.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button > 0) return;
      e.preventDefault?.(); grip.setPointerCapture?.(e.pointerId); root.setAttribute('aria-busy', 'true');
      pointer = { x: e.clientX, y: e.clientY }; scroll0 = scrollNow(); ctl.begin(e.clientX, e.clientY); startEdge();
    });
    grip.addEventListener('pointermove', (e) => { if (ctl.active) { pointer = { x: e.clientX, y: e.clientY }; ctl.move(e.clientX, e.clientY, scrollNow() - scroll0); } });
    grip.addEventListener('pointerup', (e) => { stopEdge(); if (ctl.active) { grip.releasePointerCapture?.(e.pointerId); ctl.end(); } });
    grip.addEventListener('pointercancel', () => { stopEdge(); ctl.cancel(); });
    grip.addEventListener('keydown', (e) => {
      const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', PageUp: 'pageup', PageDown: 'pagedown' };
      if (map[e.key]) { e.preventDefault?.(); root.setAttribute('aria-busy', 'true'); ctl.nudge(map[e.key]); return; }
      if ((e.key === 'Enter' || e.key === ' ') && ctl.active) { e.preventDefault?.(); ctl.end(); return; }
      if (e.key === 'Escape' && ctl.active) { e.preventDefault?.(); ctl.cancel(); }
    });
    grip.addEventListener('blur', () => { if (ctl.active) ctl.cancel(); });
    t.controller = ctl;
  }

  const colNode = (c) => {
    const mine = tiles.filter((t) => t.col === c.code);
    const body = h('div', { class: 'dtl-colbody', style: `height:${height}px` },
      bands.filter((b) => b.col === c.code).map((b) => h('div', { class: `dtl-band dtl-band-${b.mode}${b.status === 'full' ? ' dtl-band-full' : ''}`, 'data-testid': 'dtl-session', 'data-rule': String(b.ruleId), style: `top:${(b.startMin - range.from) * px}px;height:${(b.endMin - b.startMin) * px}px`, 'aria-hidden': 'true' },
        h('span', { class: 'dtl-bandlbl', text: `${b.label}${b.status === 'full' ? ` · ${T('session_full')}` : b.remaining != null ? ` · ${T('session_free', { n: b.remaining })}` : ''}` }))),
      blocks.filter((b) => b.col === c.code).map((b) => h('div', { class: 'dtl-block', 'data-testid': 'dtl-block', style: `top:${(Math.max(b.startMin, range.from) - range.from) * px}px;height:${(Math.min(b.endMin, range.to) - Math.max(b.startMin, range.from)) * px}px`, title: b.reason || T('block_label') }, h('span', { class: 'dtl-blocklbl', text: b.reason || T('block_label') }))),
      mine.map(tileNode),
      nowMin != null && nowMin >= range.from && nowMin <= range.to ? h('div', { class: 'dtl-now', 'aria-hidden': 'true', style: `top:${(nowMin - range.from) * px}px` }) : null);
    const col = h('div', { class: `dtl-col dtl-col-${c.kind}`, 'data-testid': `dtl-col-${c.code}`, 'data-col': c.code, role: 'group', 'aria-label': c.name },
      h('div', { class: 'dtl-colhead' }, h('strong', { text: c.name }), c.kind === 'person' ? h('small', { class: 'muted', text: T('col_person') }) : null), body);
    colEls.set(c.code, col);
    return col;
  };
  // Sarakkeen vähimmäisleveys kasvaa rinnakkaisten laattojen määrän mukaan (yksi laatta ≥ 120 px), jotta nimet pysyvät luettavina; liika vierii vaakaan.
  const colWidth = (c) => Math.max(170, 120 * tiles.filter((t) => t.col === c.code).reduce((m, t) => Math.max(m, t.lanes || 1), 1));
  const grid = h('div', { class: 'dtl-grid', style: `--dtl-cols:${columns.length};grid-template-columns:var(--dtl-axis) ${columns.map((c) => `minmax(${colWidth(c)}px,1fr)`).join(' ')}` }, axis, columns.map(colNode));
  const root = h('section', { class: 'dtl card', 'data-testid': 'dtl', 'aria-label': T('title') },
    h('p', { class: 'muted dtl-hint', id: hintId, text: T('hint') }), live,
    tiles.length || bands.length || blocks.length ? h('div', { class: 'dtl-scroll', tabindex: '0', role: 'region', 'aria-label': T('title') }, grid) : h('p', { class: 'muted', text: T('empty') }));
  root.timeline = { columns, tiles, bands, blocks, range, env };
  return root;
}
