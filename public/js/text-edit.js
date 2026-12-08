// Tekstien muokkaus suoraan sivulla ("kynä", UX-vaihe 3, osa 2; Joonas 3.12.2026).
// Latautuu VAIN, kun selaimessa on hallinnan istunto (live-texts.js tarkistaa localStorage-avaimen booking.session); asiakkaat eivät lataa tätä koodia.
// Käyttää samoja RPC:itä ja oikeuksia kuin hallinnan Tekstit-näkymä: texts_propose, admin_texts_approve, admin_texts_list. Palvelin tarkistaa aina oikeudet, luokat
// (normal/protected/locked), eskaloinnin (numerot, hinnat, kellonajat, yhteystiedot, linkit → suojattu) ja itsehyväksyntäesteen; täällä näytetään vain valmiiksi, mitä tapahtuu.
// Hinnat ja linkit pysyvät lukittuina: muokataan vain data-tx-elementtien tekstiä ja data-tx-attr-attribuuttien (alt, aria-label, title, placeholder) arvoja, ei koskaan href/src.
// Käyttöliittymä on Shadow DOM:ssa (sivun tyylit eivät vaikuta eikä se vaikuta sivuun); kynäpainike on kiinteästi vasemmassa alakulmassa, joten sivun asettelu ei muutu.
import { rpc, getSession } from './text-edit/sb.js';
import * as L from './text-edit/texts-logic.js';
import { tt } from './text-edit/texts-texts.js';

const TX_ATTRS = ['alt', 'aria-label', 'title', 'placeholder'];

/** Sivun muokattavat kohdat: [{ el, kind: 'text'|'attr', key, attr? }]. Pelkkä luku, ei DOM-muutoksia. */
export function targetsOf(doc) {
  const out = [];
  for (const el of doc.querySelectorAll('[data-tx]')) out.push({ el, kind: 'text', key: el.getAttribute('data-tx') });
  for (const el of doc.querySelectorAll('[data-tx-attr]')) {
    for (const pair of String(el.getAttribute('data-tx-attr') || '').split(' ')) {
      const i = pair.indexOf(':'), attr = pair.slice(0, i);
      if (i > 0 && TX_ATTRS.includes(attr)) out.push({ el, kind: 'attr', key: pair.slice(i + 1), attr });
    }
  }
  return out;
}

/** Klikattu kohta → kohde (teksti ensin, sitten attribuutti). */
export function targetAt(node) {
  const textEl = node?.closest?.('[data-tx]');
  if (textEl) {
    const auto = textEl.getAttribute('data-tx-auto');
    const cands = String(textEl.getAttribute('data-tx-cands') || '').split(' ').filter(Boolean);
    return { el: textEl, kind: 'text', key: textEl.getAttribute('data-tx'), auto: !!auto, tpl: auto === 'tpl', cands };
  }
  const attrEl = node?.closest?.('[data-tx-attr]');
  if (!attrEl) return null;
  const pair = String(attrEl.getAttribute('data-tx-attr') || '').split(' ').find((p) => p.indexOf(':') > 0 && TX_ATTRS.includes(p.slice(0, p.indexOf(':'))));
  if (!pair) return null;
  const i = pair.indexOf(':');
  return { el: attrEl, kind: 'attr', key: pair.slice(i + 1), attr: pair.slice(0, i), auto: String(attrEl.getAttribute('data-tx-attr-auto') || '').split(' ').includes(pair), tpl: false, cands: [] };
}

/** Julkaistu teksti sivulle: kaikki saman avaimen kohdat (teksti ja attribuutit). Palauttaa muutettujen määrän. */
export function patchPage(doc, key, text) {
  let n = 0;
  if (/\{\{[^{}]*\}\}/.test(String(text))) return 0;            // paikkamerkillinen teksti: sivu täyttää sen itse (näkyy uudelleenlatauksessa / julkaisussa)
  for (const t of targetsOf(doc)) {
    if (t.key !== key || (t.kind === 'text' && t.el.getAttribute('data-tx-auto') === 'tpl')) continue;
    if (t.kind === 'text') { if (!t.el.children?.length && t.el.textContent !== text) { t.el.textContent = text; n++; } }
    else if (t.el.getAttribute(t.attr) !== text) { t.el.setAttribute(t.attr, text); n++; }
  }
  return n;
}

