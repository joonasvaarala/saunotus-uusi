// UX-vaihe 3 / osa 13: Päivän tilityksen ja johdon raportin datakerros. Yksi paikka RPC-nimille ja parametreille.
//   · ?mock=1 → data mockista (closing-mock.js, ladataan vasta tarvittaessa).
//   · Muuten kutsut menevät palvelimelle. Jos RPC puuttuu (migraatio booking_373 ei ole ajettu), heitetään FeatureNotReady; näkymä näyttää rauhallisen ilmoituksen.
//     Rahaluvuille EI ole mock-varakutsua oikeassa tilassa (ei keksittyjä summia hallinnassa).
import { wantsMock, isMissingRpc, FeatureNotReady } from './talous-api.js';

export const CLOSING_RPC = {
  get: 'admin_day_closing_get', close: 'admin_day_closing_close', reopen: 'admin_day_closing_reopen', list: 'admin_day_closing_list', management: 'admin_management_report',
};
const lazyMock = () => import(new URL('./closing-mock.js' + new URL(import.meta.url).search, import.meta.url).href);

export function createClosingApi({ rpc, mock = wantsMock() }) {
  let mockRpc = null;
  const getMock = async () => (mockRpc ||= (await lazyMock()).createClosingMock().rpc);
  async function call(key, args) {
    const name = CLOSING_RPC[key];
    if (mock) return (await getMock())(name, args);
    try { return await rpc(name, args); } catch (e) {
      if (isMissingRpc(e)) throw new FeatureNotReady(name);
      throw e;
    }
  }
  return {
    get mocked() { return !!mock; },
    get: (date) => call('get', { p_date: date || null }),
    close: ({ date, batch, explanation }) => call('close', { p_date: date, p_sumup_batch: batch == null ? null : batch, p_explanation: explanation ? explanation : null }),
    reopen: (date, reason) => call('reopen', { p_date: date, p_reason: reason }),
    list: (from, to) => call('list', { p_from: from, p_to: to }),
    management: (from, to) => call('management', { p_from: from, p_to: to }),
  };
}
export { FeatureNotReady };
