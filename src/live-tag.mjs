// Mallitason merkintä (UX-vaihe 3, osa 2; Joonas 3.12.2026): sivun tekstit tunnistetaan avaimen mukaan jo renderöinnissä, ei jälkikäteen tekstin perusteella.
// Merkintäkierroksella jokainen sivulle päätyvä teksti (LIVE-lehdet, tx()) kääritään tunnisteparin sisään (\uE000<id>\uE001teksti\uE002). Sivu renderöidään uudelleen,
// ja tuloksesta tehdään data-tx-merkinnät: koko elementin sisältö → data-tx elementille, osa sisältöä (yhdistetty kappale, kaksi avainta samassa elementissä,
// sama teksti usealla avaimella) → <tx-t data-tx="avain">teksti</tx-t>. Tunnisteet poistetaan kaikkialta muualta (attribuutit, script, title, svg, JSON-LD).
// Varmistus: kun data-tx-attribuutit ja tx-t-kääreet poistetaan, tuloksen on oltava TAVU-IDENTTINEN merkitsemättömän renderöinnin kanssa. Muuten sivu saa vanhan
// jälkikäteismerkinnän (annotateHtml) – näkyvä HTML ei koskaan muutu merkinnän takia.
import { e } from './lib.mjs';
import { annotateHtml } from './live-texts.mjs';

export const OPEN = '\uE000', MID = '\uE001', END = '\uE002';
const MARK_RE = /\uE000(\d+)\uE001([^\uE000\uE001\uE002]*)\uE002/g;
const ANY_MARK = /[\uE000\uE001\uE002]/;
const STRIP_RE = /\uE000\d+\uE001|\uE002/g;

const table = [];            // id → { key, lang, value }
const ids = new Map();       // `${lang}|${key}|${value}` → id
/** Käärii tekstin tunnisteisiin. */
export function tag(key, lang, value) {
  const k = `${lang}|${key}|${value}`;
  let id = ids.get(k);
  if (id == null) { id = table.length; table.push({ key, lang, value }); ids.set(k, id); }
  return `${OPEN}${id}${MID}${value}${END}`;
}
/** Kaikki tähän mennessä merkityt kieli|avain-parit. */
export const tagKeys = () => [...new Set(table.map((r) => `${r.lang}|${r.key}`))];
export const hasMarks = (s) => ANY_MARK.test(s);
export const stripMarks = (s) => String(s).replace(STRIP_RE, '');

