// Asetukset › Tekstit (UX-vaihe 3, osa 1; luonnos 07): sähköpostien, kaupan ja sivuston tekstit FI/EN rinnakkain. Haku, alueet ja suodattimet, paikkamerkkien ja
// pituuden tarkistus ennen tallennusta, esikatselu, ehdotus / hyväksyntä / julkaisu, versiohistoria ja palautus. Kaikki kulkee olemassa olevien RPC:iden kautta
// (admin_texts_list/versions/approve/reject/rollback/mark_reviewed, texts_propose); palvelin tarkistaa oikeudet, luokat (normal/protected/locked) ja eskaloinnin.
// Hinnat, ALV ja URL:t ovat luokkaa locked: näkymä näyttää ne vain luettavina. Tekstit julkaistaan ilman uutta sivustojulkaisua (live-texts, public_site_texts_since);
// jokaisen avaimen kohdalla kerrotaan, milloin muutos näkyy (whereShown).
import { rpc } from '../sb.js';
import { h, badge, dialog, toast, run, errMsg, tabs, chip, alertBox, emptyState, skeleton, fmtDT } from '../ui.js';
import { confirmAsk } from '../confirm.js';
import { tt, loadTextsTexts } from '../texts-texts.js';
import * as L from '../texts-logic.js';

const PAGE = 60;           // rivejä / haku / prefiksi (FI+EN-rivit erikseen)
const SEARCH_DELAY = 300;

async function loadLiveManifest() {
  try {
    const r = await fetch(new URL('../texts-live.json', location.href), { cache: 'no-cache' });
    if (!r.ok) return null;
    return L.liveKeySets(await r.json());
  } catch { return null; }
}

const flagBadge = (f) => ({
  locked: () => badge('muted', tt('flag_locked')), protected: () => badge('warn', tt('flag_protected')), pending: () => badge('warn', tt('flag_pending')),
  en_stale: () => badge('err', tt('flag_en_stale')), review: () => badge('warn', tt('flag_review')), missing: () => badge('err', tt('flag_missing')),
}[f]?.() || null);

const rowFromVersions = (v) => (v ? { ...v.text, pending_count: (v.versions || []).filter((x) => ['draft', 'proposed', 'approved'].includes(x.status)).length } : null);
const notFound = (e) => L.errCode(e) === 'not_found';

