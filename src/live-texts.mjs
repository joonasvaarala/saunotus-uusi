// Sivuston tekstien päivitys ilman uutta julkaisua (UX-vaihe 3, osa 1; Joonas 3.12.2026).
// Build jättää sivun tekstit HTML:ään (SEO + ensimmäinen näkymä + varateksti) ja merkitsee ne elementit, joiden koko sisältö on yksi tietokantateksti,
// attribuutilla data-tx="avain". Selain (public/js/live-texts.js) hakee vain buildin jälkeen julkaistut tekstit (booking.public_site_texts_since)
// ja vaihtaa merkittyjen elementtien tekstin. Hinnat ja linkit eivät kuulu tähän: locked-luokan tekstit eivät tule palvelimelta, eikä skripti koske href-attribuutteihin.
// Merkitään vain, kun elementin sisältö = yhden avaimen teksti ja sama teksti ei kuulu useammalle avaimelle samassa kielessä (muuten ei tiedetä, kumpaa muokataan).
import { e } from './lib.mjs';
import { appliedContentValues } from './content-texts.mjs';

const OPEN = /<([a-z][a-z0-9]*)((?:\s[^<>]*)?)>$/i;

/** Indeksi kielittäin: Map(teksti(escapattu) → avain) vain yksiselitteisille teksteille. Raakaa HTML:ää sisältävät (raw) ja paikkamerkkiä sisältävät jätetään pois. */
export function buildLiveIndex(values = appliedContentValues()) {
  const byLang = { fi: new Map(), en: new Map() }, ambiguous = { fi: new Set(), en: new Set() };
  for (const v of values) {
    if (v.raw || !byLang[v.lang] || /\{[^{}]*\}/.test(v.value) || !v.value.trim() || v.value !== v.value.trim() || /[\r\n]/.test(v.value)) continue;
    const k = e(v.value), m = byLang[v.lang];
    if (m.has(k) && m.get(k) !== v.key) ambiguous[v.lang].add(k); else m.set(k, v.key);
  }
  for (const l of ['fi', 'en']) for (const k of ambiguous[l]) byLang[l].delete(k);
  return byLang;
}

/**
 * Lisää data-tx-attribuutin elementteihin <tag ...>TEKSTI</tag>, joiden koko sisältö on indeksin teksti.
 * Ei koske script-, style-, title- eikä textarea-lohkoihin (niiden sisältö ei ole sivun tekstiä). Palauttaa { html, n } (n = merkityt elementit).
 */
export function annotateHtml(html, lang, index = buildLiveIndex()) {
  const map = index[lang === 'en' ? 'en' : 'fi'];
  if (!map || !map.size || typeof html !== 'string') return { html, n: 0, keys: [] };
  let n = 0;
  const keys = new Set();
  const out = html.replace(/(<(script|style|title|textarea|noscript)\b[\s\S]*?<\/\2>)|(<[a-z][a-z0-9]*(?:\s[^<>]*)?>)([^<>]+)<\/([a-z][a-z0-9]*)>/gi, (m, skip, _t, open, text, close) => {
    if (skip) return m;
    const key = map.get(text);
    if (!key) return m;
    const tag = /^<([a-z][a-z0-9]*)/i.exec(open)[1];
    if (tag.toLowerCase() !== close.toLowerCase() || /\sdata-tx=/.test(open)) return m;
    n++; keys.add(key);
    return `${open.slice(0, -1)} data-tx="${key}">${text}</${close}>`;
  });
  return { html: out, n, keys: [...keys] };
}

/** Sivun kieli <html lang="…">:sta. */
export const pageLang = (html) => (/<html[^>]*\slang="en/i.test(html) ? 'en' : 'fi');
