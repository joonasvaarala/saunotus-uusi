// Hallinnan kolikkosade-tehoste uusille maksetuille verkkokauppatilauksille.
// Pelkkä selainpuolen taustaseuranta ja animaatio — ei tietokantamuutoksia.
import { getLang } from './talous-i18n.js';

export const ORDER_BLING_STORAGE_KEY = 'saunotus_admin_order_bling';
export const ORDER_BLING_SOUND_KEY = 'saunotus_admin_order_bling_sound';
export const ORDER_BLING_CHANGE_EVENT = 'saunotus:order-bling-change';
export const ORDER_BLING_POLL_MS = 20000;
export const ORDER_BLING_LIMIT = 10;

const BLOCKED_STATUSES = new Set(['cancelled', 'expired', 'draft', 'refunded']);
const MAX_SEEN_IDS = 500;

export const ORDER_BLING_TEXTS = {
  fi: {
    card_title: 'Kolikkosade',
    toggle_label: 'Kolikkosade uusista verkkokauppatilauksista',
    toggle_help: 'Näyttää lyhyen kolikkosade-tehosteen hallinnassa, kun verkkokauppaan tulee uusi maksettu tilaus. Asetus on selainkohtainen.',
    sound_label: 'Kilahdusääni',
    test_btn: 'Kokeile',
    toast_single: 'Uusi verkkokauppatilaus',
    toast_multi: 'uutta verkkokauppatilausta',
    toast_demo: 'Kokeilu: uusi verkkokauppatilaus',
  },
  en: {
    card_title: 'Coin shower',
    toggle_label: 'Coin shower for new web shop orders',
    toggle_help: 'Shows a brief coin shower animation in admin when a new paid order arrives from the web shop. Stored per browser.',
    sound_label: 'Coin chime sound',
    test_btn: 'Preview',
    toast_single: 'New web shop order',
    toast_multi: 'new web shop orders',
    toast_demo: 'Preview: new web shop order',
  },
};

export function blingText(key, lang = getLang()) {
  const dict = ORDER_BLING_TEXTS[lang === 'en' ? 'en' : 'fi'];
  return dict[key] || ORDER_BLING_TEXTS.fi[key] || key;
}

function safeStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function isOrderBlingEnabled(storage = safeStorage()) {
  try { return storage?.getItem(ORDER_BLING_STORAGE_KEY) === '1'; } catch { return false; }
}

export function setOrderBlingEnabled(enabled, storage = safeStorage(), win = globalThis) {
  const on = Boolean(enabled);
  try { storage?.setItem(ORDER_BLING_STORAGE_KEY, on ? '1' : '0'); } catch { /* yksityinen selaus */ }
  try { win?.dispatchEvent?.(new CustomEvent(ORDER_BLING_CHANGE_EVENT, { detail: { enabled: on } })); } catch { /* ei selainta */ }
  return on;
}

export function isOrderBlingSoundEnabled(storage = safeStorage()) {
  try { return storage?.getItem(ORDER_BLING_SOUND_KEY) !== '0'; } catch { return true; }
}

export function setOrderBlingSoundEnabled(enabled, storage = safeStorage()) {
  const on = Boolean(enabled);
  try { storage?.setItem(ORDER_BLING_SOUND_KEY, on ? '1' : '0'); } catch { /* yksityinen selaus */ }
  return on;
}

export function orderRowId(row) {
  if (!row || typeof row !== 'object') return '';
  const raw = row.order_id ?? row.id;
  if (raw == null) return '';
  const s = String(raw).trim();
  return s;
}

/** Tunnistaa uuden maksetun verkkokauppatilauksen (vain source_channel === 'web' ja payment_status === 'paid'). */
export function isPaidWebOrder(row) {
  if (!orderRowId(row)) return false;
  if (row.source_channel !== 'web') return false;
  if (row.payment_status !== 'paid') return false;
  if (row.is_native === false) return false;
  const st = String(row.status || '').toLowerCase();
  if (st && BLOCKED_STATUSES.has(st)) return false;
  return true;
}

