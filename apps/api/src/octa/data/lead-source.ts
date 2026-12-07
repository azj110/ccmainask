import { snapshotAt } from "./snapshot.js";
import type { AggregateSource } from "./engine.js";
import {
  CAPTURE_KEYS_EXISTS_SQL,
  CAPTURE_KEYS_FRESH_MS,
  CAPTURE_KEYS_MARK,
  CAPTURE_SOURCE_MARK,
  CAPTURE_KEYS_STAMP_SQL,
  swapCaptureKeys,
} from "./capture-keys.js";
import {
  COMPANY_TYPE,
  COMPANY_TYPE_STORED,
  COMPANY_TYPE_TABLE,
} from "./cohort.js";
import { d1Day } from "./d1.js";

export const LIVE_LEADS = "care.opd_captured_ultimate";
export const SUMMARY_LEADS = "care.captured_leads_summary";
/**
 * Patient lists' own hourly copy, apart from the cards' summary so nothing that reads that table
 * changes. Built by care.refresh_octa_list_leads() (docs/sql/octa-list-leads.sql); until it exists
 * and holds rows, lists read as before. Same columns and predicates as the live view.
 */
export const LIST_LEADS = "care.octa_list_leads";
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

/**
 * What a patient list reads beyond the cards' columns. The refresh procedure in SOURCE_COHORT.md adds
 * them; until the owner has run it, the catalog says they are absent and lists stay on the live view.
 */
export const LIST_COLUMNS = [
  "name",
  "estimate_payors",
  "last_activity_date",
  "note",
  "followupdate",
] as const;
export const LIST_LEADS_EXISTS_SQL = `SELECT 1 present FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='care' AND c.relname='octa_list_leads'`;
export const LIST_LEADS_SQL = `SELECT TO_CHAR(MAX(refreshed_at),'YYYY-MM-DD"T"HH24:MI:SS"Z"') refreshed_at FROM ${LIST_LEADS}`;
/** The procedure that rebuilds LIST_LEADS (docs/sql/octa-list-leads.sql): present, or nothing to run. */
export const LIST_LEADS_PROCEDURE_SQL = `SELECT 1 present FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='care' AND p.proname='refresh_octa_list_leads'`;
export const LIST_LEADS_REFRESH_SQL = "CALL care.refresh_octa_list_leads()";
/** K06's stored billed consultation fees (docs/sql/octa-consult-fee.sql), rebuilt with the lists. */
export const CONSULT_FEE_PROCEDURE_SQL = `SELECT 1 present FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='care' AND p.proname='refresh_octa_consult_fee'`;
export const CONSULT_FEE_EXISTS_SQL = `SELECT 1 present FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='care' AND c.relname='octa_consult_fee'`;
export const CONSULT_FEE_REFRESH_SQL = "CALL care.refresh_octa_consult_fee()";
/** The census payor types (docs/sql/octa-census-payor.sql), rebuilt with the lists. */
export const CENSUS_PAYOR_PROCEDURE_SQL = `SELECT 1 present FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='care' AND p.proname='refresh_octa_census_payor'`;
export const CENSUS_PAYOR_EXISTS_SQL = `SELECT 1 present FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='care' AND c.relname='octa_census_payor'`;
export const CENSUS_PAYOR_REFRESH_SQL = "CALL care.refresh_octa_census_payor()";
/**
 * The admissions' company payor types (docs/sql/octa-company-type.sql), rebuilt with the census payor
 * types and whenever its upto is not the current D-1 day (d1.ts), which it is built up to.
 */
export const COMPANY_TYPE_PROCEDURE_SQL = `SELECT 1 present FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='care' AND p.proname='refresh_octa_company_type'`;
export const COMPANY_TYPE_EXISTS_SQL = `SELECT 1 present FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='care' AND c.relname='octa_company_type'`;
export const COMPANY_TYPE_UPTO_SQL = `SELECT TO_CHAR(MAX(upto),'YYYY-MM-DD') upto FROM ${COMPANY_TYPE_TABLE}`;
export const companyTypeRefreshSql = (day: string) => {
  if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error("bad D-1 day");
  return `CALL care.refresh_octa_company_type('${day}')`;
};
/**
 * When the lists' table is rebuilt: at the update times every KPI follows (owner decision 2026-12-07,
 * snapshot.ts; before, 9 am, noon, 3 pm, 6 pm and 9 pm). The warm-up runs at each and rebuilds a copy
 * older than the standing update.
 */
export function lastListLeadsSlot(now: Date): Date {
  return snapshotAt(now.getTime());
}
export const LIST_SOURCE_READY_SQL = `SELECT COUNT(*) present FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='care' AND c.relname='captured_leads_summary' AND a.attnum>0 AND NOT a.attisdropped AND a.attname IN (${LIST_COLUMNS.map((c) => `'${c}'`).join(",")})`;

