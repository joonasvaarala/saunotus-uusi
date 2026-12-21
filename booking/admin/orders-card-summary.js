// Hallinnan tilauskortin (Vaihtoehto A — Sisältö edellä) yhteenveto- ja aikamuotoilut (KOO-55).
// Puhdas moduuli ilman DOM-riippuvuuksia → helppo yksikkötestata.

const TZ = 'Europe/Helsinki';
const LOCALE = { fi: 'fi-FI', en: 'en-GB' };
const WD_FI = ['Su', 'Ma', 'Ti', 'Ke', 'To', 'Pe', 'La'];
const WD_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function helsinkiParts(iso) {
  if (!iso) return null;
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value ?? '';
  const wdMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: get('minute'),
    wd: wdMap[get('weekday')] ?? 0,
  };
}

function formatEurCompact(amount, lang = 'fi') {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '';
  const isInt = Math.abs(n - Math.round(n)) < 0.005;
  const formatted = new Intl.NumberFormat(LOCALE[lang] || 'fi-FI', {
    minimumFractionDigits: isInt ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(n);
  return `${formatted} €`;
}

const HAS_PERSONS_RE = /(\bkahdelle\b|\byhdelle\b|\bkolmelle\b|\bneljälle\b|\bhengelle\b|\bhlö\b|\bhenk\.?\b|\bpers\.?\b|\bpersons?\b|\bfor\s+\d+)/i;

export function formatOrderItemLabel(item, lang = 'fi') {
  if (!item || typeof item !== 'object') return '';
  const rawName = String(item.name || '').trim();
  const kind = String(item.kind || '');
  const qty = Math.max(1, Number(item.qty) || 1);
  const persons = Number(item.persons) || 0;
  const amount = Number(item.amount) || 0;

  let label = rawName || (kind === 'gift_card' ? (lang === 'en' ? 'Gift card' : 'Lahjakortti') : '');
  if (!label) return '';

  if (kind === 'gift_card') {
    const isValue = item.gc_kind === 'value';
    if (isValue && amount > 0 && !label.includes('€')) {
      label = `${label} ${formatEurCompact(amount, lang)}`;
    } else if (!isValue && persons > 0 && !HAS_PERSONS_RE.test(label)) {
      label = `${label} (${persons} ${lang === 'en' ? 'pers.' : 'hlö'})`;
    }
    if (qty > 1) label = `${label} × ${qty}`;
    return label;
  }

  if (kind === 'reservation') {
    if (qty > 1) return `${label} × ${qty}`;
    if (persons > 1 && !HAS_PERSONS_RE.test(label)) return `${label} × ${persons}`;
    return label;
  }

  if (qty > 1) return `${label} × ${qty}`;
  return label;
}

export function formatOrderItemsSummary(order, lang = 'fi') {
  const preview = Array.isArray(order?.items_preview) ? order.items_preview.filter(Boolean) : [];
  if (!preview.length) return null;
  const first = preview[0];
  const text = formatOrderItemLabel(first, lang);
  if (!text) return null;
  const totalCount = Math.max(Number(order?.item_count) || 0, preview.length);
  const extra = totalCount - 1;
  let extraText = '';
  if (extra > 0) {
    extraText = lang === 'en'
      ? `(+${extra} more)`
      : (extra === 1 ? '(+1 muu)' : `(+${extra} muuta)`);
  }
  return {
    text,
    extraText,
    kind: first.kind || 'product',
    isGiftCard: first.kind === 'gift_card',
  };
}

export function formatCompactCreated(iso, lang = 'fi', now = new Date()) {
  const p = helsinkiParts(iso);
  if (!p) return '–';
  const curYear = helsinkiParts(now instanceof Date ? now.toISOString() : String(now))?.year ?? p.year;
  if (lang === 'en') {
    const mon = MON_EN[p.month - 1] || '';
    const yr = p.year !== curYear ? ` ${p.year}` : '';
    return `${p.day} ${mon}${yr} ${p.hour}:${p.minute}`;
  }
  const yr = p.year !== curYear ? `${p.year}` : '';
  return `${p.day}.${p.month}.${yr} ${p.hour}.${p.minute}`;
}

export function formatOrderReservationWhen(iso, lang = 'fi', now = new Date()) {
  const p = helsinkiParts(iso);
  if (!p) return '';
  const curYear = helsinkiParts(now instanceof Date ? now.toISOString() : String(now))?.year ?? p.year;
  if (lang === 'en') {
    const wd = WD_EN[p.wd] || '';
    const mon = MON_EN[p.month - 1] || '';
    const yr = p.year !== curYear ? ` ${p.year}` : '';
    return `${wd} ${p.day} ${mon}${yr} ${p.hour}:${p.minute}`;
  }
  const wd = WD_FI[p.wd] || '';
  const yr = p.year !== curYear ? `${p.year}` : '';
  return `${wd} ${p.day}.${p.month}.${yr} klo ${p.hour}.${p.minute}`;
}

export function orderRowIcon(order, summary = null) {
  const kind = summary?.kind || (Array.isArray(order?.items_preview) ? order.items_preview[0]?.kind : null);
  if (kind === 'gift_card') return 'gift';
  if (kind === 'training') return 'school';
  if (kind === 'reservation') return 'calendar';
  if (!kind && (order?.first_reservation_at || Number(order?.reservation_count) > 0)) return 'calendar';
  return 'tag';
}

export function isOrderStatusException(order) {
  if (!order) return false;
  if (order.archived_at) return true;
  if (order.status === 'cancelled' || order.status === 'expired') return true;
  return order.payment_status != null && order.payment_status !== 'paid';
}
