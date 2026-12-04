// UX-vaihe 3 / osa 15 (HALL-KALENTERI-02): päivän resurssiaikajana (tilat ja saunottajat sarakkeina) ja siirto vetämällä.
// Puhdas logiikka ilman DOM:ia: sarakkeet, laatat, kaistat, vedon kohde ja siirtoehdotus. Ei tietokantamuutoksia: käyttää
// päivänipun tietoja (admin_day_view + varauslista) ja olemassa olevia RPC:itä (admin_preview_booking_limits, admin_change_booking_preview,
// admin_change_booking, admin_move_reservation_space). Kaikki siirrot kulkevat esikatselun ja vahvistuksen kautta.
import { moveTarget } from './reservation-dialog-logic.js';

export const SNAP_MIN = 5;                    // vedon askel minuutteina
export const DEFAULT_FROM_MIN = 8 * 60;       // oletusnäkymä 08–22, laajenee päivän sisällön mukaan
export const DEFAULT_TO_MIN = 22 * 60;
export const ACTIVE_STATUSES = ['pending', 'confirmed', 'completed'];
export const VIEW_MODE_KEY = 'saunotus.admin.day.view';
export const TIMELINE_MIN_WIDTH = 820;        // alle tämän (puhelin) näytetään aina nykyinen lista
const SPACE_ORDER = ['savusauna', 'rauni', 'lovi'];
const HIDDEN_SPACES = new Set(['ei_resurssia', 'perinnesaunotus_ryhma']);   // virtuaaliset tilat näkyvät vain, jos niillä on varaus

const num = (n) => { const x = Number(n); return Number.isFinite(x) ? x : 0; };
const ms = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : t; };
const same = (a, b) => a != null && b != null && String(a) === String(b);