const iso = (value: unknown): string | null => {
  if (!value) return null;
  const date = new Date(value as string | Date);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

/**
 * Ran out of time, as opposed to the source refusing the read. The live view is the slower read, and
 * the request has no budget left for it, so a timeout keeps the summary and its refresh time.
 */
export function isTimeout(error: unknown): boolean {
  const e = error as { code?: unknown; name?: unknown; message?: unknown };
  return (
    e?.code === "57014" ||
    e?.name === "AbortError" ||
    e?.name === "RequestDeadlineError" ||
    // Not in the cache is no more a refusal than a timeout: the read ends and goes to the source.
    e?.name === "FigureCacheMiss" ||
    /timeout|budget exhausted/i.test(String(e?.message ?? ""))
  );
}

/**
 * Points lead reads at the summary table once it exists and holds rows. Anything else, a missing or
 * empty table, an unreadable catalog or a failed read, falls back to the live view for this load,
 * so an empty table can never show as zero leads. A timeout is not a failed read: it fails this load's
 * statement instead of going live. Same column names and predicates on both, so only
 * the table name changes. needsListColumns: a patient list, which also needs LIST_COLUMNS to be there.
 */
export function withLeadSource(
  source: AggregateSource,
  { needsListColumns = false }: { needsListColumns?: boolean } = {},
): {
  info: LeadSource;
  query: AggregateSource;
} {
  const info: LeadSource = { kind: "live", refreshedAt: null, stale: false };
  /** The copy the live view's name is swapped for, once resolved to anything but live. */
  let table: string = SUMMARY_LEADS;
  const use = (name: string, refreshed: unknown) => {
    const refreshedAt = iso(refreshed);
    if (!refreshedAt) return false;
    table = name;
    info.kind = "summary";
    info.refreshedAt = refreshedAt;
    info.stale = Date.now() - Date.parse(refreshedAt) > SUMMARY_STALE_MS;
    return true;
  };
  let resolved: Promise<void> | undefined;
  const resolve = () =>
    (resolved ??= (async () => {
      // A list tries its own table first: it carries every list column by construction.
      if (needsListColumns)
        try {
          if (
            (await source(LIST_LEADS_EXISTS_SQL, []))[0] &&
            use(LIST_LEADS, (await source(LIST_LEADS_SQL, []))[0]?.refreshed_at)
          )
            return;
        } catch (error) {
          if (isTimeout(error)) throw error;
          // Unreadable: carry on as before this table existed.
        }
      try {
        if (!(await source(LEAD_SOURCE_EXISTS_SQL, []))[0]) return;
        if (
          needsListColumns &&
          Number((await source(LIST_SOURCE_READY_SQL, []))[0]?.present) !==
            LIST_COLUMNS.length
        )
          return;
        use(
          SUMMARY_LEADS,
          (await source(LEAD_SOURCE_SQL, []))[0]?.refreshed_at,
        );
      } catch (error) {
        if (isTimeout(error)) throw error;
        // An unreadable catalog or summary stays live.
      }
    })());
  // Compliance's capture keys: the stored table while it is there and fresh, else built in the statement.
  let keysReady: Promise<boolean> | undefined;
  const storedKeys = () =>
    (keysReady ??= (async () => {
      try {
        if (!(await source(CAPTURE_KEYS_EXISTS_SQL, []))[0]) return false;
        const at = iso(
          (await source(CAPTURE_KEYS_STAMP_SQL, []))[0]?.refreshed_at,
        );
        return !!at && Date.now() - Date.parse(at) <= CAPTURE_KEYS_FRESH_MS;
      } catch (error) {
        if (isTimeout(error)) throw error;
        return false;
      }
    })());
  // On the live view, inline capture keys read the lists' copy when there is one (capture-keys.ts).
  let listCopy: Promise<boolean> | undefined;
  const liveSql = async (sql: string) => {
    const marked = LIVE_LEADS + CAPTURE_SOURCE_MARK;
    if (!sql.includes(marked)) return sql;
    listCopy ??= (async () => {
      try {
        return !!(await source(LIST_LEADS_EXISTS_SQL, []))[0];
      } catch (error) {
        if (isTimeout(error)) throw error;
        return false;
      }
    })();
    return (await listCopy) ? sql.replaceAll(marked, LIST_LEADS) : sql;
  };
  const leadQuery: AggregateSource = async (sql, values) => {
    if (!sql.includes(LIVE_LEADS)) return source(sql, values);
    await resolve();
    if (info.kind === "live") return source(await liveSql(sql), values);
    try {
      return await source(sql.replaceAll(LIVE_LEADS, table), values);
    } catch (error) {
      if (isTimeout(error)) throw error;
      console.error(
        JSON.stringify({ event: "octa_lead_source_fell_back_to_live" }),
      );
      info.kind = "live";
      info.refreshedAt = null;
      info.stale = false;
      return source(await liveSql(sql), values);
    }
  };
  // The company payor types: the stored table while it is built up to today's D-1 day, the day every
  // statement's care.master stops at (d1.ts), so both forms give each name the same type.
  let companyReady: Promise<boolean> | undefined;
  const storedCompany = () =>
    (companyReady ??= (async () => {
      try {
        if (!(await source(COMPANY_TYPE_EXISTS_SQL, []))[0]) return false;
        const upto = (await source(COMPANY_TYPE_UPTO_SQL, []))[0]?.upto;
        return String(upto ?? "") === d1Day();
      } catch (error) {
        if (isTimeout(error)) throw error;
        return false;
      }
    })());
  const keysQuery: AggregateSource = async (sql, values) => {
    if (!sql.includes(CAPTURE_KEYS_MARK)) return leadQuery(sql, values);
    if (await storedKeys())
      try {
        return await leadQuery(swapCaptureKeys(sql, true), values);
      } catch (error) {
        if (isTimeout(error)) throw error;
        console.error(
          JSON.stringify({ event: "octa_capture_keys_fell_back_to_inline" }),
        );
        keysReady = Promise.resolve(false);
      }
    return leadQuery(swapCaptureKeys(sql, false), values);
  };
  return {
    info,
    query: async (sql, values) => {
      if (!sql.includes(COMPANY_TYPE)) return keysQuery(sql, values);
      if (await storedCompany())
        try {
          return await keysQuery(
            sql.replaceAll(COMPANY_TYPE, COMPANY_TYPE_STORED),
            values,
          );
        } catch (error) {
          if (isTimeout(error)) throw error;
          console.error(
            JSON.stringify({ event: "octa_company_type_fell_back_to_inline" }),
          );
          companyReady = Promise.resolve(false);
        }
      return keysQuery(sql, values);
    },
  };
}
