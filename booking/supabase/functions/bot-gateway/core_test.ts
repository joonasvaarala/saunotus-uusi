// bot-gateway ilman Supabasea: mock-rpc, ei oikeaa avainta, ei verkkoa.
// deno test -A --no-lock --node-modules-dir=none booking/supabase/functions/bot-gateway/core_test.ts
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import {
  ACTIONS,
  createHandler,
  EDGE_LIMIT_PER_IP,
  EDGE_LIMIT_PER_KEY,
  MAX_BODY_BYTES,
  RateLimiter,
  type RpcError,
  type RpcName,
  type RpcResult,
  sha256Hex,
  SVC_422,
  validateArgs,
} from "./core.ts";

// Testiavain (ei oikea): 32 tavua hexinä.
const KEY = "test-key-0123456789abcdef0123456789abcdef0123456789abcdef";
const SENSITIVE = ["+358401234567", "Salainen Henkilö", "terveystieto-xyz", "secret.person@example.com", "ARGVALUE-123"];
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const RID = "33333333-3333-4333-8333-333333333333";

interface Call {
  fn: RpcName;
  args: Record<string, unknown>;
}

function mockRpc(opts: { error?: RpcError; data?: unknown; throws?: boolean; logFails?: boolean } = {}) {
  const calls: Call[] = [];
  const rpc = (fn: RpcName, args: Record<string, unknown>): Promise<RpcResult> => {
    assert(fn === "botgw_call" || fn === "botgw_log_failure", `vain sallitut RPC:t, saatiin ${fn}`);
    calls.push({ fn, args });
    if (fn === "botgw_log_failure") {
      if (opts.logFails) return Promise.reject(new Error("network down"));
      return Promise.resolve({ data: null, error: null });
    }
    if (opts.throws) return Promise.reject(new Error("fetch failed ARGVALUE-123"));
    if (opts.error) return Promise.resolve({ data: null, error: opts.error });
    const p = args.p_args as Record<string, unknown>;
    return Promise.resolve({
      data: opts.data ?? { ok: true, data: { echo: args.p_action }, ...(p?.request_id ? { request_id: p.request_id } : {}) },
      error: null,
    });
  };
  return { rpc, calls };
}

// Kaappaa kaikki konsolitulosteet testin ajaksi.
async function captured<T>(fn: () => Promise<T>): Promise<{ out: string; value: T }> {
  const lines: string[] = [];
  const c = console as unknown as Record<string, (...a: unknown[]) => void>;
  const names = ["log", "info", "warn", "error", "debug"];
  const orig = names.map((n) => c[n]);
  names.forEach((n) => (c[n] = (...a: unknown[]) => lines.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" "))));
  try {
    const value = await fn();
    return { out: lines.join("\n"), value };
  } finally {
    names.forEach((n, i) => (c[n] = orig[i]));
  }
}

async function assertNoSecrets(out: string) {
  const hash = await sha256Hex(KEY);
  assert(!out.includes(KEY), "avain lokissa");
  assert(!out.includes(hash), "tiiviste lokissa");
  assert(!out.toLowerCase().includes("x-bot-key"), "otsikko lokissa");
  for (const s of SENSITIVE) assert(!out.includes(s), `args-sisältö lokissa: ${s}`);
}

