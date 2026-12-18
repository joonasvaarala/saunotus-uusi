// invoice-dispatch live-tila (Procountor) ilman verkkoa ja ilman oikeita tunnuksia. KOO-42.
// deno test -A --no-lock --node-modules-dir=none booking/supabase/functions/invoice-dispatch/core_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { dispatchLive, idempotencyKey, isCredit, toProcountorInvoice } from "./core.ts";
import { buildProcountorInvoice } from "../procountor-sync/invoice.ts";
import { ProcountorClient, readCreds, type Env } from "../procountor-sync/client.ts";
import type { Db } from "../procountor-sync/handler.ts";

const env: Env = { get: (k) => ({ PROCOUNTOR_CLIENT_ID: "c", PROCOUNTOR_CLIENT_SECRET: "s", PROCOUNTOR_API_KEY: "k", PROCOUNTOR_REDIRECT_URI: "https://example.test/" } as Record<string, string>)[k] };
const SETTINGS = { vat_status: "12", bank_account: "FI2112345600000785", environment: "prod" };

// booking.invoice_normalized (booking_406) -muoto
const normalized = (over: Record<string, unknown> = {}) => ({
  customer: {
    name: "Havuhattu Oy", business_id: "3018112-1", vat_id: "FI30181121",
    einvoice_address: "003730181121", einvoice_operator: "003723327487", email: "lasku@example.test",
    address: "Hindsbyntie 124, 04130 Sipoo", street: "Hindsbyntie 124", zip: "04130", city: "Sipoo", country: "FI",
  },
  kind: "debit", number: "L000123", date: "2026-12-17", due_date: "2026-12-31", reference: "1232", currency: "EUR",
  lines: [{ description: "Saunavuoro", quantity: 2, unit: "kpl", unit_price_net: 39.84, unit_price_gross: 50, price_basis: "gross", vat_rate: 25.5 }],
  notes: null,
  ...over,
});

type Call = { method: string; path: string; body?: string };
function mock(routes: Record<string, () => { status?: number; json?: unknown }>) {
  const calls: Call[] = [];
  const f = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const c = { method: init?.method ?? "GET", path: u.pathname, body: init?.body == null ? undefined : String(init.body) };
    calls.push(c);
    const h = routes[`${c.method} ${c.path}`];
    if (!h) return new Response(JSON.stringify({ errors: [{ message: "no route" }] }), { status: 404 });
    const r = h();
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
  };
  return { f, calls };
}
const okRoutes = {
  "POST /api/oauth/token": () => ({ json: { access_token: "t", expires_in: 3600 } }),
  "GET /supported/api/businesspartners": () => ({ json: { results: [{ id: 77 }] } }),
  "POST /supported/api/invoices": () => ({ json: { id: 5001, ledgerReceiptId: 9 } }),
  "PUT /supported/api/invoices/5001/approve": () => ({ json: {} }),
  "PUT /supported/api/invoices/5001/send": () => ({ json: {} }),
};

function fakeDb(reserve: Record<string, unknown> | ((a: any) => Record<string, unknown>)) {
  const marks: { id: number; status: string; error: string | null; response: any }[] = [];
  const reserves: any[] = [];
  const db: Db = {
    cronOk: async () => true,
    config: async () => ({ mode: "live", settings: SETTINGS }),
    dailyPrepare: async () => { throw new Error("daily ei saa ajautua"); },
    invoiceReserve: async (a) => { reserves.push(a); return typeof reserve === "function" ? reserve(a) : reserve; },
    mark: async (id, status, error, response) => { marks.push({ id, status, error, response }); return { ok: true }; },
  };
  return { db, marks, reserves };
}
const client = (f: any) => new ProcountorClient(readCreds(env)!, "prod", "/supported/api", f, () => 0);