// ---- Selaimessa piirretyt tekstit (kauppa, tilaussivu, viikko-ohjelma; Joonas 8.12.2026: "kaikki tekstit muokattaviksi koko sivustolla") ----
// Buildin merkinnät (data-tx) kattavat staattisen HTML:n. Kaupan näkymät piirtää JavaScript sanakirjoista, joiden tekstit tulevat samoista sivuteksteistä
// (ui.*), joten muokkaustilassa tunnistetaan elementit, joiden teksti on täsmälleen yhden sivutekstin teksti (tai paikkamerkillisen mallin mukainen), ja niille
// lisätään data-tx (+ data-tx-auto). Tämä tehdään VAIN kynän ollessa päällä (hallinnan istunto); asiakkaan sivu ei muutu. Tuotenimet, hinnat, päivät ym. data
// eivät ole sivutekstejä, joten ne eivät tunnistu. Sama teksti usealla avaimella → editori näyttää valinnan (data-tx-cands).
const NORM = (s) => String(s ?? '').replace(/[\s\u00a0]+/g, ' ').trim();
const HAS_PH = /\{\{[^{}]+\}\}/;
const KEY_OK = /^(ui|page|seo|nav)\./;
const KEY_SKIP = /^ui\.(admin|pos)\./;                                   // hallinta ja kassa eivät ole asiakkaan sivuilla
const LETTERS = /[A-Za-zÅÄÖåäöÉé]/g;
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Hakemisto sivuteksteistä (public_get_site_texts-rivit): { exact: Map(teksti → [avaimet]), tpls: [{ key, re }] } sivun kielelle. */
export function runtimeIndex(rows, lang) {
  const exact = new Map(), tpls = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.lang !== lang || typeof r.key !== 'string' || typeof r.text !== 'string' || !KEY_OK.test(r.key) || KEY_SKIP.test(r.key)) continue;
    const t = NORM(r.text);
    if (!t || t.includes('**')) continue;                                  // lihavointimerkintä: sivulla eri muodossa
    if (HAS_PH.test(t)) {
      const parts = t.split(/\{\{[^{}]+\}\}/);
      if ((parts.join('').match(LETTERS) || []).length < 4) continue;     // pelkkä paikkamerkki ("{{setting:business_name}}") tunnistuisi mistä tahansa
      tpls.push({ key: r.key, re: new RegExp(`^${parts.map(reEsc).join('(.+?)')}$`) });
      continue;
    }
    const a = exact.get(t);
    if (!a) exact.set(t, [r.key]); else if (!a.includes(r.key)) a.push(r.key);
  }
  return { exact, tpls };
}

/** Teksti → { keys, tpl } tai null. Täsmällinen osuma ensin; malleista vain, jos täsmällistä ei ole. */
export function matchText(index, text) {
  const t = NORM(text);
  if (!index || !t || !/[A-Za-zÅÄÖåäö]/.test(t)) return null;
  const ex = index.exact.get(t);
  if (ex) return { keys: ex.slice(0, 6), tpl: false };
  const hits = [];
  for (const x of index.tpls) { if (x.re.test(t) && !hits.includes(x.key)) hits.push(x.key); if (hits.length >= 6) break; }
  return hits.length ? { keys: hits, tpl: true } : null;
}

