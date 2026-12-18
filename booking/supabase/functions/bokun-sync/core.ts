// Core handler for bokun-sync Edge Function (KOO-50 / booking_417).
// Syncs availability from booking.svc_bokun_compute_availability -> Bókun v2.0 AVAILABILITY_RULES
// and runs an idempotent booking-search fallback Bókun -> DB.
import {
  addDaysYmd,
  bokunFetch,
  buildAvailabilityRules,
  formatHelsinkiDate,
  parseBokunBookingPayload,
  timingSafeEqualStr,
  type AvailabilityRow,
  type BokunCredentials,
} from "../_shared/bokun.ts";
import { resolveMappedStartTimeId, type BokunMappingLite } from "../bokun-webhook/core.ts";

export interface BokunProductMapping extends BokunMappingLite {
  weekdays: number[];
  active: boolean;
}

export interface CloseoutSyncUpsertRow {
  experience_id: number;
  start_time_id: number;
  slot_date: string;
  is_closed: boolean;
  reason: string | null;
  synced_at: string | null;
  last_error: string | null;
}

export interface SyncDb {
  listActiveMappings(): Promise<BokunProductMapping[]>;
  computeAvailability(from: string, to: string): Promise<AvailabilityRow[]>;
  upsertCloseoutSync(rows: CloseoutSyncUpsertRow[]): Promise<void>;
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

export interface SyncParams {
  from?: string;
  to?: string;
  experience_id?: number | null;
  skipBookingFallback?: boolean;
}

export interface SyncDeps {
  credentials: BokunCredentials | null;
  db: SyncDb;
  fetchImpl?: typeof fetch;
  now?: Date;
  baseUrl?: string;
}

/**
 * Authorize bokun-sync (verify_jwt = false):
 * Accepts ONLY:
 *  1) Exact constant-time match of Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>
 *  2) x-sync-secret verified by booking._cron_secret_ok
 * Never trusts an unverified JWT payload when verify_jwt is false.
 */
export async function authorizeBokunSync(
  req: Request,
  deps: {
    serviceRoleKey: string | undefined;
    checkCronSecret: (secret: string | null) => Promise<boolean>;
  },
): Promise<boolean> {
  const auth = req.headers.get("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ") && deps.serviceRoleKey) {
    const token = auth.slice(7);
    if (token.length > 0 && timingSafeEqualStr(token, deps.serviceRoleKey)) {
      return true;
    }
  }
  const syncSecret = req.headers.get("x-sync-secret");
  if (syncSecret) {
    try {
      return await deps.checkCronSecret(syncSecret);
    } catch {
      return false;
    }
  }
  return false;
}

