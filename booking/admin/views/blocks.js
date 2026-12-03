// Sulut (space_blocks): yhteinen lista, lisäys- ja muokkausikkuna päivänäkymälle, Resurssit-näkymälle ja Kalenterille.
// Migraatio 18: kalenterista tulevalla sululla on closure_event_id → merkki "Kalenterisulku", vain luettava (palvelin estää muokkauksen koodilla closure_managed).
// Käsin tehdyt sulut (closure_event_id null) voi poistaa ja (booking_368) muokata; tapahtumasulut (event_block_id) muuttuvat vain tapahtumien hallinnasta.
// UX-vaihe 3 / osa 6: pikavalinnat (koko päivä, huolto, loma) ja esikatselu ennen tallennusta (admin_preview_block): estävät varaukset listana, osuvat vuorot.
import { rpc } from '../sb.js';
import { h, badge, fmtDT, toast, run, dialog, field, helsinkiIso, todayHel, errMsg } from '../ui.js';
import { resName } from './legs.js';
import { calText as T } from '../calendar-texts.js';
import { BLOCK_PRESETS, presetRange, blockFormError, previewSummary, toLocalInput, blockEditable } from '../calendar-fill-logic.js';

const resCode = (b, refs) => b.resource_code || refs?.resources?.find((r) => r.id === b.space_id)?.code || null;
export const isCalendarBlock = (b) => b.closure_event_id != null;
const isEventBlock = (b) => b.event_block_id != null;
const dayOf = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });

/** Sulun laji: kalenteri / tapahtuma / käsin. kinds = Map id → laji palvelimelta (Kalenteri), muuten päätellään kentistä. */
export function blockKind(b, kinds = null) {
  const k = kinds?.get(Number(b.id));
  if (k) return k;
  return isCalendarBlock(b) ? 'calendar' : isEventBlock(b) ? 'event' : 'manual';
}

// opts: { kinds: Map id → laji, can: (permission) => boolean } – molemmat valinnaisia (vanhat kutsut toimivat sellaisenaan)
export function blockList(blocks, refs, reload, emptyText, opts = {}) {
  if (!blocks?.length) return h('p', { class: 'muted', text: emptyText });
  const canManage = typeof opts.can === 'function' ? opts.can('blocks.manage') : true;
  return h('ul', { class: 'reslist blocklist' }, blocks.map((b) => {
    const code = resCode(b, refs), kind = blockKind(b, opts.kinds), cal = kind === 'calendar', evt = kind === 'event';
    return h('li', { class: `resrow block${cal ? ' calblock' : ''}`, 'data-testid': cal ? 'calendar-block' : 'manual-block', 'data-block-id': b.id },
      h('span', { class: 'blk' },
        h('span', { class: 'blk-time', text: `${fmtDT(b.starts_at)} – ${fmtDT(b.ends_at)}` }),
        h('span', { class: 'blk-meta' }, code && code !== 'savusauna' ? badge('space', resName(refs, code)) : null, cal ? badge('muted cal', T('kind_calendar')) : null, evt ? badge('muted cal', T('kind_event')) : null),
        b.reason ? h('span', { class: 'blk-reason', text: b.reason }) : null,
        cal ? h('small', { class: 'muted' }, `${T('kind_calendar_note')} `, h('a', { href: '#/sulkukalenterit', text: T('link_closures') })) : null,
        evt ? h('small', { class: 'muted', text: T('kind_event_note') }) : null),
      cal || evt || !canManage ? null : h('span', { class: 'blk-act row wrap' },
        blockEditable(kind) ? h('button', { type: 'button', class: 'btn ghost sm', 'data-act': 'edit-block', text: T('blk_edit'), onclick: () => blockEditDialog(b, refs, reload) }) : null,
        h('button', { type: 'button', class: 'btn danger sm', 'data-act': 'delete-block', onclick: (e) => run(e.target, async () => { await rpc('admin_delete_block', { p_id: b.id }); toast(T('blk_deleted')); reload(); }) }, T('blk_delete'))));
  }));
}

const SES_TEXT = (s) => (s.status_now === s.status_after ? T('pv_ses_same') : s.status_after === 'full' ? T('pv_ses_full') : T('pv_ses_closed'));

