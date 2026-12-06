// booking_386: pg_cron (tai manuaalinen POST) + x-sync-secret. Lukee requested-hyvitykset ja kutsuu olemassa olevia käsittelijöitä.
import { createClient } from "npm:@supabase/supabase-js@2";
import { handle, type DispatchDb } from "./handler.ts";
import type { RefundRow } from "./logic.ts";

const sb = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

function realDb(): DispatchDb {
  const client = sb();
  const bk = client.schema("booking");
  const readMode = async (key: string) => {
    const { data } = await bk.from("integration_config").select("mode").eq("key", key).maybeSingle();
    const m = data?.mode;
    return m === "test" || m === "live" ? m : "off";
  };
  return {
    rpc: (fn, args) => bk.rpc(fn, args ?? {}),
    mode: (provider) => readMode(provider === "visma_pay" ? "visma_pay" : "montonio"),
    listRequested: async () => {
      const { data, error } = await bk.from("refunds")
        .select("id,status,provider,created_by,reason")
        .eq("status", "requested")
        .in("provider", ["montonio", "visma_pay"])
        .is("created_by", null);
      if (error) throw new Error(error.message);
      return (data || []) as RefundRow[];
    },
  };
}

Deno.serve(async (req) => {
  try { return await handle(req, { db: realDb(), env: Deno.env, fetch: (u, i) => fetch(u, i) }); }
  catch (e) {
    console.error("refund-dispatch", (e as Error).message);
    return new Response(JSON.stringify({ ok: false, error: "internal_error" }), { status: 500, headers: { "content-type": "application/json" } });
  }
});
