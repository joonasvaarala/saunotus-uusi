// Shared Bókun API v2.0 & webhook utilities (KOO-50 / booking_417).
// Pure Web Crypto + Fetch helpers; no Supabase client dependency so unit tests stay fast and isolated.

export const BOKUN_API_BASE = "https://api.bokun.io";

export interface BokunCredentials {
  accessKey: string;
  secretKey: string;
}

export interface BokunFetchResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
  rawText: string;
}

export interface AvailabilityRow {
  experience_id: number;
  start_time_id: number;
  rate_id: number | null;
  product_id: number;
  slot_label: string;
  slot_date: string; // YYYY-MM-DD
  starts_at: string;
  ends_at: string;
  is_available: boolean;
  block_reason: string | null;
}

export interface BokunAvailabilityRule {
  recurrenceRule: {
    startDate: string;
    endDate: string;
    byWeekday: string[];
    byMonth: string[];
  };
  maxCapacity: number;
  minTotalPax: number;
  allStartTimes: boolean;
  guidedLanguages: string[];
}

export interface NormalizedBokunBooking {
  externalId: string;
  action: "upsert" | "cancel";
  experienceId: number | null;
  startTimeId: number | null;
  slotDate: string | null; // YYYY-MM-DD
  persons: number;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string | null;
  totalGross: number | null;
  currency: string;
  paid: boolean;
  channelLabel: string;
  note: string | null;
  cancelReason: string | null;
  meta: Record<string, unknown>;
}

const ISO_WEEKDAY_NAMES: Record<number, string> = {
  1: "MONDAY",
  2: "TUESDAY",
  3: "WEDNESDAY",
  4: "THURSDAY",
  5: "FRIDAY",
  6: "SATURDAY",
  7: "SUNDAY",
};

const enc = new TextEncoder();

/** Format a Date as Bókun's required UTC timestamp: "YYYY-MM-DD HH:MM:SS". */
export function formatBokunUtcDate(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
  );
}

/** Format a Date as YYYY-MM-DD in Europe/Helsinki timezone. */
export function formatHelsinkiDate(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Helsinki",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Add days to a YYYY-MM-DD calendar date (timezone-independent UTC noon arithmetic). */
export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

async function hmacBytes(
  algorithm: "SHA-1" | "SHA-256",
  secret: string,
  message: string,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: algorithm },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return new Uint8Array(sig);
}

/** Constant-time string equality check. */
export function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Compute Bókun REST API HMAC-SHA1 signature (matches bokun_api.py):
 * base64(HMAC-SHA1(secretKey, utcDate + accessKey + METHOD + path))
 */
export async function signBokunRequest(
  secretKey: string,
  accessKey: string,
  method: string,
  path: string,
  utcDate: string,
): Promise<string> {
  const msg = `${utcDate}${accessKey}${method.toUpperCase()}${path}`;
  const bytes = await hmacBytes("SHA-1", secretKey, msg);
  return bytesToBase64(bytes);
}

/** Signed request against Bókun REST API. */
export async function bokunFetch<T = unknown>(
  creds: BokunCredentials,
  method: string,
  path: string,
  body?: unknown,
  opts?: {
    baseUrl?: string;
    now?: Date;
    fetchImpl?: typeof fetch;
  },
): Promise<BokunFetchResult<T>> {
  const baseUrl = opts?.baseUrl ?? BOKUN_API_BASE;
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const utcDate = formatBokunUtcDate(opts?.now ?? new Date());
  const sig = await signBokunRequest(creds.secretKey, creds.accessKey, method, path, utcDate);

  const headers: Record<string, string> = {
    "X-Bokun-Date": utcDate,
    "X-Bokun-AccessKey": creds.accessKey,
    "X-Bokun-Signature": sig,
    "Accept": "application/json",
  };
  let bodyStr: string | undefined;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json;charset=UTF-8";
    bodyStr = JSON.stringify(body);
  }

  const res = await fetchImpl(`${baseUrl}${path}`, {
    method: method.toUpperCase(),
    headers,
    body: bodyStr,
  });
  const rawText = await res.text();
  let data: T | null = null;
  if (rawText) {
    try {
      data = JSON.parse(rawText) as T;
    } catch {
      data = null;
    }
  }
  return { ok: res.ok, status: res.status, data, rawText };
}

