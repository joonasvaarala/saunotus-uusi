// Deno-testit: refund-dispatch (KOO-54) — ei tee oikeita maksupalvelukutsuja (process* injektoidaan).
import { assertEquals } from "jsr:@std/assert@1";
import { handle, type DispatchDb } from "./handler.ts";
import { AUTO_REASON_PREFIX, isDispatchableRefund, pickDispatchableRefunds, type RefundRow } from "./logic.ts";

Deno.test("refund-dispatch logic: valitsee auto-, botti- ja henkilökunnan Montonio/Visma-hyvitykset, hylkää tukemattomat", () => {
  const rows: RefundRow[] = [
    { id: 1, status: "requested", provider: "montonio", created_by: null, reason: `${AUTO_REASON_PREFIX} (tilaus #12)` },
    { id: 2, status: "requested", provider: "visma_pay", created_by: null, reason: "Joonas 19.12.2026: vapautunut paikka myyty, palautetaan 59 EUR" },
    { id: 3, status: "requested", provider: "montonio", created_by: "78851eb0-e970-46da-978c-f70687d8ba7d", reason: "Hallinnan hyvitys" },
    { id: 4, status: "requested", provider: "montonio", created_by: null, reason: null },
    { id: 5, status: "requested", provider: "montonio", provider_refund_id: "mon-ref-already", created_by: null, reason: "Jo leimattu" },
    { id: 6, status: "done", provider: "montonio", created_by: null, reason: "Valmis" },
    { id: 7, status: "failed", provider: "montonio", created_by: null, reason: "Epäonnistui" },
    { id: 8, status: "requested", provider: "sumup", created_by: null, reason: "SumUp ei kuulu dispatchiin" },
    { id: 9, status: "requested", provider: "manual", created_by: null, reason: "Käteinen/lasku" },
    { id: 10, status: "requested", provider: "mobilepay", created_by: null, reason: "MobilePay" },
    { id: 11, status: "requested", provider: "montonio", provider_status: "needs_review", created_by: null, reason: "Tarkistettava" },
  ];
  const picked = pickDispatchableRefunds(rows);
  assertEquals(picked.map((r) => r.id), [1, 2, 3, 4]);
});