export async function runBokunSync(
  params: SyncParams,
  deps: SyncDeps,
): Promise<Record<string, unknown>> {
  if (!deps.credentials) {
    return { ok: true, skipped: "missing_bokun_credentials" };
  }

  const now = deps.now ?? new Date();
  const from = params.from && /^\d{4}-\d{2}-\d{2}$/.test(params.from)
    ? params.from
    : formatHelsinkiDate(now);
  const to = params.to && /^\d{4}-\d{2}-\d{2}$/.test(params.to)
    ? params.to
    : addDaysYmd(from, 180);

  const mappings = await deps.db.listActiveMappings();

  // 1) Booking fallback (Bókun -> DB), unless explicitly skipped (e.g. webhook fast-sync)
  const fallback: Record<string, unknown> = {
    skipped: Boolean(params.skipBookingFallback),
    fetched: 0,
    upserted: 0,
    cancelled: 0,
    errors: [] as string[],
  };

  if (!params.skipBookingFallback) {
    try {
      const searchFrom = addDaysYmd(from, -1);
      const searchRes = await bokunFetch<{ items?: unknown[] }>(
        deps.credentials,
        "POST",
        "/booking.json/booking-search",
        {
          page: 1,
          pageSize: 100,
          startDateRange: { from: searchFrom, to },
        },
        { fetchImpl: deps.fetchImpl, now, baseUrl: deps.baseUrl },
      );
      if (!searchRes.ok) {
        (fallback.errors as string[]).push(
          `booking-search HTTP ${searchRes.status}: ${searchRes.rawText.slice(0, 200)}`,
        );
      } else {
        const items = Array.isArray(searchRes.data?.items) ? searchRes.data!.items : [];
        fallback.fetched = items.length;
        for (const item of items) {
          const parsed = parseBokunBookingPayload(item, null);
          for (const b of parsed) {
            try {
              if (b.action === "cancel") {
                await deps.db.cancelBooking({
                  p_external_id: b.externalId,
                  p_reason: b.cancelReason ?? "Cancelled in Bókun (sync fallback)",
                  p_actor: "bokun-sync",
                });
                fallback.cancelled = (fallback.cancelled as number) + 1;
              } else if (b.experienceId !== null && b.slotDate) {
                const mappedSt = resolveMappedStartTimeId(mappings, b.experienceId, b.startTimeId);
                await deps.db.upsertBooking({
                  p_external_id: b.externalId,
                  p_experience_id: b.experienceId,
                  p_start_time_id: mappedSt,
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
                  p_actor: "bokun-sync",
                });
                fallback.upserted = (fallback.upserted as number) + 1;
              }
            } catch (e) {
              (fallback.errors as string[]).push(
                `${b.externalId}: ${String((e as Error)?.message ?? e).slice(0, 150)}`,
              );
            }
          }
        }
      }
    } catch (e) {
      (fallback.errors as string[]).push(String((e as Error)?.message ?? e).slice(0, 200));
    }
  }

  // 2) Availability -> Bókun v2.0 AVAILABILITY_RULES
  const allRows = await deps.db.computeAvailability(from, to);

  // Group mappings by experience_id
  const expWeekdays = new Map<number, Set<number>>();
  for (const m of mappings) {
    if (!m.active) continue;
    if (params.experience_id != null && m.experience_id !== params.experience_id) continue;
    let set = expWeekdays.get(m.experience_id);
    if (!set) {
      set = new Set<number>();
      expWeekdays.set(m.experience_id, set);
    }
    for (const wd of m.weekdays) set.add(wd);
  }

  const nowIso = now.toISOString();
  const experiences: Array<Record<string, unknown>> = [];
  let allOk = true;

  for (const [experienceId, wdSet] of expWeekdays.entries()) {
    const expRows = allRows.filter((r) => r.experience_id === experienceId);
    const rules = buildAvailabilityRules(expRows, Array.from(wdSet));
    const putPath = `/restapi/v2.0/experience/${experienceId}/components?componentType=AVAILABILITY_RULES`;

    let putOk = false;
    let putStatus = 0;
    let putError: string | null = null;

    try {
      const res = await bokunFetch(
        deps.credentials,
        "PUT",
        putPath,
        { id: experienceId, availabilityRules: rules },
        { fetchImpl: deps.fetchImpl, now, baseUrl: deps.baseUrl },
      );
      putOk = res.ok;
      putStatus = res.status;
      if (!res.ok) {
        putError = `HTTP ${res.status}: ${res.rawText.slice(0, 300)}`;
        allOk = false;
      }
    } catch (e) {
      putOk = false;
      putError = String((e as Error)?.message ?? e).slice(0, 300);
      allOk = false;
    }

    // Record closeout sync state in booking.bokun_closeout_sync
    const syncRows: CloseoutSyncUpsertRow[] = expRows.map((r) => ({
      experience_id: r.experience_id,
      start_time_id: r.start_time_id,
      slot_date: r.slot_date,
      is_closed: !r.is_available,
      reason: r.block_reason,
      synced_at: putOk ? nowIso : null,
      last_error: putError,
    }));

    if (syncRows.length > 0) {
      await deps.db.upsertCloseoutSync(syncRows);
    }

    const openCount = expRows.filter((r) => r.is_available).length;
    const closedCount = expRows.length - openCount;
    experiences.push({
      experience_id: experienceId,
      ok: putOk,
      status: putStatus,
      rules_count: rules.length,
      open_days: openCount,
      closed_days: closedCount,
      error: putError,
    });
  }

  return {
    ok: allOk,
    from,
    to,
    fallback,
    experiences,
  };
}
