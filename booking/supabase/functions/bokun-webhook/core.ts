// Core handler for bokun-webhook Edge Function (KOO-50 / booking_417).
import {
  parseBokunBookingPayload,
  verifyBokunWebhookAuth,
  type NormalizedBokunBooking,
} from "../_shared/bokun.ts";

export interface BokunMappingLite {
  experience_id: number;
  start_time_id: number;
}

export interface WebhookDb {
  listActiveMappings(): Promise<BokunMappingLite[]>;
  upsertBooking(params: {
    p_external_id: string;
    p_experience_id: number;
    p_start_time_id: number | null;
    p_slot_date: string;
    p_persons: number;
    p_customer_name: string;
    p_customer_email: string | null;
    p_customer_phone: string | null;
    p_total_gross: number | null;
    p_currency: string;
    p_paid: boolean;
    p_channel_label: string;
    p_note: string | null;
    p_meta: Record<string, unknown>;
    p_actor: string;
  }): Promise<unknown>;
  cancelBooking(params: {
    p_external_id: string;
    p_reason: string;
    p_actor: string;
  }): Promise<unknown>;
}

export interface WebhookDeps {
  webhookSecret?: string | null;
  bokunSecretKey?: string | null;
  db: WebhookDb;
  triggerSync: (experienceId: number | null) => Promise<{ ok: boolean; status?: number; error?: string }>;
}

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * Resolve start_time_id against active mappings:
 * If Bókun sends a pickup/return startTimeId instead of the mapped sauna startTimeId,
 * pass null so svc_bokun_upsert_booking matches the experience's active mapping.
 */
export function resolveMappedStartTimeId(
  mappings: BokunMappingLite[],
  experienceId: number,
  rawStartTimeId: number | null,
): number | null {
  if (rawStartTimeId === null) return null;
  const expMaps = mappings.filter((m) => m.experience_id === experienceId);
  if (expMaps.some((m) => m.start_time_id === rawStartTimeId)) {
    return rawStartTimeId;
  }
  return expMaps.length > 0 ? null : rawStartTimeId;
}

export async function handleBokunWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  if (req.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405);
  }

  const rawBody = await req.text();
  const auth = await verifyBokunWebhookAuth(req, rawBody, {
    webhookSecret: deps.webhookSecret,
    bokunSecretKey: deps.bokunSecretKey,
  });
  if (!auth.ok) {
    return json({ ok: false, error: "unauthorized", reason: auth.reason }, 401);
  }

  let payload: unknown;
  try {
    payload = rawBody.trim() ? JSON.parse(rawBody) : {};
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  const topicHeader = req.headers.get("x-bokun-topic");
  const bookings: NormalizedBokunBooking[] = parseBokunBookingPayload(payload, topicHeader);
  if (bookings.length === 0) {
    return json({ ok: true, processed: 0, skipped: "no_bookings_in_payload" }, 200);
  }

  let mappings: BokunMappingLite[] = [];
  try {
    mappings = await deps.db.listActiveMappings();
  } catch {
    mappings = [];
  }

  const results: Array<Record<string, unknown>> = [];
  const syncExpIds = new Set<number>();
  let syncAll = false;
  let hadError = false;

  for (const b of bookings) {
    try {
      if (b.action === "cancel") {
        const res = await deps.db.cancelBooking({
          p_external_id: b.externalId,
          p_reason: b.cancelReason ?? "Cancelled in Bókun",
          p_actor: "bokun-webhook",
        });
        results.push({ external_id: b.externalId, action: "cancel", result: res });
        if (b.experienceId !== null) syncExpIds.add(b.experienceId);
        else syncAll = true;
      } else {
        if (b.experienceId === null || !b.slotDate) {
          hadError = true;
          results.push({
            external_id: b.externalId,
            action: "upsert",
            ok: false,
            error: "missing_experience_or_date",
          });
          continue;
        }
        const mappedStartTimeId = resolveMappedStartTimeId(mappings, b.experienceId, b.startTimeId);
        const res = await deps.db.upsertBooking({
          p_external_id: b.externalId,
          p_experience_id: b.experienceId,
          p_start_time_id: mappedStartTimeId,
          p_slot_date: b.slotDate,
          p_persons: b.persons,
          p_customer_name: b.customerName,
          p_customer_email: b.customerEmail,
          p_customer_phone: b.customerPhone,
          p_total_gross: b.totalGross,
          p_currency: b.currency,
          p_paid: b.paid,
          p_channel_label: b.channelLabel,
          p_note: b.note,
          p_meta: b.meta,
          p_actor: "bokun-webhook",
        });
        results.push({ external_id: b.externalId, action: "upsert", result: res });
        syncExpIds.add(b.experienceId);
      }
    } catch (e) {
      hadError = true;
      results.push({
        external_id: b.externalId,
        action: b.action,
        ok: false,
        error: String((e as Error)?.message ?? e).slice(0, 300),
      });
    }
  }

  // Trigger immediate availability closeout sync (non-fatal if sync temporarily fails)
  const syncTargets: Array<number | null> = syncAll ? [null] : Array.from(syncExpIds);
  const syncResults: Array<Record<string, unknown>> = [];
  for (const expId of syncTargets) {
    try {
      const sr = await deps.triggerSync(expId);
      syncResults.push({ experience_id: expId, ...sr });
    } catch (e) {
      syncResults.push({
        experience_id: expId,
        ok: false,
        error: String((e as Error)?.message ?? e).slice(0, 300),
      });
    }
  }

  return json(
    {
      ok: !hadError,
      auth_method: auth.method,
      processed: results.length,
      results,
      sync: syncResults,
    },
    hadError && results.every((r) => r.ok === false) ? 500 : 200,
  );
}