// Esikatselun sisältö: estävät varaukset (lista + linkit päiviin), osuvat vuorot, vapautuvat vuorot ja päällekkäiset sulut.
export function previewBlock(pv) {
  const sum = previewSummary(pv);
  const out = [];
  if (sum.reservations) {
    out.push(h('p', { class: 'err', role: 'alert', 'data-testid': 'block-conflict', text: T('pv_res_blocked', { n: sum.reservations }) }));
    out.push(h('ul', { class: 'reslist blk-conflicts' }, pv.reservations.map((r) => {
      const day = dayOf(r.starts_at || r.claim_start);
      return h('li', { class: 'resrow' }, h('span', { text: T('pv_res_line', { no: r.order_no ?? r.reservation_id, name: r.customer_name || '–', when: fmtDT(r.starts_at || r.claim_start), persons: r.persons ?? '', product: r.product_name || '' }) }), ' ',
        h('a', { class: 'rv-link', href: `#/?d=${day}`, text: T('pv_res_day', { date: day }) }));
    })));
  } else out.push(h('p', { class: 'muted', 'data-testid': 'block-no-conflict', text: T('pv_res_none') }));
  out.push(h('h3', { text: T('pv_ses_title') }));
  if (pv.sessions?.length) {
    out.push(h('ul', { class: 'reslist blk-sessions', 'data-testid': 'block-sessions' }, pv.sessions.slice(0, 30).map((s) => h('li', { class: 'resrow' }, h('span', { text: `${s.label} · ${fmtDT(s.starts_at)} · ${SES_TEXT(s)}` })))));
    if (pv.sessions.length > 30) out.push(h('p', { class: 'muted', text: `+${pv.sessions.length - 30}` }));
  } else out.push(h('p', { class: 'muted', text: T('pv_ses_none') }));
  if (sum.truncated) out.push(h('p', { class: 'muted', text: T('pv_ses_trunc') }));
  if (sum.released) {
    out.push(h('h3', { text: T('pv_rel_title') }), h('ul', { class: 'reslist blk-released', 'data-testid': 'block-released' }, pv.sessions_released.slice(0, 30).map((s) => h('li', { class: 'resrow', text: `${s.label} · ${fmtDT(s.starts_at)}` }))), h('p', { class: 'muted', text: T('pv_rel_note') }));
  }
  if (sum.overlaps) {
    out.push(h('h3', { text: T('pv_ovl_title') }), h('ul', { class: 'reslist' }, pv.overlapping_blocks.map((b) => h('li', { class: 'resrow', text: T('pv_ovl_line', { when: `${fmtDT(b.starts_at)} – ${fmtDT(b.ends_at)}`, reason: b.reason || T('pv_ovl_none') }) }))));
  }
  return out;
}

