// KOO-46: Tapahtumat-sivu /tapahtumat/. Tuotteet = public_catalog-rivit, joiden category on 'event' (hallinnan kategoria "Tapahtumat").
// Tulevat kerrat = public_events (category 'event'). Sama moduuli buildissa (esirenderöinti) ja selaimessa (live-päivitys).
// Piilotapahtumat (UNLISTED_EVENT_SLUGS) eivät näy listoissa muuallakaan sivustolla, joten ne jätetään pois myös täältä.
import { asEventList, cardDates, cardTime, eventIsFull, eventWaitlistPath, isUnlistedEvent } from './week-live.js';
import { formatWhenRange, spansDays } from './when-range.js';

export const EVENT_CATEGORY = 'event';
const plain = (s) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

const upcoming = (ev, now) => (Array.isArray(ev?.occurrences) ? ev.occurrences : [])
  .filter((o) => o && (o.status === 'available' || o.status === 'full') && o.starts_at && Date.parse(o.ends_at || o.starts_at) > +now)
  .sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)));

/** Päivärivi: enintään 3 eri päivää, loput "+N". Monipäiväinen kerta: koko väli. */
export function datesLine(occs, lang = 'fi', now = Date.now()) {
  const list = Array.isArray(occs) ? occs : [];
  if (!list.length) return '';
  const multi = list.filter((o) => spansDays(o?.starts_at, o?.ends_at));
  if (multi.length) return multi.slice(0, 3).map((o) => formatWhenRange(o.starts_at, o.ends_at, lang, now)).filter(Boolean).join(' · ');
  const days = [...new Set(list.map((o) => cardDates(o, lang, now)).filter(Boolean))];
  const shown = days.slice(0, 3).join(' · ');
  return days.length > 3 ? `${shown} +${days.length - 3}` : shown;
}

/**
 * catalog = public_catalog-rivit (tai null, jos haku epäonnistui), events = public_events (tai null).
 * Jos katalogi puuttuu, käytetään public_events-rivejä (vain tapahtumat, joilla on tulevia kertoja).
 * Palauttaa kortit: tulevat kerrat ensin (aikajärjestyksessä), sitten tapahtumat ilman tulevaa kertaa (nimen mukaan).
 */
export function selectEventProducts(catalog, events, { lang = 'fi', now = Date.now() } = {}) {
  const evs = new Map();
  for (const ev of asEventList(events)) if (ev && ev.category === EVENT_CATEGORY && ev.slug) evs.set(ev.slug, ev);
  let base;
  if (Array.isArray(catalog)) base = catalog.filter((p) => p && p.category === EVENT_CATEGORY && typeof p.slug === 'string' && p.slug && p.name);
  else base = [...evs.values()].filter((ev) => ev.name);
  const rows = [];
  for (const p of base) {
    if (isUnlistedEvent(p)) continue;
    const ev = evs.get(p.slug);
    const occs = upcoming(ev, now);
    const name = String((lang === 'en' && (p.name_en || ev?.name_en)) || p.name || '').trim();
    const text = plain((lang === 'en' && (p.short_description_en || ev?.description_short_en)) || p.short_description || ev?.description_short
      || (lang === 'en' && p.description_en) || p.description);
    const price = p.price != null && p.price !== '' && Number.isFinite(+p.price) ? +p.price : (ev?.price != null && Number.isFinite(+ev.price) ? +ev.price : null);
    const full = occs.length > 0 && eventIsFull({ occurrences: occs });
    const queue = full ? eventWaitlistPath({ occurrences: occs, product_id: ev?.product_id ?? p.id }) : '';
    rows.push({
      slug: p.slug, name, text, price, priceType: p.price_type || '', occurrences: occs, full,
      dates: datesLine(occs, lang, now),
      time: occs.length && !occs.some((o) => spansDays(o?.starts_at, o?.ends_at)) ? cardTime(occs[0], lang) : '',
      first: occs.length ? String(occs[0].starts_at) : '',
      href: queue ? `#${queue}` : `#/tuote/${encodeURIComponent(p.slug)}`,
      imagePath: ev?.image_path || '', imageUpdated: ev?.image_updated_at || '', imageAlt: ev?.image_alt || '',
    });
  }
  return rows.sort((a, b) => {
    if (!!a.first !== !!b.first) return a.first ? -1 : 1;
    if (a.first && b.first && a.first !== b.first) return a.first.localeCompare(b.first);
    return a.name.localeCompare(b.name, lang === 'en' ? 'en' : 'fi');
  });
}

/** Hintateksti kortille. Nolla- tai puuttuva hinta → tyhjä (ei keksittyä hintaa). */
export function priceLabel(row, lang = 'fi') {
  if (row?.price == null || !(row.price > 0)) return '';
  const m = new Intl.NumberFormat(lang === 'fi' ? 'fi-FI' : 'en-FI', { style: 'currency', currency: 'EUR', minimumFractionDigits: Number.isInteger(row.price) ? 0 : 2 }).format(row.price);
  return row.priceType === 'per_person' ? `${m} ${lang === 'en' ? '/ person' : '/ hlö'}` : m;
}