/** Seuraa nähtyjä tilauksia: ensimmäinen kierros tallentaa lähtötilanteen eikä laukaise tehostetta vanhoista tilauksista. */
export function createOrderBlingTracker() {
  let initialized = false;
  const seenIds = new Set();

  function remember(id) {
    seenIds.add(id);
    if (seenIds.size > MAX_SEEN_IDS) {
      const oldest = seenIds.values().next().value;
      if (oldest !== undefined) seenIds.delete(oldest);
    }
  }

  return {
    get initialized() { return initialized; },
    get size() { return seenIds.size; },
    ingest(rows) {
      const valid = Array.isArray(rows) ? rows.filter(isPaidWebOrder) : [];
      if (!initialized) {
        initialized = true;
        for (const r of valid) remember(orderRowId(r));
        return [];
      }
      const fresh = [];
      for (const r of valid) {
        const id = orderRowId(r);
        if (seenIds.has(id)) continue;
        remember(id);
        fresh.push(r);
      }
      return fresh;
    },
    reset() {
      initialized = false;
      seenIds.clear();
    },
  };
}

function formatEur(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  return new Intl.NumberFormat('fi-FI', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n) + ' €';
}

function orderAmount(row) {
  if (!row || typeof row !== 'object') return NaN;
  if (row.total != null && Number.isFinite(Number(row.total))) return Number(row.total);
  if (row.total_gross != null && Number.isFinite(Number(row.total_gross))) return Number(row.total_gross);
  if (row.total_cents != null && Number.isFinite(Number(row.total_cents))) return Number(row.total_cents) / 100;
  return NaN;
}

/** Muotoilee pienen kulmailmoituksen tekstin ilman asiakkaan henkilötietoja. */
export function formatBlingToast(orders, { demo = false, lang = getLang() } = {}) {
  const list = Array.isArray(orders) ? orders : (orders ? [orders] : []);
  if (demo) {
    const sample = list[0] || { order_no: 1234, total: 68 };
    const no = sample.order_no ? ` #${sample.order_no}` : '';
    const sum = formatEur(orderAmount(sample));
    return `${blingText('toast_demo', lang)}${no}${sum ? ` · ${sum}` : ''}`;
  }
  if (!list.length) return blingText('toast_single', lang);
  if (list.length === 1) {
    const o = list[0];
    const no = o.order_no ? ` #${o.order_no}` : '';
    const sum = formatEur(orderAmount(o));
    return `${blingText('toast_single', lang)}${no}${sum ? ` · ${sum}` : ''}`;
  }
  const total = list.reduce((acc, o) => {
    const v = orderAmount(o);
    return acc + (Number.isFinite(v) ? v : 0);
  }, 0);
  const sum = total > 0 ? ` · ${formatEur(total)}` : '';
  return `${list.length} ${blingText('toast_multi', lang)}${sum}`;
}

/** Kevyt kolikkokilahdus Web Audio API:lla ilman ulkoisia äänitiedostoja. Ohittuu äänettömästi jos selain estää audion. */
export function playCoinChime(win = globalThis) {
  try {
    const Ctx = win?.AudioContext || win?.webkitAudioContext;
    if (!Ctx) return false;
    const ctx = new Ctx();
    if (ctx.state === 'suspended') { void ctx.resume?.().catch(() => {}); }
    const now = ctx.currentTime;
    const notes = [
      { freq: 1567.98, start: 0, dur: 0.22, gain: 0.065 },    // G6
      { freq: 2093.00, start: 0.075, dur: 0.28, gain: 0.07 }, // C7
      { freq: 2637.02, start: 0.16, dur: 0.34, gain: 0.055 }, // E7
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    }
    setTimeout(() => { try { void ctx.close?.(); } catch { /* ok */ } }, 900);
    return true;
  } catch {
    return false;
  }
}


