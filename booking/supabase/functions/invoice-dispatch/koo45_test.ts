// KOO-45 (booking_411): sähköpostilaskut Procountorin EMAIL-kanavalle, eräpäiväsääntö ja maksusynkronointi. Ei verkkoa.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { dispatchLive, helsinkiToday, toProcountorInvoice } from "./core.ts";
import { syncPayments, type Candidate } from "./payments.ts";
import { buildProcountorInvoice } from "../procountor-sync/invoice.ts";
import { ProcountorClient, readCreds, type Env } from "../procountor-sync/client.ts";
import type { Db } from "../procountor-sync/handler.ts";

const env: Env = { get: (k) => ({ PROCOUNTOR_CLIENT_ID: "c", PROCOUNTOR_CLIENT_SECRET: "s", PROCOUNTOR_API_KEY: "k", PROCOUNTOR_REDIRECT_URI: "https://example.test/" } as Record<string, string>)[k] };
const SETTINGS = { vat_status: "12", bank_account: "FI2112345600000785", environment: "prod" };
const OPTS = { vatStatus: "12", bankAccount: "FI2112345600000785" };
const plus = (days: number) => helsinkiToday(new Date(Date.now() + days * 86400000));

const normalized = (over: Record<string, unknown> = {}) => ({
  customer: {
    name: "Posti Oy", business_id: "2345678-0", email: "lasku@example.test",
    street: "Katu 1", zip: "00100", city: "Helsinki", country: "FI",
  },
  kind: "debit", number: "L000123", date: plus(0), due_date: plus(14), reference: "7310107", currency: "EUR",
  lines: [{ description: "Saunavuoro", quantity: 2, unit: "kpl", unit_price_net: 39.84, unit_price_gross: 50, price_basis: "gross", vat_rate: 25.5 }],
  ...over,
});

function fakeDb(reserve: Record<string, unknown>) {
  const reserves: any[] = [];
  const db: Db = {
    cronOk: async () => true,
    config: async () => ({ mode: "live", settings: SETTINGS }),
    dailyPrepare: async () => { throw new Error("daily ei saa ajautua"); },
    invoiceReserve: async (a) => { reserves.push(a); return reserve; },
    mark: async () => ({ ok: true }),
  };
  return { db, reserves };
}
function mock() {
  const calls: { method: string; path: string; body?: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push({ method: init?.method ?? "GET", path: u.pathname, body: init?.body == null ? undefined : String(init.body) });
    const key = `${init?.method ?? "GET"} ${u.pathname}`;
    const json = key === "POST /api/oauth/token" ? { access_token: "t", expires_in: 3600 }
      : key === "GET /supported/api/businesspartners" ? { results: [{ id: 77 }] }
      : key === "POST /supported/api/invoices" ? { id: 5001 } : {};
    return new Response(JSON.stringify(json), { status: 200 });
  };
  return { f, calls };
}
const client = (f: any) => new ProcountorClient(readCreds(env)!, "prod", "/supported/api", f, () => 0);

Deno.test("sähköpostilasku ilman verkkolaskuosoitetta → EMAIL, viite mukana", () => {
  const b = buildProcountorInvoice(toProcountorInvoice(normalized({ dispatch_channel: "email" }) as any), OPTS);
  assertEquals(b.channel, "EMAIL");
  assertEquals((b.request as any).invoiceChannel, "EMAIL");
  assertEquals((b.request as any).paymentInfo.bankReferenceCode, "7310107");
  assertEquals((b.request as any).counterParty.email, "lasku@example.test");
});

Deno.test("dispatch_channel email voittaa asiakkaan verkkolaskuosoitteen", () => {
  const inv = normalized({ dispatch_channel: "email" }) as any;
  inv.customer.einvoice_address = "003723456780";
  inv.customer.einvoice_operator = "003723327487";
  const b = buildProcountorInvoice(toProcountorInvoice(inv), OPTS);
  assertEquals(b.channel, "EMAIL");
  assertEquals((b.request as any).counterParty.einvoiceAddress, undefined);
});

Deno.test("dispatch_channel email ilman sähköpostia → channel_missing", () => {
  const inv = normalized({ dispatch_channel: "email" }) as any;
  inv.customer.email = "";
  const b = buildProcountorInvoice(toProcountorInvoice(inv), OPTS);
  assert(!b.ok && b.errors.includes("channel_missing"));
});

