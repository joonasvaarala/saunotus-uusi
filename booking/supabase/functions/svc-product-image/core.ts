// svc-product-image: Asiakaspalvelu liittää tapahtumatuotteeseen kuvan (booking_360).
// Tunnistus: x-bot-key → sha256, vertailu Edge-salaisuuteen SVC_PRODUCT_IMAGE_KEY_SHA256
// ja/tai botgw.bot_clients (scope catalog.images). Avainta ei lokiteta eikä palauteta.
// RPC: booking.svc_set_event_image (vain service_role). Ei kirjoituksia public-skeemaan.

export const MAX_READ_BYTES = 5 * 1024 * 1024;
export const MAX_STORE_BYTES = 2 * 1024 * 1024;
export const MAX_BODY_BYTES = 7 * 1024 * 1024;
export const MIN_WIDTH = 400;
export const MIN_HEIGHT = 250;
export const MAX_SIDE = 1600;
export const FETCH_TIMEOUT_MS = 10_000;
export const MAX_REDIRECTS = 3;
export const RATE_PER_MIN = 10;
export const RATE_PER_DAY = 100;
export const MIN_KEY_CHARS = 16;
export const MAX_KEY_CHARS = 200;

export type ImageMime = "image/jpeg" | "image/png" | "image/webp";

export interface ProductInfo {
  id: number;
  name: string;
  category: string;
}

export type ProductLookupResult =
  | { ok: true; product: ProductInfo }
  | { ok: false; error: "not_found" | "not_event" | "internal_error" };

/** booking._err laittaa koodin Postgres-virheen detail-kenttään (PostgREST: details). */
export function bookingErrCode(error: RpcError | null | undefined): string | null {
  if (!error) return null;
  const detail = (error.details ?? "").trim();
  if (detail) return detail;
  const msg = (error.message ?? "").trim();
  return msg || null;
}

/**
 * Erota olemassa oleva ei-event-tuote puuttuvasta.
 * 1) kb.products (jos skeema on tarjolla),
 * 2) booking._svc_event_product (not_event / not_found),
 * 3) svc_list_event_products vain kun apu ei antanut koodia (ei peitä not_eventiä).
 */
export function resolveProductLookup(
  id: number,
  kb: ProductInfo | null | "unavailable",
  helper: { product?: ProductInfo; error?: RpcError | string } | "unavailable",
  eventList: ProductInfo | null | "unavailable" = "unavailable",
): ProductLookupResult {
  if (kb && kb !== "unavailable") {
    if (kb.category !== "event") return { ok: false, error: "not_event" };
    return { ok: true, product: kb };
  }
  if (helper !== "unavailable") {
    if (helper.product) {
      const p = helper.product;
      if (p.category && p.category !== "event") return { ok: false, error: "not_event" };
      return { ok: true, product: { ...p, category: p.category || "event" } };
    }
    const code = typeof helper.error === "string" ? helper.error : bookingErrCode(helper.error);
    if (code === "not_event") return { ok: false, error: "not_event" };
    if (code === "not_found") return { ok: false, error: "not_found" };
  }
  if (eventList && eventList !== "unavailable") {
    return { ok: true, product: { ...eventList, category: eventList.category || "event" } };
  }
  return { ok: false, error: "not_found" };
}

export function abandonBody(req: Request): void {
  // Älä kutsu body.cancel() äläkä lue runkoa. Tunnistus ja Content-Length
  // tapahtuvat ennen lukua; cancel() sai Supabase Edgessä ~1 Mt+ rungon
  // 401-vastauksen roikkumaan (runko oli jo vastaanotettu, vastausta ei lähtenyt).
  void req;
}

