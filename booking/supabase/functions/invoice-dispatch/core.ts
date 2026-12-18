// KOO-48: hyvityslaskut (credit) välitetään Procountoriin (ks. prepareCredit).
// invoice-dispatch: jonon rivin välitys. dry_run ei kutsu Procountoria.
// live (booking.settings.invoice_dispatch_mode = 'live'): lasku välitetään Procountoriin samalla
// deliverInvoice-polulla kuin procountor-sync (accounting_exports pitää kirjaa vaiheesta, joten
// uusi yritys ei luo toista laskua, kun Procountorin laskun id on jo tallessa).
// Lisäksi procountor-asetuksen (integration_config.procountor) tilan pitää olla live ja PROCOUNTOR_*-salaisuuksien olemassa,
// muuten tulos on dry_run (procountor_invoice_reserve). KOO-42.
import type { NormalizedInvoice as SharedInvoice } from "../_shared/invoice_provider.ts";
import { deliverInvoice, type Db } from "../procountor-sync/handler.ts";
import type { NormalizedInvoice as PcInvoice } from "../procountor-sync/invoice.ts";
import type { ProcountorClient } from "../procountor-sync/client.ts";

export type DispatchOutcome = { status: "sent" | "dry_run" | "failed"; error: string | null; provider_ref: string | null } | null;

type Normalized = SharedInvoice & {
  kind?: string | null;
  customer: SharedInvoice["customer"] & { street?: string | null; zip?: string | null; city?: string | null; country?: string | null };
  dispatch_channel?: string | null;
};

/** Tämän päivän päivämäärä Suomessa (vvvv-kk-pp). */
export function helsinkiToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const s = (v: unknown) => (v == null ? "" : String(v).trim());

/** booking.invoice_normalized → procountor-sync-muoto (osoite objektina, tyhjät kentät pois). */
export function toProcountorInvoice(inv: Normalized): PcInvoice {
  const c = inv?.customer ?? ({} as Normalized["customer"]);
  const opt = (v: unknown) => (s(v) ? s(v) : undefined);
  const lines = (inv?.lines ?? []).map((l) => ({
    description: s(l.description),
    quantity: Number(l.quantity),
    unit: opt(l.unit),
    unit_price_net: Number(l.unit_price_net),
    unit_price_gross: l.unit_price_gross == null ? null : Number(l.unit_price_gross),
    price_basis: l.price_basis ?? null,
    vat_rate: Number(l.vat_rate),
  }));
  return {
    customer: {
      name: s(c.name),
      business_id: opt(c.business_id),
      vat_id: opt(c.vat_id),
      einvoice_address: opt(c.einvoice_address),
      einvoice_operator: opt(c.einvoice_operator),
      email: opt(c.email),
      address: { street: opt(c.street), zip: opt(c.zip), city: opt(c.city), country: opt(c.country) },
    },
    number: opt(inv?.number),
    date: s(inv?.date),
    due_date: s(inv?.due_date),
    reference: opt(inv?.reference),
    currency: s(inv?.currency),
    lines,
    notes: opt(inv?.notes),
    dispatch_channel: inv?.dispatch_channel === "email" ? "email" : inv?.dispatch_channel === "einvoice" ? "einvoice" : null,
  };
}

