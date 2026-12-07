/**
 * The worklist ranking (US-2.4). Pure: leads and settings in, a capped ranked list out, so it is tested on
 * fixtures and replayed when a weight changes.
 *
 * A lead qualifies when it is open (Command Center's lead_outcome "Open"), within the lead life, has a CRM
 * lead id, and either has no call and no note at all or has a follow-up date that has passed. Leads returned
 * to the list after a "done" the CRM could not confirm (US-2.10) go first, whatever their score.
 *
 * Score (placeholder until prioritisation is decided; PRD "rank by value and likelihood of converting"):
 *   value      estimate value over the largest among the candidates (unknown = 0, so known worth ranks first)
 *   likelihood OCTA lead probability on 0..1 (a number 0-1 or 0-100, or high/medium/low; unknown = 0.5)
 *   waiting    days since last contact, or since the consult when never contacted, over waiting_full_days
 *   overdue    1 when a follow-up date has passed
 * each times its weight setting. Ties: longer waiting first, then the CRM lead id, so the order is stable.
 */
import { addDays } from "../settings/calendar.js";
import { istMs, lastTouch, type LeadRow } from "./source.js";

export interface RankSettings {
  cap: number;
  maxLeadAgeDays: number;
  waitingFullDays: number;
  weights: {
    value: number;
    likelihood: number;
    waiting: number;
    overdue: number;
  };
}

export interface RankedLead {
  lead: LeadRow;
  rank: number;
  score: number;
  /** Whole days from the last call or note to the data day; null when never contacted. */
  daysSinceContact: number | null;
  returned: boolean;
}

const DAY_MS = 86_400_000;
const wholeDays = (fromIst: string, toDay: string) =>
  Math.max(
    0,
    Math.floor((istMs(`${toDay} 23:59:59`) - istMs(fromIst)) / DAY_MS),
  );

/** OCTA lead probability on 0..1; null when it cannot be read. */
export function likelihood(p: string | null): number | null {
  if (p === null) return null;
  const n = Number(p.replace("%", "").trim());
  if (p.trim() !== "" && Number.isFinite(n))
    return Math.min(1, Math.max(0, n > 1 ? n / 100 : n));
  const w = p.trim().toLowerCase();
  if (["high", "hot", "very high"].includes(w)) return 0.9;
  if (["medium", "warm", "moderate"].includes(w)) return 0.6;
  if (["low", "cold", "very low"].includes(w)) return 0.25;
  return null;
}

/** The follow-up date has passed by the end of the data day. */
export const followUpPassed = (l: LeadRow, dataDay: string) =>
  !!l.followUpAt && l.followUpAt.slice(0, 10) <= dataDay;

/** US-2.4: open, in life, with a CRM id, and never touched or past its follow-up date. */
export function qualifies(
  l: LeadRow,
  dataDay: string,
  maxLeadAgeDays: number,
): boolean {
  if (l.outcome !== "Open" || !l.crmLeadId || !l.slm) return false;
  if (l.consultDate > dataDay) return false;
  if (l.consultDate < addDays(dataDay, -maxLeadAgeDays)) return false;
  return lastTouch(l) === null || followUpPassed(l, dataDay);
}

export function daysSinceContact(l: LeadRow, dataDay: string): number | null {
  const t = lastTouch(l);
  return t === null ? null : wholeDays(t, dataDay);
}

/**
 * Ranks one SLM's qualifying leads and keeps the top `cap`. `returned` are CRM lead ids put back on the list
 * (US-2.10): they go first, in their own score order. Returns the kept list and how many qualified.
 */
export function rankLeads(
  leads: readonly LeadRow[],
  dataDay: string,
  s: RankSettings,
  returned: ReadonlySet<string> = new Set(),
): { ranked: RankedLead[]; qualifying: number } {
  const seen = new Set<string>();
  const pool = leads.filter((l) => {
    if (seen.has(l.crmLeadId)) return false;
    const ok =
      qualifies(l, dataDay, s.maxLeadAgeDays) || returned.has(l.crmLeadId);
    if (ok && l.outcome === "Open") seen.add(l.crmLeadId);
    return ok && l.outcome === "Open";
  });
  const maxValue = Math.max(0, ...pool.map((l) => l.estimateValue ?? 0));
  const scored = pool.map((lead) => {
    const since = daysSinceContact(lead, dataDay);
    const waited = since ?? wholeDays(lead.consultDate, dataDay);
    const parts = {
      value: maxValue > 0 ? (lead.estimateValue ?? 0) / maxValue : 0,
      likelihood: likelihood(lead.probability) ?? 0.5,
      waiting: Math.min(1, waited / Math.max(1, s.waitingFullDays)),
      overdue: followUpPassed(lead, dataDay) ? 1 : 0,
    };
    const score =
      Math.round(
        1000 *
          (s.weights.value * parts.value +
            s.weights.likelihood * parts.likelihood +
            s.weights.waiting * parts.waiting +
            s.weights.overdue * parts.overdue),
      ) / 1000;
    return {
      lead,
      score,
      waited,
      daysSinceContact: since,
      returned: returned.has(lead.crmLeadId),
    };
  });
  scored.sort(
    (a, b) =>
      Number(b.returned) - Number(a.returned) ||
      b.score - a.score ||
      b.waited - a.waited ||
      a.lead.crmLeadId.localeCompare(b.lead.crmLeadId),
  );
  return {
    qualifying: scored.length,
    ranked: scored.slice(0, s.cap).map((x, i) => ({
      lead: x.lead,
      rank: i + 1,
      score: x.score,
      daysSinceContact: x.daysSinceContact,
      returned: x.returned,
    })),
  };
}
