// Etusivun joulumainos (Joonas t672u 14.12.2026): tyylikäs nosto heron alla, joka vie joulumyyntisivulle /joulu/ (src/joulu-landing.mjs).
// Tekstit: ui.site.xmas_* (tuonti 226, content/site-texts.pending-import-226.json, vain FI). Sanamuodot ovat joulusivun omia tekstejä (page.joulu.hero.*, deadline.*);
// hintoja ei mainita. Joulusivu on vain suomeksi, joten mainos näkyy vain suomenkielisellä etusivulla (EN: ei mainosta, ei linkkiä suomenkieliselle sivulle).
// Kuva: joulusivun oma hero (public/img/joulu-hero-*, scripts/optimize-joulu.mjs); ei uusia kuvia.
// Elinkaari: mainos ei näy 25.12.2026 alkaen Suomen aikaa (klo 00.00 = 24.12.2026 22:00 UTC). Kaksi tarkistusta:
//   1) build: renderöi mainoksen vain, jos build-hetki < XMAS_PROMO_END (home(lang, { now }));
//   2) ajonaikainen: mainoksen jäljessä pieni skripti piilottaa sen, jos selaimen kello >= XMAS_PROMO_END (staattinen sivu voi olla vanha).
// Poisto 24.12. jälkeen: poista kutsu src/render.mjs:n home()-funktiosta ja tämä tiedosto (sekä styles.css:n .xm-lohko).
import { tx } from './site-texts.mjs';
import { e, href } from './lib.mjs';

export const XMAS_PROMO_PATH = '/joulu/';
export const XMAS_PROMO_END = Date.UTC(2026, 11, 24, 22, 0, 0);   // 25.12.2026 00:00 Europe/Helsinki (UTC+2)

export const XMAS_PROMO_TEXTS = Object.freeze({
  'ui.site.xmas_kicker': 'Joululahja · Joulusauna',
  'ui.site.xmas_title': 'Anna lahjaksi savusaunan lämpöä',
  'ui.site.xmas_text': 'Kaikkea hyvää ei voi kääriä paperiin. Valitse avoin lahjakortti tai valmis paketti kahdelle – sähköinen kortti tulee sähköpostiin maksun jälkeen, omalla tervehdykselläsi.',
  'ui.site.xmas_deadline': 'Ehdit jouluaattoon asti.',
  'ui.site.xmas_cta': 'Katso joululahjat',
  'ui.site.xmas_sauna': 'Tai tule itse: joulusauna 19.–23.12.',
});

const quiet = { warn() {} };
const T = (key) => e(tx(key, 'fi', { fallback: XMAS_PROMO_TEXTS[key], log: quiet }));

/** Tuonti 226: rivit (vain FI). */
export function xmasPromoImportRows() {
  return Object.entries(XMAS_PROMO_TEXTS).map(([key, text]) => ({
    key, lang: 'fi', text, class: 'normal', kind: 'plain', max_len: Math.max(200, Math.ceil(text.length * 1.5 / 50) * 50), placeholders: [],
    reason: 'Etusivun joulumainos (Joonas 14.12.2026, KOO-37): tekstit joulusivun omista teksteistä; vain FI, joulusivulla ei ole EN-versiota',
  }));
}

export function xmasPromoActive(now = Date.now()) { return now < XMAS_PROMO_END; }

const IMG = 'joulu-hero';
const set = (ext) => [640, 1024].map((w) => `${href(`/img/${IMG}-${w}.${ext}`)} ${w}w`).join(', ');
const IMG_SRC = href('/img/' + IMG + '-1024.webp');
const SIZES = '(min-width:1200px) 640px, (min-width:900px) 55vw, 100vw';
const HIDE_JS = `(function(){var s=document.getElementById('joulumainos');if(s&&Date.now()>=${XMAS_PROMO_END})s.hidden=true})();`;

/** Etusivun joulumainos (vain FI; tyhjä merkkijono EN-sivulla ja joulun jälkeen). */
export function xmasPromoHtml(lang, now = Date.now()) {
  if (lang !== 'fi' || !xmasPromoActive(now)) return '';
  const url = href(XMAS_PROMO_PATH);
  return `<section class="section xm-sec" id="joulumainos" data-xmas-promo aria-labelledby="xm-title"><div class="wrap"><div class="xm">
<div class="xm-photo"><picture><source type="image/avif" srcset="${set('avif')}" sizes="${SIZES}"><source type="image/webp" srcset="${set('webp')}" sizes="${SIZES}"><img src="${IMG_SRC}" width="1600" height="1068" alt="" loading="lazy" decoding="async"></picture></div>
<div class="xm-copy"><p class="xm-kicker">${T('ui.site.xmas_kicker')}</p><h2 id="xm-title" class="xm-title">${T('ui.site.xmas_title')}</h2><p class="xm-text">${T('ui.site.xmas_text')}</p>
<p class="xm-deadline">${T('ui.site.xmas_deadline')}</p>
<p class="xm-act"><a class="btn gold" href="${e(url)}">${T('ui.site.xmas_cta')}</a><a class="xm-more" href="${e(url)}#joulusauna">${T('ui.site.xmas_sauna')} →</a></p></div>
</div></div></section><script>${HIDE_JS}</script>`;
}