function req(body: unknown, opts: { key?: string | null; method?: string; ip?: string; headers?: Record<string, string> } = {}) {
  const h: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": opts.ip ?? "203.0.113.7", ...opts.headers };
  if (opts.key !== null) h["x-bot-key"] = opts.key ?? KEY;
  const method = opts.method ?? "POST";
  return new Request("https://example.test/functions/v1/bot-gateway", {
    method,
    headers: h,
    body: method === "GET" || method === "HEAD" ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function run(r: Request, rpcOpts: Parameters<typeof mockRpc>[0] = {}, disabled = false) {
  const m = mockRpc(rpcOpts);
  const h = createHandler({ rpc: m.rpc, disabled: () => disabled, limiter: new RateLimiter() });
  const { out, value: res } = await captured(() => h(r));
  const body = await res.json();
  await assertNoSecrets(out);
  return { res, body, calls: m.calls, out };
}

// ---------- perusasiat ----------
Deno.test("sha256Hex: tunnettu testivektori", async () => {
  assertEquals(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

Deno.test("BOTGW_DISABLED: 503 eikä tietokantakutsua", async () => {
  const { res, body, calls } = await run(req({ action: "me", args: {} }), {}, true);
  assertEquals(res.status, 503);
  assertEquals(body, { ok: false, error: "disabled" });
  assertEquals(calls.length, 0);
});

Deno.test("vain POST: GET/OPTIONS/PUT -> 405, Allow: POST, ei CORS-otsikoita", async () => {
  for (const method of ["GET", "OPTIONS", "PUT", "DELETE"]) {
    const { res, calls } = await run(req({ action: "me" }, { method }));
    assertEquals(res.status, 405, method);
    assertEquals(res.headers.get("allow"), "POST");
    assertEquals(res.headers.get("access-control-allow-origin"), null);
    assertEquals(calls.length, 0);
  }
});

Deno.test("auth: puuttuva, tyhjä tai liian lyhyt avain -> 401 ilman tietokantaa", async () => {
  for (const key of [null, "", "short"]) {
    const { res, body, calls } = await run(req({ action: "me" }, { key }));
    assertEquals(res.status, 401);
    assertEquals(body, { ok: false, error: "unauthorized" });
    assertEquals(calls.length, 0);
  }
});

Deno.test("auth: tuntematon avain -> tietokanta 42501 unauthorized -> 401 + botgw_log_failure", async () => {
  const { res, body, calls } = await run(req({ action: "me" }, { key: "wrong-key-wrong-key-wrong-key-0000" }), {
    error: { code: "42501", message: "unauthorized" },
  });
  assertEquals(res.status, 401);
  assertEquals(body, { ok: false, error: "unauthorized" });
  assertEquals(calls.map((c) => c.fn), ["botgw_call", "botgw_log_failure"]);
  assertEquals(calls[0].args.p_key_hash, await sha256Hex("wrong-key-wrong-key-wrong-key-0000"));
  assertEquals(calls[1].args, {
    p_key_hash: await sha256Hex("wrong-key-wrong-key-wrong-key-0000"),
    p_action: "me",
    p_error: "42501:unauthorized",
  });
});

Deno.test("rpc saa tiivisteen (64 hex), ei avainta", async () => {
  const { calls } = await run(req({ action: "me", args: {} }));
  assertEquals(calls.length, 1);
  assertEquals(calls[0].fn, "botgw_call");
  assertEquals(Object.keys(calls[0].args).sort(), ["p_action", "p_args", "p_key_hash"]);
  assertMatch(calls[0].args.p_key_hash as string, /^[0-9a-f]{64}$/);
  assertEquals(calls[0].args.p_key_hash, await sha256Hex(KEY));
  assert(!JSON.stringify(calls[0].args).includes(KEY));
});

// ---------- koko ----------
Deno.test("koko: content-length > 16 kB -> 413 ilman tietokantaa", async () => {
  const big = JSON.stringify({ action: "proposal_add", args: { title: "t", body: "x".repeat(MAX_BODY_BYTES) } });
  const { res, body, calls } = await run(req(big, { headers: { "content-length": String(big.length) } }));
  assertEquals(res.status, 413);
  assertEquals(body.error, "payload_too_large");
  assertEquals(calls.length, 0);
});

Deno.test("koko: virtaava runko > 16 kB ilman content-lengthiä -> 413 + log_failure", async () => {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < 20; i++) c.enqueue(enc.encode("x".repeat(1024)));
      c.close();
    },
  });
  const r = new Request("https://example.test/", { method: "POST", headers: { "x-bot-key": KEY }, body: stream });
  assertEquals(r.headers.get("content-length"), null);
  const { res, calls } = await run(r);
  assertEquals(res.status, 413);
  assertEquals(calls.map((c) => c.fn), ["botgw_log_failure"]);
  assertEquals(calls[0].args.p_error, "edge:too_large");
});

Deno.test("koko: tasan 16 kB menee läpi", async () => {
  const mk = (n: number) => JSON.stringify({ action: "proposal_add", args: { title: "t", body: "y", proposed_change: { p: "z".repeat(n) } } });
  const n = MAX_BODY_BYTES - mk(0).length;
  const s = mk(n);
  assertEquals(new TextEncoder().encode(s).length, MAX_BODY_BYTES);
  const { res, calls } = await run(req(s));
  assertEquals(res.status, 200);
  assertEquals(calls[0].fn, "botgw_call");
  const { res: r2 } = await run(req(mk(n + 1)));
  assertEquals(r2.status, 413);
});

// ---------- runko ja validointi ----------
Deno.test("runko: rikki JSON, ei-objekti, väärä action, args ei objekti -> 400 + log_failure", async () => {
  const cases: [unknown, string][] = [
    ["{not json", "bad_json"],
    [[1, 2], "bad_request"],
    [{ action: 5 }, "bad_action"],
    [{ action: "x".repeat(51) }, "bad_action"],
    [{ action: "Me; drop" }, "bad_action"],
    [{ action: "me", args: [1] }, "args_must_be_object"],
    [{ action: "me", args: "ARGVALUE-123" }, "args_must_be_object"],
    [{ action: "me", args: {}, extra: 1 }, "bad_request"],
    [{ action: "no_such_action", args: {} }, "unknown_action"],
  ];
  for (const [b, err] of cases) {
    const { res, body, calls } = await run(req(b));
    assertEquals(res.status, 400, JSON.stringify(b));
    assertEquals(body, { ok: false, error: err });
    assertEquals(calls.map((c) => c.fn), ["botgw_log_failure"], err);
    assert(!String(calls[0].args.p_action).includes("drop"));
  }
});

Deno.test("validointi: toimintokohtaiset säännöt (§2) ennen tietokantaa", () => {
  const bad: [string, Record<string, unknown>, string][] = [
    ["shift_change", { action: "create", shift_id: U1, role: "heater", starts: "2026-11-01T10:00", ends: "2026-11-01T12:00" }, "create ei ota shift_id:tä"],
    ["shift_change", { action: "create", starts: "2026-11-01T10:00", ends: "2026-11-01T12:00" }, "create vaatii roolin, alun ja lopun"],
    ["shift_change", { action: "assign", shift_id: U1 }, "assign vaatii staff_id:n"],
    ["shift_change", { action: "unassign", shift_id: U1 }, "unassign vaatii staff_id:n"],
    ["shift_change", { action: "cancel", shift_id: U1, staff_id: U2 }, "cancel ei ota staff_id:tä"],
    ["shift_change", { action: "change_time", shift_id: U1, staff_id: U2, starts: "2026-11-01T10:00", ends: "2026-11-01T11:00" }, "change_time ei ota staff_id:tä"],
    ["shift_change", { action: "change_time", shift_id: U1 }, "change_time vaatii alun ja lopun"],
    ["shift_change", { action: "delete", shift_id: U1 }, "bad_arg:action"],
    ["shift_change", { action: "cancel" }, "cancel vaatii shift_id:n"],
    ["shift_change", { action: "assign", shift_id: U1, staff_id: U2, role: "boss" }, "bad_arg:role"],
    ["shift_change", { action: "cancel", shift_id: U1, note: "n".repeat(501) }, "too_long:note"],
    ["shift_change", { action: "cancel", shift_id: "not-a-uuid" }, "bad_arg:shift_id"],
    ["shift_change", { action: "change_time", shift_id: U1, starts: "huomenna", ends: "2026-11-01T11:00" }, "bad_arg:starts"],
    ["shift_reassign", { shift_id: U1, from_staff_id: U2, to_staff_id: U2 }, "Sama henkilö"],
    ["shift_reassign", { shift_id: U1, from_staff_id: U2 }, "missing_arg:to_staff_id"],
    ["shifts_list", { from: "25.10.2026" }, "bad_arg:from"],
    ["shift_history", {}, "missing_arg:shift_id"],
    ["staff_create", { name: "A" }, "missing_arg:calendar_name"],
    ["staff_create", { name: "n".repeat(101), calendar_name: "A" }, "too_long:name"],
    ["staff_create", { name: "A", calendar_name: "Matti & Maija" }, "bad_arg:calendar_name"],
    ["staff_create", { name: "A", calendar_name: "Matti-M" }, "bad_arg:calendar_name"],
    ["staff_create", { name: "A", calendar_name: "c".repeat(51) }, "too_long:calendar_name"],
    ["staff_create", { name: "A", calendar_name: "A", email: "no-at" }, "bad_arg:email"],
    ["staff_create", { name: "A", calendar_name: "A", roles: ["heater", "pilot"] }, "bad_arg:roles"],
    ["staff_update", { staff_id: U1, notes: "x".repeat(1001) }, "too_long:notes"],
    ["staff_update", { staff_id: U1, active: "false" }, "bad_arg:active"],
    ["staff_update", { staff_id: U1, ssn: "x" }, "unknown_arg:ssn"],
    ["staff_role_set", { staff_id: U1, role: "heater" }, "missing_arg:active"],
    ["unavailability_add", { staff_id: U1, starts: "2026-11-01T10:00" }, "missing_arg:ends"],
    ["unavailability_update", { starts: "2026-11-01T10:00", ends: "2026-11-01T11:00" }, "missing_arg:id"],
    ["unavailability_delete", { id: 5 }, "bad_arg:id"],
    ["proposal_add", { title: "t".repeat(201), body: "b" }, "too_long:title"],
    ["proposal_add", { title: "t", body: "b".repeat(4001) }, "too_long:body"],
    ["proposal_add", { title: "t", body: "b", area: "pricing" }, "bad_arg:area"],
    ["proposal_add", { title: "t", body: "b", proposed_change: [1] }, "bad_arg:proposed_change"],
    ["proposal_add", { title: " ", body: "b" }, "missing_arg:title"],
    ["offer_respond", { offer_id: U1, response: "maybe" }, "bad_arg:response"],
    ["backlog_update", { item_id: 1, task_id: 2 }, "task_id ja task_done annetaan yhdessä"],
    ["backlog_update", { item_id: 1, status: "approved" }, "bad_arg:status"],
    ["backlog_add", { title: "t" }, "missing_arg:category"],
    ["inbox_ack", { ids: ["1"] }, "bad_arg:ids"],
    ["me", { request_id: "nope" }, "bad_arg:request_id"],
  ];
  for (const [action, args, err] of bad) assertEquals(validateArgs(action, args), err, `${action} ${JSON.stringify(args)}`);
  // ilman aikavyöhykettä ja vyöhykkeen kanssa kelpaa (tietokanta tulkitsee Europe/Helsinki)
  assertEquals(validateArgs("unavailability_add", { staff_id: U1, starts: "2026-11-01 10:00", ends: "2026-11-01T12:00:00+02:00" }), null);
  assertEquals(validateArgs("unavailability_add", { staff_id: U1, starts: "2026-11-01T08:00:00Z", ends: "2026-11-01T12:00" }), null);
  assertEquals(validateArgs("staff_update", { staff_id: U1, phone: null, email: "", notes: null }), null);
});

Deno.test("validointivirhe: 400, log_failure lyhyellä koodilla, ei arvoja lokiin", async () => {
  const { res, body, calls, out } = await run(req({ action: "staff_update", args: { staff_id: U1, name: "Salainen Henkilö".repeat(10) } }));
  assertEquals(res.status, 400);
  assertEquals(body.error, "too_long:name");
  assertEquals(calls.map((c) => c.fn), ["botgw_log_failure"]);
  assertEquals(calls[0].args.p_error, "edge:validation");
  assertMatch(out, /"action":"staff_update"/);
});

// ---------- virhekoodien mappaus ----------
const MAPPINGS: { name: string; error: RpcError; status: number; body: string; logCode: string; retryAfter?: string }[] = [
  { name: "42501 unauthorized", error: { code: "42501", message: "unauthorized" }, status: 401, body: "unauthorized", logCode: "42501:unauthorized" },
  { name: "42501 forbidden", error: { code: "42501", message: "forbidden:staff.manage" }, status: 403, body: "forbidden:staff.manage", logCode: "42501:forbidden" },
  { name: "42501 not_editable", error: { code: "42501", message: "not_editable" }, status: 403, body: "not_editable", logCode: "42501:not_editable" },
  { name: "42501 field_not_editable", error: { code: "42501", message: "field_not_editable" }, status: 403, body: "field_not_editable", logCode: "42501:field_not_editable" },
  {
    name: "42501 calendar_managed",
    error: { code: "42501", message: "calendar_managed: tämä este tulee kalenterista, muuta se kalenterissa" },
    status: 403,
    body: "calendar_managed: tämä este tulee kalenterista, muuta se kalenterissa",
    logCode: "42501:calendar_managed",
  },
  { name: "42501 not_claimable (backlog_claim)", error: { code: "42501", message: "not_claimable" }, status: 403, body: "not_claimable", logCode: "42501:not_claimable" },
  { name: "42501 muu viesti -> 401", error: { code: "42501", message: "permission denied for function botgw_call" }, status: 401, body: "unauthorized", logCode: "42501:unauthorized" },
  { name: "22023 viesti sellaisenaan", error: { code: "22023", message: "Vuoro voi olla enintään 24 h" }, status: 400, body: "Vuoro voi olla enintään 24 h", logCode: "22023" },
  { name: "22023 bad_time (toistaa syötteen; ei lokiin)", error: { code: "22023", message: "bad_time:ARGVALUE-123" }, status: 400, body: "bad_time:ARGVALUE-123", logCode: "22023" },
  { name: "22P02", error: { code: "22P02", message: 'invalid input syntax for type uuid: "ARGVALUE-123"' }, status: 400, body: "bad_input", logCode: "22P02" },
  { name: "23505", error: { code: "23505", message: "duplicate key value violates unique constraint (ARGVALUE-123)" }, status: 400, body: "already_exists", logCode: "23505" },
  { name: "P0002", error: { code: "P0002", message: "Vuoroa ei löytynyt" }, status: 404, body: "Vuoroa ei löytynyt", logCode: "P0002" },
  { name: "BG429", error: { code: "BG429", message: "rate_limited" }, status: 429, body: "rate_limited", logCode: "BG429", retryAfter: "60" },
  { name: "55000", error: { code: "55000", message: "DB-first-vuorosynkka ei ole käytössä (shift_sync_settings.db_first_enabled)" }, status: 503, body: "shift_sync_disabled", logCode: "55000" },
  { name: "XX000 -> 500 yleinen", error: { code: "XX000", message: "internal detail ARGVALUE-123" }, status: 500, body: "internal_error", logCode: "db:XX000" },
  { name: "PGRST202 -> 500", error: { code: "PGRST202", message: "Could not find the function" }, status: 500, body: "internal_error", logCode: "db:PGRST202" },
];

for (const m of MAPPINGS) {
  Deno.test(`mappaus: ${m.name} -> ${m.status}`, async () => {
    const { res, body, calls, out } = await run(
      req({ action: "unavailability_add", args: { staff_id: U1, starts: "2026-11-01T10:00", ends: "2026-11-01T12:00", request_id: RID } }),
      { error: m.error },
    );
    assertEquals(res.status, m.status);
    assertEquals(body, { ok: false, error: m.body });
    assertEquals(res.headers.get("retry-after"), m.retryAfter ?? null);
    assertEquals(calls.map((c) => c.fn), ["botgw_call", "botgw_log_failure"]);
    assertEquals(calls[1].args, { p_key_hash: await sha256Hex(KEY), p_action: "unavailability_add", p_error: m.logCode });
    if (!/^[a-z_]+$/.test(m.error.message ?? "")) assert(!out.includes(m.error.message ?? "@@"), "tietokannan viesti ei lokiin");
    assertMatch(out, new RegExp(`"status":${m.status}`));
    assertMatch(out, new RegExp(`"request_id":"${RID}"`));
  });
}

Deno.test("rpc heittää -> 500 internal_error + log_failure, ei virheviestiä lokiin", async () => {
  const { res, body, calls } = await run(req({ action: "me" }), { throws: true });
  assertEquals(res.status, 500);
  assertEquals(body, { ok: false, error: "internal_error" });
  assertEquals(calls.map((c) => c.fn), ["botgw_call", "botgw_log_failure"]);
  assertEquals(calls[1].args.p_error, "edge:rpc_failed");
});

Deno.test("botgw_log_failure epäonnistuu -> vastaus silti oikea", async () => {
  const { res, body } = await run(req({ action: "me" }), { error: { code: "BG429", message: "rate_limited" }, logFails: true });
  assertEquals(res.status, 429);
  assertEquals(body.error, "rate_limited");
});

Deno.test("tietokanta palauttaa odottamatonta -> 500", async () => {
  const { res } = await run(req({ action: "me" }), { data: "nope" });
  assertEquals(res.status, 500);
});

// ---------- onnistuneet polut: jokainen toiminto ----------
const SUCCESS: Record<string, Record<string, unknown>> = {
  me: {},
  my_shifts: { from: "2026-11-01", to: "2026-11-30" },
  offers_open: {},
  offer_respond: { offer_id: U1, response: "accept", request_id: RID },
  inbox: {},
  inbox_ack: { ids: [1, 2, 3] },
  backlog_list: { all: true },
  backlog_update: { item_id: 7, status: "in_progress", note: "ARGVALUE-123", task_id: 3, task_done: true, request_id: RID },
  backlog_add: { title: "Uusi kohta", description: "ARGVALUE-123", category: "vuorot", kind: "fix", request_id: RID },
  shifts_list: { from: "2026-11-01", to: "2026-12-01", role: "heater", staff_id: U1, include_cancelled: false },
  shift_history: { shift_id: U1 },
  shift_change: { action: "create", role: "reception", starts: "2026-11-02T10:00", ends: "2026-11-02T16:00", note: "ARGVALUE-123", request_id: RID },
  shift_reassign: { shift_id: U1, from_staff_id: U2, to_staff_id: "44444444-4444-4444-8444-444444444444", note: "vaihto", request_id: RID },
  staff_list: { include_inactive: true },
  staff_create: {
    name: "Salainen Henkilö",
    calendar_name: "Salainen",
    phone: "+358401234567",
    email: "secret.person@example.com",
    notes: "terveystieto-xyz",
    roles: ["heater", "reception"],
    request_id: RID,
  },
  staff_update: { staff_id: U1, phone: "+358401234567", active: false, request_id: RID },
  staff_role_set: { staff_id: U1, role: "therapist", active: true, request_id: RID },
  unavailability_list: { from: "2026-11-01", to: "2026-11-30", staff_id: U1 },
  unavailability_add: { staff_id: U1, starts: "2026-11-03T08:00", ends: "2026-11-03T18:00", request_id: RID },
  unavailability_update: { id: U2, starts: "2026-11-03T09:00", ends: "2026-11-03T18:00", request_id: RID },
  unavailability_delete: { id: U2, request_id: RID },
  proposal_add: { area: "shift_offers", title: "Ehdotus", body: "ARGVALUE-123", proposed_change: { key: "x" }, request_id: RID },
  proposal_list: {},
  // v2 (koodari_otto.md §1b)
  backlog_claim: { item_id: 7, note: "ARGVALUE-123", request_id: RID },
  backlog_task_add: { item_id: 7, title: "ARGVALUE-123", due_date: "2026-11-15", request_id: RID },
  own_absence_sync: {
    from: "2026-11-01",
    to: "2026-12-31",
    events: [
      { ref: "ARGVALUE-123", starts: "2026-11-03T08:00", ends: "2026-11-03T18:00" },
      { ref: "terveystieto-xyz", starts: "2026-11-10T08:00:00+02:00", ends: "2026-11-12T08:00:00+02:00" },
    ],
    request_id: RID,
  },
  own_shift_release: { shift_id: U1, absence_id: U2, reason: "terveystieto-xyz", confirmed: true, request_id: RID },
  // uutiskirjeluonnokset (booking_315)
  newsletter_list: { state: "draft" },
  newsletter_get: { id: 12 },
  newsletter_save: {
    subject_fi: "ARGVALUE-123",
    subject_en: "Christmas slots",
    body_fi: "terveystieto-xyz",
    body_en: "Hi!",
    style: { layout: "letter", accent: "#aa3300" },
    segment: "all",
    language: "fi",
    request_id: RID,
  },
  // vuorolista ja ohje (booking_327)
  sessions_list: { from: "2026-11-16", to: "2026-11-22", space: "savusauna", product_id: 7 },
  help: {},
  // vuorojen sulku (booking_321)
  session_open: { block_id: 554, request_id: RID },
  session_close: { space: "savusauna", starts_at: "2026-11-16T16:00", ends_at: "2026-11-16T19:00", reason: "ARGVALUE-123", request_id: RID },
  // yleinen svc-reitti (booking_403/404)
  svc_list: { q: "gift" },
  svc_describe: { fn: "svc_cancel_booking" },
  svc: { fn: "svc_add_order_note", params: { order_no: 12, note: "ARGVALUE-123" }, request_id: RID },
};

Deno.test("jokaiselle spec-toiminnolle on onnistumistesti", () => {
  assertEquals(Object.keys(SUCCESS).sort(), Object.keys(ACTIONS).sort());
  assertEquals(Object.keys(ACTIONS).length, 37); // 23 (v1) + 4 (v2 §1b) + 3 (uutiskirjeluonnokset, booking_315) + session_close (booking_321) + sessions_list, help (booking_327) + session_open (booking_328) + svc_list, svc_describe, svc (booking_403)
});

for (const [action, args] of Object.entries(SUCCESS)) {
  Deno.test(`onnistuu: ${action}`, async () => {
    const { res, body, calls, out } = await run(req({ action, args }));
    assertEquals(res.status, 200);
    assertEquals(body.ok, true);
    assertEquals(body.data, { echo: action });
    assertEquals(calls.length, 1, "ei log_failurea onnistuessa");
    assertEquals(calls[0], { fn: "botgw_call", args: { p_key_hash: await sha256Hex(KEY), p_action: action, p_args: args } });
    if (args.request_id) assertEquals(body.request_id, RID);
    assertMatch(out, new RegExp(`"action":"${action}".*"status":200.*"result":"ok"`));
    assertEquals(res.headers.get("cache-control"), "no-store");
  });
}

Deno.test("args puuttuu -> {} tietokannalle", async () => {
  const { res, calls } = await run(req({ action: "me" }));
  assertEquals(res.status, 200);
  assertEquals(calls[0].args.p_args, {});
});

Deno.test("idempotentti uusinta: duplicate välitetään sellaisenaan", async () => {
  const { res, body, out } = await run(req({ action: "shift_change", args: { action: "cancel", shift_id: U1, request_id: RID } }), {
    data: { ok: true, duplicate: true, request_id: RID },
  });
  assertEquals(res.status, 200);
  assertEquals(body, { ok: true, duplicate: true, request_id: RID });
  assertMatch(out, /"result":"duplicate"/);
});

Deno.test("staff_update whatsapp_enabled/bot_channel välitetään tietokannalle -> field_not_editable 403", async () => {
  for (const k of ["whatsapp_enabled", "bot_channel"]) {
    assertEquals(validateArgs("staff_update", { staff_id: U1, [k]: true }), null);
    const { res, body } = await run(req({ action: "staff_update", args: { staff_id: U1, [k]: true } }), {
      error: { code: "42501", message: "field_not_editable" },
    });
    assertEquals(res.status, 403);
    assertEquals(body.error, "field_not_editable");
  }
});

// ---------- edge-rajat ----------
Deno.test("raja: 60/min per tiiviste -> 429 Retry-After 60, ei tietokantakutsua; ikkuna nollautuu", async () => {
  let t = 1_000_000;
  const m = mockRpc();
  const h = createHandler({ rpc: m.rpc, disabled: () => false, now: () => t, limiter: new RateLimiter() });
  const { out } = await captured(async () => {
    for (let i = 0; i < EDGE_LIMIT_PER_KEY; i++) {
      const r = await h(req({ action: "me" }, { ip: `198.51.100.${i}` }));
      assertEquals(r.status, 200);
      await r.body?.cancel();
    }
    const n = m.calls.length;
    const r = await h(req({ action: "me" }, { ip: "198.51.100.250" }));
    assertEquals(r.status, 429);
    assertEquals(r.headers.get("retry-after"), "60");
    assertEquals((await r.json()).error, "rate_limited");
    assertEquals(m.calls.length, n, "ei tietokantaa rajan ylittyessä");
    t += 60_001;
    const r2 = await h(req({ action: "me" }, { ip: "198.51.100.251" }));
    assertEquals(r2.status, 200);
    await r2.body?.cancel();
  });
  await assertNoSecrets(out);
  assert(!out.includes("198.51.100"), "IP ei lokiin");
});

Deno.test("raja: 30/min per IP", async () => {
  const m = mockRpc();
  const h = createHandler({ rpc: m.rpc, disabled: () => false, now: () => 5, limiter: new RateLimiter() });
  await captured(async () => {
    for (let i = 0; i < EDGE_LIMIT_PER_IP; i++) {
      const r = await h(req({ action: "me" }, { key: `key-${i}-padding-padding-padding`, ip: "192.0.2.1" }));
      assertEquals(r.status, 200);
      await r.body?.cancel();
    }
    const r = await h(req({ action: "me" }, { key: "another-key-padding-padding-pad", ip: "192.0.2.1" }));
    assertEquals(r.status, 429);
    assertEquals(r.headers.get("retry-after"), "60");
    await r.body?.cancel();
    const r2 = await h(req({ action: "me" }, { key: "another-key-padding-padding-pad", ip: "192.0.2.2" }));
    assertEquals(r2.status, 200);
    await r2.body?.cancel();
  });
});

Deno.test("RateLimiter: avainmäärä rajattu", () => {
  const l = new RateLimiter(3);
  for (let i = 0; i < 10; i++) l.hit(`k${i}`, 1, 0);
  assertEquals(l.hit("k9", 1, 0), false);
  assertEquals(l.hit("k0", 1, 0), true, "vanhin avain poistui");
});

// ---------- lähdekoodin vartijat ----------
Deno.test("lähde: vain botgw_call/botgw_log_failure, ei .from()-taulukutsuja eikä Google-kutsuja", async () => {
  for (const f of ["core.ts", "index.ts"]) {
    const src = await Deno.readTextFile(new URL(`./${f}`, import.meta.url));
    const code = src.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert(!/(?<!Array)\.from\(/.test(code), `${f}: .from(`);
    assert(!/\.schema\(/.test(code), `${f}: .schema(`);
    assert(!/googleapis|calendar\/v3/.test(code), `${f}: Google`);
    assert(!/work_shifts|shift_assignments|shift_outbox/.test(code), `${f}: suora vuorotaulu`);
    const rpcs = [...code.matchAll(/rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
    for (const r of rpcs) assert(r === "botgw_call" || r === "botgw_log_failure", `${f}: rpc ${r}`);
    assert(!/console\.[a-z]+\([^)]*(key|hash|args)\b/i.test(code.replace(/keyHash \? /g, "")), `${f}: epäilyttävä lokitus`);
  }
});

Deno.test("config.toml: bot-gateway verify_jwt = false", async () => {
  const toml = await Deno.readTextFile(new URL("../../config.toml", import.meta.url));
  assertMatch(toml, /\[functions\.bot-gateway\]\s*\nverify_jwt = false/);
});

// ---------- v2-toiminnot (koodari_otto.md §1b) ----------
Deno.test("v2 validointi: backlog_claim / backlog_task_add / own_absence_sync / own_shift_release", () => {
  const ev = { ref: "a", starts: "2026-11-03T08:00", ends: "2026-11-03T18:00" };
  const cases: [string, Record<string, unknown>, string | null][] = [
    ["backlog_claim", {}, "missing_arg:item_id"],
    ["backlog_claim", { item_id: "7" }, "bad_arg:item_id"],
    ["backlog_claim", { item_id: 7, note: "x".repeat(1001) }, "too_long:note"],
    ["backlog_claim", { item_id: 7, owner: "joonas" }, "unknown_arg:owner"],
    ["backlog_claim", { item_id: 7 }, null],
    ["backlog_task_add", { item_id: 7 }, "missing_arg:title"],
    ["backlog_task_add", { item_id: 7, title: "  " }, "missing_arg:title"],
    ["backlog_task_add", { item_id: 7, title: "x".repeat(301) }, "too_long:title"],
    ["backlog_task_add", { item_id: 7, title: "t", due_date: "15.11.2026" }, "bad_arg:due_date"],
    ["backlog_task_add", { item_id: 7, title: "t" }, null],
    ["own_absence_sync", { to: "2026-11-30", events: [] }, "missing_arg:from"],
    ["own_absence_sync", { from: "2026-11-01", to: "2026-11-30" }, "missing_arg:events"],
    ["own_absence_sync", { from: "2026-11-01", to: "2026-11-30", events: { ref: "a" } }, "events pitää olla lista"],
    ["own_absence_sync", { from: "2026-11-01", to: "2026-11-30", events: Array(301).fill(ev) }, "Enintään 300 tapahtumaa kerralla"],
    ["own_absence_sync", { from: "2026-11-01", to: "2026-11-30", events: Array(300).fill(ev) }, null],
    ["own_absence_sync", { from: "2026-11-01", to: "2026-11-30", events: [] }, null],
    ["own_shift_release", { shift_id: U1, absence_id: U2 }, "missing_arg:reason"],
    ["own_shift_release", { shift_id: U1, absence_id: "x", reason: "r" }, "bad_arg:absence_id"],
    ["own_shift_release", { shift_id: U1, absence_id: U2, reason: "x".repeat(301) }, "too_long:reason"],
    ["own_shift_release", { shift_id: U1, absence_id: U2, reason: "r", confirmed: "true" }, "bad_arg:confirmed"],
    ["own_shift_release", { shift_id: U1, absence_id: U2, reason: "r" }, null],
  ];
  for (const [action, args, want] of cases) assertEquals(validateArgs(action, args), want, `${action} ${JSON.stringify(args).slice(0, 80)}`);
});

Deno.test("v2: own_absence_sync events-virhe -> 400 ilman botgw_callia, log_failure edge:validation", async () => {
  const { res, body, calls, out } = await run(req({ action: "own_absence_sync", args: { from: "2026-11-01", to: "2026-11-30", events: "ARGVALUE-123" } }));
  assertEquals(res.status, 400);
  assertEquals(body.error, "events pitää olla lista");
  assertEquals(calls.map((c) => c.fn), ["botgw_log_failure"]);
  assert(!out.includes("ARGVALUE-123"));
});

Deno.test("v2: not_claimable backlog_claimista -> 403 + log_failure 42501:not_claimable", async () => {
  const { res, body, calls } = await run(req({ action: "backlog_claim", args: { item_id: 7, request_id: RID } }), {
    error: { code: "42501", message: "not_claimable" },
  });
  assertEquals(res.status, 403);
  assertEquals(body, { ok: false, error: "not_claimable" });
  assertEquals(calls[1], { fn: "botgw_log_failure", args: { p_key_hash: await sha256Hex(KEY), p_action: "backlog_claim", p_error: "42501:not_claimable" } });
});

Deno.test("v2: own_shift_release confirm_required (22023) -> 400 viesti sellaisenaan", async () => {
  const msg = "confirm_required: vuoro alkaa alle 12 tunnin päästä; kysy Otolta vahvistus ja lähetä confirmed: true";
  const { res, body } = await run(req({ action: "own_shift_release", args: { shift_id: U1, absence_id: U2, reason: "r" } }), {
    error: { code: "22023", message: msg },
  });
  assertEquals(res.status, 400);
  assertEquals(body.error, msg);
});

Deno.test("v2: backlog_claim already_own välitetään sellaisenaan", async () => {
  // botgw.call palauttaa {ok, data: v, request_id}; v = {ok, item_id, result: 'already_own'}
  const inner = { ok: true, item_id: 7, result: "already_own" };
  const { res, body } = await run(req({ action: "backlog_claim", args: { item_id: 7, request_id: RID } }), {
    data: { ok: true, data: inner, request_id: RID },
  });
  assertEquals(res.status, 200);
  assertEquals(body, { ok: true, data: inner, request_id: RID });
});

Deno.test("v2: own_absence_sync runkoraja 16 kB (300 tapahtumaa ei mahdu; ~230 lyhyellä refillä mahtuu)", async () => {
  const mk = (n: number) =>
    JSON.stringify({
      action: "own_absence_sync",
      args: {
        from: "2026-11-01",
        to: "2027-02-28",
        events: Array.from({ length: n }, (_, i) => ({ ref: String(i), starts: "2026-11-03T08:00", ends: "2026-11-03T18:00" })),
      },
    });
  const ok = await run(req(mk(230)));
  assertEquals(ok.res.status, 200, `230 tapahtumaa = ${mk(230).length} tavua`);
  const big = await run(req(mk(300)));
  assertEquals(big.res.status, 413, `300 tapahtumaa = ${mk(300).length} tavua`);
});

// ---------- uutiskirjeluonnokset (booking_315, scope newsletter.draft) ----------
Deno.test("uutiskirje: validointi ennen tietokantaa", () => {
  const C = { subject_fi: "a", subject_en: "a", body_fi: "a", body_en: "a", style: { layout: "letter" }, segment: "all" };
  const bad: [string, Record<string, unknown>, string][] = [
    ["newsletter_list", { state: "queued" }, "bad_arg:state"],
    ["newsletter_list", { limit: 5 }, "unknown_arg:limit"],
    ["newsletter_get", {}, "missing_arg:id"],
    ["newsletter_get", { id: "12" }, "bad_arg:id"],
    ["newsletter_get", { id: 0 }, "bad_arg:id"],
    ["newsletter_save", { ...C, body_en: undefined }, "missing_arg:body_en"],
    ["newsletter_save", { subject_fi: "a" }, "missing_arg:subject_en"],
    ["newsletter_save", { ...C, version: 1 }, "version vain muokattaessa (id)"],
    ["newsletter_save", { id: 5, subject_fi: "a" }, "missing_arg:version"],
    ["newsletter_save", { id: 5, version: 2 }, "Ei tallennettavaa"],
    ["newsletter_save", { id: 5, version: 2, request_id: RID }, "Ei tallennettavaa"],
    ["newsletter_save", { id: null, ...C }, "bad_arg:id"],
    ["newsletter_save", { ...C, subject_fi: "s".repeat(201) }, "too_long:subject_fi"],
    ["newsletter_save", { ...C, body_fi: "b".repeat(16001) }, "too_long:body_fi"],
    ["newsletter_save", { ...C, style: "letter" }, "bad_arg:style"],
    ["newsletter_save", { ...C, style: { layout: "letter", image_url: "x".repeat(4100) } }, "too_long:style"],
    ["newsletter_save", { ...C, segment: "everyone" }, "bad_arg:segment"],
    ["newsletter_save", { ...C, language: "sv" }, "bad_arg:language"],
    // ajastus, tila ja lähetys eivät ole botin argumentteja
    ["newsletter_save", { ...C, suggested_send_at: "2026-12-01T10:00" }, "unknown_arg:suggested_send_at"],
    ["newsletter_save", { id: 5, version: 2, state: "sent" }, "unknown_arg:state"],
    ["newsletter_save", { ...C, send: true }, "unknown_arg:send"],
    ["newsletter_save", { ...C, test_email: "a@b.fi" }, "unknown_arg:test_email"],
  ];
  for (const [action, args, want] of bad) {
    const clean = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
    assertEquals(validateArgs(action, clean), want, `${action} ${JSON.stringify(clean).slice(0, 80)}`);
  }
  assertEquals(validateArgs("newsletter_save", { id: 5, version: 2, body_en: "uusi" }), null);
  assertEquals(validateArgs("newsletter_save", { id: 5, version: 2, segment: "christmas_gift_buyers", language: "all" }), null);
  assertEquals(validateArgs("newsletter_list", {}), null);
});

Deno.test("uutiskirje: lähetys-, ajastus-, esikatselu- ja lipputoimintoja ei ole", async () => {
  const names = ["newsletter_dispatch", "newsletter_send", "newsletter_schedule", "newsletter_test_send", "newsletter_preview",
    "newsletter_enable", "newsletter_flag", "newsletter_delete", "admin_newsletter_dispatch", "admin_newsletter_enabled"];
  for (const action of names) {
    assert(!(action in ACTIONS), action);
    assertEquals(validateArgs(action, {}), "unknown_action");
    const { res, calls } = await run(req({ action, args: { id: 1 } }));
    assertEquals(res.status, 400, action);
    assert(!calls.some((c) => c.fn === "botgw_call"), `${action} ei saa kutsua botgw_callia`);
  }
  assertEquals(Object.keys(ACTIONS).filter((a) => a.startsWith("newsletter")).sort(), ["newsletter_get", "newsletter_list", "newsletter_save"]);
  assertEquals(ACTIONS.newsletter_save.write, true);
  assertEquals(ACTIONS.newsletter_list.write || ACTIONS.newsletter_get.write, false);
});

Deno.test("uutiskirje: tietokannan virheet -> HTTP", async () => {
  const save = { id: 5, version: 2, subject_fi: "ARGVALUE-123" };
  const cases: [RpcError, number, string][] = [
    [{ code: "42501", message: "not_editable: vain luonnosta voi muokata (tila sent)" }, 403, "not_editable: vain luonnosta voi muokata (tila sent)"],
    [{ code: "42501", message: "forbidden:newsletter.draft" }, 403, "forbidden:newsletter.draft"],
    [{ code: "22023", message: "version_conflict: luonnos on muuttunut (versio 3), hae se uudelleen" }, 400, "version_conflict: luonnos on muuttunut (versio 3), hae se uudelleen"],
    [{ code: "22023", message: "invalid_newsletter: Invalid newsletter text" }, 400, "invalid_newsletter: Invalid newsletter text"],
    [{ code: "P0002", message: "not_found" }, 404, "not_found"],
    [{ code: "BG429", message: "rate_limited" }, 429, "rate_limited"],
  ];
  for (const [error, status, msg] of cases) {
    const { res, body, calls } = await run(req({ action: "newsletter_save", args: save }), { error });
    assertEquals(res.status, status, error.message);
    assertEquals(body.error, msg);
    assertEquals(calls[1]?.fn, "botgw_log_failure");
  }
});

Deno.test("uutiskirje: pitkät rungot mahtuvat 16 kB:n pyyntöön vain osissa", async () => {
  const body = (n: number) => ({ action: "newsletter_save", args: { id: 5, version: 2, body_fi: "x".repeat(n) } });
  const ok = await run(req(body(16000)));
  assertEquals(ok.res.status, 200);
  const big = await run(req({ action: "newsletter_save", args: { id: 5, version: 2, body_fi: "x".repeat(9000), body_en: "y".repeat(9000) } }));
  assertEquals(big.res.status, 413);
});

// ---------- vuorojen sulku (booking_321) ----------
Deno.test("session_close: muodot ennen tietokantaa", () => {
  const S = "2026-11-16T16:00";
  const E = "2026-11-16T19:00";
  const ok: Record<string, unknown>[] = [
    { space: "savusauna", starts_at: S, ends_at: E, reason: "huolto" },
    { space_id: 1, starts_at: "2026-11-16T16:00:00+02:00", ends_at: "2026-11-16T19:00:00+02:00", reason: "huolto", request_id: RID },
    { rule_id: 67, date: "2026-11-16", reason: "huolto" },
    { rule_id: 67, date: "2026-11-16", starts_at: S, ends_at: E, reason: "huolto" },
  ];
  for (const a of ok) assertEquals(validateArgs("session_close", a), null, JSON.stringify(a));
  const bad: [Record<string, unknown>, string][] = [
    [{ space: "savusauna", starts_at: S, ends_at: E }, "missing_arg:reason"],
    [{ space: "savusauna", starts_at: S, ends_at: E, reason: " " }, "missing_arg:reason"],
    [{ space: "savusauna", starts_at: S, ends_at: E, reason: "r".repeat(201) }, "too_long:reason"],
    [{ starts_at: S, ends_at: E, reason: "x" }, "missing_arg:space_id"],
    [{ space: "savusauna", ends_at: E, reason: "x" }, "missing_arg:starts_at"],
    [{ space: "savusauna", starts_at: S, reason: "x" }, "missing_arg:ends_at"],
    [{ space: "savusauna", space_id: 1, starts_at: S, ends_at: E, reason: "x" }, "space_id tai space, ei molempia"],
    [{ rule_id: 67, reason: "x" }, "date vaaditaan rule_id:n kanssa"],
    [{ rule_id: 67, space: "savusauna", date: "2026-11-16", reason: "x" }, "rule_id tai space_id/space, ei molempia"],
    [{ space: "savusauna", date: "2026-11-16", starts_at: S, ends_at: E, reason: "x" }, "date vain rule_id:n kanssa"],
    [{ space: "Savu sauna", starts_at: S, ends_at: E, reason: "x" }, "bad_arg:space"],
    [{ space_id: "1", starts_at: S, ends_at: E, reason: "x" }, "bad_arg:space_id"],
    [{ space_id: 0, starts_at: S, ends_at: E, reason: "x" }, "bad_arg:space_id"],
    [{ space: "savusauna", starts_at: "huomenna", ends_at: E, reason: "x" }, "bad_arg:starts_at"],
    [{ rule_id: 67, date: "16.11.2026", reason: "x" }, "bad_arg:date"],
    [{ space: "savusauna", starts_at: S, ends_at: E, reason: "x", delete: true }, "unknown_arg:delete"],
    [{ space: "savusauna", starts_at: S, ends_at: E, reason: "x", reopen: true }, "unknown_arg:reopen"],
  ];
  for (const [a, err] of bad) assertEquals(validateArgs("session_close", a), err, JSON.stringify(a));
  assertEquals(ACTIONS.session_close.write, true);
});

Deno.test("session_close: välitetään botgw_callille sellaisenaan", async () => {
  const args = { space: "savusauna", starts_at: "2026-11-16T16:00", ends_at: "2026-11-16T19:00", reason: "ARGVALUE-123", request_id: RID };
  const inner = { ok: true, id: 501, space_id: 1, starts_at: "2026-11-16T14:00:00+00:00", ends_at: "2026-11-16T17:00:00+00:00" };
  const { res, body, calls, out } = await run(req({ action: "session_close", args }), { data: { ok: true, data: inner, request_id: RID } });
  assertEquals(res.status, 200);
  assertEquals(body, { ok: true, data: inner, request_id: RID });
  assertEquals(calls, [{ fn: "botgw_call", args: { p_key_hash: await sha256Hex(KEY), p_action: "session_close", p_args: args } }]);
  assert(!out.includes("ARGVALUE-123"));
});

Deno.test("session_close: varauksellinen vuoro -> 409 sellaisenaan, ei log_failurea", async () => {
  const args = { space: "savusauna", starts_at: "2026-11-16T16:00", ends_at: "2026-11-16T19:00", reason: "x", request_id: RID };
  const data = { ok: false, error: "has_reservations", reservation_count: 2, message: "Vuorolla on 2 asiakasvarausta, sulkua ei tehdä. Ei siirtoja eikä peruutuksia.", request_id: RID };
  const { res, body, calls, out } = await run(req({ action: "session_close", args }), { data });
  assertEquals(res.status, 409);
  assertEquals(body, data);
  assertEquals(calls.map((c) => c.fn), ["botgw_call"]);
  assertMatch(out, /"action":"session_close".*"status":409.*"result":"db:has_reservations"/);
});

Deno.test("tuntematon ok:false tietokannalta -> edelleen 500 bad_db_response", async () => {
  const data = { ok: false, error: "something_else ARGVALUE-123" };
  const { res, body, calls } = await run(req({ action: "me" }), { data });
  assertEquals(res.status, 500);
  assertEquals(body, { ok: false, error: "internal_error" });
  assertEquals(calls.map((c) => c.fn), ["botgw_call", "botgw_log_failure"]);
});

Deno.test("session_close: tietokannan virheet -> HTTP", async () => {
  const args = { rule_id: 67, date: "2026-11-16", reason: "x" };
  const cases: [RpcError, number, string][] = [
    [{ code: "42501", message: "forbidden:sessions.close" }, 403, "forbidden:sessions.close"],
    [{ code: "P0002", message: "not_found: rule" }, 404, "not_found: rule"],
    [{ code: "P0002", message: "not_found: space" }, 404, "not_found: space"],
    [{ code: "22023", message: "ends_at pitää olla starts_at jälkeen" }, 400, "ends_at pitää olla starts_at jälkeen"],
    [{ code: "BG429", message: "rate_limited" }, 429, "rate_limited"],
  ];
  for (const [error, status, msg] of cases) {
    const { res, body, calls } = await run(req({ action: "session_close", args }), { error });
    assertEquals(res.status, status, error.message);
    assertEquals(body.error, msg);
    assertEquals(calls[1]?.fn, "botgw_log_failure");
  }
});

Deno.test("poistotoimintoja ei ole -> 400 unknown_action ilman botgw_callia", async () => {
  for (const action of ["session_delete", "session_reopen", "sessions_close_all", "session_unblock"]) {
    assert(!(action in ACTIONS), action);
    const { res, body, calls } = await run(req({ action, args: {} }));
    assertEquals(res.status, 400, action);
    assertEquals(body, { ok: false, error: "unknown_action" });
    assert(!calls.some((c) => c.fn === "botgw_call"), action);
  }
});

// ---------- vuorolista ja ohje (booking_327) ----------
Deno.test("sessions_list ja help: lukutoimintoja", () => {
  assertEquals(ACTIONS.sessions_list.write, false);
  assertEquals(ACTIONS.help.write, false);
});

Deno.test("sessions_list: muodot ja aikaväli ennen tietokantaa", () => {
  const ok: Record<string, unknown>[] = [
    {},
    { date: "2026-11-16" },
    { date: "2026-11-16", from: "2026-11-16", to: "2026-11-16" },
    { from: "2026-11-16", to: "2026-11-16" },
    { from: "2026-11-01", to: "2026-12-01" }, // 31 päivää
    { from: "2026-12-20", to: "2027-01-19", space_id: 1 },
    { space: "rauni", product_id: 3 },
    { request_id: RID },
  ];
  for (const a of ok) assertEquals(validateArgs("sessions_list", a), null, JSON.stringify(a));
  const bad: [Record<string, unknown>, string][] = [
    [{ from: "2026-11-01", to: "2026-12-02" }, "bad_range: enintään 31 päivää"],
    [{ from: "2026-11-16", to: "2026-11-15" }, "bad_range: enintään 31 päivää"],
    [{ from: "2026-11-16" }, "bad_range: from ja to vaaditaan yhdessä, tai date"],
    [{ to: "2026-11-16" }, "bad_range: from ja to vaaditaan yhdessä, tai date"],
    [{ date: "2026-11-16", from: "2026-11-15", to: "2026-11-20" }, "bad_range: anna joko date tai from/to"],
    [{ date: "2026-11-16", to: "2026-11-17" }, "bad_range: anna joko date tai from/to"],
    [{ date: "16.11.2026" }, "bad_arg:date"],
    [{ from: "2026-11-16T10:00", to: "2026-11-17" }, "bad_arg:from"],
    [{ space_id: 1, space: "savusauna" }, "space_id tai space, ei molempia"],
    [{ space: "Savu sauna" }, "bad_arg:space"],
    [{ space_id: "1" }, "bad_arg:space_id"],
    [{ product_id: -1 }, "bad_arg:product_id"],
    [{ customer: "x" }, "unknown_arg:customer"],
  ];
  for (const [a, err] of bad) assertEquals(validateArgs("sessions_list", a), err, JSON.stringify(a));
});

Deno.test("help: ei parametreja (request_id sallitaan)", () => {
  assertEquals(validateArgs("help", {}), null);
  assertEquals(validateArgs("help", { request_id: RID }), null);
  assertEquals(validateArgs("help", { action: "me" }), "unknown_arg:action");
});

Deno.test("sessions_list: tietokannan bad_range ja muut virheet -> HTTP", async () => {
  const cases: [RpcError, number, string][] = [
    [{ code: "22023", message: "bad_range: enintään 31 päivää" }, 400, "bad_range: enintään 31 päivää"],
    [{ code: "22023", message: "bad_param: product_id" }, 400, "bad_param: product_id"],
    [{ code: "P0002", message: "not_found: space" }, 404, "not_found: space"],
    [{ code: "42501", message: "unauthorized" }, 401, "unauthorized"],
  ];
  for (const [error, status, msg] of cases) {
    const { res, body, calls } = await run(req({ action: "sessions_list", args: { date: "2026-11-16" } }), { error });
    assertEquals(res.status, status, error.message);
    assertEquals(body.error, msg);
    assertEquals(calls.map((c) => c.fn), ["botgw_call", "botgw_log_failure"]);
  }
});

Deno.test("sessions_list ja help: data välitetään sellaisenaan", async () => {
  const list = {
    from: "2026-11-16",
    to: "2026-11-16",
    sessions: [{
      rule_id: 67, date: "2026-11-16", product_id: 7, product: "Savusauna", space_id: 1, space: "savusauna",
      starts_at: "2026-11-16 16:00", ends_at: "2026-11-16 19:00", capacity: 10, reservation_count: 0, booked_persons: 0,
      has_reservations: false, closed: false, can_close: true,
    }],
  };
  const r1 = await run(req({ action: "sessions_list", args: { date: "2026-11-16" } }), { data: { ok: true, data: list } });
  assertEquals(r1.res.status, 200);
  assertEquals(r1.body, { ok: true, data: list });
  const help = { name: "otto-grok-bot", scopes: ["me", "sessions.close"], actions: [{ action: "help", scope: "me", write: false, params: {} }] };
  const r2 = await run(req({ action: "help" }), { data: { ok: true, data: help } });
  assertEquals(r2.res.status, 200);
  assertEquals(r2.body, { ok: true, data: help });
  assertEquals(r2.calls[0].args.p_args, {});
});

// ---------- sulun avaus (booking_328) ----------
Deno.test("session_open: validointi", () => {
  assertEquals(ACTIONS.session_open.write, true);
  assertEquals(validateArgs("session_open", { block_id: 554 }), null);
  assertEquals(validateArgs("session_open", { block_id: 554, request_id: RID }), null);
  assertEquals(validateArgs("session_open", {}), "missing_arg:block_id");
  assertEquals(validateArgs("session_open", { block_id: null }), "missing_arg:block_id");
  assertEquals(validateArgs("session_open", { block_id: "x" }), "bad_arg:block_id");
  assertEquals(validateArgs("session_open", { block_id: "554" }), "bad_arg:block_id");
  assertEquals(validateArgs("session_open", { block_id: 0 }), "bad_arg:block_id");
  assertEquals(validateArgs("session_open", { block_id: 1.5 }), "bad_arg:block_id");
  assertEquals(validateArgs("session_open", { block_id: 554, delete: true }), "unknown_arg:delete");
  assertEquals(validateArgs("session_open", { block_id: 554, space: "savusauna" }), "unknown_arg:space");
});

Deno.test("session_open: liiketoimintahylkäykset -> 409 sellaisenaan, ei log_failurea", async () => {
  for (const error of ["not_own_closure", "closure_managed", "event_managed"]) {
    const data = { ok: false, error, request_id: RID };
    const { res, body, calls, out } = await run(req({ action: "session_open", args: { block_id: 554, request_id: RID } }), { data });
    assertEquals(res.status, 409, error);
    assertEquals(body, data);
    assertEquals(calls.map((c) => c.fn), ["botgw_call"]);
    assertMatch(out, new RegExp(`"action":"session_open".*"status":409.*"result":"db:${error}"`));
  }
});

Deno.test("session_open: tuntematon sulku -> 404, block_id-virhe -> 400", async () => {
  const r1 = await run(req({ action: "session_open", args: { block_id: 999999 } }), { error: { code: "P0002", message: "not_found: block" } });
  assertEquals(r1.res.status, 404);
  assertMatch(String(r1.body.error), /^not_found/);
  assertEquals(r1.calls.map((c) => c.fn), ["botgw_call", "botgw_log_failure"]);
  const r2 = await run(req({ action: "session_open", args: { block_id: 5 } }), { error: { code: "22023", message: "block_id vaaditaan" } });
  assertEquals(r2.res.status, 400);
  assertEquals(r2.body.error, "block_id vaaditaan");
  const r3 = await run(req({ action: "session_open", args: { block_id: "x" } }));
  assertEquals(r3.res.status, 400);
  assertEquals(r3.body, { ok: false, error: "bad_arg:block_id" });
  assert(!r3.calls.some((c) => c.fn === "botgw_call"));
});

Deno.test("session_open: onnistuu ja already:true välitetään 200:na", async () => {
  const opened = { block_id: 554, active: false, space_id: 1, starts_at: "2026-11-16T14:00:00+00:00", ends_at: "2026-11-16T17:00:00+00:00", reason: "x", actor: "bot:t" };
  const r1 = await run(req({ action: "session_open", args: { block_id: 554 } }), { data: { ok: true, data: { ok: true, ...opened } } });
  assertEquals(r1.res.status, 200);
  assertEquals(r1.body.data.block_id, 554);
  const already = { ok: true, already: true, ...opened };
  const r2 = await run(req({ action: "session_open", args: { block_id: 554 } }), { data: { ok: true, data: already } });
  assertEquals(r2.res.status, 200);
  assertEquals(r2.body, { ok: true, data: already });
  assertEquals(r2.calls.length, 1);
});

// ---------- yleinen svc-reitti (booking_403/404, BOT-63) ----------
Deno.test("svc_list, svc_describe ja svc: toiminnot ja kirjoitusmerkintä", () => {
  assertEquals(ACTIONS.svc_list.write, false);
  assertEquals(ACTIONS.svc_describe.write, false);
  assertEquals(ACTIONS.svc.write, true);
  assertEquals(SVC_422, ["svc_error", "svc_rejected"]);
});

Deno.test("svc_list ja svc_describe: validointi ennen tietokantaa", () => {
  assertEquals(validateArgs("svc_list", {}), null);
  assertEquals(validateArgs("svc_list", { q: "gift" }), null);
  assertEquals(validateArgs("svc_list", { q: "x".repeat(61) }), "too_long:q");
  assertEquals(validateArgs("svc_list", { q: 5 }), "bad_arg:q");
  assertEquals(validateArgs("svc_list", { fn: "svc_x" }), "unknown_arg:fn");
  assertEquals(validateArgs("svc_describe", {}), "missing_arg:fn");
  assertEquals(validateArgs("svc_describe", { fn: "" }), "missing_arg:fn");
  assertEquals(validateArgs("svc_describe", { fn: "svc_cancel_booking" }), null);
  assertEquals(validateArgs("svc_describe", { fn: "svc_cancel_booking", params: {} }), "unknown_arg:params");
});

Deno.test("svc: fn-nimen muoto (vain svc_[a-z0-9_]{1,60})", () => {
  assertEquals(validateArgs("svc", {}), "missing_arg:fn");
  assertEquals(validateArgs("svc", { fn: "svc_cancel_booking", params: { order_no: 1 }, request_id: RID }), null);
  // Postgresin nimiraja on 63 merkkiä: svc_ + 59 on suurin sallittu, str(63) hylkää pidemmän ennen regexiä
  assertEquals(validateArgs("svc", { fn: "svc_" + "a".repeat(59) }), null);
  assertEquals(validateArgs("svc", { fn: "svc_" + "a".repeat(60) }), "too_long:fn");
  const bad = [
    "cancel_booking", // ei svc_-etuliitettä
    "svc_", // tyhjä runko
    "svc_" + "a".repeat(61), // liian pitkä regexille
    "SVC_cancel", // isot kirjaimet
    "svc_x; drop table booking.orders", // raaka SQL
    "svc_x(1)", // sulut
    "booking.svc_cancel_booking", // skeema
    "public.svc_x",
    "svc_x-y",
    "svc_x\nselect 1",
    "../svc_x",
  ];
  for (const fn of bad) {
    const e = validateArgs("svc", { fn });
    assert(e === "bad_arg:fn" || e === "too_long:fn", `${JSON.stringify(fn)} -> ${e}`);
  }
  assertEquals(validateArgs("svc", { fn: 5 }), "bad_arg:fn");
  assertEquals(validateArgs("svc", { fn: null }), "missing_arg:fn");
  assertEquals(validateArgs("svc", { fn: "x".repeat(64) }), "too_long:fn");
});

Deno.test("svc: params on objekti, enintään 15 000 tavua; ylimääräiset kentät kielletty", () => {
  assertEquals(validateArgs("svc", { fn: "svc_x" }), null); // params valinnainen
  assertEquals(validateArgs("svc", { fn: "svc_x", params: {} }), null);
  assertEquals(validateArgs("svc", { fn: "svc_x", params: [1] }), "bad_arg:params");
  assertEquals(validateArgs("svc", { fn: "svc_x", params: "p_actor" }), "bad_arg:params");
  assertEquals(validateArgs("svc", { fn: "svc_x", params: null }), "bad_arg:params");
  assertEquals(validateArgs("svc", { fn: "svc_x", params: 7 }), "bad_arg:params");
  // raja tavuissa JSON.stringify(params): {"a":"…"} = 8 tavua + merkkijono
  const ok = { a: "x".repeat(15_000 - 8) };
  assertEquals(new TextEncoder().encode(JSON.stringify(ok)).length, 15_000);
  assertEquals(validateArgs("svc", { fn: "svc_x", params: ok }), null);
  const over = { a: "x".repeat(15_000 - 7) };
  assertEquals(validateArgs("svc", { fn: "svc_x", params: over }), "too_long:params");
  // monitavuiset merkit lasketaan tavuina
  assertEquals(validateArgs("svc", { fn: "svc_x", params: { a: "ä".repeat(7_500) } }), "too_long:params");
  // muita kenttiä ei ole (ei raakaa SQL:ää, ei actor-ohitusta edgessä)
  for (const k of ["sql", "query", "actor", "p_actor", "schema", "preview"]) {
    assertEquals(validateArgs("svc", { fn: "svc_x", [k]: "x" }), `unknown_arg:${k}`, k);
  }
  assertEquals(validateArgs("svc", { fn: "svc_x", request_id: "ei-uuid" }), "bad_arg:request_id");
});

Deno.test("svc: välitetään botgw_callille sellaisenaan, ei arvoja lokiin", async () => {
  const args = { fn: "svc_add_order_note", params: { order_no: 12, note: "ARGVALUE-123" }, request_id: RID };
  const inner = { ok: true, fn: "svc_add_order_note", preview: false, preview_forced: false, data: { ok: true }, request_id: RID };
  const { res, body, calls, out } = await run(req({ action: "svc", args }), { data: inner });
  assertEquals(res.status, 200);
  assertEquals(body, inner);
  assertEquals(calls, [{ fn: "botgw_call", args: { p_key_hash: await sha256Hex(KEY), p_action: "svc", p_args: args } }]);
  assert(!out.includes("ARGVALUE-123"));
});

Deno.test("svc_list ja svc_describe: välitetään sellaisenaan 200:na", async () => {
  for (const [action, args] of [["svc_list", { q: "gift" }], ["svc_describe", { fn: "svc_cancel_booking" }]] as const) {
    const data = { ok: true, data: { count: 1, functions: [] } };
    const { res, body, calls } = await run(req({ action, args }), { data });
    assertEquals(res.status, 200, action);
    assertEquals(body, data);
    assertEquals(calls.map((c) => c.fn), ["botgw_call"]);
    assertEquals((calls[0].args as { p_action: string }).p_action, action);
  }
});

Deno.test("svc: virheellinen syöte -> 400 ilman botgw_callia", async () => {
  const bad: [string, Record<string, unknown>, string][] = [
    ["svc", { fn: "drop_table" }, "bad_arg:fn"],
    ["svc", { fn: "svc_x", params: [1] }, "bad_arg:params"],
    ["svc", { fn: "svc_x", sql: "select 1" }, "unknown_arg:sql"],
    ["svc_describe", {}, "missing_arg:fn"],
    ["svc_list", { q: "x".repeat(61) }, "too_long:q"],
  ];
  for (const [action, args, err] of bad) {
    const { res, body, calls } = await run(req({ action, args }));
    assertEquals(res.status, 400, action + err);
    assertEquals(body.error, err);
    assert(!calls.some((c) => c.fn === "botgw_call"), action);
  }
});

Deno.test("svc: liian iso params -> 400 too_long ennen tietokantaa; yli 16 kB runko -> 413", async () => {
  const r1 = await run(req({ action: "svc", args: { fn: "svc_x", params: { a: "x".repeat(15_100) } } }));
  assertEquals(r1.res.status, 400);
  assertEquals(r1.body.error, "too_long:params");
  assert(!r1.calls.some((c) => c.fn === "botgw_call"));
  const r2 = await run(req({ action: "svc", args: { fn: "svc_x", params: { a: "x".repeat(MAX_BODY_BYTES) } } }));
  assertEquals(r2.res.status, 413);
  assert(!r2.calls.some((c) => c.fn === "botgw_call"));
});

Deno.test("svc: svc_error ja svc_rejected -> 422 sellaisenaan, request_id lokiin, ei log_failurea", async () => {
  const cases = [
    { ok: false, error: "svc_error", fn: "svc_cancel_order", sqlstate: "P0001", message: "tilaus on jo peruttu", request_id: RID },
    { ok: false, error: "svc_rejected", fn: "svc_cancel_order", preview: false, data: { ok: false, reason: "paid" }, request_id: RID },
  ];
  for (const data of cases) {
    const args = { fn: "svc_cancel_order", params: { order_no: 1 }, request_id: RID };
    const { res, body, calls, out } = await run(req({ action: "svc", args }), { data });
    assertEquals(res.status, 422, data.error);
    assertEquals(body, data);
    assertEquals(calls.map((c) => c.fn), ["botgw_call"]);
    assertMatch(out, new RegExp(`"action":"svc".*"status":422.*"result":"db:${data.error}"`));
  }
});

Deno.test("422 vain svc_error/svc_rejected: muut ok:false -> 500, ok:true -> 200, 409-lista ennallaan", async () => {
  const other = await run(req({ action: "svc", args: { fn: "svc_x" } }), { data: { ok: false, error: "svc_other" } });
  assertEquals(other.res.status, 500);
  assertEquals(other.body, { ok: false, error: "internal_error" });
  const noErr = await run(req({ action: "svc", args: { fn: "svc_x" } }), { data: { ok: false } });
  assertEquals(noErr.res.status, 500);
  const biz = await run(req({ action: "svc", args: { fn: "svc_x" } }), { data: { ok: false, error: "has_reservations" } });
  assertEquals(biz.res.status, 409);
  const dup = await run(req({ action: "svc", args: { fn: "svc_x", request_id: RID } }), { data: { ok: true, duplicate: true, request_id: RID, fn: "svc_x", data: {} } });
  assertEquals(dup.res.status, 200);
  // 422 ei vuoda muille toiminnoille uutta tilaa: svc_error myös me-toiminnolla on 422 (tietokanta palauttaa sen vain svc-reitiltä)
  assertEquals(SVC_422.includes("has_reservations"), false);
});

Deno.test("svc: tietokannan poikkeukset -> HTTP (forbidden 403, not_found 404, väärät argumentit 400, raja 429)", async () => {
  const args = { fn: "svc_staff_upsert", params: {}, request_id: RID };
  const cases: [RpcError, number, string][] = [
    [{ code: "42501", message: "forbidden: svc_staff_upsert ei ole botin käytössä (Hallinnan käyttäjätunnukset ja roolit)" }, 403, "forbidden: svc_staff_upsert ei ole botin käytössä (Hallinnan käyttäjätunnukset ja roolit)"],
    [{ code: "42501", message: "forbidden:svc.call" }, 403, "forbidden:svc.call"],
    [{ code: "P0002", message: "not_found: toimintoa svc_x ei ole" }, 404, "not_found: toimintoa svc_x ei ole"],
    [{ code: "22023", message: "unknown_arg:foo (katso svc_describe)" }, 400, "unknown_arg:foo (katso svc_describe)"],
    [{ code: "22023", message: "missing_arg:request_id (pakollinen muutoksissa, uusi UUID)" }, 400, "missing_arg:request_id (pakollinen muutoksissa, uusi UUID)"],
    [{ code: "BG429", message: "rate_limited" }, 429, "rate_limited"],
  ];
  for (const [error, status, msg] of cases) {
    const { res, body, calls } = await run(req({ action: "svc", args }), { error });
    assertEquals(res.status, status, error.message);
    assertEquals(body.error, msg);
    assertEquals(calls[1]?.fn, "botgw_log_failure");
  }
});

Deno.test("svc: BOTGW_DISABLED ja avain koskevat myös svc-toimintoja", async () => {
  for (const action of ["svc", "svc_list", "svc_describe"]) {
    const off = await run(req({ action, args: { fn: "svc_x" } }), {}, true);
    assertEquals(off.res.status, 503, action);
    assertEquals(off.calls.length, 0);
    const noKey = await run(req({ action, args: { fn: "svc_x" } }, { key: null }));
    assertEquals(noKey.res.status, 401, action);
    assertEquals(noKey.calls.length, 0);
  }
});

Deno.test("svc: tuntemattomat ja vaaralliset toimintonimet -> 400 unknown_action ilman botgw_callia", async () => {
  for (const action of ["svc_delete", "svc_drop", "svc_sql", "svc_exec", "svc_call", "svc_denylist", "svc_grant", "svc_set_scope", "sql", "rpc", "function_deploy", "secrets_set", "svc ", "SVC", "svc_list ", "svc_describe_all"]) {
    assert(!(action in ACTIONS), action);
    const { res, body, calls } = await run(req({ action, args: { fn: "svc_x" } }));
    assertEquals(res.status, 400, action);
    assert(body.error === "unknown_action" || body.error === "bad_action", `${action}: ${body.error}`);
    assert(!calls.some((c) => c.fn === "botgw_call"), action);
  }
});
