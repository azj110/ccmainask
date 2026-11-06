import type { AggregateSource } from "./engine.js";

export const LIVE_LEADS = "care.opd_captured_ultimate";
export const MATERIALIZED_LEADS = "care.mv_captured_leads";

/** Where lead metrics came from on this load, and how fresh that copy is. */
export type LeadSource = {
  kind: "materialized" | "live";
  refreshedAt: string | null;
  stale: boolean;
};

// Catalogs only, so an absent view returns no row rather than a failing statement. The existence
// check is leader-node and fast (measured 0.3 s); the system views below take seconds (measured
// 3.8 s), so are read only once the view exists.
export const LEAD_SOURCE_EXISTS_SQL = `SELECT 1 present FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='care' AND c.relname='mv_captured_leads'`;
export const LEAD_SOURCE_SQL = `SELECT i.is_stale,(SELECT MAX(r.endtime) FROM svl_mv_refresh_status r WHERE TRIM(r.schema_name)='care' AND TRIM(r.mv_name)='mv_captured_leads' AND r.status NOT ILIKE '%fail%' AND r.status NOT ILIKE '%abort%' AND r.status NOT ILIKE '%cancel%' AND r.status NOT ILIKE '%error%') refreshed_at FROM svv_mv_info i WHERE TRIM(i.schema_name)='care' AND TRIM(i.name)='mv_captured_leads'`;

const iso = (value: unknown): string | null => {
  if (!value) return null;
  const date = new Date(value as string | Date);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/**
 * Points lead reads at the materialized view once the catalog shows it exists. Anything else, a
 * missing view, an unreadable catalog or a failed read, falls back to the live view for this load.
 * Same column names and predicates on both, so only the table name changes. The drill stays live.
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
        info.kind = "materialized";
        const row = (await source(LEAD_SOURCE_SQL, []))[0];
        if (!row) return;
        info.refreshedAt = iso(row.refreshed_at);
        info.stale = row.is_stale === true || row.is_stale === "t";
      } catch {
        // Unreadable catalog stays live; an unreadable refresh time just stays unknown.
      }
    })());
  return {
    info,
    query: async (sql, values) => {
      if (!sql.includes(LIVE_LEADS)) return source(sql, values);
      await resolve();
      if (info.kind === "live") return source(sql, values);
      try {
        return await source(
          sql.replaceAll(LIVE_LEADS, MATERIALIZED_LEADS),
          values,
        );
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