/** Read Bókun API credentials from env. Returns null if either key is missing. */
export function readBokunCredentials(
  getEnv: (k: string) => string | undefined,
): BokunCredentials | null {
  const accessKey = (getEnv("BOKUN_ACCESS_KEY") ?? "").trim();
  const secretKey = (getEnv("BOKUN_SECRET_KEY") ?? "").trim();
  if (!accessKey || !secretKey) return null;
  return { accessKey, secretKey };
}

/**
 * Verify Bókun webhook authentication.
 * Accepts:
 *  1) Shared secret via ?secret=<val> query param or X-Bokun-Webhook-Secret header (constant-time).
 *  2) X-Bokun-HMAC header matching Bókun's sorted x-bokun-* header HMAC-SHA256 (hex) OR
 *     raw body HMAC-SHA256 / HMAC-SHA1 (hex or base64), checked against webhookSecret (and optional bokunSecretKey).
 * Fails closed if no secret is configured.
 */
export async function verifyBokunWebhookAuth(
  req: Request,
  rawBody: string,
  secrets: { webhookSecret?: string | null; bokunSecretKey?: string | null },
): Promise<{ ok: boolean; method?: string; reason?: string }> {
  const webhookSecret = (secrets.webhookSecret ?? "").trim();
  const bokunSecretKey = (secrets.bokunSecretKey ?? "").trim();
  const hmacKeys = [webhookSecret, bokunSecretKey].filter((k) => k.length > 0);
  if (hmacKeys.length === 0) {
    return { ok: false, reason: "webhook_secret_not_configured" };
  }

  // 1) Shared secret via header or query param (requires webhookSecret to be configured)
  if (webhookSecret) {
    const headerSecret = req.headers.get("x-bokun-webhook-secret");
    if (headerSecret && timingSafeEqualStr(headerSecret, webhookSecret)) {
      return { ok: true, method: "header_secret" };
    }
    try {
      const url = new URL(req.url);
      const querySecret = url.searchParams.get("secret");
      if (querySecret && timingSafeEqualStr(querySecret, webhookSecret)) {
        return { ok: true, method: "query_secret" };
      }
    } catch {
      // ignore malformed URL
    }
  }

  // 2) X-Bokun-HMAC header (Bókun standard x-bokun-* header HMAC-SHA256 OR raw body HMAC)
  const hmacHeader = (
    req.headers.get("x-bokun-hmac") ??
    req.headers.get("x-bokun-signature") ??
    ""
  ).trim();
  if (hmacHeader) {
    // Bókun webhook canonical header string: sorted x-bokun-* headers excluding x-bokun-hmac
    const bokunHeaders: [string, string][] = [];
    req.headers.forEach((value, key) => {
      const lk = key.toLowerCase();
      if (lk.startsWith("x-bokun-") && lk !== "x-bokun-hmac" && lk !== "x-bokun-webhook-secret") {
        bokunHeaders.push([lk, value]);
      }
    });
    bokunHeaders.sort((a, b) => a[0].localeCompare(b[0]));
    const headerCanonical = bokunHeaders.map(([k, v]) => `${k}=${v}`).join("&");

    for (const key of hmacKeys) {
      if (headerCanonical) {
        const hdrSha256 = await hmacBytes("SHA-256", key, headerCanonical);
        if (
          timingSafeEqualStr(hmacHeader.toLowerCase(), bytesToHex(hdrSha256)) ||
          timingSafeEqualStr(hmacHeader, bytesToBase64(hdrSha256))
        ) {
          return { ok: true, method: "bokun_header_hmac_sha256" };
        }
      }
      const bodySha256 = await hmacBytes("SHA-256", key, rawBody);
      if (
        timingSafeEqualStr(hmacHeader.toLowerCase(), bytesToHex(bodySha256)) ||
        timingSafeEqualStr(hmacHeader, bytesToBase64(bodySha256))
      ) {
        return { ok: true, method: "body_hmac_sha256" };
      }
      const bodySha1 = await hmacBytes("SHA-1", key, rawBody);
      if (
        timingSafeEqualStr(hmacHeader.toLowerCase(), bytesToHex(bodySha1)) ||
        timingSafeEqualStr(hmacHeader, bytesToBase64(bodySha1))
      ) {
        return { ok: true, method: "body_hmac_sha1" };
      }
    }
  }

  return { ok: false, reason: "invalid_credentials" };
}