const BLING_STYLE_ID = 'order-bling-styles';
export const ORDER_BLING_CSS = `
.bling-actions{margin-top:10px;justify-content:space-between}
.bling-sound-opt{font-size:14px;color:var(--muted)}
.bling-layer{position:fixed;inset:0;z-index:9999;overflow:hidden;pointer-events:none}
.bling-coin{position:absolute;top:-44px;left:var(--x,50%);width:var(--sz,26px);height:var(--sz,26px);border-radius:50%;display:grid;place-items:center;font:700 calc(var(--sz,26px) * .54)/1 system-ui,-apple-system,sans-serif;color:#5c3d0c;background:radial-gradient(circle at 32% 30%,#fff6c7 0%,#f5c542 42%,#c98a18 82%,#8c5a0a 100%);border:2px solid #f7d979;box-shadow:0 3px 10px rgba(74,48,8,.28),inset 0 1px 2px rgba(255,255,255,.7);opacity:0;will-change:transform,opacity;animation:bling-fall var(--dur,2.6s) cubic-bezier(.22,.61,.36,1) var(--delay,0s) forwards}
@keyframes bling-fall{0%{opacity:0;transform:translate3d(0,-10px,0) rotateY(0deg) rotate(0deg) scale(.85)}10%{opacity:1}82%{opacity:1}100%{opacity:0;transform:translate3d(var(--drift,0px),calc(100vh + 64px),0) rotateY(540deg) rotate(var(--spin,360deg)) scale(.95)}}
.bling-toast{position:fixed;top:68px;right:16px;z-index:10000;pointer-events:none;max-width:min(360px,calc(100vw - 32px));padding:10px 14px;border-radius:12px;background:var(--green);color:#fff8e6;border:1px solid #d4a438;box-shadow:0 8px 24px rgba(30,24,16,.24);font:600 14px/1.35 system-ui,-apple-system,sans-serif;animation:bling-toast-in .24s ease-out both;transition:opacity .45s ease,transform .45s ease}
.bling-toast.is-out{opacity:0;transform:translateY(-6px)}
@keyframes bling-toast-in{from{opacity:0;transform:translateY(-10px)}to{opacity:1;transform:translateY(0)}}
@media(prefers-reduced-motion:reduce){.bling-layer{display:none!important}.bling-toast{animation:none;transition:none}}
@media print{.bling-layer,.bling-toast{display:none!important}}
`;