const NO_AUTO = '#txe-host,[data-tx],script,style,noscript,template,textarea,select,option,svg,code,[contenteditable]';
/** Merkitsee tunnistetut tekstit ja attribuutit (data-tx / data-tx-attr + -auto). Palauttaa lisättyjen kohtien määrän. Ei koske jo merkittyihin. */
export function autoTag(doc, index) {
  let n = 0;
  if (!index || !doc?.body) return 0;
  const tw = doc.createTreeWalker(doc.body, 4);
  const nodes = [];
  for (let x = tw.nextNode(); x; x = tw.nextNode()) nodes.push(x);
  for (const tn of nodes) {
    const el = tn.parentElement;
    if (!el || !NORM(tn.nodeValue) || el.closest(NO_AUTO)) continue;
    let target = null, m = null;
    if (!el.children.length) { m = matchText(index, el.textContent); target = m ? el : null; }
    else if ((m = matchText(index, tn.nodeValue))) { target = doc.createElement('tx-t'); el.insertBefore(target, tn); target.append(tn); }
    if (!target) continue;
    target.setAttribute('data-tx', m.keys[0]);
    target.setAttribute('data-tx-auto', m.tpl ? 'tpl' : '1');
    if (m.keys.length > 1) target.setAttribute('data-tx-cands', m.keys.join(' '));
    n++;
  }
  for (const el of doc.body.querySelectorAll('[alt],[aria-label],[title],[placeholder]')) {
    if (el.closest('#txe-host,svg')) continue;
    const have = String(el.getAttribute('data-tx-attr') || '').split(' ').filter(Boolean);
    const covered = new Set(have.map((p) => p.slice(0, p.indexOf(':'))));
    const add = [];
    for (const a of TX_ATTRS) {
      const v = covered.has(a) ? '' : el.getAttribute(a);
      const m = v ? matchText(index, v) : null;
      if (m && !m.tpl && m.keys.length === 1) add.push(`${a}:${m.keys[0]}`);
    }
    if (!add.length) continue;
    el.setAttribute('data-tx-attr', [...have, ...add].join(' '));
    el.setAttribute('data-tx-attr-auto', [...String(el.getAttribute('data-tx-attr-auto') || '').split(' ').filter(Boolean), ...add].join(' '));
    n += add.length;
  }
  return n;
}

/** Julkaisun jälkeen: sivun ja kaupan tekstivälimuistit pois, jotta uudelleenlataus hakee uuden tekstin heti (ei 60 s viivettä). */
export function clearTextCaches(storage) {
  for (const k of ['saunotus_live_texts', 'saunotus_shop_texts_delta']) { try { storage?.removeItem(k); } catch { /* estetty */ } }
}

/** Virheen teksti: palvelimen koodi → Tekstit-näkymän sama viesti, muuten palvelimen oma viesti. */
export function errorText(e) {
  const c = L.errCode(e);
  if (c === 'stale_base') return tt('stale');
  const map = { empty: 'err_empty', text_empty: 'err_empty', too_long: 'err_too_long', html_not_allowed: 'err_html', markup_not_allowed: 'err_markup', invalid_text: 'err_control', placeholder_mismatch: 'err_placeholder_mismatch', placeholder_invalid: 'err_placeholder_invalid', text_locked: 'locked_note', forbidden: 'pencil_no_perm', self_approval: 'plan_self_approval' };
  if (c && map[c]) { const s = tt(map[c], { n: '', max: '', missing: '', extra: '', tokens: '' }); if (s && s !== map[c]) return s; }
  return String(e?.message || e || '');
}

