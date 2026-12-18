import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildAvailabilityRules, type AvailabilityRow } from "../_shared/bokun.ts";
import { authorizeBokunSync, runBokunSync, type CloseoutSyncUpsertRow, type SyncDb } from "./core.ts";

function fakeRow(slot_date: string, is_available: boolean, block_reason: string | null = null): AvailabilityRow {
  return {
    experience_id: 1290817,
    start_time_id: 5800506,
    rate_id: 2587704,
    product_id: 125,
    slot_label: "Private smoke sauna (evening) 19:00–22:00",
    slot_date,
    starts_at: `${slot_date}T17:00:00Z`,
    ends_at: `${slot_date}T20:00:00Z`,
    is_available,
    block_reason,
  };
}

Deno.test("authorizeBokunSync accepts exact service_role key or valid x-sync-secret, rejects forged JWT", async () => {
  const srk = "real-service-role-key-xyz";
  const checkCron = (s: string | null) => Promise.resolve(s === "cron-secret-ok");

  // 1) Exact service_role key
  const r1 = new Request("https://example.test/bokun-sync", {
    method: "POST",
    headers: { authorization: `Bearer ${srk}` },
  });
  assertEquals(await authorizeBokunSync(r1, { serviceRoleKey: srk, checkCronSecret: checkCron }), true);

  // 2) Forged unsigned JWT with role=service_role MUST BE REJECTED (verify_jwt=false!)
  const forgedJwt = "eyJhbGciOiJIUzI1NiJ9." + btoa(JSON.stringify({ role: "service_role" })) + ".fakesig";
  const r2 = new Request("https://example.test/bokun-sync", {
    method: "POST",
    headers: { authorization: `Bearer ${forgedJwt}` },
  });
  assertEquals(await authorizeBokunSync(r2, { serviceRoleKey: srk, checkCronSecret: checkCron }), false);

  // 3) Valid x-sync-secret
  const r3 = new Request("https://example.test/bokun-sync", {
    method: "POST",
    headers: { "x-sync-secret": "cron-secret-ok" },
  });
  assertEquals(await authorizeBokunSync(r3, { serviceRoleKey: srk, checkCronSecret: checkCron }), true);

  // 4) Invalid x-sync-secret
  const r4 = new Request("https://example.test/bokun-sync", {
    method: "POST",
    headers: { "x-sync-secret": "wrong" },
  });
  assertEquals(await authorizeBokunSync(r4, { serviceRoleKey: srk, checkCronSecret: checkCron }), false);
});