export function ensureBlingStyles(doc = globalThis.document) {
  if (!doc?.head || doc.getElementById(BLING_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = BLING_STYLE_ID;
  style.textContent = ORDER_BLING_CSS;
  doc.head.appendChild(style);
}

/** Näyttää kolikkosade-animaation ja kulmailmoituksen. Kunnioittaa prefers-reduced-motion-asetusta. */
export function playOrderBling({ orders = [], demo = false, sound = isOrderBlingSoundEnabled(), doc = globalThis.document, win = globalThis } = {}) {
  if (!doc?.body) return;
  ensureBlingStyles(doc);
  const reduced = Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

  // Kulmailmoitus (poistuu itsekseen)
  for (const old of doc.querySelectorAll('.bling-toast')) old.remove();
  const toastEl = doc.createElement('div');
  toastEl.className = 'bling-toast';
  toastEl.setAttribute('role', 'status');
  toastEl.setAttribute('aria-live', 'polite');
  toastEl.textContent = formatBlingToast(orders, { demo });
  doc.body.appendChild(toastEl);
  setTimeout(() => { toastEl.classList.add('is-out'); }, 3900);
  setTimeout(() => { toastEl.remove(); }, 4500);

  if (sound) playCoinChime(win);
  if (reduced) return;

  // Kolikkosade-kerros (pointer-events: none, ei estä klikkaamista, siivoaa itsensä DOM:sta)
  const layer = doc.createElement('div');
  layer.className = 'bling-layer';
  layer.setAttribute('aria-hidden', 'true');
  const count = 32;
  for (let i = 0; i < count; i++) {
    const coin = doc.createElement('span');
    coin.className = 'bling-coin';
    coin.textContent = '€';
    const left = (3 + Math.random() * 94).toFixed(2);
    const size = Math.round(20 + Math.random() * 14);
    const delay = (Math.random() * 1.05).toFixed(2);
    const dur = (2.1 + Math.random() * 1.15).toFixed(2);
    const drift = Math.round((Math.random() - 0.5) * 90);
    const spin = Math.round(360 + Math.random() * 540) * (Math.random() < 0.5 ? 1 : -1);
    coin.style.setProperty('--x', `${left}%`);
    coin.style.setProperty('--sz', `${size}px`);
    coin.style.setProperty('--delay', `${delay}s`);
    coin.style.setProperty('--dur', `${dur}s`);
    coin.style.setProperty('--drift', `${drift}px`);
    coin.style.setProperty('--spin', `${spin}deg`);
    layer.appendChild(coin);
  }
  doc.body.appendChild(layer);
  setTimeout(() => { layer.remove(); }, 4600);
}

function isPermissionError(err) {
  if (!err || typeof err !== 'object') return false;
  const status = Number(err.status);
  if (status === 401 || status === 403) return true;
  const code = String(err.code || '').toLowerCase();
  const msg = String(err.message || '').toLowerCase();
  return code === 'forbidden' || code === '42501' || msg.includes('permission') || msg.includes('forbidden') || msg.includes('not staff');
}

/**
 * Kevyt taustaseuranta uusille maksetuille verkkokauppatilauksille.
 * Pollaa vain kun kytkin on päällä, käyttäjä kirjautunut ja välilehti näkyvissä.
 */
export function startOrderBlingWatch({
  rpc,
  isActive = () => true,
  onBling = (orders) => playOrderBling({ orders }),
  storage = safeStorage(),
  doc = globalThis.document,
  win = globalThis,
  pollMs = ORDER_BLING_POLL_MS,
} = {}) {
  const tracker = createOrderBlingTracker();
  let timer = null;
  let inFlight = false;
  let forbidden = false;

  const isVisible = () => !doc || doc.visibilityState !== 'hidden';

  async function poll() {
    if (inFlight || forbidden) return;
    if (!isOrderBlingEnabled(storage) || !isActive() || !isVisible()) return;
    inFlight = true;
    try {
      const res = await rpc('admin_list_orders', {
        p_source: 'web',
        p_payment_filter: 'paid',
        p_sort: 'created_desc',
        p_limit: ORDER_BLING_LIMIT,
        p_offset: 0,
      });
      const rows = Array.isArray(res?.rows) ? res.rows : (Array.isArray(res) ? res : []);
      const fresh = tracker.ingest(rows);
      if (fresh.length > 0) onBling(fresh);
    } catch (err) {
      if (isPermissionError(err)) {
        forbidden = true;
        stopTimer();
      }
      // Muut virheet (esim. hetkellinen verkkokatko) ohitetaan äänettömästi.
    } finally {
      inFlight = false;
    }
  }

  function stopTimer() {
    if (timer != null) {
      clearInterval(timer);
      timer = null;
    }
  }

  function sync() {
    if (forbidden || !isOrderBlingEnabled(storage) || !isActive()) {
      stopTimer();
      tracker.reset();
      return;
    }
    if (!isVisible()) {
      stopTimer();
      return;
    }
    if (timer == null) {
      timer = setInterval(() => { void poll(); }, pollMs);
      void poll();
    }
  }

  const onVis = () => { sync(); };
  const onChange = () => {
    forbidden = false;
    tracker.reset();
    sync();
  };

  doc?.addEventListener?.('visibilitychange', onVis);
  win?.addEventListener?.(ORDER_BLING_CHANGE_EVENT, onChange);

  sync();

  return {
    poll,
    sync,
    reset() {
      forbidden = false;
      stopTimer();
      tracker.reset();
    },
    stop() {
      stopTimer();
      tracker.reset();
      doc?.removeEventListener?.('visibilitychange', onVis);
      win?.removeEventListener?.(ORDER_BLING_CHANGE_EVENT, onChange);
    },
  };
}
