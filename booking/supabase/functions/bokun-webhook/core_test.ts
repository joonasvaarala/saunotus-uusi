import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  formatBokunUtcDate,
  parseBokunBookingPayload,
  signBokunRequest,
  verifyBokunWebhookAuth,
} from "../_shared/bokun.ts";
import { handleBokunWebhook, type WebhookDb } from "./core.ts";

async function hmacHex(alg: "SHA-256" | "SHA-1", secret: string, msg: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: alg }, false, ["sign"]);
  const buf = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
  return Array.from(buf).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("signBokunRequest matches Python bokun_api.py HMAC-SHA1 vector", async () => {
  // Known vector: date="2026-12-18 18:00:00", AK="test-ak", method="PUT",
  // path="/restapi/v2.0/experience/1290817/components?componentType=AVAILABILITY_RULES", SK="test-sk"
  const utc = formatBokunUtcDate(new Date("2026-12-18T18:00:00Z"));
  assertEquals(utc, "2026-12-18 18:00:00");
  const sig = await signBokunRequest(
    "test-sk",
    "test-ak",
    "PUT",
    "/restapi/v2.0/experience/1290817/components?componentType=AVAILABILITY_RULES",
    utc,
  );
  // Pre-verified HMAC-SHA1 base64 of "2026-12-18 18:00:00test-akPUT/restapi/v2.0/experience/1290817/components?componentType=AVAILABILITY_RULES"
  const expectedKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode("test-sk"),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const raw = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      expectedKey,
      new TextEncoder().encode(
        "2026-12-18 18:00:00test-akPUT/restapi/v2.0/experience/1290817/components?componentType=AVAILABILITY_RULES",
      ),
    ),
  );
  let bin = "";
  for (const b of raw) bin += String.fromCharCode(b);
  assertEquals(sig, btoa(bin));
});

Deno.test("verifyBokunWebhookAuth accepts query secret, header secret, header HMAC, body HMAC and rejects bad/missing", async () => {
  const secret = "super-secret-webhook-key-123";
  const body = JSON.stringify({ confirmationCode: "BOK-1" });

  // 1) Query param
  const rQuery = new Request(`https://example.test/bokun-webhook?secret=${secret}`, { method: "POST", body });
  const a1 = await verifyBokunWebhookAuth(rQuery, body, { webhookSecret: secret });
  assertEquals(a1.ok, true);
  assertEquals(a1.method, "query_secret");

  // 2) Header secret
  const rHdr = new Request("https://example.test/bokun-webhook", {
    method: "POST",
    headers: { "x-bokun-webhook-secret": secret },
    body,
  });
  const a2 = await verifyBokunWebhookAuth(rHdr, body, { webhookSecret: secret });
  assertEquals(a2.ok, true);
  assertEquals(a2.method, "header_secret");

  // 3) Bókun canonical x-bokun-* header HMAC-SHA256
  const canonical = "x-bokun-booking-id=999&x-bokun-topic=bookings/confirmed";
  const hdrHmac = await hmacHex("SHA-256", secret, canonical);
  const rBokunHmac = new Request("https://example.test/bokun-webhook", {
    method: "POST",
    headers: {
      "x-bokun-topic": "bookings/confirmed",
      "x-bokun-booking-id": "999",
      "x-bokun-hmac": hdrHmac,
    },
    body,
  });
  const a3 = await verifyBokunWebhookAuth(rBokunHmac, body, { webhookSecret: secret });
  assertEquals(a3.ok, true);
  assertEquals(a3.method, "bokun_header_hmac_sha256");

  // 4) Raw body HMAC-SHA256
  const bodyHmac = await hmacHex("SHA-256", secret, body);
  const rBodyHmac = new Request("https://example.test/bokun-webhook", {
    method: "POST",
    headers: { "x-bokun-hmac": bodyHmac },
    body,
  });
  const a4 = await verifyBokunWebhookAuth(rBodyHmac, body, { webhookSecret: secret });
  assertEquals(a4.ok, true);
  assertEquals(a4.method, "body_hmac_sha256");

  // 5) Wrong secret -> rejected
  const rBad = new Request("https://example.test/bokun-webhook?secret=wrong", { method: "POST", body });
  assertEquals((await verifyBokunWebhookAuth(rBad, body, { webhookSecret: secret })).ok, false);

  // 6) Unconfigured secret -> fail closed
  const rNone = new Request("https://example.test/bokun-webhook", { method: "POST", body });
  assertEquals((await verifyBokunWebhookAuth(rNone, body, {})).ok, false);
});

