// UX-vaihe 3 / osa 14: asiakastagien, no-show-lippujen ja viestilistan haut. Kaikki haut sietävät puuttuvan funktion (booking_374 ei vielä ajettu):
// liput → tyhjä kartta (ei merkkejä), viestit ja tagien tallennus → { missing: true }. Mikään haku ei kaada näkymää.
import { rpc as sbRpc } from './sb.js';
import { chunkIds, customerIds, readFlags, mergeFlagMaps, readEmails, isMissingRpc, tagsPatch, FLAGS_MAX_IDS, EMAILS_LIMIT } from './customer-extras-logic.js';

let flagsMissing = 0;
/** Asiakkaiden liput kerralla (päivänäkymä, tilaus, uusi varaus). Virhe/puuttuva funktio → tyhjä kartta. */
export async function fetchCustomerFlags(ids, rpc = sbRpc) {
  const list = customerIds(ids);
  if (!list.length || Date.now() - flagsMissing < 60000) return new Map();
  try {
    const parts = await Promise.all(chunkIds(list, FLAGS_MAX_IDS).map((p) => rpc('admin_customer_flags', { p_customer_ids: p })));
    return mergeFlagMaps(...parts.map(readFlags));
  } catch (e) {
    if (isMissingRpc(e)) flagsMissing = Date.now();
    return new Map();
  }
}
export const resetCustomerFlagsState = () => { flagsMissing = 0; };

export async function fetchCustomerEmails(id, { limit = EMAILS_LIMIT, rpc = sbRpc } = {}) {
  try { return { ...readEmails(await rpc('admin_customer_emails', { p_customer_id: Number(id), p_limit: limit })), missing: false, error: null }; }
  catch (e) { return { total: 0, shown: 0, items: [], missing: isMissingRpc(e), error: isMissingRpc(e) ? null : e }; }
}

/** Tallentaa tagit admin_update_customer-kutsulla. Ei muutosta → ei kutsua. */
export async function saveCustomerTags(id, before, after, rpc = sbRpc) {
  const patch = tagsPatch(before, after);
  if (!patch) return { changed: false };
  await rpc('admin_update_customer', { p_id: Number(id), p_patch: patch });
  return { changed: true };
}
