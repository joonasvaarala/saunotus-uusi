// Joulun kuluttajasivu /joulu/: jokainen näkyvä teksti on sivuteksti (tuonti 220, vain FI). Joonas 8.12.2026 klo 12.26.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JOULU_TEXTS, jouluImportRows, jt } from '../../src/joulu-texts.mjs';
import { jouluBody } from '../../src/joulu-landing.mjs';

const imp = JSON.parse(readFileSync(new URL('../../content/site-texts.pending-import-220.json', import.meta.url), 'utf8'));
const landing = readFileSync(new URL('../../src/joulu-landing.mjs', import.meta.url), 'utf8');

test('tuonti 220 = JOULU_TEXTS, vain FI, uudet avaimet page.joulu.* / seo.joulu.*', () => {
  assert.deepEqual(imp, jouluImportRows());
  assert.ok(imp.length >= 90);
  for (const r of imp) {
    assert.equal(r.lang, 'fi');
    assert.match(r.key, /^(page|seo)\.joulu\./);
    assert.ok(r.text.trim());
    const ph = [...new Set(r.text.match(/\{\{var:\w+\}\}/g) || [])].sort();
    assert.deepEqual([...r.placeholders].sort(), ph, r.key);
  }
  assert.equal(new Set(imp.map((r) => r.key)).size, imp.length);
});

test('jokainen avain käytetään sivulla', () => {
  const body = landing.slice(landing.indexOf('const T ='));
  const unused = Object.keys(JOULU_TEXTS).filter((k) => {
    const s = k.replace(/^page\.joulu\./, '');
    if (/^page\.joulu\.faq\.[qa]\d$/.test(k)) return !body.includes('faq.');
    return !(body.includes(`T('${s}'`) || body.includes(`TL('${s}'`) || body.includes(`'${k}'`));
  });
  assert.deepEqual(unused, []);
});

test('oletusarvot näkyvät sivulla (varateksti ennen tuontia)', () => {
  const body = jouluBody().replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
  for (const [k, t] of Object.entries(JOULU_TEXTS)) {
    if (k.startsWith('seo.') || k.endsWith('.alt')) continue;
    const plain = t.replace(/\{\{var:\w+\}\}/g, '|').split('\n')[0].split('|').map((x) => x.trim()).filter(Boolean)[0];
    assert.ok(body.includes(plain), `${k}: ${plain}`);
  }
});

test('hinnat eivät ole teksteissä: paikkamerkit täytetään koodista', () => {
  const html = jt('page.joulu.steps.s1_text', (s) => s, { min: '29 €', max: '500 €' });
  assert.equal(html, 'Avoin kortti 29 €–500 € tai valmis paketti kahdelle.');
  assert.throws(() => jt('page.joulu.steps.s1_text', (s) => s, {}), /paikkamerkki/);
});