export async function readBodyCapped(
  req: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<{ ok: true; raw: Uint8Array } | { ok: false; error: "payload_too_large" }> {
  const reader = req.body?.getReader();
  if (!reader) return { ok: true, raw: new Uint8Array() };
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      return { ok: false, error: "payload_too_large" };
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return { ok: true, raw: out };
}

/** Lukee ja hylkää rungon JSONia purkamatta, jotta Edge saa lähetettyä virhevastauksen. */
export async function discardBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<void> {
  try {
    await readBodyCapped(req, maxBytes);
  } catch { /* vastaus lähtee silti */ }
}

export function contentLengthOverLimit(req: Request, maxBytes = MAX_BODY_BYTES): boolean {
  const cl = req.headers.get("content-length");
  if (cl === null) return false;
  return !/^\d+$/.test(cl) || Number(cl) > maxBytes;
}

export interface UploadedObject {
  path: string;
}

export interface RpcError {
  code?: string;
  message?: string;
  details?: string;
}

export interface ImageDeps {
  disabled: () => boolean;
  envHash: () => string | null; // SVC_PRODUCT_IMAGE_KEY_SHA256, trimmed lowercase hex
  now?: () => number;
  limiter?: RateLimiter;
  lookupProduct: (id: number) => Promise<ProductLookupResult>;
  lookupBotClient: (keyHash: string) => Promise<{ name: string; scopes: string[]; active: boolean } | null>;
  fetchUrl: (url: string) => Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }>;
  upload: (path: string, bytes: Uint8Array, contentType: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  remove: (path: string) => Promise<void>;
  rpcSetImage: (
    args: { p_product_id: number; p_image_path: string; p_image_alt: string; p_note: string; p_actor: string },
  ) => Promise<{ data: Record<string, unknown> | null; error: RpcError | null }>;
  logFailure?: (keyHash: string | null, error: string) => Promise<void>;
}

export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private maxKeys = 10_000) {}
  hit(key: string, limit: number, now: number, windowMs: number): boolean {
    const from = now - windowMs;
    const arr = (this.hits.get(key) ?? []).filter((t) => t > from);
    if (arr.length >= limit) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    return true;
  }
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const aa = a.trim().toLowerCase();
  const bb = b.trim().toLowerCase();
  if (aa.length !== bb.length || aa.length === 0) return false;
  const ea = new TextEncoder().encode(aa);
  const eb = new TextEncoder().encode(bb);
  let r = 0;
  for (let i = 0; i < ea.length; i++) r |= ea[i] ^ eb[i];
  return r === 0;
}

export function isBlockedUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "invalid_url";
  }
  if (u.protocol !== "https:") return "invalid_url";
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return "invalid_url";
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return "invalid_url";
  if (host.includes(":")) return "invalid_url";
  return null;
}

function readU32(b: Uint8Array, i: number): number {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}
function readU16(b: Uint8Array, i: number): number {
  return (b[i] << 8) | b[i + 1];
}

export function detectImage(bytes: Uint8Array): { mime: ImageMime; ext: "jpg" | "png" | "webp"; width: number; height: number } | { error: string } {
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { error: "invalid_type" };
  }
  // JPEG
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    let i = 2;
    while (i < bytes.length - 8) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = bytes[i + 1];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker >= 0xc0 && marker <= 0xc3) {
        const height = readU16(bytes, i + 5);
        const width = readU16(bytes, i + 7);
        return { mime: "image/jpeg", ext: "jpg", width, height };
      }
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        i += 2;
        continue;
      }
      const seglen = readU16(bytes, i + 2);
      if (seglen < 2) break;
      i += 2 + seglen;
    }
    return { error: "invalid_type" };
  }
  // PNG
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52
  ) {
    return { mime: "image/png", ext: "png", width: readU32(bytes, 16), height: readU32(bytes, 20) };
  }
  // WEBP
  if (
    bytes.length >= 16 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const tag = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (tag === "VP8 " && bytes.length >= 30) {
      const width = readU16(bytes, 26) & 0x3fff;
      const height = readU16(bytes, 28) & 0x3fff;
      return { mime: "image/webp", ext: "webp", width, height };
    }
    if (tag === "VP8L" && bytes.length >= 25) {
      const n = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return { mime: "image/webp", ext: "webp", width: (n & 0x3fff) + 1, height: ((n >> 14) & 0x3fff) + 1 };
    }
    if (tag === "VP8X" && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { mime: "image/webp", ext: "webp", width, height };
    }
    return { error: "invalid_type" };
  }
  return { error: "invalid_type" };
}

