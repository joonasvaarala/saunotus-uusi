// bokun-webhook: receives Bókun bookings/confirmed, bookings/updated, bookings/cancelled webhooks.
// verify_jwt = false (authenticated via X-Bokun-HMAC or BOKUN_WEBHOOK_SECRET).
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleBokunWebhook, type BokunMappingLite } from "./core.ts";

Deno.serve(async (req) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const bk = sb.schema("booking");

  return await handleBokunWebhook(req, {
    webhookSecret: Deno.env.get("BOKUN_WEBHOOK_SECRET"),
    bokunSecretKey: Deno.env.get("BOKUN_SECRET_KEY"),
    db: {
      listActiveMappings: async () => {
        const r = await bk
          .from("bokun_product_mappings")
          .select("experience_id, start_time_id")
          .eq("active", true);
        if (r.error) throw new Error(r.error.message);
        return (r.data ?? []) as BokunMappingLite[];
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
    triggerSync: async (experienceId) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(`${supabaseUrl}/functions/v1/bokun-sync`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "authorization": `Bearer ${serviceRoleKey}`,
          },
          body: JSON.stringify({
            experience_id: experienceId,
            skipBookingFallback: true,
            trigger: "webhook",
          }),
          signal: controller.signal,
        });
        return { ok: res.ok, status: res.status };
      } catch (e) {
        return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) };
      } finally {
        clearTimeout(timer);
      }
    },
  });
});
