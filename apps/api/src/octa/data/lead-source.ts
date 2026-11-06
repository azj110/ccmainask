import type { AggregateSource } from "./engine.js";

export const LIVE_LEADS = "care.opd_captured_ultimate";
export const SUMMARY_LEADS = "care.captured_leads_summary";
// Refresh runs hourly, so this means at least two refreshes were missed.
export const SUMMARY_STALE_MS = 3 * 3600 * 1000;

/** Where lead metrics came from on this load, and how fresh that copy is. */
export type LeadSource = {
  kind: "summary" | "live";
  refreshedAt: string | null;
  stale: boolean;
};

// Redshift can't build a materialized view on a regular view, so the summary is a plain table the
// refresh procedure rebuilds from the live view, stamping each row with the refresh time.
// The existence check is leader-node and fast, and returns no row rather than failing when absent.
export const LEAD_SOURCE_EXISTS_SQL = `SELECT 1 present FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='care' AND c.relname='captured_leads_summary'`;
export const LEAD_SOURCE_SQL = `SELECT TO_CHAR(MAX(refreshed_at),'YYYY-MM-DD"T"HH24:MI:SS"Z"') refreshed_at FROM ${SUMMARY_LEADS}`;

const iso = (value: unknown): string | null => {
  if (!value) return null;
  const date = new Date(value as string | Date);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/**
 * Points lead reads at the summary table once it exists and holds rows. Anything else, a missing or
 * empty table, an unreadable catalog or a failed read, falls back to the live view for this load,
 * so an empty table can never show as zero leads. Same column names and predicates on both, so only
 * the table name changes. The drill stays live.
 */
export function withLeadSource(source: AggregateSource): {
  info: LeadSource;
  query: AggregateSource;
} {
  const info: LeadSource = { kind: "live", refreshedAt: null, stale: false };
  let resolved: Promise<void> | undefined;
  const resolve = () =>
    (resolved ??= (async () => {
      try {
        if (!(await source(LEAD_SOURCE_EXISTS_SQL, []))[0]) return;
        const row = (await source(LEAD_SOURCE_SQL, []))[0];
        const refreshedAt = iso(row?.refreshed_at);
        if (!refreshedAt) return;
        info.kind = "summary";
        info.refreshedAt = refreshedAt;
        info.stale = Date.now() - Date.parse(refreshedAt) > SUMMARY_STALE_MS;
      } catch {
        // An unreadable catalog or summary stays live.
      }
    })());
  return {
    info,
    query: async (sql, values) => {
      if (!sql.includes(LIVE_LEADS)) return source(sql, values);
      await resolve();
      if (info.kind === "live") return source(sql, values);
      try {
        return await source(sql.replaceAll(LIVE_LEADS, SUMMARY_LEADS), values);
      } catch {
        console.error(
          JSON.stringify({ event: "octa_lead_source_fell_back_to_live" }),
        );
        info.kind = "live";
        info.refreshedAt = null;
        info.stale = false;
        return source(sql, values);
      }
    },
  };
}
