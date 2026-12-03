import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  MAX_BODY_BYTES,
  bookingErrCode,
  contentLengthOverLimit,
  createHandler,
  decodeBase64,
  detectImage,
  fetchUrlSafe,
  isBlockedUrl,
  parseBody,
  resolveProductLookup,
  sha256Hex,
  timingSafeEqualHex,
  type ImageDeps,
  type ProductInfo,
} from "./core.ts";

const KEY = "test-image-key-16ch";
const KEY_HASH = await sha256Hex(KEY);

function jpeg(width: number, height: number, extra = 0): Uint8Array {
  const sof = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0xff, 0xd9,
  ]);
  if (!extra) return sof;
  const out = new Uint8Array(sof.length + extra);
  out.set(sof);
  return out;
}

function gif(): Uint8Array {
  return new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00]);
}

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function makeDeps(over: Partial<ImageDeps> & { product?: ProductInfo | null } = {}) {
  const uploaded: string[] = [];
  const removed: string[] = [];
  const rpcs: unknown[] = [];
  const product: ProductInfo | null = over.product === undefined
    ? { id: 123, name: "Naisten pimeän kuun saunailta", category: "event" }
    : over.product;
  const deps: ImageDeps = {
    disabled: over.disabled ?? (() => false),
    envHash: over.envHash ?? (() => KEY_HASH),
    lookupProduct: over.lookupProduct ?? (async (id) => {
      if (!product || product.id !== id) return { ok: false, error: "not_found" };
      if (product.category !== "event") return { ok: false, error: "not_event" };
      return { ok: true, product };
    }),
    lookupBotClient: over.lookupBotClient ?? (async () => null),
    fetchUrl: over.fetchUrl ?? (async () => ({ ok: false, error: "invalid_url" })),
    upload: over.upload ?? (async (path) => {
      uploaded.push(path);
      return { ok: true };
    }),
    remove: over.remove ?? (async (path) => {
      removed.push(path);
    }),
    rpcSetImage: over.rpcSetImage ?? (async (args) => {
      rpcs.push(args);
      return {
        data: {
          ok: true,
          product_id: args.p_product_id,
          image_path: args.p_image_path,
          image_alt: args.p_image_alt,
          previous_path: null,
        },
        error: null,
      };
    }),
    ...over,
  };
  // restore overwrites after spread if spread dropped them — already applied
  return { deps, uploaded, removed, rpcs };
}

async function post(handler: (req: Request) => Promise<Response>, body: unknown, key = KEY): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers = new Headers({ "content-type": "application/json" });
  if (key) headers.set("x-bot-key", key);
  const res = await handler(new Request("https://example.test/functions/v1/svc-product-image", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() as Record<string, unknown> };
}

Deno.test("väärä avain → 401", async () => {
  const { deps } = makeDeps();
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, image_base64: toB64(jpeg(400, 250)), note: "testi" }, "wrong-key-also-16ch");
  assertEquals(r.status, 401);
  assertEquals(r.json.error, "unauthorized");
});

Deno.test("ei avainta → 401", async () => {
  const { deps } = makeDeps();
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, image_base64: toB64(jpeg(400, 250)), note: "testi" }, "");
  assertEquals(r.status, 401);
});

Deno.test("ei-event → 409 not_event", async () => {
  const { deps } = makeDeps({ product: { id: 10, name: "Yleinen vuoro", category: "public_sauna" } });
  const h = createHandler(deps);
  const r = await post(h, { product_id: 10, image_base64: toB64(jpeg(400, 250)), note: "testi" });
  assertEquals(r.status, 409);
  assertEquals(r.json.error, "not_event");
});

Deno.test("gif → invalid_type", async () => {
  const { deps } = makeDeps();
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, image_base64: toB64(gif()), note: "testi" });
  assertEquals(r.status, 400);
  assertEquals(r.json.error, "invalid_type");
});

