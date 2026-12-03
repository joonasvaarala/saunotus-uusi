// Tekstit ilman uutta julkaisua (UX-vaihe 3, osa 1). Build jättää tekstit HTML:ään (SEO, ensimmäinen näkymä, varateksti) ja merkitsee muokattavat elementit
// data-tx="avain"-attribuutilla sekä sivulle <meta name="tx-since" content="…"> (hetki, jolloin buildin tekstit haettiin).
// Tämä skripti hakee vain sen jälkeen julkaistut tekstit (booking.public_site_texts_since, anon, vain luku; tyypillisesti 0–10 riviä) ja vaihtaa merkittyjen elementtien tekstin.
// Turvallisuus: vain textContent (ei HTML:ää), vain elementit, joilla ei ole lapsielementtejä, ei href-/src-attribuutteihin koskemista (linkit ja hinnat pysyvät lukittuina:
// locked-luokan tekstejä palvelin ei palauta). Paikkamerkkiä sisältävät rivit ohitetaan. Haku epäonnistuu / ei vastausta 3 s:ssa / funktiota ei ole → sivu jää ennalleen.
// Välimuisti: sessionStorage, 60 s (sivun vaihto samassa istunnossa ei hae uudelleen; edellinen delta näytetään heti).
const CACHE_KEY = 'saunotus_live_texts';
export const TTL_MS = 60000;
export const TIMEOUT_MS = 3000;
export const TX_ATTRS = ['alt', 'aria-label', 'title', 'placeholder'];   // vain näkyvät/ruudunlukijalle luettavat tekstit; href/src eivät koskaan

export function readSince(doc) {
  const v = doc?.querySelector?.('meta[name="tx-since"]')?.getAttribute?.('content') || '';
  return /^\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null;
}
export const pageLang = (doc) => (/^en/i.test(doc?.documentElement?.lang || '') ? 'en' : 'fi');

export function usableRows(rows, lang) {
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || r.lang !== lang || typeof r.key !== 'string' || typeof r.text !== 'string') continue;
    const t = r.text.trim();
    if (!t || /\{\{|\}\}/.test(t) || /[\r\n]/.test(t)) continue;
    const prev = out.get(r.key);
    if (!prev || (r.version || 0) >= (prev.version || 0)) out.set(r.key, { ...r, text: t });
  }
  return out;
}

/** Vaihtaa [data-tx]-elementtien tekstin. Palauttaa muutettujen elementtien määrän. */
export function applyRows(doc, rows, lang) {
  const map = usableRows(rows, lang);
  if (!map.size) return 0;
  let n = 0;
  for (const el of doc.querySelectorAll('[data-tx]')) {
    const row = map.get(el.getAttribute('data-tx'));
    if (!row || el.children?.length || el.textContent === row.text) continue;
    el.textContent = row.text;
    n++;
  }
  // Attribuutit (alt, aria-label, title, placeholder): data-tx-attr="alt:avain aria-label:avain"
  for (const el of doc.querySelectorAll('[data-tx-attr]')) {
    for (const pair of String(el.getAttribute('data-tx-attr') || '').split(' ')) {
      const i = pair.indexOf(':'), attr = pair.slice(0, i), row = map.get(pair.slice(i + 1));
      if (i < 1 || !row || !TX_ATTRS.includes(attr) || el.getAttribute(attr) === row.text) continue;
      el.setAttribute(attr, row.text);
      n++;
    }
  }
  return n;
}

function readCache(storage, since, now) {
  try { const c = JSON.parse(storage?.getItem(CACHE_KEY) || 'null'); return c && c.since === since && Array.isArray(c.rows) ? { rows: c.rows, fresh: now - c.t < TTL_MS } : null; } catch { return null; }
}
function writeCache(storage, since, rows, now) { try { storage?.setItem(CACHE_KEY, JSON.stringify({ since, t: now, rows })); } catch { /* täysi tai estetty tallennustila */ } }

export function requestFor(cfg, since, lang) {
  return {
    url: String(cfg.url).replace(/\/$/, '') + (cfg.rest || '/rest/v1') + '/rpc/public_site_texts_since',
    init: { method: 'POST', credentials: 'omit', headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json', 'Content-Profile': cfg.schema || 'booking', 'Accept-Profile': cfg.schema || 'booking' }, body: JSON.stringify({ p_since: since, p_lang: lang }) },
  };
}

/** Koko kulku. Ei koskaan heitä. Palauttaa { applied, source }. */
export async function run({ doc, cfg, fetchImpl = globalThis.fetch, storage = null, now = Date.now(), timeoutMs = TIMEOUT_MS } = {}) {
  try {
    const since = readSince(doc);
    if (!since || !cfg?.url || !cfg?.anonKey || !doc.querySelector('[data-tx],[data-tx-attr]')) return { applied: 0, source: 'off' };
    const lang = pageLang(doc);
    const cached = readCache(storage, since, now);
    let applied = cached ? applyRows(doc, cached.rows, lang) : 0;
    if (cached?.fresh) return { applied, source: 'cache' };
    const { url, init } = requestFor(cfg, since, lang);
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    let j = null;
    try { const r = await fetchImpl(url, { ...init, signal: ctl?.signal }); j = r?.ok ? await r.json() : null; } finally { if (timer) clearTimeout(timer); }
    if (!j || j.ok !== true || !Array.isArray(j.texts) || j.truncated) return { applied, source: 'failed' };
    writeCache(storage, since, j.texts, now);
    applied += applyRows(doc, j.texts, lang);
    return { applied, source: 'network' };
  } catch { return { applied: 0, source: 'error' }; }
}

/** Onko selaimessa hallinnan istunto (sama localStorage-avain kuin booking/shared/sb.js:ssä)? Vain silloin ladataan muokkaustila. */
export function hasHallintaSession(storage) {
  try { const s = JSON.parse(storage?.getItem('booking.session') || 'null'); return !!(s && typeof s.access_token === 'string' && s.access_token); } catch { return false; }
}

if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.SAUNA_TEXTS_CONFIG) {
  let storage = null; try { storage = window.sessionStorage; } catch { /* estetty */ }
  run({ doc: document, cfg: window.SAUNA_TEXTS_CONFIG, storage });
  // Kynä (UX-vaihe 3, osa 2): vain kirjautuneelle henkilökunnalle. Asiakas ei lataa muokkauskoodia lainkaan. Oikeudet tarkistaa palvelin (admin_my_permissions, texts.propose).
  let local = null; try { local = window.localStorage; } catch { /* estetty */ }
  if (hasHallintaSession(local)) {
    try {
      const self = new URL(import.meta.url);
      const base = self.pathname.replace(/\/js\/live-texts\.js$/, '');
      import(new URL('./text-edit.js' + self.search, self).href).then((m) => m.start({ base, autoStart: /[?&]muokkaa(=|&|$)/.test(window.location.search) })).catch(() => {});
    } catch { /* ei muokkaustilaa; sivu toimii normaalisti */ }
  }
}
