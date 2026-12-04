import { withRedshift } from "../../../redshift-source.js";
import {
  loadMetrics,
  metricsCredentials,
  type AggregateSource,
  type DataFilter,
} from "../../data/engine.js";
import { readFeeds, readFigures } from "../../data/figure-cache.js";
import {
  LEAD_SOURCE_EXISTS_SQL,
  LEAD_SOURCE_SQL,
  SUMMARY_STALE_MS,
  withLeadSource,
} from "../../data/lead-source.js";
import { groupMatrixSql } from "../../data/sections.js";
import { withSpecialty, withReportedRules } from "../../data/specialty.js";
import { clusterAssignments } from "../../platform/users.js";
import { istDate } from "../../platform/store.js";
import { queryDelivery } from "../delivery-log.js";
import { listTemplates } from "../templates.js";
import type { FigureSource, MatrixRow, ReadFilters } from "./figures.js";
import { addDays, istDay } from "./periods.js";

/**
 * Lane trg-engine: the real reads behind FigureSource and SystemSource. Each goes through the app's own
 * read path (figure cache first, then Redshift, SELECT only), so a trigger's figure is the screen's.
 * Tests never import this file's network paths: they inject fakes into engineDeps (engine.ts).
 */

const dataFilter = (
  from: string,
  to: string,
  filters: ReadFilters,
  unitKeys: string[],
): DataFilter => ({
  from,
  to,
  unitKeys,
  payor: filters.payor,
  casemix: "All",
  base: filters.base,
  specialty: filters.specialty,
});

const n = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};

export const realFigureSource: FigureSource = {
  async units({ from, to, filters, unitKeys }) {
    // As platform/alerts.ts: every unit in one read; a failed statement or a stale lead copy means the
    // read cannot be trusted, so every scope on it is "not checked".
    const result = await loadMetrics(
      dataFilter(from, to, filters, unitKeys),
      false,
    );
    return {
      units: result.units,
      problem: result.failed?.length
        ? "read_incomplete"
        : result.leadSource?.stale || result.figures?.stale
          ? "stale_data"
          : null,
    };
  },
  async matrix({ from, to, filters, unitKeys }) {
    // The Conversion page's department and doctor table (sections.ts matrixSql), case mix All.
    const read = groupMatrixSql(dataFilter(from, to, filters, unitKeys));
    const { value, figures } = await readFigures(
      async (query: AggregateSource) => {
        const lead = withLeadSource(query);
        const rows = await withSpecialty(
          withReportedRules(lead.query),
          filters.specialty,
        )(read.sql, read.values);
        return { rows, stale: lead.info.stale };
      },
      {
        connect: (work) =>
          withRedshift(work, metricsCredentials, { reserveMs: 1000 }),
      },
    );
    const rows: MatrixRow[] = value.rows.map((r) => ({
      department: String(r.department ?? "(blank)"),
      doctor: String(r.doctor ?? "(unmapped)"),
      billed: n(r.billed),
      captured: n(r.captured),
      matched: n(r.matched),
      advised: n(r.advised),
      admitted: n(r.admitted),
      lost: n(r.lost),
      hisAdm: n(r.his_adm),
    }));
    return {
      rows,
      problem: value.stale || figures?.stale ? "stale_data" : null,
    };
  },
  clusters: () => clusterAssignments(),
};

// ---------- system events (PRD T2.3) ----------

export type LateFeed = {
  feed: string;
  label: string;
  lastDay: string | null;
  late: boolean;
};
export type SystemSource = {
  /** Each feed and whether it is later than its expected time. Null: could not be read. */
  feeds(asOf: Date): Promise<LateFeed[] | null>;
  /** WhatsApp messages that failed in (since, until]. Null: could not be read. */
  failedMessages(since: Date, until: Date): Promise<number | null>;
  /** Templates Meta rejected, paused or disabled. */
  templateProblems(): Promise<{ id: string; name: string; status: string }[]>;
};

const FEED_LABEL: Record<string, string> = {
  op: "OP visits",
  admission: "Admissions",
  billing: "Billing",
  leads: "Captured leads copy",
};

/**
 * When a feed is late (clock rules from data/freshness.ts, no new rule on the data): OP visits are final
 * at 06:00 IST the next day and admissions at 03:00, so after those hours yesterday must be there;
 * billing lands a day or two behind, so later than the day before yesterday is late; the leads copy is
 * late when two hourly refreshes were missed (lead-source.ts SUMMARY_STALE_MS).
 */
export function lateFeeds(
  feeds: { feed: string; last_day: string | null }[],
  leadsRefreshedAt: string | null,
  asOf: Date,
): LateFeed[] {
  const today = istDay(asOf);
  const hour = new Date(asOf.getTime() + 330 * 60_000).getUTCHours();
  const yesterday = addDays(today, -1);
  const expected: Record<string, string | null> = {
    op: hour >= 6 ? yesterday : addDays(today, -2),
    admission: hour >= 3 ? yesterday : addDays(today, -2),
    billing: addDays(today, -2),
  };
  const out: LateFeed[] = feeds
    .filter((f) => f.feed in expected)
    .map((f) => ({
      feed: f.feed,
      label: FEED_LABEL[f.feed] ?? f.feed,
      lastDay: f.last_day,
      late: !f.last_day || f.last_day < expected[f.feed]!,
    }));
  if (leadsRefreshedAt !== undefined)
    out.push({
      feed: "leads",
      label: FEED_LABEL.leads!,
      lastDay: leadsRefreshedAt ? istDay(new Date(leadsRefreshedAt)) : null,
      late:
        !leadsRefreshedAt ||
        asOf.getTime() - Date.parse(leadsRefreshedAt) > SUMMARY_STALE_MS,
    });
  return out;
}

export const realSystemSource: SystemSource = {
  async feeds(asOf) {
    try {
      return await withRedshift(
        async (query) => {
          const feeds = await readFeeds(query);
          const present = (await query(LEAD_SOURCE_EXISTS_SQL, []))[0];
          const refreshed = present
            ? ((await query(LEAD_SOURCE_SQL, []))[0]?.refreshed_at ?? null)
            : null;
          return lateFeeds(
            feeds,
            refreshed === null ? null : String(refreshed),
            asOf,
          );
        },
        metricsCredentials,
        { reserveMs: 1000 },
      );
    } catch {
      return null;
    }
  },
  async failedMessages(since, until) {
    try {
      const { records } = await queryDelivery({
        from: istDate(since),
        to: istDate(until),
        status: "failed",
      });
      const lo = since.toISOString();
      const hi = until.toISOString();
      return records.filter((r) => {
        const at =
          [...r.trail].reverse().find((t) => t.status === "failed")?.at ?? r.at;
        return at > lo && at <= hi;
      }).length;
    } catch {
      return null;
    }
  },
  async templateProblems() {
    return (await listTemplates())
      .filter((t) =>
        ["rejected_by_meta", "paused", "disabled"].includes(t.status),
      )
      .map((t) => ({ id: t.id, name: t.name, status: t.status }));
  },
};
