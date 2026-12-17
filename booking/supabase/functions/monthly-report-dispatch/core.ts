// monthly-report-dispatch (KOO-44): kuukausiraportti kirjanpitäjälle XLSX-taulukkona ja PDF:nä.
// Puhdas logiikka (riippuvuudet annetaan), jotta sen voi testata ilman verkkoa.
import { buildXlsx, parseCsv } from "./xlsx.ts";

export const PREVIEW_TO = "savusauna@saunotus.fi";

export interface Deps {
  data: (month: string) => Promise<any>;
  claim: (kind: string, month: string, recipients: string[]) => Promise<any>;
  mark: (id: number, status: string, resendId: string | null, error: string | null, attachments: unknown) => Promise<any>;
  pdf: (report: any) => Promise<Uint8Array>;
  resend: { mode: string; from: string; replyTo?: string; apiKey?: string };
  fetchFn: typeof fetch;
  now: () => Date;
}

export interface Req { dryRun?: boolean; preview?: boolean; month?: string; to?: string; source?: string }

export function previousMonth(now: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki", year: "numeric", month: "2-digit" }).format(now);
  let [y, m] = p.split("-").map(Number);
  m -= 1;
  if (m === 0) { m = 12; y -= 1; }
  return `${y}-${String(m).padStart(2, "0")}`;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function b64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}

async function sha256(u8: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", u8 as BufferSource));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SHEETS: [string, string][] = [
  ["summary", "Yhteenveto"], ["methods", "Maksutavat"], ["transactions", "Tapahtumat"], ["vat", "ALV-tositteet"],
  ["giftcards", "Lahjakortit"], ["fees", "Maksuvälittäjän provisiot"], ["johku_refunds", "Johku-hyvitykset"],
];

// KOO-44 korjaus 5: provisiovälilehti jätetään pois, jos yhdellekään riville ei ole kirjattu provisiota (kaikki rivit "puuttuu" tai ei rivejä).
export function feesRecorded(feesCsv: string): boolean {
  const rows = parseCsv(String(feesCsv ?? "")).filter((r) => r.some((c) => c.trim() !== ""));
  const data = rows.slice(1);
  return data.some((r) => (r[3] ?? "").trim() !== "puuttuu" || (r[6] ?? "").trim() !== "");
}