Deno.test("refund-dispatch logic: processing-odotusaika, Montonio provider_refund_id ja max 10 / ajo", () => {
  const now = Date.parse("2026-12-20T16:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();

  assertEquals(isDispatchableRefund({ id: 1, status: "processing", provider: "montonio", updated_at: ago(5) }, now), false);
  assertEquals(isDispatchableRefund({ id: 1, status: "processing", provider: "montonio", updated_at: ago(11) }, now), true);
  assertEquals(isDispatchableRefund({ id: 1, status: "processing", provider: "montonio", provider_refund_id: "uuid-1", updated_at: ago(60) }, now), false);
  assertEquals(isDispatchableRefund({ id: 1, status: "processing", provider: "montonio", provider_status: "awaiting_settlement", updated_at: ago(60) }, now), false);
  assertEquals(isDispatchableRefund({ id: 1, status: "processing", provider: "montonio", provider_status: "awaiting_settlement", updated_at: ago(13 * 60) }, now), true);
  // Visma Pay processing + provider_refund_id (esim. email_pending) saa kysellä tilaa 10 min jälkeen
  assertEquals(isDispatchableRefund({ id: 2, status: "processing", provider: "visma_pay", provider_refund_id: "vp-1", updated_at: ago(5) }, now), false);
  assertEquals(isDispatchableRefund({ id: 2, status: "processing", provider: "visma_pay", provider_refund_id: "vp-1", updated_at: ago(11) }, now), true);

  const many: RefundRow[] = Array.from({ length: 25 }, (_, i) => ({
    id: 100 - i,
    status: "requested",
    provider: "montonio",
    created_by: i % 2 === 0 ? null : "staff-uuid",
    reason: `Hyvitys #${i}`,
  }));
  const picked = pickDispatchableRefunds(many, now);
  assertEquals(picked.length, 10);
  assertEquals(picked.map((r) => r.id), [76, 77, 78, 79, 80, 81, 82, 83, 84, 85]);
});

Deno.test("refund-dispatch handler: lähettää botin ja henkilökunnan hyvitykset, idempotentti kun claim palauttaa tyhjän", async () => {
  const claimed: [string, number][] = [];
  const handled: [string, number][] = [];
  const db: DispatchDb = {
    rpc: async (fn, args) => {
      if (fn === "_cron_secret_ok_for") return { data: args?.p_secret === "secret" && args?.p_secret_name === "refund_dispatch_cron_secret", error: null };
      if (fn === "montonio_refund_claim" || fn === "vismapay_refund_claim") {
        const id = Number(args?.p_refund_id);
        claimed.push([fn, id]);
        // Simuloi kilpailutilanne: rivi 82 on jo varattu toisen prosessin (esim. hallinnan napin) toimesta
        if (id === 82) return { data: { claimed: [] }, error: null };
        return { data: { claimed: [{ refund_id: id }] }, error: null };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    mode: async () => "live",
    listRequested: async () => ([
      { id: 81, status: "requested", provider: "montonio", created_by: null, reason: "Joonas 19.12.2026: vapautunut paikka myyty (tilaus 15820), palautetaan Harrille 1 hlo osuus 59 EUR" },
      { id: 82, status: "requested", provider: "montonio", created_by: "staff-uuid", reason: "Hallinnan käsin luoma hyvitys" },
      { id: 83, status: "requested", provider: "visma_pay", created_by: "staff-uuid", reason: "Visma hyvitys" },
      { id: 84, status: "requested", provider: "sumup", created_by: "staff-uuid", reason: "SumUp ei kuulu tänne" },
    ]),
  };

  const res = await handle(new Request("http://x", { method: "POST", headers: { "x-sync-secret": "secret" } }), {
    db,
    env: { get: () => undefined },
    processMontonio: async (r) => { handled.push(["montonio", r.refund_id]); return { result: "pending" }; },
    processVisma: async (r) => { handled.push(["visma", r.refund_id]); return { result: "done" }; },
    fetch: async () => { throw new Error("oikeaa maksupalvelua ei saa kutsua testissä"); },
  });

  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.ok, true);
  assertEquals(body.claimed, 3);
  assertEquals(body.processed.map((p: any) => [p.refund_id, p.result]), [[81, "pending"], [82, "none"], [83, "done"]]);
  assertEquals(claimed, [["montonio_refund_claim", 81], ["montonio_refund_claim", 82], ["vismapay_refund_claim", 83]]);
  assertEquals(handled, [["montonio", 81], ["visma", 83]]);
});

Deno.test("refund-dispatch handler: 401 ilman salaisuutta, 405 väärä metodi, mode=off ei käsittele", async () => {
  const db: DispatchDb = {
    rpc: async (fn, args) => fn === "_cron_secret_ok_for" && args?.p_secret_name === "refund_dispatch_cron_secret" ? { data: args?.p_secret === "secret", error: null } : { data: { claimed: [] }, error: null },
    mode: async () => "off",
    listRequested: async () => ([{ id: 1, status: "requested", provider: "montonio", created_by: null, reason: "Botti-hyvitys" }]),
  };
  assertEquals((await handle(new Request("http://x", { method: "GET" }), { db, env: { get: () => undefined } })).status, 405);
  assertEquals((await handle(new Request("http://x", { method: "POST" }), { db, env: { get: () => undefined } })).status, 401);
  let called = false;
  const offRes = await handle(new Request("http://x", { method: "POST", headers: { "x-sync-secret": "secret" } }), {
    db,
    env: { get: () => undefined },
    processMontonio: async () => { called = true; return { result: "done" }; },
  });
  const body = await offRes.json();
  assertEquals(body.ok, true);
  assertEquals(body.processed[0].result, "off");
  assertEquals(called, false);
});