Deno.test("6 Mt → too_large", async () => {
  const big = new Uint8Array(6 * 1024 * 1024);
  big.set(jpeg(400, 250));
  const { deps } = makeDeps({
    fetchUrl: async () => ({ ok: false, error: "too_large" }),
  });
  // Myös suoraan: fetchUrlSafe keskeyttää, kun lukee yli 5 Mt.
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, source_url: "https://saunotus.fi/big.jpg", note: "testi" });
  assertEquals(r.status, 413);
  assertEquals(r.json.error, "too_large");
  // ja parseBody hylkää liian ison dekoodatun payloadin (raja 5 Mt)
  const mid = new Uint8Array(5 * 1024 * 1024 + 10);
  mid.set(jpeg(400, 250));
  const p = parseBody({ product_id: 123, image_base64: toB64(mid), note: "testi" });
  assertEquals(p.ok, false);
  if (!p.ok) assertEquals(p.error, "too_large");
});

Deno.test("URL http ja 127.0.0.1 hylätään", () => {
  assertEquals(isBlockedUrl("http://example.com/a.jpg"), "invalid_url");
  assertEquals(isBlockedUrl("https://127.0.0.1/a.jpg"), "invalid_url");
  assertEquals(isBlockedUrl("https://10.0.0.5/a.jpg"), "invalid_url");
  assertEquals(isBlockedUrl("https://localhost/a.jpg"), "invalid_url");
  assertEquals(isBlockedUrl("https://saunotus.fi/kuva.jpg"), null);
});

Deno.test("parseBody: http-url hylätään ennen hakua", () => {
  const r = parseBody({ product_id: 123, source_url: "http://evil.test/x", note: "n" });
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.error, "invalid_url");
  const r2 = parseBody({ product_id: 123, source_url: "https://127.0.0.1/x", note: "n" });
  assertEquals(r2.ok, false);
});

Deno.test("onnistunut jpg → polku + RPC-kutsu", async () => {
  const { deps, uploaded, rpcs } = makeDeps();
  const h = createHandler(deps);
  const bytes = jpeg(400, 250);
  const r = await post(h, {
    product_id: 123,
    image_base64: toB64(bytes),
    alt: "Naisten pimeän kuun saunailta",
    note: "Joonaksen pyyntö 30.11.",
  });
  assertEquals(r.status, 200);
  assertEquals(r.json.ok, true);
  assertEquals(r.json.product_id, 123);
  assertEquals(r.json.bytes, bytes.length);
  assertEquals(r.json.mime, "image/jpeg");
  assertEquals(r.json.width, 400);
  assertEquals(r.json.height, 250);
  assertEquals(uploaded.length, 1);
  assert(String(uploaded[0]).startsWith("products/123-"));
  assert(String(uploaded[0]).endsWith(".jpg"));
  assertEquals(rpcs.length, 1);
  const args = rpcs[0] as Record<string, unknown>;
  assertEquals(args.p_product_id, 123);
  assertEquals(args.p_image_path, uploaded[0]);
  assertEquals(args.p_actor, "Asiakaspalvelu");
  assertEquals(args.p_note, "Joonaksen pyyntö 30.11.");
});

Deno.test("RPC-virhe → objekti poistettu", async () => {
  const { deps, uploaded, removed } = makeDeps({
    rpcSetImage: async () => ({ data: null, error: { message: "fail", details: "image_not_found" } }),
  });
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, image_base64: toB64(jpeg(400, 250)), note: "testi" });
  assertEquals(r.json.ok, false);
  assertEquals(uploaded.length, 1);
  assertEquals(removed, uploaded);
});

Deno.test("disabled → 503", async () => {
  const { deps } = makeDeps({ disabled: () => true });
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, image_base64: toB64(jpeg(400, 250)), note: "testi" });
  assertEquals(r.status, 503);
  assertEquals(r.json.error, "disabled");
});