export async function buildAttachments(d: any, pdf: (r: any) => Promise<Uint8Array>, formats: string[]) {
  const from = String(d.from), to = String(d.to);
  const out: { filename: string; bytes: Uint8Array; content_type: string }[] = [];
  if (formats.includes("xlsx")) {
    const sheets = SHEETS.filter(([k]) => k !== "fees" || feesRecorded(String(d.csv?.fees ?? ""))).map(([k, name]) => ({ name, csv: String(d.csv?.[k] ?? "") }));
    out.push({ filename: `kuukausiraportti_${from}_${to}.xlsx`, bytes: buildXlsx(sheets), content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  if (formats.includes("pdf")) {
    out.push({ filename: `myynti_${from}_${to}.pdf`, bytes: await pdf(d.report), content_type: "application/pdf" });
  }
  return out;
}

export function mailText(month: string, preview: boolean, feesSheet = true): { subject: string; text: string } {
  const subject = `${preview ? "ESIKATSELU: " : ""}Kuukausiraportti ${month} – Sipoonjoen Perinnesauna`;
  const text = [
    "Hei,", "",
    `Liitteenä kuukausiraportti ${month}: taulukko (XLSX, välilehdet Yhteenveto, Maksutavat, Tapahtumat, ALV-tositteet, Lahjakortit, ${feesSheet ? "Maksuvälittäjän provisiot ja " : ""}Johku-hyvitykset) sekä kuukausiraportti PDF-muodossa.`,
    ...(preview ? ["", "Tämä on esikatselu, jota ei ole lähetetty kirjanpitäjälle."] : []),
    "", "Ystävällisin terveisin", "Tapio", "Sipoonjoen Perinnesauna",
  ].join("\n");
  return { subject, text };
}

export async function run(req: Req, deps: Deps): Promise<{ status: number; body: Record<string, unknown> }> {
  const preview = req.preview === true;
  const month = req.month ? String(req.month) : previousMonth(deps.now());
  if (!MONTH_RE.test(month)) return { status: 400, body: { ok: false, error: "month muodossa YYYY-MM" } };
  if (preview && req.month == null) return { status: 400, body: { ok: false, error: "esikatselu vaatii month-arvon" } };
  if (preview && req.to && String(req.to).toLowerCase() !== PREVIEW_TO) {
    return { status: 400, body: { ok: false, error: `esikatselu lähetetään vain osoitteeseen ${PREVIEW_TO}` } };
  }

  const d = await deps.data(month);
  const formats: string[] = Array.isArray(d.formats) && d.formats.length ? d.formats.map(String) : ["xlsx", "pdf"];
  const atts = await buildAttachments(d, deps.pdf, formats);
  const attInfo = [];
  for (const a of atts) attInfo.push({ filename: a.filename, bytes: a.bytes.length, sha256: await sha256(a.bytes), content_type: a.content_type });

  const enabled = d.enabled === true;
  const dry = req.dryRun === true || (!preview && !enabled);
  const recipients: string[] = preview
    ? [PREVIEW_TO]
    : (Array.isArray(d.recipients) ? d.recipients.map((x: unknown) => String(x).trim().toLowerCase()).filter((x: string) => EMAIL_RE.test(x)) : []);

  const files = dry || req.dryRun === true ? atts.map((a) => ({ filename: a.filename, content_base64: b64(a.bytes) })) : undefined;

  if (dry) {
    const c = await deps.claim("monthly_dry_run", month, recipients);
    if (c?.id) await deps.mark(c.id, "dry_run", null, enabled ? "dryRun" : "disabled", attInfo);
    return { status: 200, body: { ok: true, mode: "dry_run", reason: req.dryRun === true ? "dryRun" : "disabled", month, enabled, recipients, attachments: attInfo, files } };
  }
  if (!recipients.length) return { status: 200, body: { ok: false, mode: "skipped", reason: "no_recipients", month } };
  if (deps.resend.mode !== "live" || !deps.resend.apiKey) {
    return { status: 200, body: { ok: false, mode: "skipped", reason: "resend_not_live", month } };
  }

  const kind = preview ? "monthly_preview" : "monthly";
  const c = await deps.claim(kind, month, recipients);
  if (!c?.claimed) return { status: 200, body: { ok: true, mode: "skipped", reason: c?.reason ?? "not_claimed", month, resend_id: c?.resend_id ?? null } };

  const { subject, text } = mailText(month, preview, feesRecorded(String(d.csv?.fees ?? "")));
  const idem = preview ? `monthly-report-preview-${month}-a${c.attempts ?? 1}` : `monthly-report-${month}`;
  try {
    const res = await deps.fetchFn("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${deps.resend.apiKey}`, "content-type": "application/json", "idempotency-key": idem },
      body: JSON.stringify({
        from: deps.resend.from, to: recipients, subject, text,
        ...(deps.resend.replyTo ? { reply_to: deps.resend.replyTo } : {}),
        attachments: atts.map((a) => ({ filename: a.filename, content: b64(a.bytes) })),
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`resend ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
    await deps.mark(c.id, "sent", body.id ?? null, null, attInfo);
    return { status: 200, body: { ok: true, mode: preview ? "preview_sent" : "sent", month, recipients, resend_id: body.id ?? null, attachments: attInfo } };
  } catch (e) {
    const msg = String((e as Error).message ?? e).slice(0, 500);
    await deps.mark(c.id, "failed", null, msg, attInfo);
    return { status: 502, body: { ok: false, mode: "failed", month, error: msg } };
  }
}
