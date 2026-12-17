// invoice-dispatch: maksutilan synkronointi Procountor → booking (booking_411, KOO-45, Joonas 17.12.2026).
// Lukee Procountorista niiden avointen laskujen tilan, jotka on lähetetty Procountorin kautta (verkkolasku tai sähköpostilasku).
// Kun Procountor kertoo laskun maksetuksi (PAID = tiliote/viitemaksu, MARKED_PAID = merkitty maksetuksi), lasku ja tilauksen
// odottava laskumaksu merkitään maksetuksi tietokantafunktiolla invoice_procountor_mark_paid (idempotentti, ei kuittia eikä asiakasviestiä).
// Vain luku Procountorista (GET). Kutsuja tarkistaa, että sekä invoice_dispatch_mode että procountor.mode ovat 'live'.
// PARTLY_PAID ei merkitse maksetuksi. Procountorissa mitätöity (INVALIDATED) lasku lasketaan vain tilastoon.

export type Candidate = { id: number; provider_ref: string; invoice_no?: string | null; total_gross?: number | string | null };

export type PaymentDb = {
  candidates(limit: number): Promise<Candidate[]>;
  markPaid(id: number, providerRef: string, paidDate: string | null, status: string): Promise<{ ok?: boolean; result?: string }>;
};

export type Reader = { call(op: string, method: string, path: string, opts?: { query?: Record<string, string> }): Promise<unknown> };

const PAID = new Set(["PAID", "MARKED_PAID"]);

export type SyncStats = {
  checked: number; paid: number; already_paid: number; open: number; partly_paid: number; invalidated: number; missing: number; errors: number;
};

export async function syncPayments(db: PaymentDb, client: Reader, limit = 100): Promise<SyncStats> {
  const stats: SyncStats = { checked: 0, paid: 0, already_paid: 0, open: 0, partly_paid: 0, invalidated: 0, missing: 0, errors: 0 };
  const rows = (await db.candidates(limit)).filter((r) => /^[0-9]{1,12}$/.test(String(r.provider_ref ?? "")));
  for (let k = 0; k < rows.length; k += 100) {
    const chunk = rows.slice(k, k + 100);
    let list: any[] = [];
    try {
      // GET /invoices/{invoiceId} hyväksyy pilkulla erotetut id:t (enintään 200).
      const res = await client.call("invoice_status", "GET", `/invoices/${chunk.map((r) => r.provider_ref).join(",")}`);
      list = Array.isArray(res) ? res : res && typeof res === "object" ? [res] : [];
    } catch {
      stats.errors += chunk.length;
      continue;
    }
    const byId = new Map<string, any>();
    for (const inv of list) if (inv && inv.id != null) byId.set(String(inv.id), inv);
    for (const row of chunk) {
      stats.checked++;
      const inv = byId.get(String(row.provider_ref));
      if (!inv) { stats.missing++; continue; }
      const st = String(inv.status ?? "");
      if (PAID.has(st)) {
        const paidDate = typeof inv.paymentDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(inv.paymentDate) ? inv.paymentDate : null;
        try {
          const r = await db.markPaid(row.id, String(row.provider_ref), paidDate, st);
          if (r?.result === "paid") stats.paid++;
          else if (r?.result === "already_paid") stats.already_paid++;
          else stats.errors++;
        } catch { stats.errors++; }
      } else if (st === "PARTLY_PAID") stats.partly_paid++;
      else if (st === "INVALIDATED") stats.invalidated++;
      else stats.open++;
    }
  }
  return stats;
}