export function imageTooSmall(width: number, height: number): boolean {
  return width < MIN_WIDTH || height < MIN_HEIGHT;
}

export function needsResize(bytes: Uint8Array, width: number, height: number): boolean {
  return bytes.length > MAX_STORE_BYTES || width > MAX_SIDE || height > MAX_SIDE;
}

export function randomSuffix(): string {
  const buf = crypto.getRandomValues(new Uint8Array(8));
  let n = 0n;
  for (const b of buf) n = (n << 8n) + BigInt(b);
  return n.toString(36).slice(0, 6).padStart(6, "0");
}

export function imagePath(productId: number, ext: string): string {
  return `products/${productId}-${randomSuffix()}.${ext}`;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function asPositiveInt(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e18) return v;
  if (typeof v === "string" && /^\d{1,18}$/.test(v)) return Number(v);
  return null;
}

export function decodeBase64(s: string): Uint8Array | null {
  const t = s.replace(/\s+/g, "");
  if (!t || t.length % 4 === 1 || /[^A-Za-z0-9+/=]/.test(t)) return null;
  try {
    const bin = atob(t);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export type ParsedBody = {
  product_id: number;
  source_url?: string;
  image_bytes?: Uint8Array;
  alt?: string;
  note: string;
  dry_run: boolean;
};

export function parseBody(body: unknown): { ok: true; value: ParsedBody } | { ok: false; error: string } {
  if (!isPlainObject(body)) return { ok: false, error: "bad_request" };
  const product_id = asPositiveInt(body.product_id);
  if (product_id == null) return { ok: false, error: "invalid_product" };
  const hasUrl = body.source_url != null && body.source_url !== "";
  const hasB64 = body.image_base64 != null && body.image_base64 !== "";
  if (hasUrl === hasB64) return { ok: false, error: "source_required" };
  let source_url: string | undefined;
  let image_bytes: Uint8Array | undefined;
  if (hasUrl) {
    if (typeof body.source_url !== "string") return { ok: false, error: "invalid_url" };
    const blocked = isBlockedUrl(body.source_url);
    if (blocked) return { ok: false, error: blocked };
    source_url = body.source_url;
  } else {
    if (typeof body.image_base64 !== "string") return { ok: false, error: "invalid_type" };
    if (body.image_base64.startsWith("data:")) return { ok: false, error: "invalid_type" };
    const bytes = decodeBase64(body.image_base64);
    if (!bytes) return { ok: false, error: "invalid_type" };
    if (bytes.length > MAX_READ_BYTES) return { ok: false, error: "too_large" };
    image_bytes = bytes;
  }
  if (typeof body.note !== "string" || !body.note.trim()) return { ok: false, error: "note_required" };
  if (body.note.length > 2000) return { ok: false, error: "note_required" };
  let alt: string | undefined;
  if (body.alt != null) {
    if (typeof body.alt !== "string" || body.alt.length > 200) return { ok: false, error: "invalid_alt" };
    alt = body.alt.trim() || undefined;
  }
  const dry_run = body.dry_run === true;
  return { ok: true, value: { product_id, source_url, image_bytes, alt, note: body.note.trim(), dry_run } };
}

const BASE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, ...extra } });
}

const STATUS: Record<string, number> = {
  disabled: 503,
  method_not_allowed: 405,
  unauthorized: 401,
  rate_limited: 429,
  payload_too_large: 413,
  bad_json: 400,
  bad_request: 400,
  invalid_product: 400,
  source_required: 400,
  invalid_url: 400,
  invalid_type: 400,
  invalid_alt: 400,
  note_required: 400,
  too_large: 413,
  too_small: 400,
  not_found: 404,
  not_event: 409,
  image_not_found: 409,
  invalid_image: 400,
  internal_error: 500,
};

