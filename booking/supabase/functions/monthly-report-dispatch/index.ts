// monthly-report-dispatch (KOO-44): pg_cron booking_monthly_report kutsuu POST + x-sync-secret (booking._cron_secret_ok), verify_jwt=false.
// Tekee edellisen kuukauden raportin (XLSX + PDF) ja lähettää sen Resendillä asetuksen reports.monthly_email_recipients vastaanottajille,
// kun reports.monthly_email_enabled = true. Muuten (tai dryRun=true) vain tekee tiedostot eikä lähetä.
// Esikatselu: {"preview":true,"month":"YYYY-MM"} lähettää vain osoitteeseen savusauna@saunotus.fi.
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildReportPdf, REPORT_PDF_TEXTS } from "../_shared/report_pdf.ts";
import { fetchSiteTexts, makeT } from "../_shared/site_texts.ts";
import { run, type Req } from "./core.ts";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const bk = sb.schema("booking");
  const ok = await bk.rpc("_cron_secret_ok_for", { p_secret: req.headers.get("x-sync-secret"), p_secret_name: "monthly_report_cron_secret" });
  if (ok.error || ok.data !== true) return json({ ok: false, error: "unauthorized" }, 401);
  let body: Req = {};
  try { body = await req.json(); } catch { /* tyhjä runko = cron */ }
  if (!body || typeof body !== "object") body = {};

  const cfg = await bk.from("integration_config").select("mode,settings").eq("key", "resend").maybeSingle();
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const r = await bk.rpc(fn, args);
    if (r.error) throw new Error(`${fn}: ${r.error.message}`);
    return r.data;
  };
  try {
    const out = await run(body, {
      data: (m) => rpc("svc_monthly_report_data", { p_month: m }),
      claim: (kind, m, rcpt) => rpc("svc_monthly_report_claim", { p_kind: kind, p_month: m, p_recipients: rcpt }),
      mark: (id, status, rid, err, att) => rpc("svc_monthly_report_mark", { p_id: id, p_status: status, p_resend_id: rid, p_error: err, p_attachments: att }),
      pdf: async (report) => {
        const st = await fetchSiteTexts({ url: Deno.env.get("SUPABASE_URL"), anonKey: Deno.env.get("SUPABASE_ANON_KEY"), prefixes: ["ui.admin.reports.", "ui.admin.giftcards.vat_"] });
        return await buildReportPdf(report, "month", "fi", makeT(REPORT_PDF_TEXTS, st?.rows, st?.settings));
      },
      resend: {
        mode: cfg.data?.mode ?? "off",
        from: cfg.data?.settings?.from ?? "Sipoonjoen Perinnesauna <savusauna@saunotus.fi>",
        replyTo: cfg.data?.settings?.reply_to,
        apiKey: Deno.env.get("RESEND_API_KEY"),
      },
      fetchFn: fetch,
      now: () => new Date(),
    });
    return json(out.body, out.status);
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message ?? e).slice(0, 500) }, 500);
  }
});