/** Hyvityslasku: laji credit tai negatiivinen rivisumma. KOO-48: hyvitykset välitetään Procountoriin kuten laskut. */
export function isCredit(inv: Normalized): boolean {
  if (s(inv?.kind) === "credit") return true;
  const total = (inv?.lines ?? []).reduce((a, l) => a + Number(l.quantity) * Number(l.unit_price_net), 0);
  return total < 0;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function addDays(iso: string, days: number): string {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * KOO-48: hyvityslaskun Procountor-muoto.
 * - Procountorissa lasku on hyvityslasku, kun loppusumma on negatiivinen. Meidän hyvitysriveillä määrä on positiivinen ja
 *   yksikköhinta negatiivinen (kuten PDF:ssä). Jos rivin summa olisi positiivinen (määrä ja hinta samanmerkkiset), määrä
 *   käännetään negatiiviseksi, jotta hyvitys ei muutu veloituslaskuksi.
 * - Procountorin API ei tue hyvityksen linkitystä alkuperäiseen laskuun eikä Finvoice-tyyppikoodia 381; Procountor muodostaa
 *   verkkolaskun itse. Viittaus alkuperäiseen ("Hyvitys laskulle L…") on hyvityksen lisätiedoissa (additionalInformation).
 * - Eräpäivä: Procountor hylkää eräpäivän, joka on lähetyspäivä tai mennyt. Hyvityksellä ei peritä mitään, joten vanhentunut
 *   eräpäivä siirretään Procountor-aineistossa lähetyspäivää seuraavaan päivään (tietokannan eräpäivä ei muutu).
 */
export function prepareCredit(pc: PcInvoice, today: string = helsinkiToday()): PcInvoice {
  const lines = pc.lines.map((l) => {
    const q = Number(l.quantity), p = Number(l.unit_price_net);
    if (Number.isFinite(q) && Number.isFinite(p) && q < 0 && p < 0) return { ...l, quantity: Math.abs(q) };
    if (Number.isFinite(q) && Number.isFinite(p) && q * p > 0) return { ...l, quantity: -Math.abs(q) };
    return l;
  });
  let due = pc.due_date;
  if (DATE.test(due) && DATE.test(today) && due <= today) {
    due = addDays(today, 1);
    if (DATE.test(pc.date) && due < pc.date) due = addDays(pc.date, 1);
  }
  return { ...pc, lines, due_date: due };
}

/** Hyvityksen rivisumma (veroton). */
export function creditTotalNet(pc: PcInvoice): number {
  return pc.lines.reduce((a, l) => a + Number(l.quantity) * Number(l.unit_price_net), 0);
}

export function idempotencyKey(invoiceId: number): string {
  return `booking-invoice:${invoiceId}`;
}

/** Yksi jonon rivi live-tilassa. null = jätä rivi tilaan sending (toinen ajo kesken), claim palauttaa sen jonoon 15 min päästä. */
export async function dispatchLive(args: {
  row: { id: number; invoice: Normalized };
  db: Db;
  client: ProcountorClient | null;
  settings: Record<string, unknown>;
  procountorMode: string;
}): Promise<DispatchOutcome> {
  const { row } = args;
  // KOO-48: hyvityslasku välitetään Procountoriin (verkkolasku tai EMAIL-kanava) kuten veloituslasku.
  const credit = isCredit(row.invoice);
  const base = toProcountorInvoice(row.invoice);
  // Tallennettu hyvitys, jonka summa ei ole negatiivinen, on virheellinen: ei korjata arvaamalla.
  if (credit && !(creditTotalNet(base) < 0)) {
    return { status: "failed", error: "credit_not_negative: hyvityslaskun summa ei ole negatiivinen; tarkista rivit", provider_ref: null };
  }
  const invoice = credit ? prepareCredit(base) : base;
  if (credit && !(creditTotalNet(invoice) < 0)) {
    return { status: "failed", error: "credit_not_negative: hyvityslaskun summa ei ole negatiivinen; tarkista rivit", provider_ref: null };
  }
  // booking_411: Procountor hylkää laskun, jonka eräpäivä on lähetyspäivä tai mennyt (DUE_DATE_PASSED_OR_TOO_CLOSE).
  // Merkitään epäonnistuneeksi ennen Procountor-kutsua, jotta syy näkyy hallinnassa selvästi.
  const due = s(row.invoice?.due_date);
  // KOO-48: hyvityslaskun vanhentunut eräpäivä on jo siirretty prepareCredit-funktiossa.
  if (!credit && /^\d{4}-\d{2}-\d{2}$/.test(due) && due <= helsinkiToday()) {
    return { status: "failed", error: `due_date_too_close: eräpäivä ${due} on lähetyspäivä tai mennyt; korjaa eräpäivä ja yritä uudelleen`, provider_ref: null };
  }
  const forceDryRun = args.procountorMode !== "live" || !args.client;
  const out = await deliverInvoice({
    db: args.db,
    client: forceDryRun ? null : args.client,
    invoice,
    idempotencyKey: idempotencyKey(row.id),
    settings: args.settings,
    forceDryRun,
  });
  const b = out.body as Record<string, any>;
  if (b.action === "sent" || b.action === "already") {
    return { status: "sent", error: null, provider_ref: b.invoice_id != null ? String(b.invoice_id) : null };
  }
  if (b.error === "in_progress") return null;
  if (b.error === "invalid_invoice") {
    const errs = [...(b.errors ?? []), ...(b.blockers ?? [])].join(",");
    return { status: "failed", error: `invalid_invoice:${errs}`, provider_ref: null };
  }
  if (b.action === "blocked") return { status: "failed", error: String(b.reason ?? "blocked"), provider_ref: null };
  if (b.action === "dry_run" || b.status === "dry_run") {
    return { status: "dry_run", error: `dry_run:${b.reason ?? (forceDryRun ? "procountor_not_live" : "")}`, provider_ref: null };
  }
  if (b.ok === false) {
    const ref = b.invoice_id != null ? String(b.invoice_id) : null;
    return { status: "failed", error: String(b.error ?? "procountor_error").slice(0, 500), provider_ref: ref };
  }
  return { status: "failed", error: `unexpected:${String(b.action ?? b.status ?? "")}`, provider_ref: null };
}
