// KOO-54 (alkup. booking_386): cron-lähetin kaikille tuetuille verkkohyvityksille (Montonio / Visma Pay: automaattiperuutus, botti, hallinta).
// Tunnistus: x-sync-secret + booking._cron_secret_ok (kuten send-emails). Ei uutta maksuvälittäjäintegraatiota:
// käyttää montonio_refund_claim / vismapay_refund_claim ja olemassa olevia processRefund-käsittelijöitä.
// Testeissä processMontonio / processVisma injektoidaan; oikeita maksupalvelukutsuja ei tehdä testissä.
import { pickDispatchableRefunds, type RefundRow } from "./logic.ts";

export type RpcResult = { data: any; error: any };
export type DispatchDb = {
  rpc: (fn: string, args?: Record<string, unknown>) => Promise<RpcResult>;
  mode?: (provider?: string) => Promise<string>;
  listRequested?: () => Promise<RefundRow[]>;
};
export type Env = { get: (k: string) => string | undefined };
export type Deps = {
  db: DispatchDb;
  env: Env;
  fetch?: typeof fetch;
  processMontonio?: (row: any) => Promise<{ result: string; detail?: unknown }>;
  processVisma?: (row: any) => Promise<{ result: string; detail?: unknown }>;
};

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method !== "POST") return json({ ok: false, error: "method" }, 405);
  const secret = req.headers.get("x-sync-secret");
  const auth = await deps.db.rpc("_cron_secret_ok_for", { p_secret: secret, p_secret_name: "refund_dispatch_cron_secret" });
  if (auth.error || auth.data !== true) return json({ ok: false, error: "unauthorized" }, 401);

  let rows: RefundRow[] = [];
  try {
    rows = deps.db.listRequested ? await deps.db.listRequested() : [];
  } catch (e) {
    return json({ ok: false, error: "list_failed", message: (e as Error).message }, 500);
  }
  const picked = pickDispatchableRefunds(rows);
  const processed: { refund_id: number; provider?: string; result: string; detail?: unknown }[] = [];

  for (const row of picked) {
    const provider = row.provider;
    const mode = deps.db.mode ? await deps.db.mode(provider) : "off";
    if (mode !== "test" && mode !== "live") {
      processed.push({ refund_id: row.id, provider, result: "off" });
      continue;
    }
    // claim-funktio varaa vain annetun rivin (lukitus skip locked) ja palauttaa tyhjän, jos toinen ajo on jo ottanut sen
    const claimFn = provider === "visma_pay" ? "vismapay_refund_claim" : "montonio_refund_claim";
    const { data: claim, error } = await deps.db.rpc(claimFn, { p_refund_id: row.id, p_limit: 1 });
    if (error) {
      processed.push({ refund_id: row.id, provider, result: "db_error", detail: error.message || error });
      continue;
    }
    const claimed = (claim?.claimed ?? []) as any[];
    if (!claimed.length) {
      processed.push({ refund_id: row.id, provider, result: "none" });
      continue;
    }
    for (const c of claimed) {
      try {
        const run = provider === "visma_pay"
          ? (deps.processVisma || ((r: any) => defaultVisma(r, deps)))
          : (deps.processMontonio || ((r: any) => defaultMontonio(r, deps)));
        const result = await run(c);
        processed.push({ refund_id: c.refund_id ?? row.id, provider, result: result.result, detail: result.detail });
      } catch (e) {
        processed.push({ refund_id: c.refund_id ?? row.id, provider, result: "error", detail: (e as Error).message });
      }
    }
  }
  return json({ ok: true, claimed: picked.length, processed });
}

async function defaultMontonio(row: any, deps: Deps) {
  const { processRefund } = await import("../_shared/montonio_flow.ts");
  const { PayApi, readCreds, resolveHost } = await import("../_shared/montonio.ts");
  const mode = await (deps.db.mode ? deps.db.mode("montonio") : Promise.resolve("off"));
  if (mode !== "test" && mode !== "live") return { result: "off" };
  const creds = readCreds(deps.env as any);
  const host = creds ? resolveHost(mode as "test" | "live", deps.env as any) : null;
  if (!creds || !host?.ok) return { result: "not_configured" };
  const api = new PayApi(creds.accessKey, creds.secretKey, host.base, deps.fetch as any);
  return processRefund(api, deps.db as any, row);
}

async function defaultVisma(row: any, deps: Deps) {
  const { envOf, processRefund } = await import("../_shared/vismapay_flow.ts");
  const { functionBase, readCreds, VismaApi } = await import("../_shared/vismapay.ts");
  const which = envOf(row.env);
  const creds = readCreds(deps.env as any, which);
  const notifyBase = functionBase(deps.env as any);
  if (!creds || !notifyBase) return { result: "not_configured" };
  return processRefund(new VismaApi(creds, deps.fetch as any), deps.db as any, row, `${notifyBase}/vismapay-notify`);
}