Deno.test("dry_run ei lataa eikä kutsu RPC:tä", async () => {
  const { deps, uploaded, rpcs } = makeDeps();
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, image_base64: toB64(jpeg(800, 500)), note: "testi", dry_run: true });
  assertEquals(r.status, 200);
  assertEquals(r.json.dry_run, true);
  assertEquals(r.json.width, 800);
  assertEquals(uploaded.length, 0);
  assertEquals(rpcs.length, 0);
});

Deno.test("liian pieni kuva → too_small", async () => {
  const { deps } = makeDeps();
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, image_base64: toB64(jpeg(100, 100)), note: "testi" });
  assertEquals(r.json.error, "too_small");
});

Deno.test("detectImage jpeg ja gif", () => {
  const j = detectImage(jpeg(1024, 1024));
  assert(!("error" in j));
  if (!("error" in j)) {
    assertEquals(j.mime, "image/jpeg");
    assertEquals(j.width, 1024);
    assertEquals(j.height, 1024);
  }
  const g = detectImage(gif());
  assert("error" in g);
  if ("error" in g) assertEquals(g.error, "invalid_type");
});

Deno.test("source_url onnistuu fetchUrl-mocksilla", async () => {
  const bytes = jpeg(400, 260);
  const { deps, uploaded } = makeDeps({
    fetchUrl: async (u) => u === "https://saunotus.fi/ok.jpg" ? { ok: true, bytes } : { ok: false, error: "invalid_url" },
  });
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, source_url: "https://saunotus.fi/ok.jpg", note: "testi" });
  assertEquals(r.status, 200);
  assertEquals(uploaded.length, 1);
});

Deno.test("fetchUrlSafe hylkää uudelleenohjauksen localhostiin", async () => {
  const fakeFetch = ((url: string | URL) => {
    const u = String(url);
    if (u === "https://saunotus.fi/go") {
      return Promise.resolve(new Response(null, { status: 302, headers: { location: "https://127.0.0.1/x" } }));
    }
    return Promise.resolve(new Response("no", { status: 200 }));
  }) as typeof fetch;
  const r = await fetchUrlSafe("https://saunotus.fi/go", fakeFetch);
  assertEquals(r.ok, false);
  if (!r.ok) assertEquals(r.error, "invalid_url");
});

Deno.test("timingSafeEqualHex ja sha256", async () => {
  const h = await sha256Hex("abc");
  assertEquals(h.length, 64);
  assert(timingSafeEqualHex(h, h.toUpperCase()));
  assert(!timingSafeEqualHex(h, "0".repeat(64)));
});

Deno.test("decodeBase64 hylkää roskan", () => {
  assertEquals(decodeBase64("@@@"), null);
  assert(decodeBase64(toB64(new Uint8Array([1, 2, 3]))) instanceof Uint8Array);
});

Deno.test("botgw-scope catalog.images hyväksyy ilman ympäristötiivistettä", async () => {
  const { deps } = makeDeps({
    envHash: () => null,
    lookupBotClient: async () => ({ name: "Asiakaspalvelu", scopes: ["catalog.images"], active: true }),
  });
  const h = createHandler(deps);
  const r = await post(h, { product_id: 123, image_base64: toB64(jpeg(400, 250)), note: "testi" });
  assertEquals(r.status, 200);
  assertEquals(r.json.ok, true);
});

Deno.test("puuttuva tuote → 404 not_found", async () => {
  const { deps } = makeDeps({ product: { id: 123, name: "Naisten pimeän kuun saunailta", category: "event" } });
  const h = createHandler(deps);
  const r = await post(h, { product_id: 999999, image_base64: toB64(jpeg(400, 250)), note: "testi" });
  assertEquals(r.status, 404);
  assertEquals(r.json.error, "not_found");
});