/** Päivän alku (Helsinki) millisekunteina. Samaa pohjaa käytetään minuuttien ja ISO-aikojen muunnoksessa. */
export function dayStartMs(date, clockIso) { return Date.parse(clockIso(date, 0, 0)); }
export const minutesFrom = (iso, startMs) => { const t = ms(iso); return t == null ? null : Math.round((t - startMs) / 60000); };
export const isoFrom = (minutes, startMs) => new Date(startMs + minutes * 60000).toISOString();
export const snap = (min, step = SNAP_MIN) => Math.round(min / step) * step;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const hhmm = (min) => { const m = ((Math.round(min) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

/** Tallennettu valinta ('list' | 'timeline'); puhelimessa aina lista. */
export function chooseViewMode(stored, wide) {
  if (!wide) return 'list';
  return stored === 'timeline' ? 'timeline' : 'list';
}

/** Sarakkeet: tilat (Savusauna, Rauni, Lovi, muut aktiiviset) ja saunottajat, joilla on päivän varauksessa osuus. */
export function timelineColumns({ resources = [], reservations = [] } = {}) {
  const used = new Set();
  const persons = new Set();
  for (const r of reservations) {
    if (!ACTIVE_STATUSES.includes(r.status)) continue;
    if (r.space_code) used.add(r.space_code);
    for (const l of r.legs || []) {
      if (l.role === 'space' && l.resource_code) used.add(l.resource_code);
      if (l.role === 'therapist' && l.resource_code) persons.add(l.resource_code);
    }
  }
  const byCode = new Map((resources || []).map((x) => [x.code, x]));
  const spaces = (resources || []).filter((x) => x.kind === 'space' && x.active !== false && (!HIDDEN_SPACES.has(x.code) || used.has(x.code)));
  for (const c of used) if (!byCode.has(c)) spaces.push({ code: c, name: c, kind: 'space' });
  const rank = (code) => { const i = SPACE_ORDER.indexOf(code); return i < 0 ? 100 : i; };
  const dedup = [...new Map(spaces.map((x) => [x.code, x])).values()]
    .sort((a, b) => rank(a.code) - rank(b.code) || num(a.sort_order) - num(b.sort_order) || String(a.name).localeCompare(String(b.name), 'fi'));
  const cols = dedup.map((x) => ({ code: x.code, name: x.name || x.code, kind: 'space' }));
  const people = [...persons].sort((a, b) => String(a).localeCompare(String(b), 'fi')).map((code) => ({ code, name: byCode.get(code)?.name || code, kind: 'person' }));
  return [...cols, ...people];
}

/**
 * Laatat. Jokainen aktiivinen varaus on yksi laatta tilasarakkeessa (tilan legit tai varauksen oma tila) ja
 * saunottajan legit omissa sarakkeissaan. Vedettävä on vain vahvistettu, yhden tilan varaus, jos käyttäjällä on bookings.manage.
 */
export function buildTiles({ reservations = [], startMs, can = () => false, flagFor = null } = {}) {
  const tiles = [];
  for (const r of reservations) {
    if (!ACTIVE_STATUSES.includes(r.status)) continue;
    const legs = Array.isArray(r.legs) ? r.legs : [];
    const spaceLegs = legs.filter((l) => l.role === 'space');
    const base = {
      resId: r.reservation_id, orderId: r.order_id, orderNo: r.order_no, customerId: r.customer_id ?? null, name: r.customer_name || '–',
      persons: num(r.persons), status: r.status, ruleId: r.rule_id ?? null, productId: r.product_id ?? null, productName: r.product_name || '',
      mode: r.mode || '', startIso: r.starts_at, endIso: r.ends_at, spaceCode: r.space_code || null, flags: flagFor ? flagFor(r.customer_id) : null, row: r,
    };
    const parts = spaceLegs.length ? spaceLegs.map((l) => ({ col: l.resource_code, start: l.starts_at, end: l.ends_at, persons: l.persons ?? r.persons })) : [{ col: r.space_code, start: r.starts_at, end: r.ends_at, persons: r.persons }];
    const movableBase = r.status === 'confirmed' && !!can('bookings.manage') && parts.length === 1;
    parts.forEach((p, i) => {
      const s = minutesFrom(p.start, startMs), e = minutesFrom(p.end, startMs);
      if (!p.col || s == null || e == null || e <= s) return;
      tiles.push({ ...base, key: `s${r.reservation_id}-${i}`, kind: 'space', col: p.col, startMin: s, endMin: e, persons: num(p.persons) || base.persons, movable: movableBase,
        lock: movableBase ? null : r.status !== 'confirmed' ? 'status' : !can('bookings.manage') ? 'permission' : parts.length > 1 ? 'multi' : null });
    });
    legs.filter((l) => l.role === 'therapist').forEach((l, i) => {
      const s = minutesFrom(l.starts_at, startMs), e = minutesFrom(l.ends_at, startMs);
      if (!l.resource_code || s == null || e == null || e <= s) return;
      tiles.push({ ...base, key: `t${r.reservation_id}-${i}`, kind: 'therapist', col: l.resource_code, startMin: s, endMin: e, persons: num(l.persons) || base.persons, movable: false, lock: 'therapist', skill: l.skill || null });
    });
  }
  return tiles;
}

/** Päällekkäiset laatat samassa sarakkeessa jaetaan kaistoihin. Samaan vuoroon (sama sääntö) kuuluvat jaetut varaukset eivät ole ristiriita. */
export function layoutLanes(tiles) {
  const byCol = new Map();
  for (const t of tiles) { if (!byCol.has(t.col)) byCol.set(t.col, []); byCol.get(t.col).push(t); }
  for (const list of byCol.values()) {
    list.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin || num(a.resId) - num(b.resId));
    let group = [], groupEnd = -Infinity;
    const close = () => { const n = group.reduce((m, t) => Math.max(m, t.lane + 1), 1); for (const t of group) t.lanes = n; group = []; };
    const laneEnds = [];
    for (const t of list) {
      if (t.startMin >= groupEnd) { close(); laneEnds.length = 0; groupEnd = -Infinity; }
      let lane = laneEnds.findIndex((end) => end <= t.startMin);
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(t.endMin); } else laneEnds[lane] = t.endMin;
      t.lane = lane; group.push(t); groupEnd = Math.max(groupEnd, t.endMin);
    }
    close();
    for (const a of list) {
      a.conflict = list.some((b) => b !== a && a.kind === 'space' && b.kind === 'space' && b.startMin < a.endMin && b.endMin > a.startMin
        && (a.mode === 'exclusive' || b.mode === 'exclusive') && !(same(a.resId, b.resId)));
    }
  }
  return tiles;
}

/** Vuorokaistat (taustalla): jokaisen vuoron sarake on sen varausten tila, muuten Savusauna. */
export function sessionBands({ sessions = [], reservations = [], columns = [], startMs }) {
  const spaceByRule = new Map();
  for (const r of reservations) if (r.rule_id != null && r.space_code && !spaceByRule.has(String(r.rule_id))) spaceByRule.set(String(r.rule_id), r.space_code);
  const codes = new Set(columns.map((c) => c.code));
  const fallback = codes.has('savusauna') ? 'savusauna' : columns.find((c) => c.kind === 'space')?.code;
  const out = [];
  for (const s of sessions) {
    if (s.status === 'closed') continue;
    const a = minutesFrom(s.starts_at, startMs), b = minutesFrom(s.ends_at, startMs);
    if (a == null || b == null || b <= a) continue;
    const col = spaceByRule.get(String(s.rule_id)) || fallback;
    if (!col || !codes.has(col)) continue;
    out.push({ ruleId: s.rule_id, productId: s.product_id, col, startMin: a, endMin: b, mode: s.mode, status: s.status, remaining: s.remaining, label: s.label || '', startIso: s.starts_at, endIso: s.ends_at, session: s });
  }
  return out.sort((x, y) => x.startMin - y.startMin || num(x.ruleId) - num(y.ruleId));
}

/** Sulut tilan sarakkeessa. */
export function blockBands({ blocks = [], startMs }) {
  return (blocks || []).map((b) => ({ col: b.resource_code, startMin: minutesFrom(b.starts_at, startMs), endMin: minutesFrom(b.ends_at, startMs), reason: b.reason || '' }))
    .filter((b) => b.col && b.startMin != null && b.endMin != null && b.endMin > b.startMin);
}

/** Näkyvä aikaväli (tasatunnit): oletus 08–22, laajenee laattojen, vuorojen ja sulkujen mukaan; rajoitettu vuorokauteen. */
export function timeRange({ tiles = [], bands = [], blocks = [] } = {}) {
  let from = DEFAULT_FROM_MIN, to = DEFAULT_TO_MIN;
  for (const x of [...tiles, ...bands]) { from = Math.min(from, x.startMin); to = Math.max(to, x.endMin); }
  for (const x of blocks) { if (x.endMin > 0 && x.startMin < 1440) { from = Math.min(from, Math.max(0, x.startMin)); to = Math.max(to, Math.min(1440, x.endMin)); } }
  from = clamp(Math.floor(from / 60) * 60, 0, 1380);
  to = clamp(Math.ceil(to / 60) * 60, from + 60, 1440);
  return { from, to };
}

export const columnAt = (x, rects) => (rects || []).find((c) => x >= c.left && x < c.right)?.code ?? null;

/** Vetokohteen minuutti: laatan alkuminuutti + pystysiirtymä pikseleinä, napautettuna ja rajattuna näkyvälle alueelle. */
export function targetMinute({ startMin, endMin, dyPx, pxPerMin = 1, range }) {
  const dur = endMin - startMin;
  const raw = snap(startMin + dyPx / pxPerMin);
  return clamp(raw, range.from, Math.max(range.from, range.to - dur));
}

const sessionAt = (sessions, productId, minute) => sessions.find((s) => same(s.productId, productId) && s.startMin <= minute && minute < s.endMin);

/**
 * Siirtoehdotus vedosta. target: { col, startMin }. Palauttaa:
 *   { kind: 'none', reason }                    ei muutosta tai siirto ei ole sallittu (reason on tekstiavain)
 *   { kind: 'session', rule_id, ... }           vuoron vaihto samaan tuotteeseen (admin_change_booking p_rule_id + p_date)
 *   { kind: 'time', ... }                       oma kellonaika vuoron säännöllä (p_start/p_end; aikataulun ulkopuolinen → vahvistus)
 *   { kind: 'space', to }                       tilan vaihto (admin_move_reservation_space)
 * Resurssivarauksen (ei vuorosääntöä) aikaa ei voi siirtää olemassa olevilla RPC:illä; vain tila (Rauni ↔ Lovi) vaihtuu.
 */
export function proposeMove(tile, target, { date, startMs, bands = [], can = () => false, columns = [], tiles = [] } = {}) {
  if (!tile || !tile.movable) return { kind: 'none', reason: `locked_${tile?.lock || 'unknown'}` };
  if (!target || !target.col) return { kind: 'none', reason: 'no_target' };
  const dur = tile.endMin - tile.startMin;
  const startMin = target.startMin ?? tile.startMin;
  const colChanged = target.col !== tile.col;
  const timeChanged = Math.abs(startMin - tile.startMin) >= SNAP_MIN;
  const base = { tileKey: tile.key, resId: tile.resId, from: { col: tile.col, startMin: tile.startMin, endMin: tile.endMin }, to: { col: target.col, startMin, endMin: startMin + dur } };
  if (tile.ruleId != null) {
    // Vuoromallin varaus: tila määräytyy vuorosäännöstä, joten sarakkeen vaihto ei ole mahdollinen.
    if (colChanged) return { kind: 'none', reason: 'shift_space_fixed' };
    if (!timeChanged) return { kind: 'none', reason: 'no_change' };
    const hit = sessionAt(bands, tile.productId, startMin + Math.floor(dur / 2)) || sessionAt(bands, tile.productId, startMin);
    if (hit) {
      if (same(hit.ruleId, tile.ruleId) && hit.startIso === tile.startIso) return { kind: 'none', reason: 'no_change' };
      return { ...base, kind: 'session', rule_id: hit.ruleId, date, session: hit, to: { col: target.col, startMin: hit.startMin, endMin: hit.endMin } };
    }
    return { ...base, kind: 'time', rule_id: tile.ruleId, date, start: isoFrom(startMin, startMs), end: isoFrom(startMin + dur, startMs) };
  }
  // Resurssivaraus: vain tilan vaihto
  if (!colChanged) return { kind: 'none', reason: timeChanged ? 'resource_time_fixed' : 'no_change' };
  const col = columns.find((c) => c.code === target.col);
  if (!col || col.kind !== 'space') return { kind: 'none', reason: 'not_a_space' };
  const want = moveTarget({ ...tile.row, reservation_id: tile.resId, space_code: tile.col }, can);
  if (want !== target.col) return { kind: 'none', reason: 'space_not_allowed' };
  const clash = tiles.some((o) => o.kind === 'space' && o.col === target.col && !same(o.resId, tile.resId) && o.startMin < tile.endMin && o.endMin > tile.startMin);
  return { ...base, kind: 'space', to_code: target.col, clash, to: { col: target.col, startMin: tile.startMin, endMin: tile.endMin } };
}

/** Sarakkeet, joihin laatan voi pudottaa (korostus vedon aikana). */
export function dropColumns(tile, { columns = [], can = () => false } = {}) {
  if (!tile?.movable) return [];
  if (tile.ruleId != null) return [tile.col];
  const want = moveTarget({ ...tile.row, reservation_id: tile.resId, space_code: tile.col }, can);
  return [tile.col, ...(want && columns.some((c) => c.code === want) ? [want] : [])];
}

/** Esikatselun (admin_preview_booking_limits) vastaus → ilmoitukset, samat muodot kuin Muuta varausta -dialogissa. */
export function previewNotices(prev) {
  return (prev?.overbook || []).map((x) => ({ kind: 'overbook', code: x.code, used: x.used, capacity: x.capacity, persons: x.persons, max: x.max }))
    .concat((prev?.off_schedule || []).map((x) => ({ kind: 'off', code: x.code })))
    .concat((prev?.conflict || []).map((x) => ({ kind: 'conflict', code: x.code })));
}

/** admin_preview_booking_limits-argumentit (vuoromalli). */
export function previewArgs(tile, p) {
  return { p_kind: 'shift', p_rule_id: p.rule_id, p_date: p.date, p_persons: tile.persons, p_start: p.kind === 'time' ? p.start : null, p_end: p.kind === 'time' ? p.end : null, p_exclude_reservation: tile.resId };
}
/** admin_change_booking(_preview) -argumentit ilman hyvitystä ja viestiä. */
export function changeArgs(tile, p, { allowOverbook = false, allowOff = false } = {}) {
  const a = { p_reservation_id: tile.resId, p_persons: null, p_rule_id: p.rule_id, p_date: p.date };
  if (p.kind === 'time') { a.p_start = p.start; a.p_end = p.end; }
  return { ...a, p_allow_overbook: !!allowOverbook, p_allow_off_schedule: !!allowOff };
}
export const priceArgs = (tile, p) => { const a = changeArgs(tile, p); return { p_reservation_id: a.p_reservation_id, p_rule_id: a.p_rule_id, p_date: a.p_date, p_persons: null, p_start: a.p_start ?? null }; };

const EPS = 0.004;
/** Hinnan esikatselu: siirto saa mennä läpi vedolla vain, jos hinta ei muutu. Muuten ohjataan Muuta varausta -dialogiin (hyvitys ja viesti siellä). */
export function priceVerdict(prev) {
  if (!prev || prev.ok === false) return { ok: false, reason: 'unknown' };
  const diff = Math.round(num(prev.diff) * 100) / 100;
  if (Math.abs(diff) > EPS) return { ok: false, reason: 'changes', diff, oldTotal: num(prev.old_total), newTotal: num(prev.new_total) };
  return { ok: true, reason: null, diff: 0, oldTotal: num(prev.old_total), newTotal: num(prev.new_total) };
}

/** Nykyhetken viiva (vain tälle päivälle), minuutteina päivän alusta; muuten null. */
export function nowMinute(date, todayDate, now, startMs) {
  if (date !== todayDate) return null;
  return Math.round((now.getTime() - startMs) / 60000);
}
