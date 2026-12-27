// KOO-48: hyvityslaskut Procountoriin (verkkolasku ja EMAIL-kanava). Ei verkkoa.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { creditTotalNet, dispatchLive, helsinkiToday, prepareCredit, toProcountorInvoice } from "./core.ts";
import { buildProcountorInvoice } from "../procountor-sync/invoice.ts";
import { ProcountorClient, readCreds, type Env } from "../procountor-sync/client.ts";
import type { Db } from "../procountor-sync/handler.ts";

const env: Env = { get: (k) => ({ PROCOUNTOR_CLIENT_ID: "c", PROCOUNTOR_CLIENT_SECRET: "s", PROCOUNTOR_API_KEY: "k", PROCOUNTOR_REDIRECT_URI: "https://example.test/" } as Record<string, string>)[k] };
const SETTINGS = { vat_status: "12", bank_account: "FI2112345600000785", environment: "prod" };
const OPTS = { vatStatus: "12", bankAccount: "FI2112345600000785" };
const plus = (days: number) => helsinkiToday(new Date(Date.now() + days * 86400000));

// L000005-tyyppinen hyvitys: määrä positiivinen, yksikköhinta negatiivinen, nettohinnat.
const credit = (over: Record<string, unknown> = {}) => ({
  customer: {
    name: "Posti Oy", business_id: "2345678-0", email: "lasku@example.test",
    einvoice_address: "003723456780", einvoice_operator: "003723327487",
    street: "Katu 1", zip: "00100", city: "Helsinki", country: "FI",
  },
  kind: "credit", number: "L000005", date: plus(-20), due_date: plus(-6), reference: "55", currency: "EUR",
  lines: [
    { description: "Oma savusaunavuoro", quantity: 1, unit: "kpl", unit_price_net: -199.2, unit_price_gross: null, price_basis: "net", vat_rate: 25.5 },
    { description: "Saunavihta", quantity: 2, unit: "kpl", unit_price_net: -10.36, unit_price_gross: null, price_basis: "net", vat_rate: 25.5 },
  ],
  notes: "Hyvitys laskulle L000003",
  dispatch_channel: "einvoice",
  ...over,
});

function fakeDb(reserve: Record<string, unknown>) {
  const reserves: any[] = [];
  const db: Db = {
    cronOk: async () => true,
    config: async () => ({ mode: "live", settings: SETTINGS }),
    dailyPrepare: async () => { throw new Error("daily"); },
    invoiceReserve: async (a) => { reserves.push(a); return reserve; },
    mark: async () => ({ ok: true }),
  };
  return { db, reserves };
}
function mock() {
  const calls: { method: string; path: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    calls.push({ method: init?.method ?? "GET", path: u.pathname });
    const key = (init?.method ?? "GET") + " " + u.pathname;
    const json = key === "POST /api/oauth/token" ? { access_token: "t", expires_in: 3600 }
      : key === "GET /supported/api/businesspartners" ? { results: [{ id: 77 }] }
      : key === "POST /supported/api/invoices" ? { id: 5001 } : {};
    return new Response(JSON.stringify(json), { status: 200 });
  };
  return { f, calls };
}
const client = (f: any) => new ProcountorClient(readCreds(env)!, "prod", "/supported/api", f, () => 0);

Deno.test("prepareCredit: vanhentunut eräpäivä → huomenna, rivit ennallaan (negatiivinen hinta)", () => {
  const pc = prepareCredit(toProcountorInvoice(credit({ due_date: "2026-12-10" }) as any), "2026-12-18");
  assertEquals(pc.due_date, "2026-12-19");
  assertEquals(pc.lines.map((l) => [l.quantity, l.unit_price_net]), [[1, -199.2], [2, -10.36]]);
  assert(creditTotalNet(pc) < 0);
});

Deno.test("prepareCredit: tuleva eräpäivä säilyy", () => {
  const pc = prepareCredit(toProcountorInvoice(credit({ due_date: "2026-12-30" }) as any), "2026-12-18");
  assertEquals(pc.due_date, "2026-12-30");
});

Deno.test("prepareCredit: positiivinen rivisumma käännetään negatiiviseksi määräksi; molemmat negatiiviset → määrä positiiviseksi", () => {
  const a = prepareCredit(toProcountorInvoice(credit({ lines: [{ description: "x", quantity: 3, unit: "kpl", unit_price_net: 10, vat_rate: 25.5 }] }) as any));
  assertEquals([a.lines[0].quantity, a.lines[0].unit_price_net], [-3, 10]);
  const b = prepareCredit(toProcountorInvoice(credit({ lines: [{ description: "x", quantity: -3, unit: "kpl", unit_price_net: -10, vat_rate: 25.5 }] }) as any));
  assertEquals([b.lines[0].quantity, b.lines[0].unit_price_net], [3, -10]);
  const c = prepareCredit(toProcountorInvoice(credit({ lines: [{ description: "x", quantity: -3, unit: "kpl", unit_price_net: 10, vat_rate: 25.5 }] }) as any));
  assertEquals([c.lines[0].quantity, c.lines[0].unit_price_net], [-3, 10]);
});