Deno.test("resolveProductLookup erottaa not_event ja not_found", () => {
  const ev = { id: 123, name: "Tapahtuma", category: "event" };
  const hoit = { id: 10, name: "Saunahoito", category: "treatment" };
  const a = resolveProductLookup(10, hoit, "unavailable");
  assertEquals(a.ok, false);
  if (!a.ok) assertEquals(a.error, "not_event");
  const b = resolveProductLookup(10, null, "unavailable");
  assertEquals(b.ok, false);
  if (!b.ok) assertEquals(b.error, "not_found");
  const c = resolveProductLookup(10, "unavailable", { error: { details: "not_event", message: "Tuote ei ole tapahtuma" } });
  assertEquals(c.ok, false);
  if (!c.ok) assertEquals(c.error, "not_event");
  const d = resolveProductLookup(999, "unavailable", { error: { details: "not_found", message: "Tuotetta ei löydy" } });
  assertEquals(d.ok, false);
  if (!d.ok) assertEquals(d.error, "not_found");
  const e = resolveProductLookup(123, "unavailable", { product: ev });
  assertEquals(e.ok, true);
  // apu ei luokitellut (ei saatavilla): listaus voi palauttaa tapahtuman, ei peitä not_eventiä
  const f = resolveProductLookup(10, "unavailable", { error: { details: "not_event" } }, ev);
  assertEquals(f.ok, false);
  if (!f.ok) assertEquals(f.error, "not_event");
});

Deno.test("bookingErrCode lukee detail-kentän", () => {
  assertEquals(bookingErrCode({ details: "not_event", message: "Tuote ei ole tapahtuma" }), "not_event");
  assertEquals(bookingErrCode({ details: "not_found" }), "not_found");
  assertEquals(bookingErrCode(null), null);
});

function hangingBodyRequest(headers: Record<string, string>): Request {
  const stream = new ReadableStream({
    pull() {
      // ei koskaan evätä dataa — testi kaatuu aikakatkoon, jos handler lukee rungon
    },
  });
  return new Request("https://example.test/functions/v1/svc-product-image", {
    method: "POST",
    headers: new Headers({ "content-type": "application/json", ...headers }),
    body: stream,
  });
}

async function withTimeout(p: Promise<Response>, ms: number): Promise<Response> {
  let to: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => {
    to = setTimeout(() => rej(new Error(`handler roikkui yli ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    if (to !== undefined) clearTimeout(to);
  }
}

Deno.test("väärä avain + iso runko → nopea 401 ilman JSON-purkua", async () => {
  const { deps } = makeDeps();
  const h = createHandler(deps);
  // Valmis ~1.2 Mt runko (yli Edgen roikkumisrajan); JSONia ei pidä purkaa.
  const raw = '{"product_id":123,"note":"savu","image_base64":"' + "A".repeat(1_200_000) + '"}';
  const req = new Request("https://example.test/functions/v1/svc-product-image", {
    method: "POST",
    headers: new Headers({
      "content-type": "application/json",
      "x-bot-key": "wrong-key-also-16ch",
      "content-length": String(raw.length),
    }),
    body: raw,
  });
  const started = Date.now();
  const res = await withTimeout(h(req), 2000);
  const ms = Date.now() - started;
  assertEquals(res.status, 401);
  assertEquals((await res.json() as { error: string }).error, "unauthorized");
  assert(ms < 2000, `kesti ${ms} ms`);
});

Deno.test("Content-Length yli rajan → nopea 413 ilman rungon lukua", async () => {
  const { deps } = makeDeps();
  const h = createHandler(deps);
  const req = hangingBodyRequest({
    "x-bot-key": KEY,
    "content-length": String(MAX_BODY_BYTES + 1),
  });
  const res = await withTimeout(h(req), 1000);
  assertEquals(res.status, 413);
  assertEquals((await res.json() as { error: string }).error, "payload_too_large");
  const fake = new Request("https://example.test/", {
    method: "POST",
    headers: { "content-length": String(MAX_BODY_BYTES + 1) },
    body: "x",
  });
  assertEquals(contentLengthOverLimit(fake), true);
  const ok = new Request("https://example.test/", {
    method: "POST",
    headers: { "content-length": "100" },
    body: "x",
  });
  assertEquals(contentLengthOverLimit(ok), false);
});