/** Map ISO weekday numbers (1=Mon..7=Sun) to Bókun weekday enum strings. */
export function isoWeekdaysToBokun(weekdays: number[]): string[] {
  const unique = Array.from(new Set(weekdays))
    .filter((d) => d >= 1 && d <= 7)
    .sort((a, b) => a - b);
  return unique.map((d) => ISO_WEEKDAY_NAMES[d]);
}

/**
 * Group svc_bokun_compute_availability rows for a single experience into contiguous
 * Bókun v2.0 AVAILABILITY_RULES.
 *
 * Rows must belong to one experience_id. A contiguous run of available rows
 * (on the experience's active weekdays) forms a single startDate..endDate rule;
 * any row with is_available === false splits the range.
 *
 * IMPORTANT: Never emits maxCapacityForPickup (Bókun v2.0 rejects < 1).
 */
export function buildAvailabilityRules(
  rows: Pick<AvailabilityRow, "slot_date" | "is_available">[],
  weekdays: number[],
  opts?: { maxCapacity?: number; minTotalPax?: number },
): BokunAvailabilityRule[] {
  const byWeekday = isoWeekdaysToBokun(weekdays);
  if (byWeekday.length === 0 || rows.length === 0) return [];

  const maxCapacity = opts?.maxCapacity ?? 7;
  const minTotalPax = opts?.minTotalPax ?? 1;

  // Deduplicate by slot_date: if multiple start_times existed for same date, available only if all available
  const byDate = new Map<string, boolean>();
  for (const r of rows) {
    const prev = byDate.get(r.slot_date);
    byDate.set(r.slot_date, prev === undefined ? Boolean(r.is_available) : (prev && Boolean(r.is_available)));
  }

  const sortedDates = Array.from(byDate.keys()).sort();
  const rules: BokunAvailabilityRule[] = [];
  let runStart: string | null = null;
  let runEnd: string | null = null;

  for (const d of sortedDates) {
    const avail = byDate.get(d) === true;
    if (avail) {
      if (runStart === null) {
        runStart = d;
        runEnd = d;
      } else {
        runEnd = d;
      }
    } else if (runStart !== null && runEnd !== null) {
      rules.push({
        recurrenceRule: {
          startDate: runStart,
          endDate: runEnd,
          byWeekday,
          byMonth: [],
        },
        maxCapacity,
        minTotalPax,
        allStartTimes: true,
        guidedLanguages: [],
      });
      runStart = null;
      runEnd = null;
    }
  }

  if (runStart !== null && runEnd !== null) {
    rules.push({
      recurrenceRule: {
        startDate: runStart,
        endDate: runEnd,
        byWeekday,
        byMonth: [],
      },
      maxCapacity,
      minTotalPax,
      allStartTimes: true,
      guidedLanguages: [],
    });
  }

  return rules;
}

