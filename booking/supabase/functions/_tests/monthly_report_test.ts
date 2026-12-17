// KOO-44: monthly-report-dispatch -logiikka (ei verkkoa). Ajo: deno test -A --node-modules-dir=none booking/supabase/functions/_tests/monthly_report_test.ts
import { assertEquals, assert } from "jsr:@std/assert@1";
import { run, previousMonth, PREVIEW_TO } from "../monthly-report-dispatch/core.ts";
import { buildXlsx, parseCsv } from "../monthly-report-dispatch/xlsx.ts";

const csv = (h: string) => "\uFEFF" + h + "\r\n";
function sampleData(enabled: boolean) {
  return {
    month: "2026-11", from: "2026-11-01", to: "2026-11-30", enabled,
    recipients: ["kirjanpitaja@example.test"], formats: ["xlsx", "pdf"],
    report: { period: { from: "2026-11-01", to: "2026-11-30", kind: "month" }, totals: {} },
    csv: {
      summary: csv("osio;nimi;alv_%;maara;netto;alv_eur;brutto") + "tasmaytys;myynti_brutto;;;;;12,50\r\n",
      methods: csv("maksutapa;maksuja;myynti_brutto;hyvitykset;netto"),
      transactions: csv("tosite;pvm;asiakas;tuote;maara;netto;alv_%;alv_eur;brutto;maksutapa;tila;laji"),
      vat: csv("pvm;tosite;tilaus;tyyppi;maksutapa;alv_prosentti;netto;alv_eur;brutto"),
      giftcards: csv("osio;koodi;ostaja;paketti"),
      fees: csv("palvelu;maksutapa;laji;lahde;kpl;brutto;provisio;netto"),
      johku_refunds: csv("hyvityspvm;johku_tilaus;tilaus;asiakas;summa") + "15.11.2026;J1;;\"Testi; \"\"A\"\"\";45,50\r\n",
    },
  };
}

function mkDeps(enabled: boolean, claimRes: any = { claimed: true, id: 1, attempts: 1 }) {
  const calls: any = { claims: [], marks: [], sends: [] };
  const deps = {
    data: async () => sampleData(enabled),
    claim: async (kind: string, month: string, r: string[]) => { calls.claims.push({ kind, month, r }); return claimRes; },
    mark: async (...a: unknown[]) => { calls.marks.push(a); return { ok: true }; },
    pdf: async () => new TextEncoder().encode("%PDF-1.4 test"),
    resend: { mode: "live", from: "Sipoonjoen Perinnesauna <savusauna@saunotus.fi>", apiKey: "k" },
    fetchFn: (async (url: string, init: RequestInit) => {
      calls.sends.push({ url, headers: init.headers, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: "re_123" }), { status: 200 });
    }) as unknown as typeof fetch,
    now: () => new Date("2027-01-01T05:05:00Z"),
  };
  return { deps, calls };
}

Deno.test("previousMonth käyttää Helsingin aikaa ja vuodenvaihdetta", () => {
  assertEquals(previousMonth(new Date("2027-01-01T05:05:00Z")), "2026-12");
  assertEquals(previousMonth(new Date("2026-12-31T22:30:00Z")), "2026-12"); // 1.1. klo 00.30 Helsinki
  assertEquals(previousMonth(new Date("2026-03-01T10:00:00Z")), "2026-02");
});

Deno.test("CSV-jäsennys: puolipiste ja lainausmerkit solun sisällä", () => {
  assertEquals(parseCsv("\uFEFFa;b\r\n\"x; y\";\"sa\"\"b\"\r\n"), [["a", "b"], ["x; y", `sa"b`]]);
});

Deno.test("XLSX: zip-allekirjoitus ja 7 välilehteä", () => {
  const x = buildXlsx([{ name: "Yhteenveto", csv: "a;b\r\n1;2,50\r\n" }]);
  assertEquals([x[0], x[1], x[2], x[3]], [0x50, 0x4b, 0x03, 0x04]);
  const txt = new TextDecoder().decode(x);
  assert(txt.includes("Yhteenveto"));
  assert(txt.includes("<v>2.50</v>"));
});

Deno.test("enabled=false: tiedostot tehdään, ei lähetetä", async () => {
  const { deps, calls } = mkDeps(false);
  const r = await run({ source: "cron" }, deps);
  assertEquals(r.body.mode, "dry_run");
  assertEquals(r.body.month, "2026-12");
  assertEquals(calls.sends.length, 0);
  assertEquals(calls.claims[0].kind, "monthly_dry_run");
  assertEquals((r.body.attachments as any[]).map((a) => a.filename), ["kuukausiraportti_2026-11-01_2026-11-30.xlsx", "myynti_2026-11-01_2026-11-30.pdf"].map((s) => s.replaceAll("2026-11", "2026-11")));
});

Deno.test("dryRun=true ohittaa esikatselun lähetyksen", async () => {
  const { deps, calls } = mkDeps(false);
  const r = await run({ preview: true, dryRun: true, month: "2026-11" }, deps);
  assertEquals(r.body.mode, "dry_run");
  assertEquals(calls.sends.length, 0);
});

Deno.test("enabled=true: lähetys vastaanottajille, idempotenssiavain monthly-report-VVVV-KK", async () => {
  const { deps, calls } = mkDeps(true);
  const r = await run({}, deps);
  assertEquals(r.body.mode, "sent");
  assertEquals(calls.sends.length, 1);
  assertEquals(calls.sends[0].body.to, ["kirjanpitaja@example.test"]);
  assertEquals(calls.sends[0].body.subject, "Kuukausiraportti 2026-12 – Sipoonjoen Perinnesauna");
  assertEquals((calls.sends[0].headers as any)["idempotency-key"], "monthly-report-2026-12");
  assertEquals(calls.sends[0].body.attachments.length, 2);
  assert(String(calls.sends[0].body.text).includes("Tapio"));
  assertEquals(calls.marks[0][1], "sent");
});

Deno.test("jo lähetetty kuukausi: ei uutta lähetystä", async () => {
  const { deps, calls } = mkDeps(true, { claimed: false, reason: "already_sent", resend_id: "re_old" });
  const r = await run({}, deps);
  assertEquals(r.body.reason, "already_sent");
  assertEquals(calls.sends.length, 0);
});

Deno.test("esikatselu menee vain savusaunaan, vaikka enabled=false", async () => {
  const { deps, calls } = mkDeps(false);
  const r = await run({ preview: true, month: "2026-11" }, deps);
  assertEquals(r.body.mode, "preview_sent");
  assertEquals(calls.sends[0].body.to, [PREVIEW_TO]);
  assertEquals(calls.claims[0].kind, "monthly_preview");
  const bad = await run({ preview: true, month: "2026-11", to: "kirjanpitaja@example.test" }, deps);
  assertEquals(bad.status, 400);
  assertEquals(calls.sends.length, 1);
});

Deno.test("Resend-virhe kirjataan failed-tilaan", async () => {
  const { deps, calls } = mkDeps(true);
  deps.fetchFn = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
  const r = await run({}, deps);
  assertEquals(r.status, 502);
  assertEquals(calls.marks[0][1], "failed");
});
