// Kaupan tekstit ilman uutta julkaisua (UX-vaihe 3, osa 1). Build kirjoittaa tekstit tiedostoon booking/site-texts.json (generated_at = hetki, jolloin ne haettiin).
// Kauppa hakee lisäksi vain sen jälkeen julkaistut tekstit (booking.public_site_texts_since, anon, vain luku, tyypillisesti 0–10 riviä) ja peittää ne buildin tekstien päälle
// ENNEN ensimmäistä piirtoa (loadShopTexts palauttaa yhdistetyt rivit), joten sivu ei välky eikä näytä raakoja avaimia.
// Paikkamerkit ({{price:…}} jne.) täytetään kuten ennenkin kaupan omalla koodilla. Hinnat ja linkit eivät tule tätä kautta: locked-luokan tekstejä palvelin ei palauta.
// Vika (verkko, aikakatkaisu 2,5 s, funktiota ei ole, katkaistu vastaus) → rivit jäävät buildin tekstien varaan, kauppa toimii ennallaan. Välimuisti: sessionStorage 60 s.
const CACHE_KEY = 'saunotus_shop_texts_delta';
export const TTL_MS = 60000;
export const TIMEOUT_MS = 2500;
const KEY_AREA = /^(ui|page|seo)\./;

export function mergeRows(base, delta) {
  const out = Array.isArray(base) ? base.slice() : [];
  const at = new Map(out.map((r, i) => [`${r.key}|${r.lang}`, i]));
  let changed = 0;
  for (const d of Array.isArray(delta) ? delta : []) {
    if (!d || typeof d.key !== 'string' || typeof d.text !== 'string' || !d.text.trim() || !KEY_AREA.test(d.key) || !['fi', 'en'].includes(d.lang)) continue;
    const row = { key: d.key, lang: d.lang, text: d.text, placeholders: Array.isArray(d.placeholders) ? d.placeholders : [], version: d.version };
    const id = `${d.key}|${d.lang}`;
    if (at.has(id)) {
      const prev = out[at.get(id)];
      if ((prev.version ?? 0) > (d.version ?? 0)) continue;
      if (prev.text === row.text) continue;
      out[at.get(id)] = { ...prev, ...row }; changed++;
    } else { at.set(id, out.length); out.push(row); changed++; }
  }
  return { rows: out, changed };
}

const readCache = (storage, since, now) => { try { const c = JSON.parse(storage?.getItem(CACHE_KEY) || 'null'); return c && c.since === since && Array.isArray(c.rows) && now - c.t < TTL_MS ? c.rows : null; } catch { return null; } };
const writeCache = (storage, since, rows, now) => { try { storage?.setItem(CACHE_KEY, JSON.stringify({ since, t: now, rows })); } catch { /* tallennustila estetty */ } };

export function deltaRequest(cfg, since) {
  const h = { apikey: cfg.anonKey, 'Content-Type': 'application/json', 'Content-Profile': cfg.schema || 'booking', 'Accept-Profile': cfg.schema || 'booking' };
  return { url: String(cfg.url).replace(/\/$/, '') + (cfg.rest ?? '/rest/v1') + '/rpc/public_site_texts_since', init: { method: 'POST', credentials: 'omit', headers: h, body: JSON.stringify({ p_since: since, p_prefixes: ['ui.', 'page.', 'seo.'] }) } };
}

/** Hakee deltan. Ei koskaan heitä; virheessä []. */
export async function fetchTextDelta({ cfg, since, fetchImpl = globalThis.fetch, storage = null, now = Date.now(), timeoutMs = TIMEOUT_MS } = {}) {
  try {
    if (!cfg?.url || !cfg?.anonKey || !since || Number.isNaN(Date.parse(since)) || typeof fetchImpl !== 'function') return [];
    const hit = readCache(storage, since, now);
    if (hit) return hit;
    const { url, init } = deltaRequest(cfg, since);
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    let j = null;
    try { const r = await fetchImpl(url, { ...init, signal: ctl?.signal }); j = r?.ok ? await r.json() : null; } finally { if (timer) clearTimeout(timer); }
    if (!j || j.ok !== true || !Array.isArray(j.texts) || j.truncated) return [];
    writeCache(storage, since, j.texts, now);
    return j.texts;
  } catch { return []; }
}