/** Poistaa data-tx-merkinnät: attribuutti pois, tx-t-kääre auki. Tulos = merkitsemätön HTML. */
export const removeDataTx = (html) => html.replace(/<tx-t data-tx="[^"]*">([^<]*)<\/tx-t>/g, '$1').replace(/ data-tx(-attr)?="[^"]*"/g, '');
/** Attribuutit, joiden arvo voidaan vaihtaa selaimessa (näkyvä/ruudunlukijan teksti; ei koskaan href/src). */
export const TX_ATTRS = ['alt', 'aria-label', 'title', 'placeholder'];
const ATTR_RE = new RegExp(`\\s(${TX_ATTRS.join('|')})="\uE000(\\d+)\uE001([^\uE000\uE001\uE002"]*)\uE002"`, 'g');

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&amp;/g, '&');
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
// tx-t-kääre ei kelpaa minkään näiden sisällä (ei tekstisisältöä)…
const NO_SPAN = new Set(['option', 'optgroup', 'select', 'textarea', 'title', 'head', 'svg', 'math', 'script', 'style', 'noscript', 'iframe', 'template', 'datalist']);
// …eikä näiden suorana lapsena (sisältömalli sallii vain tietyt lapset); syvemmällä, esim. ul > li > a, kääre on sallittu.
const NO_SPAN_CHILD = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'ul', 'ol', 'dl', 'picture', 'video', 'audio']);
const PART_RE = /(<!--[\s\S]*?-->)|(<(script|style|title|textarea|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\3>)|(<\/?[a-zA-Z][^>]*>)|([^<]+)|(<)/g;

/**
 * Merkityn HTML:n muunto. lang = sivun kieli. Palauttaa { html, keys, spans, attrs }.
 * Vain sellaiset tunnisteet muunnetaan, joiden kieli on sivun kieli ja joiden sisältö on täsmälleen merkitty teksti (muuten tunniste vain poistetaan).
 */
export function convertTagged(tagged, lang) {
  const keys = new Set();
  let spans = 0, attrs = 0;
  const conv = new Map();                                    // id → muunnettujen esiintymien määrä
  const bump = (id) => conv.set(id, (conv.get(id) || 0) + 1);
  const parts = [];
  let m;
  PART_RE.lastIndex = 0;
  while ((m = PART_RE.exec(tagged))) {
    if (m[5] != null) parts.push({ t: 'text', s: m[5] });
    else if (m[4] != null) parts.push({ t: 'tag', s: m[4] });
    else parts.push({ t: 'raw', s: m[0] });
  }
  const stack = [];
  const out = parts.map((p) => p.s);
  const valid = (id, content) => { const r = table[id]; return r && r.lang === lang && decode(content) === r.value ? r : null; };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.t === 'raw') { out[i] = stripMarks(p.s); continue; }
    if (p.t === 'tag') {
      const mm = /^<(\/)?([a-zA-Z][a-zA-Z0-9-]*)/.exec(p.s);
      const name = mm[2].toLowerCase();
      if (mm[1]) { const at = stack.lastIndexOf(name); if (at >= 0) stack.length = at; }
      else if (!VOID.has(name) && !/\/>$/.test(p.s)) stack.push(name);
      if (hasMarks(p.s)) {                                  // attribuutti: koko arvo = yksi teksti → data-tx-attr; muuten tunnisteet pois (arvo jää ennalleen)
        const found = [];
        for (const am of p.s.matchAll(ATTR_RE)) { const r = valid(+am[2], am[3]); if (r) { found.push(`${am[1]}:${r.key}`); keys.add(r.key); bump(+am[2]); attrs++; } }
        out[i] = stripMarks(p.s);
        if (found.length && !/\sdata-tx-attr=/.test(out[i])) out[i] = out[i].replace(/(\/?)>$/, ` data-tx-attr="${found.join(' ')}"$1>`);
      }
      continue;
    }
    if (p.t === 'text' && hasMarks(p.s)) {
      const regions = [...p.s.matchAll(MARK_RE)];
      const rest = p.s.replace(MARK_RE, '');
      if (!regions.length || hasMarks(rest)) { out[i] = stripMarks(p.s); continue; }   // sisäkkäinen tai rikkinäinen: ei merkintää
      const prev = parts[i - 1], next = parts[i + 1];
      const whole = regions.length === 1 && rest === '' && prev?.t === 'tag' && next?.t === 'tag' && /^<[a-zA-Z]/.test(prev.s) && !/\/>$/.test(prev.s)
        && !VOID.has(/^<([a-zA-Z0-9-]+)/.exec(prev.s)[1].toLowerCase())
        && /^<\/([a-zA-Z0-9-]+)>$/.test(next.s) && /^<([a-zA-Z0-9-]+)/.exec(prev.s)[1].toLowerCase() === /^<\/([a-zA-Z0-9-]+)>$/.exec(next.s)[1].toLowerCase();
      if (whole) {
        const r = valid(+regions[0][1], regions[0][2]);
        const parent = /^<([a-zA-Z0-9-]+)/.exec(prev.s)[1].toLowerCase();
        if (r && !/\sdata-tx=/.test(prev.s) && !['script', 'style', 'title', 'head', 'svg', 'math', 'textarea', 'noscript', 'iframe', 'template'].includes(parent)) {
          out[i - 1] = stripMarks(prev.s).replace(/>$/, ` data-tx="${r.key}">`);
          out[i] = regions[0][2]; keys.add(r.key); attrs++; bump(+regions[0][1]);
          continue;
        }
        out[i] = stripMarks(p.s); continue;
      }
      const allowed = !stack.some((n) => NO_SPAN.has(n)) && !NO_SPAN_CHILD.has(stack[stack.length - 1]);
      out[i] = p.s.replace(MARK_RE, (all, id, content) => {
        const r = allowed ? valid(+id, content) : null;
        if (!r) return content;
        keys.add(r.key); spans++; bump(+id);
        return `<tx-t data-tx="${r.key}">${content}</tx-t>`;
      });
      if (hasMarks(out[i])) out[i] = stripMarks(out[i]);
    }
  }
  // esiintymät, joita ei muunnettu (attribuutti, script, koodattu osoite, rikkoutunut teksti): ehdokkaita, jos sivun varmistus epäonnistuu
  const total = new Map();
  for (const mm of tagged.matchAll(/\uE000(\d+)\uE001|%EE%80%80(\d+)%EE%80%81/g)) { const id = +(mm[1] ?? mm[2]); total.set(id, (total.get(id) || 0) + 1); }
  const bad = new Set();
  for (const [id, n] of total) if (n > (conv.get(id) || 0) && table[id]) bad.add(`${table[id].lang}|${table[id].key}`);
  return { html: out.join(''), keys, spans, attrs, bad };
}

/**
 * Yhden sivun lopputulos. baseline = merkitsemätön renderöinti, tagged = merkintäkierroksen renderöinti (voi puuttua).
 * Palauttaa { html, keys: Set, mode: 'template'|'posthoc'|'none', spans, attrs }.
 */
export function markPage(baseline, tagged, lang, index) {
  let bad = new Set();
  if (typeof tagged === 'string' && tagged && !hasMarks(baseline)) {
    try {
      const r = convertTagged(tagged, lang);
      if (process.env.LIVE_TAG_DEBUG) { const b = removeDataTx(r.html); if (b !== baseline) { let i = 0; while (b[i] === baseline[i]) i++; console.warn(`live-tag: ei identtinen kohdassa ${i}: …${JSON.stringify(baseline.slice(Math.max(0, i - 60), i + 60))} vs …${JSON.stringify(b.slice(Math.max(0, i - 60), i + 60))}${hasMarks(r.html) ? ' (tunnisteita jäi)' : ''}`); } }
      if (!hasMarks(r.html) && removeDataTx(r.html) === baseline) {
        // täydennys: yksiselitteiset tekstit, jotka merkintäkierros jätti merkitsemättä (pois jätetyt avaimet, muualta tulevat tekstit)
        const extra = annotateHtml(r.html, lang, index);
        if (extra.n && removeDataTx(extra.html) === baseline) { for (const k of extra.keys) r.keys.add(k); return { html: extra.html, keys: r.keys, mode: 'template', spans: r.spans, attrs: r.attrs + extra.n, bad: new Set(), failed: false }; }
        return { html: r.html, keys: r.keys, mode: r.keys.size ? 'template' : 'none', spans: r.spans, attrs: r.attrs, bad: new Set(), failed: false };
      }
      bad = r.bad;
    } catch { /* varmistus epäonnistui: jälkikäteismerkintä */ }
  }
  const a = annotateHtml(baseline, lang, index);
  return { html: a.html, keys: new Set(a.keys), mode: a.n ? 'posthoc' : 'none', spans: 0, attrs: a.n, bad, failed: typeof tagged === 'string' && !!tagged };
}