Deno.test("parseBokunBookingPayload parses nested activityBookings and cancellations", () => {
  const confirmed = parseBokunBookingPayload(
    {
      id: 777123,
      confirmationCode: "HAV-1001",
      status: "CONFIRMED",
      currency: "EUR",
      paidType: "PAID_IN_FULL",
      seller: { title: "GetYourGuide" },
      customer: {
        firstName: "Jane",
        lastName: "Doe",
        email: "jane@example.com",
        phoneNumber: "+358401234567",
      },
      activityBookings: [
        {
          id: 888,
          productConfirmationCode: "HAV-1001-ACT",
          status: "CONFIRMED",
          activity: { id: 1290817 },
          startTimeId: 5800633, // pickup startTimeId
          date: "2027-01-12",
          totalParticipants: 4,
          totalPrice: 490,
          notes: "Hotel Kämp pickup",
        },
      ],
    },
    "bookings/confirmed",
  );

  assertEquals(confirmed.length, 1);
  assertEquals(confirmed[0].externalId, "HAV-1001-ACT");
  assertEquals(confirmed[0].action, "upsert");
  assertEquals(confirmed[0].experienceId, 1290817);
  assertEquals(confirmed[0].startTimeId, 5800633);
  assertEquals(confirmed[0].slotDate, "2027-01-12");
  assertEquals(confirmed[0].persons, 4);
  assertEquals(confirmed[0].customerName, "Jane Doe");
  assertEquals(confirmed[0].customerEmail, "jane@example.com");
  assertEquals(confirmed[0].totalGross, 490);
  assertEquals(confirmed[0].paid, true);
  assertEquals(confirmed[0].channelLabel, "Bókun / GetYourGuide");

  // Cancellation via topic header + epoch ms date
  const cancelled = parseBokunBookingPayload(
    {
      confirmationCode: "HAV-1001-ACT",
      experienceId: 1290817,
      date: Date.UTC(2027, 0, 12),
      cancellationReason: "Customer flight delayed",
    },
    "bookings/cancelled",
  );
  assertEquals(cancelled.length, 1);
  assertEquals(cancelled[0].action, "cancel");
  assertEquals(cancelled[0].slotDate, "2027-01-12");
  assertEquals(cancelled[0].cancelReason, "Customer flight delayed");
});

Deno.test("handleBokunWebhook upserts booking, maps pickup startTimeId to null, triggers sync, survives sync error", async () => {
  const upserts: unknown[] = [];
  const cancels: unknown[] = [];
  const syncedExpIds: Array<number | null> = [];

  const db: WebhookDb = {
    listActiveMappings: () =>
      Promise.resolve([
        { experience_id: 1290817, start_time_id: 5800506 },
        { experience_id: 1267356, start_time_id: 5658568 },
      ]),
    upsertBooking: (p) => {
      upserts.push(p);
      return Promise.resolve({ ok: true, action: "created", order_no: "S-999" });
    },
    cancelBooking: (p) => {
      cancels.push(p);
      return Promise.resolve({ ok: true, action: "cancelled" });
    },
  };

  const payload = {
    confirmationCode: "BOK-42",
    status: "CONFIRMED",
    customer: { firstName: "Matti", lastName: "Meikäläinen", email: "matti@example.fi" },
    activityBookings: [
      {
        productConfirmationCode: "BOK-42-1",
        activity: { id: 1290817 },
        startTimeId: 5800633, // pickup time, not mapped sauna time 5800506 -> should pass null
        date: "2027-01-14",
        totalParticipants: 3,
        totalPrice: 490,
      },
    ],
  };

  const req = new Request("https://example.test/bokun-webhook?secret=sec123", {
    method: "POST",
    headers: { "content-type": "application/json", "x-bokun-topic": "bookings/confirmed" },
    body: JSON.stringify(payload),
  });

  const res = await handleBokunWebhook(req, {
    webhookSecret: "sec123",
    db,
    triggerSync: (expId) => {
      syncedExpIds.push(expId);
      return Promise.reject(new Error("temporary sync timeout"));
    },
  });

  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.ok, true);
  assertEquals(body.processed, 1);
  assertEquals(upserts.length, 1);
  assertEquals((upserts[0] as Record<string, unknown>).p_start_time_id, null);
  assertEquals((upserts[0] as Record<string, unknown>).p_experience_id, 1290817);
  assertEquals(syncedExpIds, [1290817]);
  assertEquals(body.sync[0].ok, false);
  assert(String(body.sync[0].error).includes("temporary sync timeout"));

  // Unauthorized request returns 401
  const badReq = new Request("https://example.test/bokun-webhook?secret=nope", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const badRes = await handleBokunWebhook(badReq, {
    webhookSecret: "sec123",
    db,
    triggerSync: () => Promise.resolve({ ok: true }),
  });
  assertEquals(badRes.status, 401);

  // Cancel webhook calls cancelBooking
  const cancelReq = new Request("https://example.test/bokun-webhook", {
    method: "POST",
    headers: {
      "x-bokun-webhook-secret": "sec123",
      "x-bokun-topic": "bookings/cancelled",
    },
    body: JSON.stringify({ confirmationCode: "BOK-42-1", experienceId: 1290817 }),
  });
  const cancelRes = await handleBokunWebhook(cancelReq, {
    webhookSecret: "sec123",
    db,
    triggerSync: (expId) => {
      syncedExpIds.push(expId);
      return Promise.resolve({ ok: true, status: 200 });
    },
  });
  assertEquals(cancelRes.status, 200);
  assertEquals(cancels.length, 1);
  assertEquals((cancels[0] as Record<string, unknown>).p_external_id, "BOK-42-1");
});
