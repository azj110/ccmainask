/**
 * The server's own confirmed CRM writes laid over the day-old lead data (lane am-crm-adapter; PRD Phase 4
 * decision: "lead status is a day old; the server treats its own writes as known at once"). A reassigned lead
 * shows under its new SLM, and a new follow-up date shows, until the warehouse catches up or the write is
 * older than `crm.known_write_days`. Used by the adapter's own lead reads and the worklist's (US-4.18).
 */
import { addDays, istDay } from "../settings/calendar.js";
import type { LeadRow, LeadSource } from "../worklist/source.js";
import type { CrmStore, KnownWrite } from "./store.js";
import { CRM_KEYS, CRM_SETTING_DEFINITIONS } from "./settings-defs.js";

/** `crm.known_write_days` from any settings reader (the worklist job's), else its best practice. */
export async function knownWriteDays(settings: {
  get(
    key: string,
    unitKey: string | null,
  ): Promise<{ value: number | string } | null>;
}): Promise<number> {
  const r = await settings.get(CRM_KEYS.knownWriteDays, null);
  const best = Number(
    CRM_SETTING_DEFINITIONS.find((d) => d.key === CRM_KEYS.knownWriteDays)!
      .bestPractice,
  );
  const v = Number(r?.value ?? best);
  return Number.isFinite(v) ? v : best;
}

export function overlay(
  rows: readonly LeadRow[],
  known: ReadonlyMap<string, KnownWrite>,
): LeadRow[] {
  return rows.map((r) => {
    const k = known.get(`${r.unitKey}|${r.crmLeadId}`);
    if (!k) return r;
    return {
      ...r,
      ...(k.slm ? { slm: k.slm } : {}),
      ...(k.followUpOn ? { followUpAt: `${k.followUpOn} 00:00:00` } : {}),
    };
  });
}

/** A LeadSource that answers with the server's own writes applied. */
export function withKnownWrites(
  source: LeadSource,
  store: CrmStore,
  now: () => Date,
  days: () => Promise<number>,
): LeadSource {
  return {
    async leads(q) {
      const rows = await source.leads(q);
      const since = addDays(istDay(now()), -(await days()));
      const known = new Map<string, KnownWrite>();
      for (const u of q.unitKeys)
        for (const k of await store.known(u))
          if (istDay(new Date(k.at)) >= since)
            known.set(`${k.unitKey}|${k.crmLeadId}`, k);
      return overlay(rows, known);
    },
  };
}
