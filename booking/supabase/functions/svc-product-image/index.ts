// Edge Function svc-product-image. verify_jwt = false (config.toml).
// Tunnistus: otsikko x-bot-key (sha256 vs SVC_PRODUCT_IMAGE_KEY_SHA256 ja/tai botgw catalog.images).
// Salaisuudet vain Edge-ympäristössä. Avainta ei kirjoiteta lokeihin.
// SVC_PRODUCT_IMAGE_DISABLED=1 → 503.
import { createClient } from "npm:@supabase/supabase-js@2";
import { createHandler, fetchUrlSafe, type ImageDeps, type ProductInfo } from "./core.ts";

const url = Deno.env.get("SUPABASE_URL");
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const supa = url && serviceKey
  ? createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

function disabled(): boolean {
  const v = (Deno.env.get("SVC_PRODUCT_IMAGE_DISABLED") ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes" || !supa;
}

function envHash(): string | null {
  const v = (Deno.env.get("SVC_PRODUCT_IMAGE_KEY_SHA256") ?? "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(v) ? v : null;
}

async function lookupProduct(id: number): Promise<ProductInfo | null> {
  if (!supa) return null;
  try {
    const kb = await supa.schema("kb").from("products").select("id,name,category").eq("id", id).maybeSingle();
    if (!kb.error && kb.data) {
      return { id: Number(kb.data.id), name: String(kb.data.name ?? ""), category: String(kb.data.category ?? "") };
    }
  } catch { /* skeemaa ei ehkä ole API:ssa */ }
  const { data, error } = await supa.schema("booking").rpc("svc_list_event_products", {
    p_product_id: id,
    p_include_past: true,
    p_include_inactive: true,
  });
  if (error || data == null) return null;
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) return null;
  return { id: Number(row.product_id ?? id), name: String(row.name ?? ""), category: "event" };
}

async function lookupBotClient(keyHash: string) {
  if (!supa) return null;
  try {
    const { data, error } = await supa.schema("botgw").from("bot_clients")
      .select("name,scopes,active")
      .eq("key_hash", keyHash)
      .maybeSingle();
    if (error || !data) return null;
    return { name: String(data.name ?? ""), scopes: (data.scopes ?? []) as string[], active: !!data.active };
  } catch {
    return null;
  }
}

const deps: ImageDeps = {
  disabled,
  envHash,
  lookupProduct,
  lookupBotClient,
  fetchUrl: (u) => fetchUrlSafe(u),
  upload: async (path, bytes, contentType) => {
    if (!supa) return { ok: false, error: "not_configured" };
    const { error } = await supa.storage.from("product-images").upload(path, bytes, {
      contentType,
      upsert: false,
      cacheControl: "31536000",
    });
    return error ? { ok: false, error: "upload_failed" } : { ok: true };
  },
  remove: async (path) => {
    if (!supa) return;
    await supa.storage.from("product-images").remove([path]);
  },
  rpcSetImage: async (args) => {
    if (!supa) return { data: null, error: { message: "not_configured" } };
    const { data, error } = await supa.schema("booking").rpc("svc_set_event_image", args);
    return {
      data: data && typeof data === "object" ? data as Record<string, unknown> : null,
      error: error ? { code: error.code, message: error.message, details: (error as { details?: string }).details } : null,
    };
  },
};

Deno.serve(createHandler(deps));
