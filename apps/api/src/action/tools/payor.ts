/**
 * US-1.21 payor split (lane am-ledger-tools): OP to IP for a date range by payor, under Command Center's
 * own rules, read through the connector's warehouse path (scoped SQL, masked schema for non-analysts).
 *
 * No new rule: the headline OP to IP is the connector's op_to_ip (headline_eligible OP billed and
 * admitted, COPC inside Banjara on conversion_unit_key). The payor is cc_ai's payor_type (the company
 * type from care.master, a scheme name filed under Corporate reads as Scheme) and its group is cc_ai's
 * payor_group (the 11 CTI company types of CARE's mapping sheet; everything else, schemes included,
 * is Non-CTI). Cash and insurance are payor types in that list.
 */
import { z } from "zod";
import type { Principal } from "../contracts.js";
import { addDays, isDay } from "../settings/calendar.js";
import { StillRunning, type Table } from "../../talk/cc-ai.js";
import { forSchema, unitKeys } from "../../talk/connector-data.js";
import { scopeCcAiSql } from "../../talk/scope-sql.js";
import type { ToolsDeps } from "./deps.js";
import { settingNumber } from "./settings-read.js";
import { TOOL_KEYS } from "./settings-defs.js";

export const payorArgsSchema = z
  .object({
    from: z.string().refine(isDay, "from must be a date like 2026-11-01"),
    to: z.string().refine(isDay, "to must be a date like 2026-11-30"),
    units: z.array(z.string().min(1).max(64)).max(20).optional(),
  })
  .strict();
export type PayorArgs = z.infer<typeof payorArgsSchema>;

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function payorSplitSql(
  units: readonly string[],
  from: string,
  to: string,
) {
  const u = unitKeys([...units], true)
    .map(lit)
    .join(",");
  const hi = addDays(to, 1);
  const type = "COALESCE(NULLIF(TRIM(payor_type), ''), '(blank)')";
  return `WITH o AS (SELECT conversion_unit_key u, ${type} t, payor_group g, SUM(headline_eligible) billed FROM cc_ai.opd_visit WHERE conversion_unit_key IN (${u}) AND visit_date >= '${from}' AND visit_date < '${hi}' GROUP BY 1, 2, 3),
a AS (SELECT conversion_unit_key u, ${type} t, payor_group g, SUM(headline_eligible) admitted FROM cc_ai.admission WHERE conversion_unit_key IN (${u}) AND admission_date >= '${from}' AND admission_date < '${hi}' GROUP BY 1, 2, 3)
SELECT COALESCE(o.u, a.u) AS unit, COALESCE(o.g, a.g) AS payor_group, COALESCE(o.t, a.t) AS payor_type, COALESCE(o.billed, 0) AS headline_billed, COALESCE(a.admitted, 0) AS headline_admitted
FROM o FULL OUTER JOIN a ON a.u = o.u AND a.t = o.t AND a.g = o.g ORDER BY 1, 2, 3`;
}

const pct = (admitted: number, billed: number) =>
  billed > 0 ? Math.round((10000 * admitted) / billed) / 100 : null;

export type PayorSplit =
  | {
      status: "ok";
      from: string;
      to: string;
      units: string[];
      rule: string;
      byPayor: {
        unit: string;
        payorGroup: string;
        payorType: string;
        billed: number;
        admitted: number;
        opToIpPct: number | null;
      }[];
      byGroup: {
        payorGroup: string;
        billed: number;
        admitted: number;
        opToIpPct: number | null;
      }[];
    }
  | { status: "running"; ticket: string; message: string }
  | { status: "unavailable"; reason: string };

export const PAYOR_RULE =
  "Headline OP to IP (Command Center U1: OP billed and admitted, COPC inside Banjara). Payor = the company type from care.master; a scheme name filed under Corporate counts as Scheme. CTI = CARE's 11 CTI company types; everything else, schemes included, is Non-CTI. OP to IP % is null where no OP was billed.";

export async function payorSplit(
  d: ToolsDeps,
  p: Principal,
  units: readonly string[],
  args: PayorArgs,
): Promise<PayorSplit> {
  if (args.to < args.from)
    return { status: "unavailable", reason: "to is before from." };
  const max = await settingNumber(d, TOOL_KEYS.payorMaxDays);
  const span =
    (Date.parse(`${args.to}T00:00:00Z`) -
      Date.parse(`${args.from}T00:00:00Z`)) /
      86_400_000 +
    1;
  if (span > max)
    return {
      status: "unavailable",
      reason: `At most ${max} days at a time (setting ${TOOL_KEYS.payorMaxDays}).`,
    };
  if (!d.warehouse)
    return {
      status: "unavailable",
      reason: "The data warehouse is not connected yet.",
    };
  const sql = forSchema(
    scopeCcAiSql(payorSplitSql(units, args.from, args.to), [...p.unitKeys]),
    d.warehouse.schema,
  );
  let table: Table;
  try {
    table = await d.warehouse.run(sql);
  } catch (e) {
    if (e instanceof StillRunning)
      return {
        status: "running",
        ticket: `${e.id}|csv:2000`,
        message: `Still running. Call get_result with ticket "${e.id}|csv:2000" in about 10 seconds.`,
      };
    throw e;
  }
  const col = (name: string) => table.columns.indexOf(name);
  const [cu, cg, ct, cb, ca] = [
    "unit",
    "payor_group",
    "payor_type",
    "headline_billed",
    "headline_admitted",
  ].map(col) as [number, number, number, number, number];
  const byPayor = table.rows.map((r) => {
    const billed = Number(r[cb] ?? 0);
    const admitted = Number(r[ca] ?? 0);
    return {
      unit: String(r[cu]),
      payorGroup: String(r[cg] ?? "Non-CTI"),
      payorType: String(r[ct]),
      billed,
      admitted,
      opToIpPct: pct(admitted, billed),
    };
  });
  const groups = new Map<string, { billed: number; admitted: number }>();
  for (const r of byPayor) {
    const g = groups.get(r.payorGroup) ?? { billed: 0, admitted: 0 };
    g.billed += r.billed;
    g.admitted += r.admitted;
    groups.set(r.payorGroup, g);
  }
  return {
    status: "ok",
    from: args.from,
    to: args.to,
    units: [...units],
    rule: PAYOR_RULE,
    byPayor,
    byGroup: [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([payorGroup, g]) => ({
        payorGroup,
        ...g,
        opToIpPct: pct(g.admitted, g.billed),
      })),
  };
}
