// Vuorokohtainen hintavariantti-ale (hinta < tuotteen normaalihinta). Puhdas logiikka, ei DOMia.

/** Vertaa vuoron hintaa tuotteen normaalihintaan → { price, was, pct } tai null. */
export function slotVariantDiscount(slotPrice, basePrice) {
  const sp = slotPrice === null || slotPrice === '' ? NaN : Number(slotPrice);
  const bp = basePrice === null || basePrice === '' ? NaN : Number(basePrice);
  if (!Number.isFinite(sp) || !Number.isFinite(bp) || sp <= 0 || bp <= 0 || sp >= bp - 0.005) return null;
  const pct = Math.round((1 - sp / bp) * 100);
  if (pct < 1) return null;
  return { price: sp, was: bp, pct };
}

/** Etsii vapaiden vuorojen parhaan (halvimman) hintavariantti-alen. */
export function bestSlotDiscount(slots, basePrice, getPrice) {
  const list = Array.isArray(slots) ? slots : [];
  const disc = [];
  for (const s of list) {
    const d = slotVariantDiscount(getPrice(s), basePrice);
    if (d) disc.push({ s, d });
  }
  if (!disc.length) return null;
  disc.sort((a, b) => a.d.price - b.d.price || b.d.pct - a.d.pct);
  const best = disc[0].d;
  const hasHigher = list.some((s) => {
    const v = Number(getPrice(s));
    return Number.isFinite(v) && v > best.price + 0.005;
  });
  return { ...best, hasHigher, discountedSlots: disc.map((x) => x.s) };
}

/** Alennusmerkki vuorokohtaiselle hintavariantille (FI / EN). */
export function variantBadgeText(pct, lang = 'fi') {
  return lang === 'en' ? `Last-minute −${pct}%` : `Äkkilähtö −${pct} %`;
}
