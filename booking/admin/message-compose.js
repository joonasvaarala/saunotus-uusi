// UX-vaihe 3 / osa 9 (HALL-VIESTIT-01): yksi viestikomponentti: paikkamerkkipainikkeet, FI/EN-tarkistus ja esikatselu.
// Esikatselu on vain luku (booking.admin_message_preview): ei lähetä mitään, ei käytä oikeita asiakastietoja. Testilähetystä ei ole.
// Käyttö: const c = messageCompose({ kind, form, readFields, rpc }); lomakkeeseen c.el; c.destroy() dialogin sulkeutuessa.
import { h, errMsg } from './ui.js';
import { richToText } from './rich-text.js';
import { PLACEHOLDER_SETS, placeholderReport, reportWarnings, readPreview, previewArgs } from './message-compose-logic.js';
import { msgxText as T } from './viestit-texts.js';

const FOCUSABLE = 'input[name^="subject_"], textarea[name^="short_"], textarea[name^="body_"], .ql-editor';

/** Lisää teksti kohdekenttään kohdistimen kohtaan. Palauttaa true, jos lisäys onnistui. */
export function insertInto(el, text) {
  if (!el) return false;
  if (el.isContentEditable) {
    el.focus();
    return !!el.ownerDocument?.execCommand?.('insertText', false, text);
  }
  if (typeof el.setRangeText === 'function' && 'selectionStart' in el) {
    const a = el.selectionStart ?? el.value.length;
    const b = el.selectionEnd ?? a;
    el.setRangeText(text, a, b, 'end');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();
    return true;
  }
  return false;
}

export function messageCompose({ kind = 'template', form, readFields, rpc, debounceMs = 700, doc = globalThis.document } = {}) {
  const known = PLACEHOLDER_SETS[kind] || [];
  let last = null;
  let tab = 'fi';
  let seq = 0;
  let timer = null;
  let preview = null;
  let failed = null;
  let loading = false;

  const chips = h('div', { class: 'row wrap', 'data-testid': 'compose-chips' }, known.length
    ? known.map((k) => h('button', { type: 'button', class: 'btn sm ghost', 'data-testid': `compose-chip-${k}`, 'aria-label': T('ph_insert', { name: `{${k}}` }),
      onclick: () => {
        const target = last?.isConnected ? last : form?.querySelector?.('.ql-editor, textarea[name="body_fi"], input[name="subject_fi"]');
        insertInto(target, `{${k}}`);
        schedule(0);
      } }, h('code', { text: `{${k}}` })))
    : [h('p', { class: 'muted', text: T('ph_none') })]);
  const warnBox = h('div', { class: 'stack', role: 'status', 'aria-live': 'polite', 'data-testid': 'compose-warnings' });
  const pvHead = h('div', { class: 'row wrap between' });
  const pvBody = h('div', { class: 'stack', 'data-testid': 'compose-preview-body', 'aria-live': 'polite' });
  const tabFi = h('button', { type: 'button', role: 'tab', class: 'btn sm', 'data-testid': 'compose-tab-fi', text: T('pv_tab_fi'), onclick: () => { tab = 'fi'; drawPreview(); } });
  const tabEn = h('button', { type: 'button', role: 'tab', class: 'btn sm', 'data-testid': 'compose-tab-en', text: T('pv_tab_en'), onclick: () => { tab = 'en'; drawPreview(); } });
  const refresh = h('button', { type: 'button', class: 'btn sm ghost', 'data-testid': 'compose-refresh', text: T('pv_refresh'), onclick: () => schedule(0) });
  pvHead.append(h('strong', { text: T('pv_title') }), h('div', { role: 'tablist', 'aria-label': T('pv_tabs'), class: 'row' }, tabFi, tabEn), refresh);

  const el = h('section', { class: 'box stack', 'data-testid': 'message-compose', 'aria-label': T('ph_title') },
    h('strong', { text: T('ph_title') }), h('p', { class: 'muted', text: T('ph_help') }), chips, warnBox,
    h('p', { class: 'muted', text: T('pv_help') }), pvHead, pvBody);

  function block(label, value) {
    return h('div', { class: 'stack' }, h('small', { class: 'muted', text: label }),
      h('div', { class: 'compose-text', text: value ? richToText(value) : T('pv_empty') }));
  }

  function drawWarnings() {
    const fields = readFields?.() || {};
    const rep = placeholderReport(kind, fields);
    const items = reportWarnings(rep).map((w) => h('p', { class: 'notice', 'data-testid': `compose-${w.key}`, text: T(w.key, w.vars) }));
    if (rep.en_fallback.subject || rep.en_fallback.short || rep.en_fallback.body) items.push(h('p', { class: 'muted', 'data-testid': 'compose-warn_en_fallback', text: T('warn_en_fallback') }));
    if (!items.length && known.length && (rep.used.fi.length || rep.used.en.length)) items.push(h('p', { class: 'muted', 'data-testid': 'compose-ph_consistent', text: T('ph_consistent') }));
    warnBox.replaceChildren(...items);
  }

  function drawPreview() {
    tabFi.setAttribute('aria-selected', String(tab === 'fi')); tabFi.classList.toggle('primary', tab === 'fi');
    tabEn.setAttribute('aria-selected', String(tab === 'en')); tabEn.classList.toggle('primary', tab === 'en');
    if (loading && !preview) { pvBody.replaceChildren(h('p', { class: 'muted', text: T('pv_loading') })); return; }
    if (failed) { pvBody.replaceChildren(h('p', { class: 'err', role: 'alert', 'data-testid': 'compose-preview-failed', text: T('pv_failed', { error: failed }) })); return; }
    if (!preview) { pvBody.replaceChildren(); return; }
    const side = preview[tab];
    const kids = [block(T('pv_subject'), side.subject)];
    if (kind === 'template') kids.push(block(T('pv_short'), side.short));
    kids.push(block(T('pv_body'), side.body));
    if (tab === 'en' && (preview.en_fallback.subject || preview.en_fallback.body || preview.en_fallback.short)) kids.push(h('p', { class: 'muted', 'data-testid': 'compose-pv-fallback', text: T('pv_en_fallback') }));
    pvBody.replaceChildren(...kids);
  }

  async function load() {
    const my = ++seq;
    loading = true; failed = null; drawPreview();
    try {
      const res = await rpc('admin_message_preview', previewArgs(kind, readFields?.() || {}));
      if (my !== seq) return;
      preview = readPreview(res);
      if (!preview) failed = '?';
    } catch (e) {
      if (my !== seq) return;
      failed = errMsg(e);
    }
    loading = false; drawPreview();
  }

  function schedule(ms = debounceMs) {
    drawWarnings();
    clearTimeout(timer);
    timer = setTimeout(load, ms);
  }

  const onFocus = (e) => { if (e.target?.matches?.(FOCUSABLE)) last = e.target; };
  const onInput = () => schedule();
  form?.addEventListener?.('focusin', onFocus);
  form?.addEventListener?.('input', onInput);
  schedule(0);

  return {
    el,
    refresh: () => schedule(0),
    destroy() { clearTimeout(timer); seq++; form?.removeEventListener?.('focusin', onFocus); form?.removeEventListener?.('input', onInput); },
  };
}