export function statusFor(error: string): number {
  return STATUS[error] ?? 400;
}

export function createHandler(deps: ImageDeps) {
  const limiter = deps.limiter ?? new RateLimiter();
  const now = () => (deps.now ? deps.now() : Date.now());

  return async function handler(req: Request): Promise<Response> {
    const fail = async (error: string, keyHash: string | null = null, extra: Record<string, string> = {}) => {
      if (deps.logFailure && error !== "disabled") {
        try {
          await deps.logFailure(keyHash, error);
        } catch { /* loki ei saa kaataa vastausta */ }
      }
      if (error !== "unauthorized") {
        console.log(JSON.stringify({ fn: "svc-product-image", error }));
      } else {
        console.log(JSON.stringify({ fn: "svc-product-image", error: "unauthorized" }));
      }
      const headers = error === "rate_limited" ? { "retry-after": "60", ...extra } : extra;
      const message = error;
      return json(statusFor(error), { ok: false, error, message }, headers);
    };

    if (deps.disabled()) {
      abandonBody(req);
      return fail("disabled");
    }
    if (req.method !== "POST") {
      abandonBody(req);
      return fail("method_not_allowed", null, { allow: "POST" });
    }

    // Content-Length ja x-bot-key ENNEN rungon lukemista, jotta väärä avain
    // + iso runko ei roiku odottamassa koko JSON/base64-purkua.
    if (contentLengthOverLimit(req)) {
      abandonBody(req);
      return fail("payload_too_large");
    }

    const key = req.headers.get("x-bot-key");
    if (!key || key.length < MIN_KEY_CHARS || key.length > MAX_KEY_CHARS || !/^[\x21-\x7e]+$/.test(key)) {
      abandonBody(req);
      return fail("unauthorized");
    }
    const keyHash = await sha256Hex(key);

    const t = now();
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
    if (!limiter.hit(`ip:${ip}`, RATE_PER_MIN, t, 60_000)) {
      await discardBody(req);
      return fail("rate_limited");
    }
    if (!limiter.hit(`key:${keyHash}:m`, RATE_PER_MIN, t, 60_000)) {
      await discardBody(req);
      return fail("rate_limited", keyHash);
    }
    if (!limiter.hit(`key:${keyHash}:d`, RATE_PER_DAY, t, 86_400_000)) {
      await discardBody(req);
      return fail("rate_limited", keyHash);
    }

    const envHash = deps.envHash();
    let allowed = !!(envHash && timingSafeEqualHex(keyHash, envHash));
    if (!allowed) {
      try {
        const client = await deps.lookupBotClient(keyHash);
        if (client && client.active && Array.isArray(client.scopes) && client.scopes.includes("catalog.images")) {
          allowed = true;
        }
      } catch {
        // ei paljasteta, yritetään vain ympäristötiivistettä
      }
    }
    if (!allowed) {
      // Älä parsi JSONia; tyhjennä runko, muuten Edge roikkuu ~1 Mt+ pyynnöissä.
      await discardBody(req);
      return fail("unauthorized", keyHash);
    }

    const bodyRead = await readBodyCapped(req);
    if (!bodyRead.ok) return fail(bodyRead.error, keyHash);
    const raw = bodyRead.raw;
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    } catch {
      return fail("bad_json", keyHash);
    }
    const parsed = parseBody(body);
    if (!parsed.ok) return fail(parsed.error, keyHash);

    const p = parsed.value;
    let looked: ProductLookupResult;
    try {
      looked = await deps.lookupProduct(p.product_id);
    } catch {
      return fail("internal_error", keyHash);
    }
    if (!looked.ok) return fail(looked.error, keyHash);
    const product = looked.product;
    if (product.category !== "event") return fail("not_event", keyHash);

    let bytes: Uint8Array;
    if (p.image_bytes) {
      bytes = p.image_bytes;
    } else {
      const got = await deps.fetchUrl(p.source_url!);
      if (!got.ok) return fail(got.error, keyHash);
      bytes = got.bytes;
    }
    if (bytes.length > MAX_READ_BYTES) return fail("too_large", keyHash);

    const det = detectImage(bytes);
    if ("error" in det) return fail(det.error, keyHash);
    if (imageTooSmall(det.width, det.height)) return fail("too_small", keyHash);
    // Pakkaus/rajaus ei ole tässä Edge-toteutuksessa; hylätään jos ei mahdu bucket-rajaan.
    if (needsResize(bytes, det.width, det.height)) return fail("too_large", keyHash);

    const alt = p.alt || product.name;
    if (p.dry_run) {
      return json(200, {
        ok: true,
        dry_run: true,
        product_id: product.id,
        bytes: bytes.length,
        mime: det.mime,
        width: det.width,
        height: det.height,
        image_alt: alt,
      });
    }

    const path = imagePath(product.id, det.ext);
    const up = await deps.upload(path, bytes, det.mime);
    if (!up.ok) {
      console.log(JSON.stringify({ fn: "svc-product-image", error: "upload_failed" }));
      return fail("internal_error", keyHash);
    }
    const rpc = await deps.rpcSetImage({
      p_product_id: product.id,
      p_image_path: path,
      p_image_alt: alt,
      p_note: p.note,
      p_actor: "Asiakaspalvelu",
    });
    if (rpc.error || !rpc.data) {
      try {
        await deps.remove(path);
      } catch { /* parhaansa mukaan */ }
      const detCode = (rpc.error?.details || rpc.error?.message || "").match(/\b([a-z_]{3,40})\b/);
      const code = rpc.error?.details && STATUS[rpc.error.details] ? rpc.error.details : (detCode && STATUS[detCode[1]] ? detCode[1] : "internal_error");
      console.log(JSON.stringify({ fn: "svc-product-image", error: "rpc_failed" }));
      return fail(code === "internal_error" ? "internal_error" : code, keyHash);
    }
    const d = rpc.data;
    return json(200, {
      ok: true,
      product_id: d.product_id ?? product.id,
      image_path: d.image_path ?? path,
      image_alt: d.image_alt ?? alt,
      previous_path: d.previous_path ?? null,
      bytes: bytes.length,
      mime: det.mime,
      width: det.width,
      height: det.height,
    });
  };
}