Deno.test("hyvitys EMAIL-kanavalla: invoiceChannel EMAIL, ei verkkolaskuosoitetta, summa negatiivinen", () => {
  const pc = prepareCredit(toProcountorInvoice(credit({ dispatch_channel: "email" }) as any));
  const b = buildProcountorInvoice(pc, OPTS);
  assert(b.ok, JSON.stringify(b.errors));
  assertEquals(b.channel, "EMAIL");
  const req = b.request as any;
  assertEquals(req.counterParty.einvoiceAddress, undefined);
  assertEquals(req.originalInvoiceNumber, "L000005");
  assertEquals(req.additionalInformation, "Hyvitys laskulle L000003");
  assert(req.paymentInfo.dueDate > helsinkiToday());
  const sum = req.invoiceRows.reduce((a: number, r: any) => a + r.quantity * r.unitPrice, 0);
  assert(sum < 0);
});

Deno.test("hyvitys verkkolaskuna: ELECTRONIC_INVOICE ja laskutusosoite", () => {
  const b = buildProcountorInvoice(prepareCredit(toProcountorInvoice(credit() as any)), OPTS);
  assert(b.ok, JSON.stringify(b.errors));
  assertEquals(b.channel, "ELECTRONIC_INVOICE");
  assertEquals((b.request as any).billingAddress.city, "Helsinki");
});

Deno.test("dispatchLive: hyvitys vanhentuneella eräpäivällä lähtee (ei due_date_too_close)", async () => {
  const m = mock();
  const { db, reserves } = fakeDb({ action: "send", id: 5, status: "processing" });
  const out = await dispatchLive({ row: { id: 200, invoice: credit() as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out, { status: "sent", error: null, provider_ref: "5001" });
  assertEquals(reserves[0].key, "booking-invoice:200");
  assert(reserves[0].request.paymentInfo.dueDate > helsinkiToday());
});

Deno.test("dispatchLive: veloituslaskun vanhentunut eräpäivä hylätään edelleen", async () => {
  const { db, reserves } = fakeDb({ action: "send", id: 5 });
  const out = await dispatchLive({ row: { id: 1, invoice: credit({ kind: "debit", lines: [{ description: "x", quantity: 1, unit: "kpl", unit_price_net: 10, vat_rate: 25.5 }] }) as any }, db, client: null, settings: SETTINGS, procountorMode: "live" });
  assertEquals(out?.status, "failed");
  assert(out?.error?.startsWith("due_date_too_close"));
  assertEquals(reserves.length, 0);
});

Deno.test("dispatchLive: hyvitys, jonka summa on 0 → failed credit_not_negative", async () => {
  const { db, reserves } = fakeDb({ action: "send", id: 5 });
  const out = await dispatchLive({ row: { id: 1, invoice: credit({ lines: [
    { description: "x", quantity: 1, unit: "kpl", unit_price_net: -10, vat_rate: 25.5 },
    { description: "y", quantity: 1, unit: "kpl", unit_price_net: 10, vat_rate: 25.5 },
  ] }) as any }, db, client: null, settings: SETTINGS, procountorMode: "live" });
  assertEquals(out?.status, "failed");
  assert(out?.error?.startsWith("credit_not_negative"));
  assertEquals(reserves.length, 0);
});

Deno.test("dispatchLive: hyvitys dry_run-tilassa (procountor ei live) → dry_run, ei verkkokutsua", async () => {
  const m = mock();
  const { db, reserves } = fakeDb({ action: "dry_run", id: 5, status: "dry_run", reason: "mode_off" });
  const out = await dispatchLive({ row: { id: 2, invoice: credit() as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "off" });
  assertEquals(out?.status, "dry_run");
  assertEquals(reserves[0].forceDryRun, true);
  assertEquals(m.calls.length, 0);
});

Deno.test("dispatchLive: jo lähetetty hyvitys (already) → sent ilman verkkokutsua", async () => {
  const m = mock();
  const { db } = fakeDb({ action: "already", id: 5, invoice_id: 5001 });
  const out = await dispatchLive({ row: { id: 2, invoice: credit() as any }, db, client: client(m.f), settings: SETTINGS, procountorMode: "live" });
  assertEquals(out, { status: "sent", error: null, provider_ref: "5001" });
  assertEquals(m.calls.length, 0);
});