Deno.test("ilman dispatch_channelia vanha kanavavalinta säilyy (verkkolaskuosoite → ELECTRONIC_INVOICE)", () => {
  const inv = normalized() as any;
  inv.customer.einvoice_address = "003723456780";
  inv.customer.einvoice_operator = "003723327487";
  assertEquals(buildProcountorInvoice(toProcountorInvoice(inv), OPTS).channel, "ELECTRONIC_INVOICE");
  assertEquals(buildProcountorInvoice(toProcountorInvoice(normalized() as any), OPTS).channel, "EMAIL");
});

Deno.test("sähköpostilasku lähtee Procountoriin EMAIL-kanavalla", async () => {
  const m = mock();
  const d = fakeDb({ action: "send", id: 1, step: null, invoice_id: null });
  const r = await dispatchLive({ row: { id: 9, invoice: normalized({ dispatch_channel: "email" }) as any }, db: d.db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(r?.status, "sent");
  assertEquals(d.reserves[0].channel, "EMAIL");
  const post = m.calls.find((c) => c.method === "POST" && c.path === "/supported/api/invoices");
  assertEquals(JSON.parse(post!.body!).invoiceChannel, "EMAIL");
});

Deno.test("eräpäivä tänään tai mennyt → failed ennen Procountor-kutsua", async () => {
  for (const due of [plus(0), plus(-3)]) {
    const m = mock();
    const d = fakeDb({ action: "send", id: 1 });
    const r = await dispatchLive({ row: { id: 9, invoice: normalized({ dispatch_channel: "email", due_date: due }) as any }, db: d.db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
    assertEquals(r?.status, "failed");
    assert(r!.error!.startsWith("due_date_too_close"));
    assertEquals(m.calls.length, 0);
    assertEquals(d.reserves.length, 0);
  }
  const m = mock();
  const d = fakeDb({ action: "send", id: 1, step: null, invoice_id: null });
  const r = await dispatchLive({ row: { id: 9, invoice: normalized({ due_date: plus(1) }) as any }, db: d.db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(r?.status, "sent");
});

Deno.test("maksusynkronointi: PAID/MARKED_PAID merkitään, PARTLY_PAID ei, virheet lasketaan", async () => {
  const cands: Candidate[] = [
    { id: 1, provider_ref: "101" }, { id: 2, provider_ref: "102" }, { id: 3, provider_ref: "103" },
    { id: 4, provider_ref: "104" }, { id: 5, provider_ref: "105" }, { id: 6, provider_ref: "abc" },
  ];
  const marked: any[] = [];
  const db = {
    candidates: async () => cands,
    markPaid: async (id: number, ref: string, date: string | null, st: string) => { marked.push({ id, ref, date, st }); return { ok: true, result: id === 2 ? "already_paid" : "paid" }; },
  };
  const paths: string[] = [];
  const reader = { call: async (_op: string, method: string, path: string) => {
    assertEquals(method, "GET");
    paths.push(path);
    return [
      { id: 101, status: "PAID", paymentDate: "2026-12-16" },
      { id: 102, status: "MARKED_PAID" },
      { id: 103, status: "PARTLY_PAID" },
      { id: 104, status: "SENT" },
    ];
  } };
  const st = await syncPayments(db, reader, 100);
  assertEquals(paths, ["/invoices/101,102,103,104,105"]);
  assertEquals(marked, [{ id: 1, ref: "101", date: "2026-12-16", st: "PAID" }, { id: 2, ref: "102", date: null, st: "MARKED_PAID" }]);
  assertEquals(st, { checked: 5, paid: 1, already_paid: 1, open: 1, partly_paid: 1, invalidated: 0, missing: 1, errors: 0 });
});

Deno.test("maksusynkronointi: Procountor-virhe ei merkitse mitään", async () => {
  let calls = 0;
  const db = { candidates: async () => [{ id: 1, provider_ref: "101" }], markPaid: async () => { calls++; return { result: "paid" }; } };
  const st = await syncPayments(db, { call: async () => { throw new Error("500"); } });
  assertEquals(calls, 0);
  assertEquals(st.errors, 1);
});
