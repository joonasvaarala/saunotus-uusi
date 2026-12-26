// invoice-dispatch: lukee booking.invoices-jonon (invoice_dispatch_claim) ja välittää verkkolaskut.
// dry_run (oletus): ei verkkokutsua. live: Procountor (ks. core.ts ja docs/procountor-integraatio.md, KOO-42).
// PDF-sähköposti on erillinen send-emails-polku.
// booking_411 (KOO-45): Procountor-livessä myös sähköpostilaskut tulevat jonoon (dispatch_channel = email → EMAIL-kanava).
// action=sync_payments: maksutila Procountorista (payments.ts).
// Kutsu: POST + x-sync-secret, kuten send-emails. verify_jwt=false.
import { createClient } from "npm:@supabase/supabase-js@2";
import { providerFor, type NormalizedInvoice } from "../_shared/invoice_provider.ts";
import { apiPrefix, ProcountorClient, readCreds } from "../procountor-sync/client.ts";
import { realDb } from "../procountor-sync/handler.ts";
import { dispatchLive, type DispatchOutcome } from "./core.ts";
import { syncPayments, type Candidate } from "./payments.ts";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);
  const url = Deno.env.get("SUPABASE_URL")!;
  const sb = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const bk = sb.schema("booking");
  const ok = await bk.rpc("_cron_secret_ok_for", { p_secret: req.headers.get("x-sync-secret"), p_secret_name: "invoice_dispatch_cron_secret" });
  if (ok.error || ok.data !== true) return json({ ok: false, error: "unauthorized" }, 401);
  let payload: any = {};
  try { payload = await req.json(); } catch { payload = {}; }

  // booking_411 (KOO-45): maksutilan synkronointi Procountorista. Vain kun molemmat tilat ovat live ja tunnukset ovat olemassa.
  if (payload?.action === "sync_payments") {
    const db = realDb(createClient, Deno.env);
    const cfg = await db.config();
    const modeRow0 = await bk.from("settings").select("value").eq("key", "invoice_dispatch_mode").maybeSingle();
    const dispatchMode = typeof modeRow0.data?.value === "string" ? modeRow0.data.value : "dry_run";
    const creds0 = readCreds(Deno.env);
    if (dispatchMode !== "live" || cfg.mode !== "live" || !creds0) {
      return json({ ok: true, action: "sync_payments", skipped: "not_live", dispatch_mode: dispatchMode, procountor_mode: cfg.mode });
    }
    const settings0 = cfg.settings ?? {};
    const client0 = new ProcountorClient(creds0, settings0.environment === "prod" ? "prod" : "pts", apiPrefix(String(settings0.api_prefix ?? "")));
    const pdb = {
      candidates: async (limit: number) => {
        const r = await bk.rpc("invoice_procountor_payment_candidates", { p_limit: limit });
        if (r.error) throw new Error(r.error.message);
        return (r.data ?? []) as Candidate[];
      },
      markPaid: async (id: number, providerRef: string, paidDate: string | null, status: string) => {
        const r = await bk.rpc("invoice_procountor_mark_paid", { p_id: id, p_provider_ref: providerRef, p_paid_date: paidDate, p_procountor_status: status });
        if (r.error) throw new Error(r.error.message);
        return r.data ?? {};
      },
    };
    try {
      const stats = await syncPayments(pdb, client0, 200);
      return json({ ok: true, action: "sync_payments", ...stats });
    } catch (e) {
      return json({ ok: false, action: "sync_payments", error: String((e as Error).message ?? e).slice(0, 300) }, 500);
    }
  }

  const modeRow = await bk.from("settings").select("value").eq("key", "invoice_dispatch_mode").maybeSingle();
  const mode = typeof modeRow.data?.value === "string" ? modeRow.data.value : "dry_run";

  let live: ((row: { id: number; invoice: NormalizedInvoice }) => Promise<DispatchOutcome>) | null = null;
  if (mode === "live") {
    const db = realDb(createClient, Deno.env);
    const cfg = await db.config();
    const settings = cfg.settings ?? {};
    const creds = readCreds(Deno.env);
    const environment = settings.environment === "prod" ? "prod" : "pts";
    const client = creds ? new ProcountorClient(creds, environment, apiPrefix(String(settings.api_prefix ?? ""))) : null;
    live = (row) => dispatchLive({ row, db, client, settings, procountorMode: cfg.mode });
  }
  const provider = providerFor(mode);

  const claimed = await bk.rpc("invoice_dispatch_claim", { p_limit: 10 });
  if (claimed.error) return json({ ok: false, error: claimed.error.message }, 500);
  const rows: { id: number; invoice: NormalizedInvoice }[] = claimed.data ?? [];
  const stats = { mode, claimed: rows.length, dry_run: 0, sent: 0, failed: 0, waiting: 0 };
  for (const row of rows) {
    try {
      let result: DispatchOutcome;
      if (live) {
        result = await live(row);
      } else {
        const r = await provider.send(row.invoice);
        result = { status: r.ok ? (r.mode === "sent" ? "sent" : r.mode === "dry_run" ? "dry_run" : "failed") : "failed", error: r.error ?? null, provider_ref: r.provider_ref ?? null };
      }
      if (!result) { stats.waiting++; continue; }
      await bk.rpc("invoice_dispatch_mark", { p_id: row.id, p_status: result.status, p_error: result.error, p_provider_ref: result.provider_ref });
      stats[result.status]++;
    } catch (e) {
      await bk.rpc("invoice_dispatch_mark", { p_id: row.id, p_status: "failed", p_error: String((e as Error).message ?? e).slice(0, 500), p_provider_ref: null });
      stats.failed++;
    }
  }
  return json({ ok: true, ...stats });
});