Deno.test("buildAvailabilityRules groups contiguous open ranges across weekends and omits maxCapacityForPickup", () => {
  // Mon-Thu experience (1,2,3,4):
  // 2027-01-04 Mon open
  // 2027-01-05 Tue open
  // 2027-01-06 Wed CLOSED
  // 2027-01-07 Thu open
  // (Fri/Sat/Sun not in weekdays)
  // 2027-01-11 Mon open
  // 2027-01-12 Tue open
  const rows = [
    fakeRow("2027-01-04", true),
    fakeRow("2027-01-05", true),
    fakeRow("2027-01-06", false, "space_block: Loppiainen"),
    fakeRow("2027-01-07", true),
    fakeRow("2027-01-11", true),
    fakeRow("2027-01-12", true),
  ];

  const rules = buildAvailabilityRules(rows, [1, 2, 3, 4]);
  assertEquals(rules.length, 2);
  assertEquals(rules[0].recurrenceRule.startDate, "2027-01-04");
  assertEquals(rules[0].recurrenceRule.endDate, "2027-01-05");
  assertEquals(rules[0].recurrenceRule.byWeekday, ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY"]);
  assertEquals(rules[0].maxCapacity, 7);
  assertEquals(rules[0].minTotalPax, 1);
  assertEquals(rules[0].allStartTimes, true);

  assertEquals(rules[1].recurrenceRule.startDate, "2027-01-07");
  assertEquals(rules[1].recurrenceRule.endDate, "2027-01-12");

  // CRITICAL: must NEVER contain maxCapacityForPickup (Bókun v2.0 rejects < 1)
  const serialized = JSON.stringify(rules);
  assert(!serialized.includes("maxCapacityForPickup"));
});

Deno.test("runBokunSync returns skipped=missing_bokun_credentials when credentials absent", async () => {
  let fetchCalled = false;
  const db: SyncDb = {
    listActiveMappings: () => Promise.resolve([]),
    computeAvailability: () => Promise.resolve([]),
    upsertCloseoutSync: () => Promise.resolve(),
    upsertBooking: () => Promise.resolve({}),
    cancelBooking: () => Promise.resolve({}),
  };
  const out = await runBokunSync({}, {
    credentials: null,
    db,
    fetchImpl: () => {
      fetchCalled = true;
      return Promise.resolve(new Response("{}"));
    },
  });
  assertEquals(out, { ok: true, skipped: "missing_bokun_credentials" });
  assertEquals(fetchCalled, false);
});

Deno.test("runBokunSync runs booking-search fallback, PUTs AVAILABILITY_RULES without maxCapacityForPickup, records closeout_sync", async () => {
  const calls: Array<{ url: string; method: string; headers: Headers; body: string }> = [];
  const upsertedBookings: unknown[] = [];
  const closeouts: CloseoutSyncUpsertRow[] = [];

  const db: SyncDb = {
    listActiveMappings: () =>
      Promise.resolve([
        { experience_id: 1290817, start_time_id: 5800506, weekdays: [1, 2, 3, 4], active: true },
      ]),
    computeAvailability: () =>
      Promise.resolve([
        fakeRow("2027-01-04", true),
        fakeRow("2027-01-05", false, "reservation_conflict: Yksityisvuoro"),
        fakeRow("2027-01-06", true),
      ]),
    upsertCloseoutSync: (rows) => {
      closeouts.push(...rows);
      return Promise.resolve();
    },
    upsertBooking: (p) => {
      upsertedBookings.push(p);
      return Promise.resolve({ ok: true });
    },
    cancelBooking: () => Promise.resolve({ ok: true }),
  };

  const mockFetch: typeof fetch = (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, method, headers, body });

    if (url.includes("/booking.json/booking-search")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                confirmationCode: "FB-99",
                status: "CONFIRMED",
                customer: { firstName: "Anna", lastName: "Test" },
                activityBookings: [
                  {
                    productConfirmationCode: "FB-99-A",
                    activity: { id: 1290817 },
                    startTimeId: 5800506,
                    date: "2027-01-05",
                    totalParticipants: 2,
                    totalPrice: 490,
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/restapi/v2.0/experience/1290817/components?componentType=AVAILABILITY_RULES")) {
      return Promise.resolve(new Response(JSON.stringify({ id: 1290817, availabilityRules: [] }), { status: 200 }));
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };

  const out = await runBokunSync(
    { from: "2027-01-04", to: "2027-01-06" },
    {
      credentials: { accessKey: "ak-test", secretKey: "sk-test" },
      db,
      fetchImpl: mockFetch,
      now: new Date("2026-12-18T18:00:00Z"),
    },
  );

  assertEquals(out.ok, true);
  assertEquals(calls.length, 2);
  assertEquals(calls[0].method, "POST");
  assert(calls[0].url.endsWith("/booking.json/booking-search"));
  assertEquals(upsertedBookings.length, 1);

  assertEquals(calls[1].method, "PUT");
  assert(calls[1].url.endsWith("/restapi/v2.0/experience/1290817/components?componentType=AVAILABILITY_RULES"));
  assertEquals(calls[1].headers.get("X-Bokun-AccessKey"), "ak-test");
  assertEquals(calls[1].headers.get("X-Bokun-Date"), "2026-12-18 18:00:00");
  assert(Boolean(calls[1].headers.get("X-Bokun-Signature")));
  assert(!calls[1].body.includes("maxCapacityForPickup"));

  const putBody = JSON.parse(calls[1].body);
  assertEquals(putBody.id, 1290817);
  assertEquals(putBody.availabilityRules.length, 2);

  assertEquals(closeouts.length, 3);
  assertEquals(closeouts[0].is_closed, false);
  assertEquals(closeouts[1].is_closed, true);
  assertEquals(closeouts[1].reason, "reservation_conflict: Yksityisvuoro");
  assertEquals(closeouts[1].last_error, null);
  assert(Boolean(closeouts[1].synced_at));
});

Deno.test("runBokunSync records last_error in closeout_sync when Bókun PUT fails", async () => {
  const closeouts: CloseoutSyncUpsertRow[] = [];
  const db: SyncDb = {
    listActiveMappings: () =>
      Promise.resolve([
        { experience_id: 1290817, start_time_id: 5800506, weekdays: [1, 2, 3, 4], active: true },
      ]),
    computeAvailability: () => Promise.resolve([fakeRow("2027-01-04", true)]),
    upsertCloseoutSync: (rows) => {
      closeouts.push(...rows);
      return Promise.resolve();
    },
    upsertBooking: () => Promise.resolve({}),
    cancelBooking: () => Promise.resolve({}),
  };

  const out = await runBokunSync(
    { from: "2027-01-04", to: "2027-01-04", skipBookingFallback: true },
    {
      credentials: { accessKey: "ak", secretKey: "sk" },
      db,
      fetchImpl: () => Promise.resolve(new Response("upstream error", { status: 500 })),
      now: new Date("2026-12-18T18:00:00Z"),
    },
  );

  assertEquals(out.ok, false);
  assertEquals(closeouts.length, 1);
  assertEquals(closeouts[0].synced_at, null);
  assert(String(closeouts[0].last_error).includes("HTTP 500"));
});
