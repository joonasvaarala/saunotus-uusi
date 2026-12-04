// UX-vaihe 3 / osa 15: aikajanan siirtojen RPC-kutsut. Vain olemassa olevia funktioita; rpc annetaan sisään (testattavissa ilman verkkoa).
// Mikään tässä ei lähetä asiakasviestiä, tee hyvitystä eikä käännä kytkimiä: p_notify jää pois, hyvitysparametreja ei anneta.
import { previewArgs, previewNotices, priceArgs, priceVerdict, changeArgs } from './day-timeline-logic.js';

export function createTimelineApi(rpc) {
  return {
    /** Vuoromallin siirron tarkistus: rajat (ristiriita/ylitys/aikataulun ulkopuolinen) ja hinta. Ei muuta mitään. */
    async checkShift(tile, p) {
      const [limits, price] = await Promise.all([
        rpc('admin_preview_booking_limits', previewArgs(tile, p)),
        rpc('admin_change_booking_preview', priceArgs(tile, p)).catch(() => null),
      ]);
      if (limits && limits.ok === false) return { notices: [], price: { ok: false, reason: 'unknown' }, blockedCode: limits.code || 'preview_failed' };
      return { notices: previewNotices(limits), price: priceVerdict(price), blockedCode: null };
    },
    /** Vahvistettu vuoro- tai aikasiirto. Ei hyvitystä eikä viestiä: hyvitys- ja viestiparametreja ei anneta. */
    moveShift(tile, p, flags) { return rpc('admin_change_booking', changeArgs(tile, p, flags)); },
    /** Vahvistettu tilan vaihto. */
    moveSpace(tile, p, reason = null) { return rpc('admin_move_reservation_space', { p_reservation_id: tile.resId, p_space_code: p.to_code, p_reason: (reason || '').trim() || null }); },
  };
}