Deno.test("toProcountorInvoice: osoite osina, rakentaja tekee verkkolaskun laskutusosoitteella", () => {
  const pc = toProcountorInvoice(normalized() as any);
  assertEquals(pc.customer.address, { street: "Hindsbyntie 124", zip: "04130", city: "Sipoo", country: "FI" });
  const b = buildProcountorInvoice(pc, { vatStatus: "12", bankAccount: "FI21 1234 5600 0007 85" });
  assert(b.ok, JSON.stringify(b.errors));
  assertEquals(b.channel, "ELECTRONIC_INVOICE");
  assertEquals((b.request as any).billingAddress.street, "Hindsbyntie 124");
  assertEquals((b.request as any).counterParty.einvoiceAddress, { operator: "003723327487", address: "003730181121" });
  assertEquals((b.request as any).originalInvoiceNumber, "L000123");
  assertEquals((b.request as any).extraInfo.unitPricesIncludeVat, true);
  assertEquals((b.request as any).invoiceRows[0].unitPrice, 50);
  assertEquals(b.blockers, []);
});

Deno.test("vanha muoto ilman osoiteosia: virhe address, ei verkkokutsua", async () => {
  const n = normalized();
  const c = { ...(n.customer as any) }; delete c.street; delete c.zip; delete c.city;
  const m = mock(okRoutes);
  const { db, marks, reserves } = fakeDb({ action: "send", id: 1 });
  const out = await dispatchLive({ row: { id: 10, invoice: { ...n, customer: c } as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out?.status, "failed");
  assert(out?.error?.includes("address"));
  assertEquals(m.calls.length, 0);
  assertEquals(reserves.length, 0);
  assertEquals(marks.length, 0);
});

Deno.test("live: luonti, hyväksyntä ja lähetys; provider_ref = Procountorin laskun id", async () => {
  const m = mock(okRoutes);
  const { db, marks, reserves } = fakeDb({ action: "send", id: 3, status: "processing" });
  const out = await dispatchLive({ row: { id: 42, invoice: normalized() as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out, { status: "sent", error: null, provider_ref: "5001" });
  assertEquals(reserves[0].key, "booking-invoice:42");
  assertEquals(reserves[0].channel, "ELECTRONIC_INVOICE");
  assertEquals(reserves[0].forceDryRun, false);
  assertEquals(m.calls.map((c) => `${c.method} ${c.path}`), [
    "POST /api/oauth/token", "GET /supported/api/businesspartners", "POST /supported/api/invoices",
    "PUT /supported/api/invoices/5001/approve", "PUT /supported/api/invoices/5001/send",
  ]);
  const posted = JSON.parse(m.calls[2].body!);
  assertEquals(posted.partnerId, 77);
  assertEquals("status" in posted, false);
  assertEquals(marks.map((x) => x.status), ["processing", "processing", "sent"]);
  assertEquals(marks[2].response, { invoice_id: 5001, step: "sent" });
  assertEquals(idempotencyKey(42), "booking-invoice:42");
});

Deno.test("uusi yritys tallennetusta vaiheesta: ei toista POST /invoices -kutsua", async () => {
  const m = mock(okRoutes);
  const { db } = fakeDb({ action: "send", id: 3, step: "created", invoice_id: 5001 });
  const out = await dispatchLive({ row: { id: 42, invoice: normalized() as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out?.status, "sent");
  assertEquals(m.calls.filter((c) => c.method === "POST" && c.path.endsWith("/invoices")).length, 0);
  assertEquals(m.calls.filter((c) => c.path.endsWith("/approve")).length, 1);
});

Deno.test("jo lähetetty (already) → sent ilman verkkokutsua", async () => {
  const m = mock(okRoutes);
  const { db } = fakeDb({ action: "already", id: 3, invoice_id: 5001 });
  const out = await dispatchLive({ row: { id: 42, invoice: normalized() as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out, { status: "sent", error: null, provider_ref: "5001" });
  assertEquals(m.calls.length, 0);
});

Deno.test("procountor-asetus ei live tai tunnukset puuttuvat → dry_run, ei verkkokutsua", async () => {
  const m = mock(okRoutes);
  const a = fakeDb((x) => ({ action: "dry_run", id: 1, status: "dry_run", reason: x.forceDryRun ? "credentials_missing" : "mode_off" }));
  const out1 = await dispatchLive({ row: { id: 1, invoice: normalized() as any }, db: a.db, client: client(m.f), settings: SETTINGS, procountorMode: "off" });
  assertEquals(out1?.status, "dry_run");
  assertEquals(a.reserves[0].forceDryRun, true);
  const out2 = await dispatchLive({ row: { id: 1, invoice: normalized() as any }, db: a.db, client: null, settings: SETTINGS, procountorMode: "live" });
  assertEquals(out2?.status, "dry_run");
  assertEquals(m.calls.length, 0);
});

Deno.test("ALV-tila tai pankkitili puuttuu → reserve blocked → failed missing:..., ei verkkokutsua", async () => {
  const m = mock(okRoutes);
  const { db, reserves } = fakeDb({ action: "blocked", id: 1, status: "needs_review", reason: "missing:vat_status" });
  const out = await dispatchLive({ row: { id: 1, invoice: normalized() as any }, db, client: client(m.f), settings: { bank_account: "FI2112345600000785" }, procountorMode: "live" });
  assertEquals(out, { status: "failed", error: "missing:vat_status", provider_ref: null });
  assertEquals(reserves[0].blockers, ["vat_status"]);
  assertEquals(m.calls.length, 0);
});

Deno.test("toinen ajo kesken (in_progress) → null, riviä ei merkitä", async () => {
  const { db } = fakeDb({ action: "in_progress", id: 1 });
  const out = await dispatchLive({ row: { id: 1, invoice: normalized() as any }, db, client: client(mock(okRoutes).f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out, null);
});

Deno.test("5xx laskun luonnissa → failed post_unconfirmed (tarkistettava Procountorista ennen uutta yritystä)", async () => {
  const m = mock({ ...okRoutes, "POST /supported/api/invoices": () => ({ status: 503, json: {} }) });
  const { db, marks } = fakeDb({ action: "send", id: 3 });
  const out = await dispatchLive({ row: { id: 42, invoice: normalized() as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out?.status, "failed");
  assertEquals(out?.error, "post_unconfirmed");
  assertEquals(marks.at(-1)?.status, "needs_review");
  assertEquals(m.calls.filter((c) => c.method === "POST" && c.path.endsWith("/invoices")).length, 1);
});

Deno.test("KOO-48: hyvityslasku lähtee verkkolaskuna negatiivisella summalla", async () => {
  assert(isCredit(normalized({ kind: "credit" }) as any));
  assert(isCredit(normalized({ kind: null, lines: [{ description: "Hyvitys", quantity: -1, unit: "kpl", unit_price_net: 40, vat_rate: 25.5 }] }) as any));
  assert(!isCredit(normalized() as any));
  const m = mock(okRoutes);
  const { db, reserves } = fakeDb({ action: "send", id: 1 });
  const credit = normalized({
    kind: "credit", number: "L000124", notes: "Hyvitys laskulle L000123",
    lines: [{ description: "Saunavuoro", quantity: 2, unit: "kpl", unit_price_net: -39.84, unit_price_gross: -50, price_basis: "gross", vat_rate: 25.5 }],
  });
  const out = await dispatchLive({ row: { id: 9, invoice: credit as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out?.status, "sent");
  assertEquals(reserves.length, 1);
  assertEquals(reserves[0].key, "booking-invoice:9");
  const req = reserves[0].request;
  assertEquals(req.invoiceChannel, "ELECTRONIC_INVOICE");
  assertEquals(req.originalInvoiceNumber, "L000124");
  assertEquals(req.additionalInformation, "Hyvitys laskulle L000123");
  assertEquals(req.invoiceRows[0].quantity, 2);
  assertEquals(req.invoiceRows[0].unitPrice, -50);
  assert(req.invoiceRows[0].quantity * req.invoiceRows[0].unitPrice < 0);
});