// --- Payload parsing helpers ---

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asStr(v: unknown): string | null {
  if (typeof v === "string") {
    const t = v.trim();
    return t.length > 0 ? t : null;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function asInt(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return Math.trunc(v);
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return Number.parseInt(v.trim(), 10);
  return null;
}

function asNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Parse a Bókun date value (YYYY-MM-DD, ISO string, or epoch ms) into YYYY-MM-DD. */
export function parseBokunDate(v: unknown): string | null {
  if (typeof v === "string") {
    const m = v.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
    const parsed = Date.parse(v);
    if (!Number.isNaN(parsed)) return formatHelsinkiDate(new Date(parsed));
    return null;
  }
  if (typeof v === "number" && Number.isFinite(v)) {
    // Epoch ms (> 1e11) or epoch seconds
    const ms = v > 1e11 ? v : v * 1000;
    return formatHelsinkiDate(new Date(ms));
  }
  return null;
}

function isCancelStatus(status: string | null, topic: string | null): boolean {
  const t = (topic ?? "").toLowerCase();
  if (t.includes("cancel")) return true;
  const s = (status ?? "").toUpperCase();
  return s === "CANCELLED" || s === "CANCELED" || s === "ABORTED" || s === "REJECTED";
}

function extractCustomer(root: Record<string, unknown>, item?: Record<string, unknown>): {
  name: string;
  email: string | null;
  phone: string | null;
} {
  const cust = asRecord(item?.customer) ?? asRecord(root.customer) ?? asRecord(root.contactDetails);
  const first = asStr(cust?.firstName) ?? asStr(root.customerFirstName);
  const last = asStr(cust?.lastName) ?? asStr(root.customerLastName);
  const full =
    asStr(cust?.fullName) ??
    asStr(cust?.name) ??
    [first, last].filter(Boolean).join(" ").trim() ??
    asStr(root.customerName) ??
    "";
  const email = asStr(cust?.email) ?? asStr(root.customerEmail);
  const phone =
    asStr(cust?.phoneNumber) ??
    asStr(cust?.phone) ??
    asStr(root.customerPhone);
  return {
    name: full || "Bókun guest",
    email,
    phone,
  };
}

function extractPersons(item: Record<string, unknown>, root: Record<string, unknown>): number {
  const direct =
    asInt(item.totalParticipants) ??
    asInt(item.persons) ??
    asInt(item.pax) ??
    asInt(item.guests) ??
    asInt(root.totalParticipants) ??
    asInt(root.persons);
  if (direct !== null && direct > 0) return direct;

  if (Array.isArray(item.pricingCategoryBookings) && item.pricingCategoryBookings.length > 0) {
    let sum = 0;
    for (const pcb of item.pricingCategoryBookings) {
      const rec = asRecord(pcb);
      const q = asInt(rec?.quantity) ?? asInt(rec?.bookedSeats) ?? 1;
      sum += Math.max(1, q);
    }
    if (sum > 0) return sum;
  }
  return 1;
}

function extractChannel(root: Record<string, unknown>, item?: Record<string, unknown>): string {
  const seller = asRecord(root.seller) ?? asRecord(item?.seller);
  const channel = asRecord(root.channel) ?? asRecord(item?.channel);
  const affiliate = asRecord(root.affiliate);
  const ota =
    asStr(root.channelLabel) ??
    asStr(channel?.title) ??
    asStr(channel?.name) ??
    asStr(affiliate?.title) ??
    asStr(seller?.title) ??
    asStr(seller?.name) ??
    asStr(root.bookingChannel);
  return ota ? `Bókun / ${ota}` : "Bókun";
}

function extractPaid(root: Record<string, unknown>, item?: Record<string, unknown>): boolean {
  if (typeof root.paid === "boolean") return root.paid;
  if (typeof item?.paid === "boolean") return item.paid;
  const paidType = (asStr(root.paidType) ?? asStr(root.paymentStatus) ?? "").toUpperCase();
  if (paidType === "NOT_PAID" || paidType === "UNPAID" || paidType === "PENDING") return false;
  if (paidType === "PAID_IN_FULL" || paidType === "PAID" || paidType === "OVERPAID") return true;
  const total = asNum(item?.totalPrice) ?? asNum(root.totalPrice);
  const paidAmt = asNum(root.totalPaid) ?? asNum(root.paidAmount);
  if (total !== null && paidAmt !== null) return paidAmt >= total;
  return true;
}

/**
 * Parse a Bókun webhook payload OR booking-search item into normalized bookings.
 * Handles both multi-activity bookings (activityBookings / productBookings arrays)
 * and flat single-booking payloads.
 */
export function parseBokunBookingPayload(
  payload: unknown,
  topicHeader?: string | null,
): NormalizedBokunBooking[] {
  const root = asRecord(payload);
  if (!root) return [];

  const topic =
    asStr(topicHeader) ??
    asStr(root.topic) ??
    asStr(root.event) ??
    asStr(root.eventType);

  // Some Bókun webhook wrappers nest the booking under "booking" or "data"
  const booking = asRecord(root.booking) ?? asRecord(root.data) ?? root;
  const rootStatus = asStr(booking.status) ?? asStr(root.status);
  const rootConfirmation =
    asStr(booking.confirmationCode) ??
    asStr(booking.externalBookingReference) ??
    asStr(booking.bookingId) ??
    asStr(booking.id) ??
    asStr(root.confirmationCode) ??
    asStr(root.bookingId);

  const actListRaw = Array.isArray(booking.activityBookings)
    ? booking.activityBookings
    : Array.isArray(booking.productBookings)
    ? booking.productBookings
    : null;

  if (actListRaw && actListRaw.length > 0) {
    const out: NormalizedBokunBooking[] = [];
    for (const rawItem of actListRaw) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const actObj = asRecord(item.activity) ?? asRecord(item.product) ?? asRecord(item.experience);
      const stObj = asRecord(item.startTime);
      const itemStatus = asStr(item.status) ?? rootStatus;
      const extId =
        asStr(item.productConfirmationCode) ??
        asStr(item.confirmationCode) ??
        (rootConfirmation && actListRaw.length > 1 && asStr(item.id)
          ? `${rootConfirmation}-${asStr(item.id)}`
          : rootConfirmation) ??
        asStr(item.id);
      if (!extId) continue;

      const experienceId =
        asInt(item.experienceId) ??
        asInt(item.activityId) ??
        asInt(actObj?.id) ??
        asInt(booking.experienceId) ??
        asInt(booking.activityId);
      const startTimeId =
        asInt(item.startTimeId) ??
        asInt(stObj?.id) ??
        asInt(booking.startTimeId);
      const slotDate =
        parseBokunDate(item.dateString) ??
        parseBokunDate(item.slotDate) ??
        parseBokunDate(item.startDate) ??
        parseBokunDate(item.date) ??
        parseBokunDate(booking.startDate) ??
        parseBokunDate(booking.date);

      const cust = extractCustomer(booking, item);
      const totalGross =
        asNum(item.totalPrice) ??
        asNum(asRecord(item.price)?.amount) ??
        asNum(booking.totalPrice);
      const currency =
        asStr(item.currency) ??
        asStr(booking.currency) ??
        "EUR";
      const note =
        asStr(item.notes) ??
        asStr(item.specialRequests) ??
        asStr(booking.notes) ??
        asStr(booking.specialRequests);
      const cancelReason =
        asStr(item.cancellationReason) ??
        asStr(booking.cancellationReason) ??
        asStr(root.reason);

      out.push({
        externalId: extId,
        action: isCancelStatus(itemStatus, topic) ? "cancel" : "upsert",
        experienceId,
        startTimeId,
        slotDate,
        persons: extractPersons(item, booking),
        customerName: cust.name,
        customerEmail: cust.email,
        customerPhone: cust.phone,
        totalGross,
        currency,
        paid: extractPaid(booking, item),
        channelLabel: extractChannel(booking, item),
        note,
        cancelReason,
        meta: {
          bokun_booking_id: asStr(booking.id) ?? asStr(booking.bookingId),
          bokun_confirmation_code: rootConfirmation,
          bokun_product_confirmation_code: asStr(item.productConfirmationCode),
          bokun_topic: topic,
          bokun_status: itemStatus,
          bokun_raw_start_time_id: startTimeId,
          bokun_external_ref: asStr(booking.externalBookingReference),
        },
      });
    }
    return out;
  }

  // Flat single-booking payload
  if (!rootConfirmation) return [];
  const actObj = asRecord(booking.activity) ?? asRecord(booking.product) ?? asRecord(booking.experience);
  const stObj = asRecord(booking.startTime);
  const experienceId =
    asInt(booking.experienceId) ??
    asInt(booking.activityId) ??
    asInt(actObj?.id);
  const startTimeId =
    asInt(booking.startTimeId) ??
    asInt(stObj?.id);
  const slotDate =
    parseBokunDate(booking.slotDate) ??
    parseBokunDate(booking.dateString) ??
    parseBokunDate(booking.startDate) ??
    parseBokunDate(booking.date);
  const cust = extractCustomer(booking);
  const totalGross =
    asNum(booking.totalGross) ??
    asNum(booking.totalPrice) ??
    asNum(asRecord(booking.price)?.amount);
  const currency = asStr(booking.currency) ?? "EUR";
  const note =
    asStr(booking.note) ??
    asStr(booking.notes) ??
    asStr(booking.specialRequests);
  const cancelReason =
    asStr(booking.cancellationReason) ??
    asStr(booking.cancelReason) ??
    asStr(root.reason);

  return [
    {
      externalId: rootConfirmation,
      action: isCancelStatus(rootStatus, topic) ? "cancel" : "upsert",
      experienceId,
      startTimeId,
      slotDate,
      persons: extractPersons(booking, booking),
      customerName: cust.name,
      customerEmail: cust.email,
      customerPhone: cust.phone,
      totalGross,
      currency,
      paid: extractPaid(booking),
      channelLabel: extractChannel(booking),
      note,
      cancelReason,
      meta: {
        bokun_booking_id: asStr(booking.id) ?? asStr(booking.bookingId),
        bokun_confirmation_code: rootConfirmation,
        bokun_topic: topic,
        bokun_status: rootStatus,
        bokun_raw_start_time_id: startTimeId,
        bokun_external_ref: asStr(booking.externalBookingReference),
      },
    },
  ];
}
