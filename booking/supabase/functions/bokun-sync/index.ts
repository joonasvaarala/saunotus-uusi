// bokun-sync: syncs availability to Bókun v2.0 AVAILABILITY_RULES and runs booking-search fallback.
// verify_jwt = false (authenticated via exact SUPABASE_SERVICE_ROLE_KEY Bearer OR x-sync-secret).
import { createClient } from "npm:@supabase/supabase-js@2";
import { readBokunCredentials, type AvailabilityRow } from "../_shared/bokun.ts";
import {
  authorizeBokunSync,
  runBokunSync,
  type BokunProductMapping,
  type CloseoutSyncUpsertRow,
  type SyncParams,
} from "./core.ts";

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), {
    status,
    headers: { "content-type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const bk = sb.schema("booking");

  const authorized = await authorizeBokunSync(req, {
    serviceRoleKey,
    checkCronSecret: async (secret) => {
      const r = await bk.rpc("_cron_secret_ok", { p_secret: secret });
      return !r.error && r.data === true;
    },
  });
  if (!authorized) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  let body: SyncParams = {};
  try {
    const txt = await req.text();
    if (txt.trim()) body = JSON.parse(txt);
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  const credentials = readBokunCredentials((k) => Deno.env.get(k));
  if (!credentials) {
    return json({ ok: true, skipped: "missing_bokun_credentials" }, 200);
  }

  try {
    const result = await runBokunSync(body, {
      credentials,
      db: {
        listActiveMappings: async () => {
          const r = await bk
            .from("bokun_product_mappings")
            .select("experience_id, start_time_id, weekdays, active")
            .eq("active", true);
          if (r.error) throw new Error(r.error.message);
          return (r.data ?? []) as BokunProductMapping[];
        },
        computeAvailability: async (from, to) => {
          const r = await bk.rpc("svc_bokun_compute_availability", { p_from: from, p_to: to });
          if (r.error) throw new Error(r.error.message);
          return (r.data ?? []) as AvailabilityRow[];
        },
        upsertCloseoutSync: async (rows: CloseoutSyncUpsertRow[]) => {
          const CHUNK = 200;
          for (let i = 0; i < rows.length; i += CHUNK) {
            const slice = rows.slice(i, i + CHUNK);
            const r = await bk
              .from("bokun_closeout_sync")
              .upsert(slice, { onConflict: "experience_id,start_time_id,slot_date" });
            if (r.error) throw new Error(r.error.message);
          }
        },
        upsertBooking: async (params) => {
          const r = await bk.rpc("svc_bokun_upsert_booking", params);
          if (r.error) throw new Error(r.error.message);
          return r.data;
        },
        cancelBooking: async (params) => {
          const r = await bk.rpc("svc_bokun_cancel_booking", params);
          if (r.error) throw new Error(r.error.message);
          return r.data;
        },
      },
    });
    return json(result, result.ok === false ? 502 : 200);
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }, 500);
  }
});