/** Seuraa enintään 3 https-uudelleenohjausta, estää SSRF:n jokaisella osoitteella, lukee enintään 5 Mt. */
export async function fetchUrlSafe(
  url: string,
  fetchImpl: typeof fetch = fetch,
  maxBytes = MAX_READ_BYTES,
  timeoutMs = FETCH_TIMEOUT_MS,
  maxRedirects = MAX_REDIRECTS,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  let current = url;
  for (let n = 0; n <= maxRedirects; n++) {
    const blocked = isBlockedUrl(current);
    if (blocked) return { ok: false, error: blocked };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(current, { method: "GET", redirect: "manual", signal: ac.signal, headers: { accept: "image/*" } });
    } catch {
      return { ok: false, error: "invalid_url" };
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return { ok: false, error: "invalid_url" };
      try {
        current = new URL(loc, current).toString();
      } catch {
        return { ok: false, error: "invalid_url" };
      }
      continue;
    }
    if (!res.ok) return { ok: false, error: "invalid_url" };
    const cl = res.headers.get("content-length");
    if (cl && /^\d+$/.test(cl) && Number(cl) > maxBytes) return { ok: false, error: "too_large" };
    const reader = res.body?.getReader();
    if (!reader) return { ok: false, error: "invalid_url" };
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        return { ok: false, error: "too_large" };
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.byteLength;
    }
    return { ok: true, bytes: out };
  }
  return { ok: false, error: "invalid_url" };
}