const CSS = `
:host{all:initial}
*{box-sizing:border-box}
.fab{position:fixed;left:16px;bottom:16px;z-index:2147483000;display:flex;align-items:center;gap:8px;min-height:44px;padding:0 16px;border:1px solid rgba(255,255,255,.25);border-radius:999px;background:#2b2118;color:#fff;font:600 14px/1.2 Lato,system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.35)}
.fab[aria-pressed="true"]{background:#8a6a2f}
.fab:focus-visible,.btn:focus-visible,textarea:focus-visible,input:focus-visible{outline:3px solid #f5c76a;outline-offset:2px}
.fab svg{width:18px;height:18px;fill:currentColor;flex:none}
.hint{position:fixed;left:16px;bottom:68px;z-index:2147483000;max-width:min(360px,calc(100vw - 32px));padding:10px 14px;border-radius:10px;background:#fff;color:#2b2118;font:14px/1.4 Lato,system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.3)}
.hint[hidden]{display:none}
dialog{width:min(560px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;border:0;border-radius:14px;padding:20px;background:#fff;color:#2b2118;font:15px/1.45 Lato,system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.45)}
dialog::backdrop{background:rgba(20,14,8,.55)}
h2{margin:0 0 4px;font:600 20px/1.25 Lato,system-ui,sans-serif}
.meta{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 12px;font-size:13px;color:#6b5a48}
code{padding:1px 6px;border-radius:6px;background:#f3ece2;font-size:12px;word-break:break-all}
.chip{padding:2px 8px;border-radius:999px;background:#f3ece2;font-size:12px;font-weight:600}
.chip.warn{background:#fdeccb;color:#6d4a05}.chip.muted{background:#e8e4df;color:#4d453d}
textarea,input,select{width:100%;padding:10px 12px;border:1px solid #b9a98f;border-radius:8px;background:#fff;color:#2b2118;font:inherit}
textarea{min-height:96px;resize:vertical}
label{display:block;margin:12px 0 4px;font-weight:600;font-size:13px}
.counter{margin-top:4px;font-size:12px;color:#6b5a48;text-align:right}.counter.err{color:#a11d1d;font-weight:700}
.note{margin:10px 0 0;padding:10px 12px;border-radius:8px;background:#f3ece2;font-size:14px}
.note.err{background:#fde3e3;color:#7a1414}.note.warn{background:#fdeccb;color:#5c3f04}
.row{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px;align-items:center}
.btn{min-height:44px;padding:0 16px;border:1px solid #8a6a2f;border-radius:10px;background:#fff;color:#2b2118;font:600 14px Lato,system-ui,sans-serif;cursor:pointer}
.btn.primary{background:#8a6a2f;color:#fff}.btn:disabled{opacity:.45;cursor:not-allowed}
a.link{margin-left:auto;font-size:13px;color:#6d4a05}
.toast{position:fixed;left:16px;bottom:68px;z-index:2147483001;max-width:min(380px,calc(100vw - 32px));padding:12px 16px;border-radius:10px;background:#2b2118;color:#fff;font:14px/1.4 Lato,system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.35)}
.toast.err{background:#7a1414}
@media (prefers-reduced-motion:no-preference){.toast{animation:in .18s ease-out}@keyframes in{from{opacity:0;transform:translateY(6px)}}}
`;
const PAGE_CSS = `
html.txe-on [data-tx]{outline:2px dashed #c79a3b;outline-offset:2px;cursor:pointer}
html.txe-on [data-tx]:hover{outline-style:solid;background:rgba(199,154,59,.18)}
html.txe-on [data-tx-attr]:not([data-tx]){outline:2px dotted #c79a3b;outline-offset:2px;cursor:pointer}
html.txe-on tx-t{display:inline}
@media (prefers-reduced-motion:no-preference){html.txe-on [data-tx]{transition:background .12s}}
`;

const h = (doc, tag, props = {}, ...kids) => {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k === 'text') el.textContent = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat()) if (c != null) el.append(c);
  return el;
};