export async function render({ ctx }) {
  await loadTextsTexts(rpc);
  const can = (p) => ctx.can(p);
  if (!(can('texts.approve') || can('texts.approve_protected') || can('texts.manage'))) return [h('p', { class: 'err', role: 'alert', text: tt('no_access') })];
  const live = await loadLiveManifest();
  const st = { area: L.AREAS[0].id, family: 'all', filter: 'all', q: '', cursors: new Map(), rows: [], loading: false, seq: 0 };
  const entries = () => L.groupRows(st.rows).filter((e) => L.matchesFilter(e, st.filter));

  const listHost = h('div', { class: 'tx-list-host', 'data-testid': 'texts-list' });
  const status = h('p', { class: 'muted', role: 'status', 'aria-live': 'polite', 'data-testid': 'texts-status' });
  const moreBtn = h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'texts-more', text: tt('more'), onclick: () => load(false) });

  // ---------- haku ----------
  async function load(reset) {
    const seq = ++st.seq;
    if (reset) { st.cursors = new Map(); st.rows = []; }
    st.loading = true; moreBtn.disabled = true;
    if (reset) listHost.replaceChildren(skeleton(tt('loading')));
    const prefixes = L.prefixesFor(st.area, st.family);
    try {
      const todo = prefixes.filter((p) => !st.cursors.get(p)?.done);
      const res = await Promise.all(todo.map(async (p) => {
        const c = st.cursors.get(p) || { offset: 0, total: 0, done: false };
        const r = await rpc('admin_texts_list', {
          p_prefix: p, p_lang: st.filter === 'en_stale' ? 'en' : null, p_status: null, p_class: null, p_q: st.q.trim() || null,
          p_needs_review: st.filter === 'review' ? true : null, p_missing: st.filter === 'missing', p_pending: st.filter === 'pending', p_limit: PAGE, p_offset: c.offset,
        });
        return [p, c, r];
      }));
      if (seq !== st.seq) return;
      for (const [p, c, r] of res) {
        const items = Array.isArray(r?.items) ? r.items : [];
        const offset = c.offset + items.length;
        st.cursors.set(p, { offset, total: r?.total ?? offset, done: !items.length || offset >= (r?.total ?? 0) });
        st.rows.push(...items);
      }
    } catch (e) {
      if (seq !== st.seq) return;
      listHost.replaceChildren(alertBox('danger', tt('load_failed', { error: errMsg(e) }), ' ', h('button', { type: 'button', class: 'btn ghost', text: tt('retry'), onclick: () => load(true) })));
      st.loading = false; return;
    }
    st.loading = false; drawList();
  }

  function drawList() {
    const list = entries();
    const total = [...st.cursors.values()].reduce((s, c) => s + (c.total || 0), 0), more = [...st.cursors.values()].some((c) => !c.done);
    status.textContent = tt('count', { shown: list.length, total });
    moreBtn.disabled = false; moreBtn.hidden = !more;
    if (!list.length) { listHost.replaceChildren(emptyState(st.q || st.filter !== 'all' ? tt('empty_filtered') : tt('empty'))); return; }
    listHost.replaceChildren(h('ul', { class: 'tx-list', 'aria-label': tt('list_label') }, list.map((e) => {
      const fl = L.flagsOf(e);
      const fiText = e.fi?.text || '', enText = e.en?.text || '';
      return h('li', {}, h('button', { type: 'button', class: 'tx-row', 'data-testid': 'text-row', 'data-key': e.key, onclick: () => openEditor(e.key) },
        h('span', { class: 'tx-key', text: e.key }),
        h('span', { class: 'tx-excerpt', text: fiText ? clip(fiText) : '—' }),
        h('span', { class: 'tx-excerpt tx-en', lang: 'en', text: enText ? clip(enText) : (e.en ? tt('en_missing') : '') }),
        h('span', { class: 'tx-flags' }, fl.map(flagBadge))));
    })));
  }
  const clip = (s) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > 90 ? `${t.slice(0, 89)}…` : t; };

  // ---------- yläosa ----------
  const areaTabs = tabs({ label: tt('areas_label'), idPrefix: 'tx-area', testid: 'texts-areas', selected: st.area, controls: 'tx-panel',
    items: L.AREAS.map((a) => ({ id: a.id, text: tt(`area_${a.id}`), controls: 'tx-panel', testid: `texts-area-${a.id}` })),
    onSelect: (id) => { st.area = id; document.getElementById('tx-panel')?.setAttribute('aria-labelledby', `tx-area-${id}`); st.family = 'all'; drawFamilies(); areaTabs.select(id); load(true); } });
  const famSel = h('select', { id: 'tx-family', 'data-testid': 'texts-family', onchange: (e) => { st.family = e.target.value; load(true); } });
  const drawFamilies = () => {
    const a = L.areaById(st.area);
    famSel.replaceChildren(h('option', { value: 'all', text: tt('family_all') }), ...a.families.map((f) => h('option', { value: f.id, text: tt(`family_${f.id}`) })));
    famSel.value = st.family; famSel.closest?.('.fld')?.toggleAttribute('hidden', a.families.length < 2);
  };
  const filterSel = h('select', { id: 'tx-filter', 'data-testid': 'texts-filter', onchange: (e) => { st.filter = e.target.value; load(true); } },
    ['all', 'pending', 'review', 'en_stale', 'missing'].map((f) => h('option', { value: f, text: tt(`filter_${f}`) })));
  let timer = null;
  const search = h('input', { type: 'search', id: 'tx-search', 'data-testid': 'texts-search', placeholder: tt('search_ph'), autocomplete: 'off', oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { st.q = e.target.value; load(true); }, SEARCH_DELAY); } });
  const fld = (id, label, input, extra = {}) => h('div', { class: 'fld tx-fld', ...extra }, h('label', { for: id, text: label }), input);
  const toolbar = h('div', { class: 'tx-toolbar row wrap' }, fld('tx-search', tt('search_label'), search), fld('tx-family', tt('family_label'), famSel), fld('tx-filter', tt('filter_label'), filterSel));
  drawFamilies();

  // ---------- muokkain ----------
  async function openEditor(key) {
    let data;
    try {
      const [fi, en] = await Promise.all(['fi', 'en'].map((l) => rpc('admin_texts_versions', { p_key: key, p_lang: l }).catch((e) => (notFound(e) ? null : Promise.reject(e)))));
      data = { fi, en };
    } catch (e) { toast(errMsg(e), 'err'); return; }
    const host = h('div', { class: 'stack tx-editor', 'data-testid': 'text-editor', 'data-key': key });
    const dlg = dialog(key, host, { wide: true });
    dlg.classList.add('tx-dlg');
    const refresh = async () => {
      const [fi, en] = await Promise.all(['fi', 'en'].map((l) => rpc('admin_texts_versions', { p_key: key, p_lang: l }).catch((e) => (notFound(e) ? null : Promise.reject(e)))));
      data = { fi, en };
      for (const l of ['fi', 'en']) { const r = rowFromVersions(data[l]); if (r) { const i = st.rows.findIndex((x) => x.key === key && x.lang === l); if (i >= 0) st.rows[i] = { ...st.rows[i], ...r }; } }
      drawList(); paint();
    };
    const paint = () => host.replaceChildren(...editorBody(key, data, { refresh, close: () => dlg.close() }));
    paint();
  }

  function editorBody(key, data, { refresh, close }) {
    const meta = data.fi?.text || data.en?.text;
    const cls = meta?.class || 'normal';
    const out = [];
    const shown = (l) => L.whereShown(key, l, live);
    out.push(h('div', { class: 'row wrap tx-meta' },
      cls === 'locked' ? badge('muted', tt('flag_locked')) : cls === 'protected' ? badge('warn', tt('flag_protected')) : null,
      h('span', { class: 'muted', text: tt(`shown_${shown('fi')}`) })));
    if (cls === 'locked') out.push(alertBox('info', tt('locked_note')));
    else if (cls === 'protected') out.push(alertBox('info', tt('protected_note')));
    const cols = h('div', { class: 'tx-cols' });
    const model = {};
    const reason = h('input', { type: 'text', id: 'tx-reason', maxlength: 200, 'data-testid': 'text-reason' });
    const msg = h('div', { class: 'tx-msg', role: 'status', 'aria-live': 'polite', 'data-testid': 'text-msg' });
    const saveBtn = h('button', { type: 'button', class: 'btn primary', 'data-testid': 'text-publish', text: tt('btn_publish') });
    const propBtn = h('button', { type: 'button', class: 'btn', 'data-testid': 'text-propose', text: tt('btn_propose') });

    const recompute = () => {
      let changed = 0, bad = 0; const plans = [];
      for (const l of ['fi', 'en']) {
        const m = model[l]; if (!m) continue;
        const v = L.validateText(m.ta.value, m.row), dirty = m.ta.value !== (m.row.text || '');
        const esc = dirty ? L.escalation(m.row.text, m.ta.value) : [];
        m.counter.textContent = `${m.ta.value.length} / ${m.row.max_len}`;
        m.counter.classList.toggle('err', m.row.max_len && m.ta.value.length > m.row.max_len);
        m.val.replaceChildren(...(dirty ? v.errors.map((er) => h('p', { class: 'err', text: errText(er) })) : []),
          ...(dirty && v.ok && esc.length ? [h('p', { class: 'warn', text: tt('esc_note', { what: esc.map((x) => tt(`esc_${x}`)).join(', ') }) })] : []));
        m.prev.replaceChildren(...L.previewParts(m.ta.value).map((p) => (p.t === 'ph' ? h('span', { class: 'tx-ph', text: p.v }) : p.v)));
        m.ta.setAttribute('aria-invalid', dirty && !v.ok ? 'true' : 'false');
        if (dirty) { changed++; if (!v.ok) bad++; plans.push(L.savePlan({ can, cls: m.row.class, esc })); }
      }
      const okAll = changed > 0 && bad === 0 && plans.every((p) => p.mode !== 'none');
      saveBtn.disabled = !(okAll && plans.every((p) => p.mode === 'publish'));
      propBtn.disabled = !okAll;
      const why = plans.find((p) => p.mode === 'propose');
      msg.textContent = changed && why ? tt(`plan_${why.reason}`) : '';
    };
    const errText = (er) => {
      if (er.code === 'too_long') return tt('err_too_long', { n: er.n, max: er.max });
      if (er.code === 'placeholder_mismatch') return tt('err_placeholder_mismatch', { missing: er.missing.join(' ') || '—', extra: er.extra.join(' ') || '—' });
      if (er.code === 'placeholder_invalid') return tt('err_placeholder_invalid', { tokens: (er.tokens || []).join(' ') || '{{ }}' });
      return tt(`err_${er.code}`);
    };

    for (const l of ['fi', 'en']) {
      const d = data[l];
      if (!d) { cols.append(h('section', { class: 'tx-col', lang: l }, h('h3', { text: tt(`lang_${l}`) }), h('p', { class: 'muted', text: tt('lang_missing') }))); continue; }
      const row = d.text;
      const editable = row.class !== 'locked' && can('texts.propose');
      const ta = h('textarea', { id: `tx-ta-${l}`, rows: row.kind === 'plain' && (row.max_len || 0) <= 200 ? 3 : 7, lang: l, readonly: editable ? null : true, 'data-testid': `text-input-${l}`, 'aria-describedby': `tx-val-${l}` });
      ta.value = row.text || '';
      const chips = h('div', { class: 'row wrap tx-chips', 'aria-label': tt('ph_label') }, (row.placeholders || []).map((p) => chip(p, { testid: 'text-ph', onclick: () => { const r = L.insertAt(ta.value, p, ta.selectionStart, ta.selectionEnd); ta.value = r.text; ta.focus(); ta.setSelectionRange(r.caret, r.caret); recompute(); } })));
      const counter = h('span', { class: 'muted tx-counter' });
      const val = h('div', { id: `tx-val-${l}`, class: 'tx-val', 'aria-live': 'polite' });
      const prev = h('div', { class: 'tx-prev', 'aria-label': tt('preview') });
      model[l] = { ta, row, counter, val, prev };
      ta.addEventListener('input', recompute);
      const flags = L.flagsOf({ fi: l === 'fi' ? row : null, en: l === 'en' ? row : null });
      const hist = historyBlock(l, d, row, { refresh });
      cols.append(h('section', { class: 'tx-col', lang: l, 'data-testid': `text-col-${l}` },
        h('div', { class: 'row wrap' }, h('h3', { text: tt(`lang_${l}`) }), h('span', { class: 'muted', text: tt('version_n', { n: row.version || 0 }) }), flags.filter((f) => f !== 'protected' && f !== 'locked').map(flagBadge)),
        row.needs_translation && l === 'en' ? h('p', { class: 'warn', text: tt('en_stale_note') }) : null,
        row.review_note ? h('p', { class: 'muted', text: row.review_note }) : null,
        h('label', { class: 'sr-only', for: `tx-ta-${l}`, text: tt(`lang_${l}`) }), ta, counter,
        editable && chips.childNodes.length ? h('div', {}, h('small', { class: 'muted', text: tt('ph_hint') }), chips) : null,
        val, h('div', { class: 'tx-prevwrap' }, h('small', { class: 'muted', text: tt('preview') }), prev),
        row.needs_review && can('texts.approve') ? h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'text-reviewed', text: tt('btn_reviewed'), onclick: (ev) => run(ev.currentTarget, async () => { await rpc('admin_texts_mark_reviewed', { p_key: key, p_lang: l, p_note: null }); toast(tt('reviewed_ok')); await refresh(); }) }) : null,
        hist));
    }
    out.push(cols);

    if (cls !== 'locked' && can('texts.propose')) {
      const after = (results) => {
        const pub = results.filter((r) => r.status === 'published'), prop = results.filter((r) => r.status !== 'published');
        if (pub.length) toast(tt(`saved_${shown(pub[0].lang)}`)); if (prop.length) toast(tt('saved_proposed'));
      };
      const doSave = async (mode, btn) => {
        const results = [];
        await run(btn, async () => {
          for (const l of ['fi', 'en']) {
            const m = model[l]; if (!m || m.ta.value === (m.row.text || '')) continue;
            try { results.push({ lang: l, status: await saveLang(key, l, m.ta.value, reason.value, mode) }); } catch (e) {
              if (L.errCode(e) === 'stale_base') { toast(tt('stale'), 'err'); await refresh(); return; }
              toast(errMsg(e), 'err'); break;
            }
          }
          if (results.length) { after(results); await refresh(); }
        });
      };
      saveBtn.addEventListener('click', () => doSave('publish', saveBtn));
      propBtn.addEventListener('click', () => doSave('propose', propBtn));
      out.push(h('div', { class: 'fld' }, h('label', { for: 'tx-reason', text: tt('reason_label') }), reason));
      out.push(msg, h('div', { class: 'row wrap tx-actions' }, saveBtn, propBtn, h('button', { type: 'button', class: 'btn ghost', text: tt('btn_close'), onclick: close })));
      saveBtn.disabled = true; propBtn.disabled = true; recompute();
    } else out.push(h('div', { class: 'row wrap tx-actions' }, h('button', { type: 'button', class: 'btn ghost', text: tt('btn_close'), onclick: close })));
    return out;
  }

  async function saveLang(key, lang, text, reason, mode) {
    const r = await rpc('texts_propose', { p_key: key, p_lang: lang, p_text: text, p_reason: reason.trim() || null, p_draft: false });
    if (r?.status === 'published') return 'published';
    if (mode !== 'publish') return 'proposed';
    try { const a = await rpc('admin_texts_approve', { p_version_id: r.version_id, p_note: reason.trim() || null, p_publish: true }); return a?.status === 'published' ? 'published' : 'proposed'; } catch (e) {
      if (['self_approval', 'forbidden'].includes(L.errCode(e))) return 'proposed';   // ehdotus jäi voimaan: toinen hyväksyjä julkaisee
      throw e;
    }
  }

  function historyBlock(lang, d, row, { refresh }) {
    const vs = Array.isArray(d.versions) ? d.versions : [];
    const body = vs.length ? h('ol', { class: 'tx-hist', reversed: true }, vs.map((v) => {
      const acts = L.versionActions(v, { can, cls: row.class });
      const act = (label, fn, testid, kind = 'ghost') => h('button', { type: 'button', class: `btn ${kind}`, 'data-testid': testid, text: label, onclick: (ev) => run(ev.currentTarget, fn) });
      return h('li', { 'data-testid': 'text-version', 'data-version': v.version },
        h('div', { class: 'row wrap' }, h('strong', { text: `v${v.version}` }), badge(L.STATUS_KIND[v.status] || 'muted', tt(`vs_${v.status}`)), v.is_current ? badge('ok', tt('vs_current')) : null,
          h('span', { class: 'muted', text: [v.published_at || v.proposed_at ? fmtDT(v.published_at || v.proposed_at) : '', v.published_by || v.proposed_by || ''].filter(Boolean).join(' · ') })),
        h('p', { class: 'tx-vtext', text: clip(v.text) }),
        v.reason || v.note ? h('p', { class: 'muted', text: [v.reason, v.note].filter(Boolean).join(' · ') }) : null,
        acts.length ? h('div', { class: 'row wrap' },
          acts.includes('approve') ? act(tt('btn_publish'), async () => { await rpc('admin_texts_approve', { p_version_id: v.version_id, p_note: null, p_publish: true }); toast(tt(`saved_${L.whereShown(row.key, lang, live)}`)); await refresh(); }, 'version-approve', 'primary') : null,
          acts.includes('reject') ? act(tt('btn_reject'), async () => { await rpc('admin_texts_reject', { p_version_id: v.version_id, p_note: null }); toast(tt('rejected_ok')); await refresh(); }, 'version-reject') : null,
          acts.includes('rollback') ? act(tt('btn_rollback'), async () => {
            if (!(await confirmAsk([tt('rollback_body', { n: v.version }), clip(v.text)], { title: tt('rollback_title'), yes: tt('btn_rollback'), no: tt('btn_cancel') }))) return;
            await rpc('admin_texts_rollback', { p_key: row.key, p_lang: lang, p_to_version: v.version, p_note: null }); toast(tt(`saved_${L.whereShown(row.key, lang, live)}`)); await refresh();
          }, 'version-rollback') : null) : null);
    })) : h('p', { class: 'muted', text: tt('hist_empty') });
    return h('details', { class: 'tx-histwrap', 'data-testid': 'text-history' }, h('summary', { text: tt('hist_title', { n: vs.length }) }), body);
  }

  const out = h('div', { class: 'tx-view', 'data-testid': 'texts-view' },
    h('h1', { text: tt('title') }), h('p', { class: 'muted', text: tt('intro') }), areaTabs, toolbar, status,
    h('div', { id: 'tx-panel', role: 'tabpanel', 'aria-labelledby': 'tx-area-email' }, listHost, h('div', { class: 'row', style: 'justify-content:center;margin-top:8px' }, moreBtn)));
  load(true);
  return out;
}