function openForm({ block = null, date = null, refs, reload }) {
  const edit = !!block;
  const targets = (refs.resources || []).filter((r) => r.kind === 'space' || r.code === 'laura');
  const sel = h('select', { name: 't', 'aria-label': T('f_target'), disabled: edit || null }, targets.map((r) => h('option', { value: r.id, text: r.code === 'laura' ? T('f_target_laura') : r.name, selected: (edit ? r.id === block.space_id : r.code === 'savusauna') || null })));
  const hint = h('small', { class: 'muted', hidden: true, text: T('f_laura_hint') });
  const day0 = date || todayHel();
  const pvBox = h('section', { class: 'blk-preview', 'aria-live': 'polite', 'data-testid': 'block-preview' });
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  const submit = h('button', { class: 'btn primary', type: 'submit', 'data-testid': 'block-save', text: edit ? T('save_edit') : T('save_add') });
  const inS = h('input', { type: 'datetime-local', name: 's', value: edit ? toLocalInput(block.starts_at) : (date ? `${date}T08:00` : ''), required: true });
  const inE = h('input', { type: 'datetime-local', name: 'e', value: edit ? toLocalInput(block.ends_at) : (date ? `${date}T22:00` : ''), required: true });
  const inR = h('input', { name: 'r', placeholder: T('f_reason_ph'), maxlength: 200, value: edit ? (block.reason || '') : '' });
  const pDate = h('input', { type: 'date', name: 'pd', value: day0, 'aria-label': T('preset_date') });
  const pLast = h('input', { type: 'date', name: 'pl', value: day0, 'aria-label': T('preset_last') });
  const presetLabel = { whole_day: T('preset_whole'), service: T('preset_service'), holiday: T('preset_holiday') };
  const apply = (id) => {
    const r = presetRange(id, pDate.value, pLast.value); if (!r) return;
    inS.value = r.s; inE.value = r.e; if (r.reasonKey) inR.value = T(r.reasonKey); else if (!edit) inR.value = '';
    refresh();
  };
  const presets = edit ? null : h('fieldset', { class: 'blk-presets', 'data-testid': 'block-presets' }, h('legend', { text: T('preset_title') }),
    h('div', { class: 'row wrap' }, field(T('preset_date'), pDate), field(T('preset_last'), pLast)),
    h('div', { class: 'row wrap' }, BLOCK_PRESETS.map((id) => h('button', { type: 'button', class: 'btn ghost sm', 'data-preset': id, text: presetLabel[id], onclick: () => apply(id) }))));
  const f = h('form', { class: 'stack' }, field(T('f_target'), sel), hint, presets, field(T('f_start'), inS), field(T('f_end'), inE), field(T('f_reason'), inR), pvBox, err, h('div', { class: 'row wrap' }, submit, h('button', { type: 'button', class: 'btn ghost', text: T('cancel'), onclick: () => d.close() })));
  const upd = () => { hint.hidden = refs.resources.find((r) => r.id === +sel.value)?.code !== 'laura'; };
  sel.addEventListener('change', () => { upd(); refresh(); }); upd();
  const d = dialog(edit ? T('dlg_edit') : T('dlg_add'), f, { wide: true });

  let seq = 0, timer = null, canSave = true;
  async function refresh() {
    const mine = ++seq;
    const bad = blockFormError({ s: f.s.value, e: f.e.value });
    err.hidden = !bad; if (bad) err.textContent = T(bad);
    if (bad) { pvBox.replaceChildren(); canSave = false; submit.disabled = true; return; }
    pvBox.replaceChildren(h('p', { class: 'muted', text: T('pv_loading') }));
    submit.disabled = true;
    try {
      const pv = await rpc('admin_preview_block', { p_space_id: +sel.value, p_starts_at: helsinkiIso(f.s.value), p_ends_at: helsinkiIso(f.e.value), p_block_id: edit ? block.id : null });
      if (mine !== seq) return;
      canSave = pv?.can_save === true;
      pvBox.replaceChildren(h('h3', { text: T('pv_title') }), ...previewBlock(pv));
    } catch (e) {
      if (mine !== seq) return;
      canSave = true;   // palvelin tarkistaa uudelleen tallennettaessa
      pvBox.replaceChildren(h('p', { class: 'muted', text: `${T('pv_failed')} (${errMsg(e)})` }));
    }
    submit.disabled = !canSave;
  }
  const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 250); };
  for (const el of [inS, inE]) el.addEventListener('input', later);
  f.addEventListener('submit', (ev) => { ev.preventDefault(); run(submit, async () => {
    const reason = inR.value.trim() || null;
    if (edit) {
      const r = await rpc('admin_update_block', { p_id: block.id, p_starts_at: helsinkiIso(f.s.value), p_ends_at: helsinkiIso(f.e.value), p_reason: reason });
      toast(r?.unchanged ? T('saved_same') : T('saved_edit'));
    } else {
      await rpc('admin_create_block', { p_space_id: +sel.value, p_starts_at: helsinkiIso(f.s.value), p_ends_at: helsinkiIso(f.e.value), p_reason: reason });
      toast(T('saved_add'));
    }
    d.close(); reload();
  }); });
  if (f.s.value && f.e.value) refresh(); else { submit.disabled = true; }
  return d;
}

// Lisäysikkuna: kohde (tila tai Laura), aika (pikavalinnat: koko päivä, huolto, loma), syy ja esikatselu. date = oletuspäivä (päivänäkymä) tai null
export function blockDialog(date, refs, reload) { return openForm({ date, refs, reload }); }
// Muokkausikkuna käsin tehdylle sululle (admin_update_block)
export function blockEditDialog(block, refs, reload) { return openForm({ block, refs, reload }); }