/** Käynnistys. Palauttaa { ok, reason } tai kynän ohjaimet. Ei koskaan heitä (vika = sivu ennallaan). */
export async function start({ doc = document, cfg = window.SAUNA_TEXTS_CONFIG, base = '', autoStart = false } = {}) {
  try {
    if (!cfg?.url || !cfg?.anonKey || !getSession()) return { ok: false, reason: 'no_session' };
    if (!window.BOOKING_CONFIG) window.BOOKING_CONFIG = { url: cfg.url, anonKey: cfg.anonKey, rest: cfg.rest || '/rest/v1', auth: '/auth/v1', schema: cfg.schema || 'booking' };
    const me = await rpc('admin_my_permissions');
    const perms = Array.isArray(me?.permissions) ? me.permissions : [];
    const can = (p) => perms.includes(p);
    if (!can('texts.propose')) return { ok: false, reason: 'no_permission' };
    const lang = /^en/i.test(doc.documentElement.lang || '') ? 'en' : 'fi';
    const win = doc.defaultView || globalThis;
    const host = h(doc, 'div', { id: 'txe-host', 'data-testid': 'pencil-host' });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h(doc, 'style', { text: CSS }));
    const pageStyle = h(doc, 'style', { id: 'txe-page-css', text: PAGE_CSS });
    const fab = h(doc, 'button', { type: 'button', class: 'fab', 'aria-pressed': 'false', 'data-testid': 'pencil-toggle' });
    const icon = () => { const s = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); const p = doc.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', 'M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zm17.7-10.2a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z'); s.append(p); return s; };
    const hint = h(doc, 'div', { class: 'hint', role: 'status', hidden: true, 'data-testid': 'pencil-hint' });
    const toastHost = h(doc, 'div', { 'aria-live': 'polite', role: 'status' });
    root.append(fab, hint, toastHost);
    let active = false, toastTimer = null;
    const toast = (text, kind) => { toastHost.replaceChildren(h(doc, 'div', { class: `toast${kind === 'err' ? ' err' : ''}`, text, 'data-testid': 'pencil-toast' })); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastHost.replaceChildren(), 6000); };
    const paintFab = () => { fab.replaceChildren(icon(), doc.createTextNode(active ? tt('pencil_stop') : tt('pencil_start'))); fab.setAttribute('aria-pressed', String(active)); };

    async function openEditor(target) {
      const { key } = target;
      const dlg = h(doc, 'dialog', { 'aria-labelledby': 'txe-title', 'data-testid': 'pencil-dialog' });
      const body = h(doc, 'div');
      dlg.append(body);
      root.append(dlg);
      dlg.addEventListener('close', () => dlg.remove());
      dlg.addEventListener('cancel', () => {});
      const closeBtn = () => h(doc, 'button', { type: 'button', class: 'btn', text: tt('btn_close'), onclick: () => dlg.close() });
      const current = target.kind === 'attr' ? (target.el.getAttribute(target.attr) || '') : (target.el.textContent || '');
      body.append(h(doc, 'h2', { id: 'txe-title', text: tt('pencil_title') }), h(doc, 'p', { class: 'meta', text: tt('pencil_loading') }));
      dlg.showModal();
      let row = null, failed = false;
      try {
        const r = await rpc('admin_texts_list', { p_prefix: key, p_lang: lang, p_status: null, p_class: null, p_q: null, p_needs_review: null, p_missing: false, p_pending: false, p_limit: 20, p_offset: 0 });
        row = (Array.isArray(r?.items) ? r.items : []).find((x) => x.key === key && x.lang === lang) || null;
      } catch { failed = true; }
      const cls = row?.class || 'normal';
      const meta = h(doc, 'p', { class: 'meta' }, h(doc, 'code', { text: key }), h(doc, 'span', { class: 'chip', text: tt(`lang_${lang}`) }),
        target.kind === 'attr' ? h(doc, 'span', { class: 'chip', text: tt('pencil_attr', { attr: target.attr }) }) : null,
        cls === 'locked' ? h(doc, 'span', { class: 'chip muted', text: tt('flag_locked') }) : cls === 'protected' ? h(doc, 'span', { class: 'chip warn', text: tt('flag_protected') }) : null);
      const textsLink = h(doc, 'a', { class: 'link', href: `${base}/hallinta/#/tekstit`, target: '_blank', rel: 'noopener', text: tt('pencil_open_texts') });
      const out = [h(doc, 'h2', { id: 'txe-title', text: tt('pencil_title') }), meta];
      if (target.cands?.length > 1) {                                       // sama teksti usealla avaimella: valitse muokattava
        const pick = h(doc, 'select', { id: 'txe-pick', 'data-testid': 'pencil-pick', onchange: (ev) => { dlg.close(); target.el.setAttribute('data-tx', ev.target.value); openEditor({ ...target, key: ev.target.value }); } },
          ...target.cands.map((k) => h(doc, 'option', { value: k, selected: k === key, text: k })));
        out.push(h(doc, 'label', { for: 'txe-pick', text: tt('pencil_pick_key') }), pick);
      }
      if (cls === 'locked') {
        out.push(h(doc, 'div', { class: 'note', text: tt('locked_note') }), h(doc, 'p', { text: row?.text ?? current }), h(doc, 'div', { class: 'row' }, closeBtn(), textsLink));
        body.replaceChildren(...out); return;
      }
      if (failed || !row) out.push(h(doc, 'div', { class: 'note warn', text: tt('pencil_unavailable') }));
      else if (cls === 'protected') out.push(h(doc, 'div', { class: 'note', text: tt('protected_note') }));
      if (lang === 'fi' && row?.needs_translation === false) { /* englanti ei muutu tästä: Tekstit-näkymä */ }
      const original = row?.text ?? current;
      const ta = h(doc, 'textarea', { id: 'txe-ta', rows: (row?.max_len || 0) <= 200 ? 3 : 7, lang, 'data-testid': 'pencil-input', 'aria-describedby': 'txe-val' });
      ta.value = original;
      const counter = h(doc, 'div', { class: 'counter' });
      const val = h(doc, 'div', { id: 'txe-val', 'aria-live': 'polite' });
      const reason = h(doc, 'input', { type: 'text', id: 'txe-reason', maxlength: 200, 'data-testid': 'pencil-reason' });
      const msg = h(doc, 'div', { role: 'status', 'aria-live': 'polite', 'data-testid': 'pencil-msg' });
      const pubBtn = h(doc, 'button', { type: 'button', class: 'btn primary', text: tt('btn_publish'), 'data-testid': 'pencil-publish' });
      const propBtn = h(doc, 'button', { type: 'button', class: 'btn', text: tt('btn_propose'), 'data-testid': 'pencil-propose' });
      const errText = (er) => (er.code === 'too_long' ? tt('err_too_long', { n: er.n, max: er.max }) : er.code === 'placeholder_mismatch' ? tt('err_placeholder_mismatch', { missing: (er.missing || []).join(' ') || '—', extra: (er.extra || []).join(' ') || '—' }) : er.code === 'placeholder_invalid' ? tt('err_placeholder_invalid', { tokens: (er.tokens || []).join(' ') || '{{ }}' }) : tt(`err_${er.code}`));
      const vrow = row || { kind: 'plain', max_len: 0, placeholders: [] };
      const recompute = () => {
        const dirty = ta.value !== original;
        const v = L.validateText(ta.value, vrow);
        const esc = dirty ? L.escalation(original, ta.value) : [];
        counter.textContent = vrow.max_len ? `${ta.value.length} / ${vrow.max_len}` : '';
        counter.classList.toggle('err', !!vrow.max_len && ta.value.length > vrow.max_len);
        val.replaceChildren(...(dirty ? v.errors.map((er) => h(doc, 'div', { class: 'note err', text: errText(er) })) : []),
          ...(dirty && v.ok && esc.length ? [h(doc, 'div', { class: 'note warn', text: tt('esc_note', { what: esc.map((x) => tt(`esc_${x}`)).join(', ') }) })] : []));
        ta.setAttribute('aria-invalid', dirty && !v.ok ? 'true' : 'false');
        const plan = L.savePlan({ can, cls, esc });
        const okAll = dirty && v.ok && plan.mode !== 'none';
        pubBtn.disabled = !(okAll && plan.mode === 'publish');
        propBtn.disabled = !okAll;
        pubBtn.hidden = plan.mode !== 'publish';
        msg.replaceChildren(...(dirty && plan.mode === 'propose' ? [h(doc, 'div', { class: 'note', text: tt(`plan_${plan.reason}`) })] : []));
      };
      ta.addEventListener('input', recompute);
      const save = async (mode, btn) => {
        btn.disabled = true; pubBtn.disabled = true; propBtn.disabled = true;
        try {
          const r = await rpc('texts_propose', { p_key: key, p_lang: lang, p_text: ta.value, p_reason: reason.value.trim() || null, p_draft: false });
          let status = r?.status === 'published' ? 'published' : 'proposed';
          if (status !== 'published' && mode === 'publish') {
            try { const a = await rpc('admin_texts_approve', { p_version_id: r.version_id, p_note: reason.value.trim() || null, p_publish: true }); status = a?.status === 'published' ? 'published' : 'proposed'; }
            catch (e) { if (!['self_approval', 'forbidden'].includes(L.errCode(e))) throw e; }
          }
          if (status === 'published') {
            patchPage(doc, key, ta.value);
            clearTextCaches(win?.sessionStorage);
            toast(target.auto || HAS_PH.test(ta.value) ? tt('pencil_saved_later') : tt('saved_live'));
          } else toast(tt('saved_proposed'));
          dlg.close();
        } catch (e) {
          msg.replaceChildren(h(doc, 'div', { class: 'note err', text: errorText(e), 'data-testid': 'pencil-error' }));
          recompute();
        }
      };
      pubBtn.addEventListener('click', () => save('publish', pubBtn));
      propBtn.addEventListener('click', () => save('propose', propBtn));
      out.push(h(doc, 'label', { for: 'txe-ta', text: tt(`lang_${lang}`) }), ta, counter, val,
        h(doc, 'label', { for: 'txe-reason', text: tt('reason_label') }), reason, msg,
        h(doc, 'div', { class: 'row' }, pubBtn, propBtn, closeBtn(), textsLink));
      if (lang === 'fi' || lang === 'en') out.push(h(doc, 'p', { class: 'meta', text: tt('pencil_other_lang') }));
      body.replaceChildren(...out);
      recompute();
      ta.focus();
    }

    const onClick = (ev) => {
      if (!active || ev.composedPath?.().includes(host)) return;
      const t = targetAt(ev.target);
      if (!t) return;
      ev.preventDefault(); ev.stopPropagation();
      openEditor(t);
    };
    // Selaimessa piirretyt tekstit: hakemisto ladataan ensimmäisellä käynnistyksellä (vain luku, sama julkinen RPC kuin buildilla), sitten merkintä + uudelleenmerkintä,
    // kun sivu piirtää näkymän uudelleen (MutationObserver vain muokkaustilan ollessa päällä).
    let index = null, indexLoad = null, observer = null, retag = null;
    const loadIndex = () => (indexLoad ||= rpc('public_get_site_texts', { p_lang: lang }).then((r) => { index = runtimeIndex(r?.texts, lang); }).catch(() => { index = null; }));
    const paintHint = () => {
      const n = new Set(targetsOf(doc).map((t) => `${t.kind}:${t.key}`)).size;
      hint.textContent = n ? `${tt('pencil_hint')} ${tt('pencil_count', { n })}` : tt('pencil_none');
    };
    const tagNow = () => {
      if (!active || !index) return;
      observer?.disconnect();
      try { autoTag(doc, index); } catch { /* sivu toimii ilman */ }
      observer?.observe(doc.body, { childList: true, subtree: true, characterData: true });
      paintHint();
    };
    const setActive = (on) => {
      active = on;
      doc.documentElement.classList.toggle('txe-on', on);
      if (on) {
        if (!doc.getElementById('txe-page-css')) doc.head.append(pageStyle);
        doc.addEventListener('click', onClick, true);
        if (!observer && typeof win.MutationObserver === 'function') observer = new win.MutationObserver(() => { clearTimeout(retag); retag = setTimeout(tagNow, 200); });
        loadIndex().then(tagNow);
      } else { doc.removeEventListener('click', onClick, true); pageStyle.remove(); observer?.disconnect(); clearTimeout(retag); }
      paintHint();
      hint.hidden = !on;
      paintFab();
    };
    fab.addEventListener('click', () => setActive(!active));
    paintFab();
    doc.body.append(host);
    if (autoStart) setActive(true);
    return { ok: true, setActive, host, can };
  } catch { return { ok: false, reason: 'error' }; }
}
