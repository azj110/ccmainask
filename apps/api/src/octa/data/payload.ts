import {
  CLUSTERS,
  UNIT_BY_KEY,
  UNIT_GROUPS,
  canonicalCluster,
} from "../units.js";
import type { OctaProfile } from "../platform-routes.js";
import type { EffectiveConfiguration } from "../platform/configuration.js";
import { billingLine, loadingLines } from "./freshness.js";
import { updateLine } from "./snapshot.js";
import { lateRequests } from "./late.js";
import {
  LATE_LOADING,
  pipelineAgeBuckets,
  type DataFilter,
  type loadMetrics,
} from "./engine.js";

type Result = Awaited<ReturnType<typeof loadMetrics>>;
const pct = (n: number | null, d: number | null) =>
  n === null || d === null || d === 0 ? null : (n / d) * 100;
const val = (u: Result["units"][number], id: string) =>
  typeof u.metrics[id]?.value === "number"
    ? (u.metrics[id].value as number)
    : null;
const monthLabelsFor = (date: string) =>
  Array.from({ length: 13 }, (_, i) =>
    new Intl.DateTimeFormat("en-GB", {
      month: "short",
      year: "2-digit",
      timeZone: "UTC",
    }).format(
      new Date(
        Date.UTC(
          Number(date.slice(0, 4)),
          Number(date.slice(5, 7)) - 13 + i,
          1,
        ),
      ),
    ),
  );

/**
 * A monthly count target over a date window: each calendar month the window touches contributes its
 * share of the month's days (a full month counts whole). Rounded to a whole admission.
 */
export function proRatedMonthlyTarget(
  monthly: number,
  from: string,
  to: string,
): number {
  const day = (iso: string) =>
    Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
  const start = day(from),
    end = day(to);
  let total = 0;
  for (
    let at = new Date(Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, 1));
    at.getTime() <= end;
    at = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1))
  ) {
    const first = at.getTime();
    const last = Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0);
    const days = Math.round((last - first) / 86_400_000) + 1;
    const covered =
      Math.round((Math.min(last, end) - Math.max(first, start)) / 86_400_000) +
      1;
    if (covered > 0) total += (monthly * covered) / days;
  }
  return Math.round(total);
}

// Pool source counts, never displayed percentages. A missing eligible child is
// unavailable; a successful zero denominator still contributes its real counts.
/**
 * Owner decision 2026-11-07: the pooled PET, CT, MRI and Lab rates leave out a unit with no billing feed
 * and say so, an exception to all-or-nothing. A unit with a feed whose read failed still blocks the total,
 * so a failure can never quietly shrink it. Which unit is read from its definition, never named here.
 */
const FEED_ONLY_POOLS: readonly string[] = [
  "G3",
  "U15", // PET
  "G4",
  "U16", // CT
  "G5",
  "U17", // MRI
];
const noBillingFeed = (u: Result["units"][number]) =>
  !UNIT_BY_KEY.get(u.key)?.master;
const excludedByFeed = (children: Result["units"]) =>
  children.some((u) => !noBillingFeed(u)) ? children.filter(noBillingFeed) : [];
export const excludesNote = (labels: string[]) =>
  `Excludes ${labels.join(", ")}: no billing feed`;
export const revenueExcludesNote = (labels: string[]) =>
  `Excludes ${labels.join(", ")}: no IP revenue billed on their conversions yet`;

export function poolMetrics(units: Result["units"]): Result["units"][number] {
  const conversion = units.filter(
    (u) =>
      !UNIT_BY_KEY.get(u.key)?.conversionInto ||
      !units.some(
        (parent) => parent.key === UNIT_BY_KEY.get(u.key)?.conversionInto,
      ),
  );
  const metrics: Result["units"][number]["metrics"] = {};
  const ids = new Set(units.flatMap((u) => Object.keys(u.metrics)));
  for (const id of ids) {
    // OPD Billed pools as the compliance % does: Banjara's figure already holds COPC.
    const every = conversion;
    const left = FEED_ONLY_POOLS.includes(id) ? excludedByFeed(every) : [];
    const children = every.filter((u) => !left.includes(u));
    const rows = children.map((u) => u.metrics[id]);
    const missing = {
      value: null,
      status: "source_unavailable",
      reason: "One or more eligible units lack source aggregates",
    };
    const backed = rows.filter(
      (m) => m && ["available", "no-data"].includes(m.status),
    ).length;
    // Named on the card: a sum over the units that answered is not the total for all of them.
    const flagged = children
      .filter((u) => u.metrics[id]?.note)
      .map((u) => u.label);
    // A billing feed that stops short of the dates says so plainly, unit by unit; any other unit note
    // still sends the reader to the unit.
    const lagged = children.filter((u) =>
      /^Billing last landed \d{4}-\d{2}-\d{2}, so it does not cover/.test(
        u.metrics[id]?.note ?? "",
      ),
    );
    const caveat = flagged.length
      ? {
          note:
            lagged.length === flagged.length
              ? lagged
                  .map(
                    (u) =>
                      `${u.label} billing runs to ${u.metrics[id]!.note!.slice(20, 30)}`,
                  )
                  .join("; ")
              : `Not comparable across all units: see ${flagged.join(", ")}. Open the unit for the reason.`,
        }
      : {};
    // Owner request 2026-11-19: revenue is the sum of the units that have it, naming the rest. IP
    // revenue lands only after discharge billing, and Raipur's never reaches its leads, so an
    // all-or-nothing total was blank nearly every month.
    const revenueFrom = ["C8", "U9"].includes(id)
      ? children.filter((u) => typeof u.metrics[id]?.value === "number")
      : [];
    if (rows.some((m) => m?.status === "pending")) {
      metrics[id] = { value: null, status: "pending", reason: LATE_LOADING };
    } else if (
      revenueFrom.length &&
      revenueFrom.length < children.length &&
      // A failed read is not "no revenue yet": it leaves no total, as for every other metric.
      !rows.some((m) => m?.status === "source_unavailable")
    ) {
      const out = children.filter((u) => !revenueFrom.includes(u));
      // A unit in the total whose billing stops short of the dates keeps saying so.
      const partial = revenueFrom.filter((u) => u.metrics[id]?.note);
      metrics[id] = {
        value: revenueFrom.reduce(
          (n, u) => n + (u.metrics[id]!.value as number),
          0,
        ),
        status: "available",
        excludes: out.map((u) => u.label),
        note: [
          revenueExcludesNote(out.map((u) => u.label)),
          ...(partial.length
            ? [
                `Partial billing for ${partial.map((u) => u.label).join(", ")}: open the unit for the dates`,
              ]
            : []),
        ].join(". "),
      };
    } else if (!rows.length || backed < rows.length) {
      metrics[id] = {
        value: null,
        status: "no-source",
        reason: `Data from ${backed} of ${rows.length} units, so no total is shown`,
      };
    } else if (
      id !== "U6" &&
      rows.every(
        (m) =>
          typeof m.numerator === "number" && typeof m.denominator === "number",
      )
    ) {
      const numerator = rows.reduce((n, m) => n + m.numerator!, 0);
      const denominator = rows.reduce((n, m) => n + m.denominator!, 0);
      const shown = left.length
        ? {
            excludes: left.map((u) => u.label),
            note: excludesNote(left.map((u) => u.label)),
          }
        : {};
      metrics[id] = {
        numerator,
        denominator,
        value: pct(numerator, denominator),
        status: denominator ? "available" : "no-data",
        ...caveat,
        ...shown,
        ...(left.length && "note" in caveat
          ? { note: `${shown.note}. ${caveat.note}` }
          : {}),
      };
    } else if (
      ["C2", "U2", "C3", "U3", "D1", "C7", "U8", "D6", "C8", "U9"].includes(
        id,
      ) &&
      rows.every((m) => typeof m.value === "number")
    ) {
      metrics[id] = {
        value: rows.reduce((n, m) => n + (m.value as number), 0),
        status: "available",
      };
    } else if (
      ["G9", "U11"].includes(id) &&
      rows.every((m) => Array.isArray(m.value))
    ) {
      const counts = new Map<string, number>();
      for (const m of rows)
        for (const r of m.value as { reason: string; count: number }[])
          counts.set(r.reason, (counts.get(r.reason) ?? 0) + r.count);
      metrics[id] = {
        value: [...counts].map(([reason, count]) => ({ reason, count })),
        status: "available",
      };
    } else if (id === "U12" && rows.every((m) => Array.isArray(m.value))) {
      // The same doctor in two units is one row: pool counts, then derive the ratio.
      const merged = new Map<string, Record<string, unknown>>();
      for (const m of rows)
        for (const row of m.value as Record<string, unknown>[]) {
          const key = JSON.stringify([row.department, row.doctor]);
          const prior = merged.get(key);
          merged.set(
            key,
            prior
              ? Object.fromEntries(
                  Object.entries(row).map(([k, v]) => [
                    k,
                    typeof v === "number" && typeof prior[k] === "number"
                      ? (prior[k] as number) + v
                      : v,
                  ]),
                )
              : { ...row },
          );
        }
      metrics[id] = {
        value: [...merged.values()].map((row) => ({
          ...row,
          conversionPct: pct(row.admitted as number, row.advised as number),
        })),
        status: "available",
      };
    } else metrics[id] = missing;
  }
  const facts: Record<string, number | null> = {};
  for (const key of new Set(units.flatMap((u) => Object.keys(u.facts)))) {
    // A unit's own matched is a share of its own billed, so pools as billed does.
    const rows = key === "billed" || key === "matched" ? units : conversion;
    facts[key] =
      rows.length && rows.every((u) => typeof u.facts[key] === "number")
        ? rows.reduce((n, u) => n + u.facts[key]!, 0)
        : null;
  }
  // Revenue as its metric above (U9 is revenueL in lakhs): the units that have it, and none at all
  // when a unit's read failed.
  if (facts.revenueL === null && typeof metrics.U9?.value === "number")
    facts.revenueL = metrics.U9.value;
  // Distinct SLM identities and pipeline ages cannot be summed across units.
  facts.slms = null;
  facts.pipelineAvgAge =
    conversion.length &&
    conversion.every(
      (u) =>
        u.facts.pipeline === 0 ||
        (u.facts.pipeline != null && u.facts.pipelineAvgAge != null),
    ) &&
    facts.pipeline
      ? conversion.reduce(
          (n, u) => n + (u.facts.pipeline ?? 0) * (u.facts.pipelineAvgAge ?? 0),
          0,
        ) / facts.pipeline
      : null;
  // Counts, as every other rate here: a pooled percentage cannot be averaged from unit percentages.
  const labLeft = excludedByFeed(conversion);
  const labs = conversion
    .filter((u) => !labLeft.includes(u))
    .map((u) => [u.facts.labNumerator, u.facts.labDenominator]);
  const labBacked = labs.every(
    ([n, d]) => typeof n === "number" && typeof d === "number",
  );
  facts.labNumerator = labBacked
    ? labs.reduce((a, [n]) => a + (n as number), 0)
    : null;
  facts.labDenominator = labBacked
    ? labs.reduce((a, [, d]) => a + (d as number), 0)
    : null;
  facts.labPct =
    labBacked && facts.labDenominator
      ? pct(facts.labNumerator!, facts.labDenominator)
      : null;
  // LINAC and USG pool their counts too; facts above summed them, a percentage needs recomputing.
  for (const name of ["linac", "usg"]) {
    const n = facts[`${name}Numerator`] ?? null;
    const d = facts[`${name}Denominator`] ?? null;
    facts[`${name}Pct`] = n !== null && d ? pct(n, d) : null;
  }
  return {
    key: "scope",
    label: "Scope",
    metrics,
    facts,
    ...(labLeft.length ? { labExcludes: labLeft.map((u) => u.label) } : {}),
  };
}

/**
 * FILL WHEN THE SOURCE ARRIVES: Performance Matrix Budget, YTD and Landing (no source yet, 2026-11-07).
 * Return, by unit or scope name ("Group" or a cluster), then matrix key, then Base ("op", "adv"), fractions:
 * { budgetMtd, budgetYtd, actualYtd, landing }. Anything left out renders "Not available" and Shortfall
 * follows from what is present. The screen reads this and nothing else, so no UI change is needed.
 */
type MatrixPlanRow = {
  budgetMtd?: number;
  budgetYtd?: number;
  actualYtd?: number;
  landing?: number;
};
const matrixPlan = (): Record<
  string,
  Record<string, Record<string, MatrixPlanRow>>
> => ({});

export const ALL_UNITS = "All units";
const NOT_AVAILABLE = "Not available";
/** Spec E: LINAC is hidden where the unit has no Radiation Oncology department. */
export const NO_LINAC = "Unit has no LINAC";
type Card = {
  key: string;
  label: (op: boolean) => string;
  id?: string;
  fact?: string;
  matrix: string;
  blocked?: string;
  capability?: "pet" | "linac";
};
const opOr = (name: string) => (op: boolean) =>
  `${op ? "OP" : "Advised"} to ${name} %`;
// PRD ten cards. OPP counts the unit's own conversion mark after advice (D-06); LINAC counts a
// radiotherapy bill after a Radiation Oncology prescription (engine conversionFlagsSql).
const SCORECARDS: Card[] = [
  {
    key: "compliance",
    label: () => "Compliance %",
    id: "U4",
    matrix: "compliance",
  },
  {
    key: "advrate",
    label: () => "Admission advice %",
    id: "U5",
    matrix: "advised",
  },
  { key: "opip", label: opOr("IP"), id: "U1", matrix: "opip" },
  {
    key: "opp",
    label: opOr("OPP"),
    id: "G2",
    matrix: "opopp",
  },
  {
    key: "linac",
    label: opOr("LINAC"),
    fact: "linacPct",
    matrix: "oplinac",
    capability: "linac",
  },
  {
    key: "pet",
    label: opOr("PET"),
    id: "U15",
    matrix: "oppet",
    capability: "pet",
  },
  { key: "ct", label: opOr("CT"), id: "U16", matrix: "opct" },
  { key: "mri", label: opOr("MRI"), id: "U17", matrix: "opmri" },
  { key: "pharm", label: opOr("Pharmacy"), id: "U14", matrix: "oppharm" },
  { key: "lab", label: opOr("Lab"), fact: "labPct", matrix: "oplab" },
];
/** The count behind a card's rate: what converted, of what. */
const cardCount = (u: Result["units"][number], card: Card) =>
  card.fact
    ? {
        n: u.facts?.[`${card.key}Numerator`] ?? null,
        d: u.facts?.[`${card.key}Denominator`] ?? null,
      }
    : {
        n: card.id ? (u.metrics[card.id]?.numerator ?? null) : null,
        d: card.id ? (u.metrics[card.id]?.denominator ?? null) : null,
      };
type KpiCount = { n: number | null; d: number | null };
/**
 * Monthly counts by card, for the cards' Number view and the KPI table's service view; lm is the same
 * dates a month before. emr is the Compliance card's EMR captures; usg has no card.
 */
export type KpiCounts = Record<
  string,
  { n: (number | null)[]; d: (number | null)[]; lm: KpiCount }
>;
const cardValue = (u: Result["units"][number], card: Card) =>
  card.fact ? (u.facts?.[card.fact] ?? null) : card.id ? val(u, card.id) : null;

type DoctorInput = {
  department: string;
  doctor: string;
  advised: number | null;
  admitted: number | null;
};
const SOURCE_NOT_AVAILABLE = "Not available";
/**
 * U13 Top 5 Problem Doctors (owner decision 2026-11-06):
 * shortfall = max(0, advised x target - admitted from advised), target as a fraction.
 * Equal shortfalls share a rank, so every doctor at rank 5 or better is shown rather
 * than a hidden tie-break choosing among them; names order those rows for display only.
 * A doctor with a missing input has no score and is listed after the ranked rows.
 */
export function rankProblemDoctors(
  rows: DoctorInput[],
  target: number,
  bands: { on: number | null; watch: number | null },
) {
  const scored = rows.map((row) => {
    const complete = row.advised !== null && row.admitted !== null;
    const shortfall = complete
      ? // Rounded so floating-point noise cannot split a genuine tie.
        Math.round(Math.max(0, row.advised! * target - row.admitted!) * 1e6) /
        1e6
      : null;
    const rate = complete ? pct(row.admitted, row.advised) : null;
    const attainment =
      rate === null || target <= 0
        ? null
        : Math.round((rate / 100 / target) * 1e9) / 1e9;
    return {
      department: row.department,
      doctor: row.doctor,
      advised: row.advised,
      converted: row.admitted,
      rate,
      target: target * 100,
      shortfall,
      status:
        attainment === null || bands.on === null || bands.watch === null
          ? "neutral"
          : attainment >= bands.on
            ? "on"
            : attainment >= bands.watch
              ? "watch"
              : "off",
    };
  });
  const byName = (a: { doctor: string }, b: { doctor: string }) =>
    a.doctor.localeCompare(b.doctor);
  const ranked = scored
    .filter((row) => row.shortfall !== null)
    .sort((a, b) => b.shortfall! - a.shortfall! || byName(a, b));
  return [
    ...ranked
      .map((row) => ({
        ...row,
        rank: ranked.findIndex((r) => r.shortfall === row.shortfall) + 1,
      }))
      .filter((row) => row.rank <= 5),
    ...scored
      .filter((row) => row.shortfall === null)
      .sort(byName)
      .map((row) => ({ ...row, rank: null })),
  ];
}
/** The Command Center's month-on-month rows per service: [label, series, "pct" | "count" | reason]. */
const MOM_SERVICE_CARD: Record<string, string> = {
  "PET-CT": "pet",
  CT: "ct",
  MRI: "mri",
  LAB: "lab",
  Pharmacy: "pharm",
};
export const FLASH_HEADERS = [
  "Department",
  "Doctor",
  "OPD Billed",
  "Adm Advised",
  "Adm from Advised",
  "Pipeline",
  "Pipeline Value ₹L",
  "Conv% Adv (MTD)",
  "Conv% Adv (LMTD)",
  "OP→IP% MTD",
  "OP→IP% LMTD",
  "MoM Var",
  "Lost",
  "Lost%",
];

/** Unsupported positional datasets remain empty; never substitute sample rows. */
export function buildPayload(
  result: Result,
  filter: DataFilter,
  profile: OctaProfile,
  period: string,
  today: string,
  configuration: EffectiveConfiguration[] = [],
) {
  if (filter.unitKeys.some((key) => !profile.unitKeys.includes(key)))
    throw new Error("Unauthorized scorecard selection");
  const select = (rows: Result["units"], keys: string[]) =>
    keys.map(
      (key) =>
        rows.find((u) => u.key === key) ?? {
          key,
          label: UNIT_BY_KEY.get(key)!.label,
          facts: {},
          metrics: {},
        },
    );
  result = { ...result, units: select(result.units, filter.unitKeys) };
  const configFor = (key: string) =>
    configuration.find((c) => c.unitKey === key && c.page === "command-center");
  // Settings' cluster assignment wins; the constant is the default until one is saved.
  const clusterOf = (key: string) =>
    canonicalCluster(
      configuration.find((c) => c.unitKey === key)?.clusterKey ??
        UNIT_BY_KEY.get(key)?.cluster,
    );
  const approvedTarget = (keys: string[], name = "COMPLIANCE_TARGET") => {
    const values = keys.map((key) => configFor(key)?.targets[name]);
    return values.length &&
      values.every(
        (v) =>
          v?.approval === "approved" &&
          v.value !== null &&
          v.value === values[0]?.value,
      )
      ? values[0]!.value
      : null;
  };
  const bandsFor = (keys: string[]) =>
    Object.fromEntries(
      ["on", "watch"].map((band) => {
        const values = keys.map(
          (key) => configFor(key)?.statusBands[band]?.value,
        );
        return [
          band,
          values.length &&
          values.every((v) => typeof v === "number" && v === values[0])
            ? values[0]!
            : null,
        ];
      }),
    );
  const homeConfig = configFor(filter.unitKeys[0]!);
  // Governed configuration only: absent means not offered, never inferred from activity.
  const capable = (key: string, capability: "pet" | "linac") => {
    const saved = configuration
      .filter((c) => c.unitKey === key)
      .map(
        (c) =>
          (c.capabilities as Record<string, { value?: unknown } | undefined>)[
            capability
          ]?.value,
      );
    if (saved.includes(true)) return true;
    // LINAC follows the unit's own Radiation Oncology department (spec E: named at onboarding) until
    // Settings says otherwise. PET stays configured-only.
    return (
      capability === "linac" &&
      !saved.includes(false) &&
      (result.units.find((u) => u.key === key)?.facts?.linacDept ?? 0) > 0
    );
  };
  // First paint has not read the units' departments yet: LINAC waits for the services read.
  // A unit Settings is silent on, whose Radiation Oncology department the flags read didn't answer.
  const linacUnknown = (keys: string[]) =>
    keys.filter(
      (key) =>
        !configuration.some(
          (c) =>
            c.unitKey === key &&
            typeof (
              c.capabilities as Record<string, { value?: unknown } | undefined>
            ).linac?.value === "boolean",
        ) &&
        typeof result.units.find((u) => u.key === key)?.facts?.linacDept !==
          "number",
    );
  // First paint has not read the departments yet: LINAC waits for the services read.
  const linacPending = (keys: string[]) =>
    !keys.some((key) => capable(key, "linac")) &&
    linacUnknown(keys).some(
      (key) =>
        result.units.find((u) => u.key === key)?.metrics?.G2?.status ===
        "pending",
    );
  // The read ran and failed: say that, never "no LINAC".
  const linacUnread = (keys: string[]) => {
    const key = linacUnknown(keys)[0];
    return key
      ? (result.units.find((u) => u.key === key)?.metrics?.G2?.reason ??
          NOT_AVAILABLE)
      : null;
  };
  const empty = () => ({ metrics: {}, facts: {} }) as Result["units"][number];
  const scorecard = (keys: string[]) => {
    const aggregate = (rows: Result["units"], eligible = keys) => {
      if (!eligible.length) return empty();
      const selected = select(rows, eligible);
      return selected.length === 1 ? selected[0]! : poolMetrics(selected);
    };
    const current = aggregate(result.units);
    const monthly =
      result.periods?.months.map((p) => p.units) ??
      Array.from({ length: 13 }, () => [] as Result["units"]);
    const previous =
      period === "off"
        ? undefined
        : result.periods?.previous[period as "MoM" | "QoQ" | "YoY"];
    // A capability-gated service pools eligible units only, so a unit without
    // the service cannot dilute the denominator (addendum OQ1).
    const eligible = (card: Card) =>
      card.capability
        ? keys.filter((key) => capable(key, card.capability!))
        : keys;
    const kpiSeries = Object.fromEntries(
      SCORECARDS.map((card) => [
        card.key,
        monthly.map((units) =>
          units.length
            ? cardValue(aggregate(units, eligible(card)), card)
            : null,
        ),
      ]),
    );
    const monthCounts = (
      read: (u: Result["units"][number]) => {
        n: number | null;
        d: number | null;
      },
      keysOf: string[] = keys,
    ) => {
      const points = monthly.map((units) =>
        units.length ? read(aggregate(units, keysOf)) : { n: null, d: null },
      );
      const lastMonth = result.periods?.previous.MoM?.units;
      return {
        n: points.map((p) => p.n),
        d: points.map((p) => p.d),
        lm: lastMonth?.length
          ? read(aggregate(lastMonth, keysOf))
          : { n: null, d: null },
      };
    };
    const kpiCounts: KpiCounts = Object.fromEntries(
      SCORECARDS.map((card) => [
        card.key,
        monthCounts((u) => cardCount(u, card), eligible(card)),
      ]),
    );
    const emrOf = (u: Result["units"][number]) => ({
      n: u.facts.complianceEmr ?? null,
      d: u.facts.conversionBilled ?? null,
    });
    kpiCounts.emr = monthCounts(emrOf);
    kpiCounts.usg = monthCounts((u) => ({
      n: u.facts.usgNumerator ?? null,
      d: u.facts.usgDenominator ?? null,
    }));
    // Trend history, one point per month, from the same pooled monthly units as the KPI series.
    const factSeries = (
      read: (unit: Result["units"][number]) => number | null,
    ) => monthly.map((units) => (units.length ? read(aggregate(units)) : null));
    const history = {
      // Compliance trend, on the card's basis (COPC rolled into Banjara).
      billed: factSeries((u) => u.facts.conversionBilled ?? null),
      captured: factSeries((u) => u.facts.captured ?? null),
      // Compliance's numerator by month (owner decision 2026-12-01): billed rows with a capture.
      matched: factSeries((u) => u.facts.conversionMatched ?? null),
      // KPI sheet K01: the Conversion page's billed is every specialty's, as Compliance's.
      pageBilled: factSeries((u) => u.facts.conversionBilled ?? null),
      // K21, OP to IP without ER (the sheet's ideal logic): headline admissions / headline billed.
      opipNoER: factSeries((u) =>
        pct(u.facts.headlineAdmitted ?? null, u.facts.headlineBilled ?? null),
      ),
      capturePct: kpiSeries.compliance!,
      advisedPct: kpiSeries.advrate!,
      convPct: factSeries((u) =>
        pct(u.facts.admitted ?? null, u.facts.advised ?? null),
      ),
      lostPct: factSeries((u) =>
        pct(u.facts.lost ?? null, u.facts.advised ?? null),
      ),
      // The Conversion trend pop-up's counts (review 2026-12-02): each rate above is one of these over
      // another, so a quarter is its months' counts added, never an average of monthly rates.
      advised: factSeries((u) => u.facts.advised ?? null),
      admitted: factSeries((u) => u.facts.admitted ?? null),
      lost: factSeries((u) => u.facts.lost ?? null),
      hisAdm: factSeries((u) => u.facts.hisAdm ?? null),
      headlineAdmitted: factSeries((u) => u.facts.headlineAdmitted ?? null),
      headlineBilled: factSeries((u) => u.facts.headlineBilled ?? null),
      admittingAdmitted: factSeries((u) => u.facts.admittingAdmitted ?? null),
    };
    // USG has no Command Center card; its monthly rate pools the same way the cards' do.
    const usgSeries = factSeries((u) => u.facts.usgPct ?? null);
    kpiSeries.usg = usgSeries;
    const baseWord = filter.base === "op" ? "OP" : "Advised";
    const otherBase = filter.base === "op" ? "Advised" : "OP";
    const momRows: Record<
      string,
      [string, (number | null)[] | null, string][]
    > = {
      Admission: [
        ["Prescription Capture Compliance", kpiSeries.compliance!, "pct"],
        ["Advised To IP Conversion", history.convPct, "pct"],
        [
          "OP To IP Conversion % (with ER)",
          filter.base === "op" ? kpiSeries.opip! : null,
          "Not available on Advised base: switch Base to OP",
        ],
        [
          "OP To IP Conversion % (w/o ER)",
          filter.base === "op" ? history.opipNoER : null,
          "Not available on Advised base: switch Base to OP",
        ],
      ],
      ...Object.fromEntries(
        Object.entries(MOM_SERVICE_CARD).map(([service, key]) => [
          service,
          [
            ["Prescription Capture Compliance", kpiSeries.compliance!, "pct"],
            [`${baseWord} To ${service} Conversion`, kpiSeries[key]!, "pct"],
            [
              `${otherBase} To ${service} Conversion`,
              null,
              `Not available on ${baseWord} base: switch Base to ${otherBase}`,
            ],
          ],
        ]),
      ),
      USG: [
        ["Prescription Capture Compliance", kpiSeries.compliance!, "pct"],
        [`${baseWord} To USG Conversion`, usgSeries, "pct"],
        [
          `${otherBase} To USG Conversion`,
          null,
          `Not available on ${baseWord} base: switch Base to ${otherBase}`,
        ],
      ],
    };
    const cmdKpis = SCORECARDS.map((card) => {
      const now = aggregate(result.units, eligible(card));
      const metric = card.id ? now.metrics[card.id] : undefined;
      const value = cardValue(now, card);
      return {
        key: card.key,
        note:
          metric?.note ??
          (card.key === "lab" && value !== null && now.labExcludes
            ? excludesNote(now.labExcludes)
            : null),
        label: card.label(filter.base === "op"),
        series: kpiSeries[card.key]!,
        currentValue: value,
        previousValue: previous
          ? cardValue(aggregate(previous.units, eligible(card)), card)
          : null,
        ...(() => {
          const before = previous
            ? cardCount(aggregate(previous.units, eligible(card)), card)
            : { n: null, d: null };
          return { previousNumerator: before.n, previousDenominator: before.d };
        })(),
        ...(card.key === "compliance"
          ? {
              emrNow: emrOf(now).n,
              emrPrevious: previous
                ? emrOf(aggregate(previous.units, eligible(card))).n
                : null,
              // All the previous window's captures: the Vision AI share is of these, not of matched.
              previousCaptured: previous
                ? (aggregate(previous.units, eligible(card)).facts.captured ??
                  null)
                : null,
            }
          : {}),
        comparisonLabel: previous ? `${previous.from} – ${previous.to}` : null,
        target:
          card.key === "compliance" && approvedTarget(keys) !== null
            ? approvedTarget(keys)! * 100
            : null,
        targetApproved:
          card.key === "compliance" && approvedTarget(keys) !== null,
        statusBands: bandsFor(keys),
        nav: `goService('${card.key}')`,
        status:
          metric?.status ??
          (value !== null
            ? "available"
            : card.key === "linac" && linacPending(keys)
              ? "pending"
              : "source_unavailable"),
        reason:
          value === null
            ? card.key === "linac" && linacPending(keys)
              ? LATE_LOADING
              : card.key === "linac" && !eligible(card).length
                ? (linacUnread(keys) ?? NO_LINAC)
                : (card.blocked ?? metric?.reason ?? NOT_AVAILABLE)
            : null,
        numerator:
          metric?.numerator ??
          (card.fact ? (now.facts?.[`${card.key}Numerator`] ?? null) : null),
        denominator:
          metric?.denominator ??
          (card.fact ? (now.facts?.[`${card.key}Denominator`] ?? null) : null),
      };
    });
    /**
     * Spec v2 D-33 Admission Volume: the HIS admission count (KPI sheet K19, the Actual Admissions
     * figure) for the scope, against the previous period the other cards use, or against the approved
     * ADMISSION_VOLUME_TARGET. That target is admissions per unit per month: a scope's is the sum of its
     * units' targets, pro-rated to the window's days, and only when every unit has one approved.
     */
    const admissionVolume = (() => {
      const now = current.metrics.U2;
      const value = val(current, "U2");
      const monthlyTargets = keys.map((key) => {
        const t = configFor(key)?.targets.ADMISSION_VOLUME_TARGET;
        return t?.approval === "approved" && typeof t.value === "number"
          ? t.value
          : null;
      });
      const set = monthlyTargets.filter((t): t is number => t !== null);
      const perMonth =
        keys.length && set.length === keys.length
          ? set.reduce((a, b) => a + b, 0)
          : null;
      return {
        key: "admissionVolume",
        label: "Admission Volume",
        currentValue: value,
        previousValue: previous ? val(aggregate(previous.units), "U2") : null,
        comparisonLabel: previous ? `${previous.from} – ${previous.to}` : null,
        series: monthly.map((units) =>
          units.length ? val(aggregate(units), "U2") : null,
        ),
        status: value !== null ? "available" : "source_unavailable",
        reason: value === null ? (now?.reason ?? NOT_AVAILABLE) : null,
        target:
          perMonth === null
            ? null
            : {
                monthly: perMonth,
                window: proRatedMonthlyTarget(perMonth, filter.from, filter.to),
              },
        targetReason:
          perMonth !== null
            ? null
            : set.length
              ? `Target not set for ${keys.length - set.length} of ${keys.length} units`
              : "Target not set",
        nav: "goAdmissionService()",
      };
    })();
    const matrix = Object.fromEntries(
      SCORECARDS.map((card) => {
        const value = cmdKpis.find((c) => c.key === card.key)!.currentValue;
        const pooled = aggregate(result.units, eligible(card));
        const excludes =
          value === null
            ? undefined
            : card.id
              ? pooled.metrics[card.id]?.excludes
              : card.key === "lab"
                ? pooled.labExcludes
                : undefined;
        return [
          card.matrix,
          {
            op: filter.base === "op" && value !== null ? value / 100 : null,
            adv:
              filter.base === "advised" && value !== null ? value / 100 : null,
            ...(excludes?.length ? { excludes } : {}),
          },
        ];
      }),
    );
    // USG is not one of the ten cards, but the league's USG tab ranks units on it: the same pooled
    // facts.usgPct the Advised page's USG figure reads, never a new formula.
    const usgPct = current.facts.usgPct ?? null;
    matrix.opusg = {
      op: filter.base === "op" && usgPct !== null ? usgPct / 100 : null,
      adv: filter.base === "advised" && usgPct !== null ? usgPct / 100 : null,
    };
    return {
      cmdKpis,
      admissionVolume,
      matrix,
      kpiSeries,
      kpiCounts,
      history,
      momRows,
      metrics: current.metrics,
      totals: {
        billed: val(current, "U3"),
        admissions: val(current, "U2"),
        lost: val(current, "U8"),
        revenueL: val(current, "U9"),
        olderOpen: current.facts.olderOpen ?? null,
      },
      reasons:
        current.metrics.U11?.status === "available" &&
        Array.isArray(current.metrics.U11.value)
          ? (current.metrics.U11.value as { reason: string; count: number }[])
          : null,
    };
  };
  if (!result.units.length) throw new Error("No authorized unit data");
  // "All units" reads pooled counts, never the first unit and never averaged ratios.
  const pooledHome = result.units.length > 1;
  // A combined unit (units.ts UNIT_GROUPS) reads under its own name, not "All units".
  const pooledLabel =
    UNIT_GROUPS.find(
      (g) =>
        // Banjara's Both reads Banjara itself (COPC rolled in), so its name is the unit's already.
        !g.split &&
        g.members.length === filter.unitKeys.length &&
        g.members.every((m) => filter.unitKeys.includes(m.key)),
    )?.label ?? ALL_UNITS;
  const home = pooledHome
    ? { ...poolMetrics(result.units), key: "scope", label: pooledLabel }
    : result.units[0]!;
  const homeScorecard = scorecard(filter.unitKeys);
  type DoctorRow = {
    department: string;
    doctor: string;
    captured: number;
    advised: number;
    admitted: number;
    lost: number;
  };
  const doctors =
    home.metrics.U12?.status === "available" &&
    Array.isArray(home.metrics.U12.value)
      ? (home.metrics.U12.value as DoctorRow[])
      : [];
  const doctorsIn = (units: Result["units"]) => {
    if (!units.length) return null;
    const selected = select(units, filter.unitKeys);
    const metric = (selected.length > 1 ? poolMetrics(selected) : selected[0]!)
      .metrics.U12;
    return metric?.status === "available" && Array.isArray(metric.value)
      ? (metric.value as DoctorRow[])
      : null;
  };
  const doctorKey = (d: DoctorRow) => JSON.stringify([d.department, d.doctor]);
  const lastMonth = result.periods
    ? doctorsIn(result.periods.previous.MoM.units)
    : null;
  const flash = doctors.map((d) => {
    const prior = lastMonth?.find((p) => doctorKey(p) === doctorKey(d));
    const mtd = pct(d.admitted, d.advised);
    const lmtd = prior ? pct(prior.admitted, prior.advised) : null;
    // Billed, pipeline and OP to IP have no per-doctor engine aggregate here; the
    // Reports page table read (sections.ts) fills billed, pipeline and OP to IP MTD and LMTD.
    return [
      d.department,
      d.doctor,
      null,
      d.advised,
      d.admitted,
      null,
      null,
      mtd,
      lmtd,
      null,
      null,
      // MoM Var is OP to IP MTD − LMTD (care.flash_report mom_variance), so it waits for that read too.
      null,
      d.lost,
      pct(d.lost, d.advised),
    ];
  });
  // Column positions follow the v21 tracker, which the renderer formats by index.
  const momMonths = result.periods?.months.slice(-9) ?? [];
  const momMonthDoctors = momMonths.map((month) => doctorsIn(month.units));
  const momHeaders = momMonths.length
    ? [
        "Department",
        "Doctor",
        ...monthLabelsFor(filter.to)
          .slice(-9)
          .map((label) => label + " Adv-Adm"),
        "Selected range Adv-Adm Converted",
        "OPD Billed",
        "OPD Captured",
        "Compliance %",
        "Advised from Captured",
        "Advised %",
        "Admitted from Advised",
        "Admitted (HIS)",
        "OP To IP Conv %",
        "Pipeline",
        "Pipeline %",
        "Pipeline Value (Lacs)",
        "Lost Leads",
        "Lost %",
        "Wayforward cases",
        "Revenue",
        "Pipeline Remarks",
      ]
    : [];
  const momData = momMonths.length
    ? doctors.map((d) => {
        const ratio = (n: number, of: number) => (of ? n / of : null);
        return [
          d.department,
          d.doctor,
          ...momMonthDoctors.map((rows) => {
            const row = rows?.find((r) => doctorKey(r) === doctorKey(d));
            return row ? `${row.advised}-${row.admitted}` : null;
          }),
          `${d.advised}-${d.admitted}`,
          null,
          d.captured,
          null,
          d.advised,
          ratio(d.advised, d.captured),
          d.admitted,
          null,
          null,
          null,
          null,
          null,
          d.lost,
          ratio(d.lost, d.advised),
          null,
          null,
          null,
        ];
      })
    : [];
  const departments = [...new Set(doctors.map((d) => d.department))].map(
    (department) => {
      const rows = doctors.filter((d) => d.department === department);
      const sum = (key: "captured" | "advised" | "admitted" | "lost") =>
        rows.reduce((n, d) => n + d[key], 0);
      return [
        department,
        null,
        null,
        null,
        null,
        sum("captured"),
        null,
        sum("advised"),
        pct(sum("advised"), sum("captured")),
        sum("admitted"),
        pct(sum("admitted"), sum("advised")),
        sum("lost"),
        pct(sum("lost"), sum("advised")),
        null,
        null,
        null,
      ];
    },
  );
  const f = home.facts;
  const get = (key: string) => f[key] ?? null;
  const window = {
    from: filter.from,
    to: filter.to,
    label: `${filter.from} – ${filter.to}`,
  };
  const monthLabels = monthLabelsFor(filter.to);
  const unavailableSeries = (): (number | null)[] =>
    monthLabels.map(() => null);
  const trend = {
    labels: monthLabels,
    billed: homeScorecard.history.pageBilled,
    capPct: homeScorecard.history.capturePct,
    advPct: homeScorecard.history.advisedPct,
    lostPct: homeScorecard.history.lostPct,
    advIP: homeScorecard.history.convPct,
    opipER:
      filter.base === "op" ? homeScorecard.kpiSeries.opip : unavailableSeries(),
    opipNoER:
      filter.base === "op"
        ? homeScorecard.history.opipNoER
        : unavailableSeries(),
    // Counts behind the trend pop-up (review 2026-12-02). Leads read: matched, captured, advised,
    // admitted and lost. Headline read (always the OP base's figures): HIS admissions with ER (K20's
    // numerator), K21's without ER, and the admitting specialties' with ER, over K21's billed.
    matched: homeScorecard.history.matched,
    captured: homeScorecard.history.captured,
    advised: homeScorecard.history.advised,
    admitted: homeScorecard.history.admitted,
    lost: homeScorecard.history.lost,
    ...(filter.base === "op"
      ? {
          hisAdm: homeScorecard.history.hisAdm,
          headlineAdmitted: homeScorecard.history.headlineAdmitted,
          headlineBilled: homeScorecard.history.headlineBilled,
          admittingAdmitted: homeScorecard.history.admittingAdmitted,
        }
      : {
          hisAdm: unavailableSeries(),
          headlineAdmitted: unavailableSeries(),
          headlineBilled: unavailableSeries(),
          admittingAdmitted: unavailableSeries(),
        }),
  };
  const ageBuckets = pipelineAgeBuckets(f);
  const moveHospital = Array.isArray(home.metrics.U11?.value)
    ? ((home.metrics.U11.value as { reason: string; count: number }[]).find(
        (r) => r.reason === "Move to Another Hospital",
      )?.count ?? 0)
    : null;
  const pipelineSnapshot = get("pipeline");
  // Combined units (owner decision 2026-12-03, units.ts UNIT_GROUPS): one row per pair wherever the
  // hospitals are listed. Banjara's row already holds COPC (rolled in), so COPC's own row goes; Vizag's
  // two rows become one pooled row under the pair's name.
  const groupsHere = UNIT_GROUPS.filter((g) =>
    g.members.every((m) => result.units.some((u) => u.key === m.key)),
  );
  const pooledGroups = groupsHere
    .filter((g) => !g.split)
    .map((g) => {
      const members = result.units.filter((u) =>
        g.members.some((m) => m.key === u.key),
      );
      return {
        group: g,
        keys: members.map((u) => u.key),
        unit: { ...poolMetrics(members), key: g.key, label: g.label },
      };
    });
  const shownUnits: { key: string; label: string; keys: string[] }[] = [];
  for (const u of result.units) {
    const g = groupsHere.find((x) => x.members.some((m) => m.key === u.key));
    if (!g) shownUnits.push({ key: u.key, label: u.label, keys: [u.key] });
    else if (g.split) {
      if (u.key === g.members[0]!.key)
        shownUnits.push({ key: u.key, label: u.label, keys: [u.key] });
    } else if (!shownUnits.some((x) => x.key === g.key))
      shownUnits.push({
        key: g.key,
        label: g.label,
        keys: g.members.map((m) => m.key),
      });
  }
  const clusters = CLUSTERS.map((c) => ({
    name: c.label,
    units: shownUnits
      .filter((u) => clusterOf(u.keys[0]!) === c.key)
      .map((u) => u.label),
  })).filter((c) => c.units.length);
  const unavailable = {
    status: "source_unavailable",
    reason:
      "Dataset not implemented or source mapping not validated; empty arrays are not confirmed zero counts",
  };
  // Sections a page loads lazily (see sections.ts) are not listed: "not loaded
  // yet" and "not available" differ, and listing slm/reports here blocks the page.
  const missingSections = [
    ...(!result.periods ? ["trends", "cmdMom"] : []),
    // Reconciliation is three patient lists now (drill.ts LIST_SOURCES), read when opened.
    ...(ageBuckets.some(([, count]) => count === null)
      ? ["pipelineAgeBuckets"]
      : []),
    "slmCallCoverage",
    "slmConverted",
    "focus",
    "diag",
    "opp",
    "linac",
    "deptEcon",
    "metricInsights",
    ...(momData.length ? [] : ["reportsMom"]),
    ...(flash.length ? [] : ["reportsFlash"]),
    "config",
    "settings",
    "targets",
    "contacts",
  ];
  const normalizedMetrics = Object.fromEntries(
    result.units.map((u) => [
      u.key,
      Object.fromEntries(
        Object.entries(u.metrics).map(([id, m]) => [
          id,
          {
            ...m,
            status: [
              "available",
              "partial",
              "no-data",
              "dropped",
              "rolled-up",
            ].includes(m.status)
              ? m.status
              : "source_unavailable",
          },
        ]),
      ),
    ]),
  );
  const problemDoctors = (u: Result["units"][number], keys: string[]) => {
    const off = (reason: string) => ({
      status: "source_unavailable",
      reason,
      target: null as number | null,
      rows: [] as ReturnType<typeof rankProblemDoctors>,
    });
    if (keys.length !== 1)
      return off("Problem doctors rank within one unit: select a unit");
    const target = approvedTarget(keys, "ADVISED_TO_IP_TARGET");
    if (target === null) return off("No approved Advised to IP target");
    const matrix = u.metrics.U12;
    if (matrix?.status !== "available" || !Array.isArray(matrix.value))
      return off(matrix?.reason ?? SOURCE_NOT_AVAILABLE);
    const bands = bandsFor(keys);
    return {
      status: "available",
      reason: null as string | null,
      target: target * 100,
      rows: rankProblemDoctors(matrix.value as DoctorInput[], target, {
        on: bands.on ?? null,
        watch: bands.watch ?? null,
      }),
    };
  };
  // Same page-filtered cohort as the advised count beside it. A selected doctor has no PBI page
  // filter, so uses the unfiltered base, as C5 does.
  const pageCohort = (read: (key: string) => number | null) => ({
    // KPI sheet K01/K02: the same billed and captured as Compliance, every specialty.
    billed: read("conversionBilled"),
    captured: read("captured"),
  });
  const unitEntry = (u: Result["units"][number], keys: string[]) => {
    const n = (k: string) => u.facts[k] ?? null;
    const page = pageCohort(n);
    const ratio = (id: string) => {
      const v = val(u, id);
      return v === null ? null : v / 100;
    };
    const card = scorecard(keys);
    return {
      ...card,
      metrics: normalizedMetrics[u.key] ?? {},
      ruleInput: {
        window: window.label,
        // Compliance only: the owner kept it unfiltered (SOURCE_COHORT.md, 2026-11-06).
        billed: n("conversionBilled"),
        captured: n("captured"),
        // Compliance's numerator (owner decision 2026-12-01): billed rows with a capture.
        matched: n("conversionMatched"),
        // The rules on conversion figures, whose numerators are already page-filtered.
        pageBilled: page.billed,
        pageCaptured: page.captured,
        advisedN: n("advised"),
        trackedAdmits: n("admitted"),
        hisAdmits: n("hisAdm"),
        convPct:
          pct(n("admitted"), n("advised")) === null
            ? null
            : n("admitted")! / n("advised")!,
        opipWithER: filter.base === "op" ? ratio("U1") : null,
        pipelineOpenN: n("pipeline"),
        olderOpenN: n("olderOpen"),
        pipelineValueL: n("pipelineValueL"),
        pipelineWindowN: null,
        ageBuckets: pipelineAgeBuckets(u.facts),
        staleN: n("stale"),
        over1moN: n("pipelineOver30"),
        estimateYes: null,
        challenges: [],
        pockets: [],
        deptConv: [],
        reconCapNotBilled: { n: null, valueL: null },
        reconBilledNotCap: { n: null },
        overCaptureRows: [],
        complianceSeries: card.kpiSeries.compliance,
        complianceLabels: monthLabels,
        advIPSeries:
          filter.base === "advised" ? card.kpiSeries.opip : unavailableSeries(),
        lost: { n: n("lost"), valueL: null, byDeptSample: [] },
        moveHospitalN: null,
        slmReport: [],
        inorganicShare: null,
        fuPerConv: null,
        neverAttSeriesPct: unavailableSeries(),
        neverAttN: null,
        neverAttTotal: n("advised"),
        neverAttERShare: null,
        leadSourceBlank: null,
        services: null,
        incentiveConfigured: false,
      },
      staleLeads: [],
      problemDoctors: problemDoctors(u, keys),
      // D-26: the league ranks on OP to IP under either Base; U1 reads Advised to IP on the Advised base.
      leagueOpip:
        filter.base === "op"
          ? val(u, "U1")
          : pct(n("hisAdm"), n("conversionBilled")),
    };
  };
  const units = Object.fromEntries([
    ...result.units.map((u) => [u.label, unitEntry(u, [u.key])] as const),
    ...pooledGroups.map(
      (g) => [g.group.label, unitEntry(g.unit, g.keys)] as const,
    ),
    ...(pooledHome
      ? ([[pooledLabel, unitEntry(home, filter.unitKeys)]] as const)
      : []),
  ]);
  const reasons = home.metrics.U11?.value;
  const reasonsRows = Array.isArray(reasons)
    ? reasons.map((r: { reason: string; count: number }) => [r.reason, r.count])
    : [];
  return {
    meta: {
      schemaVersion: "v21.1",
      asOf: result.generatedAt,
      // The line at the top of every page (owner decision 2026-12-07, snapshot.ts).
      updates: updateLine(),
      leadSource: result.leadSource ?? null,
      freshness: [
        billingLine(result.units.map((u) => u.billing)),
        ...loadingLines(),
      ],
      late: lateRequests(filter.base, profile.role),
      opipNote: home.metrics.U1?.note ?? null,
      notes: [
        ...((get("headlineConflicts") ?? 0) > 0
          ? [
              `${get("headlineConflicts")} rows rest on conflicting doctor mappings and are not counted as eligible admissions`,
            ]
          : []),
        ...(filter.payor !== "All" && get("unknownPayorLeads") !== null
          ? [
              `Unknown payor: ${get("unknownPayorLeads")} leads (${get("unknownPayorAdvised") ?? 0} advised) have no payor on the lead or the visit and count as Non-CTI`,
            ]
          : []),
      ],
      today,
      window,
      slmWindow: window,
      kpiEndMonth: Number(filter.to.slice(5, 7)) - 1,
      monthLabels,
      momCols: [...monthLabels].reverse(),
      periodBuckets: { QoQ: [], YoY: [] },
      viewWindows: { command: window.label, pipeline: `Snapshot · ${today}` },
      period,
      filters: {
        payor: filter.payor,
        casemix: filter.casemix,
        base: filter.base,
      },
      sourceStatus: result.units.some((u) =>
        Object.entries(u.metrics).some(
          ([id, m]) =>
            !id.startsWith("F") && ["available", "partial"].includes(m.status),
        ),
      )
        ? "partial"
        : "source_unavailable",
      unavailable: Object.fromEntries(
        missingSections.map((k) => [k, unavailable]),
      ),
      metrics: normalizedMetrics,
      validation:
        "SQL not reconciled against authorized live Redshift in this build",
    },
    scope: {
      homeUnit: home.label,
      homeCluster:
        CLUSTERS.find((c) => c.key === clusterOf(filter.unitKeys[0]!))?.label ??
        null,
      clusters,
      units: shownUnits.map((u) => ({
        name: u.label,
        unitId: u.key,
        // The units whose settings this row reads: a combined unit (Vizag) has no settings of its own.
        unitKeys: u.keys,
        orgId: null,
        spoc: null,
        opsHead: null,
        services: [
          ...(u.keys.some((k) => capable(k, "pet")) ? ["PET-CT"] : []),
          ...(u.keys.some((k) => capable(k, "linac")) ? ["LINAC"] : []),
        ],
      })),
      role: profile.role,
    },
    db: {
      compliance: {
        // COPC rolled into Banjara, as the rate and the coordinator total (owner decision).
        billed: get("conversionBilled"),
        captured: get("captured"),
        // Owner decision 2026-12-01: rate = matched ÷ billed, billed rows with a capture on the key.
        matched: get("conversionMatched"),
        rate: val(home, "U4"),
        depts: [],
        coordinators: [],
        coordTotal: {
          billed: get("conversionBilled"),
          captured: get("captured"),
          matched: get("conversionMatched") as number | null,
          rate: val(home, "U4"),
        },
        emrOctaSplit: { octa: null, emr: null },
        deptDoctors: {},
        trend: {
          labels: monthLabels,
          capture: homeScorecard.kpiSeries.compliance,
          billed: homeScorecard.history.billed,
          captured: homeScorecard.history.captured,
          matched: homeScorecard.history.matched,
        },
        recon: {
          capNotBilled: { vol: null, leak: null, rows: [] },
          billedNotCap: { vol: null, rows: [] },
        },
      },
      conversion: {
        cards: {
          ...pageCohort(get),
          // capPct's numerator (owner decision 2026-12-01): billed rows with a capture.
          matched: get("conversionMatched"),
          capPct: val(home, "U4"),
          advised: get("advised"),
          advPct: val(home, "U5"),
          admitted: get("admitted"),
          convPct: pct(get("admitted"), get("advised")),
          pipeline: pipelineSnapshot,
          hisAdm: get("hisAdm"),
          // KPI sheet K20: HIS admissions ÷ OPD billed, a hospital fact whatever the page's base.
          opip:
            filter.base === "op"
              ? val(home, "U1")
              : pct(get("hisAdm"), get("conversionBilled")),
          revenue: get("revenueL"),
        },
        // Units left out of the revenue total, or a billing feed that stops short of the dates.
        revenueNote:
          typeof home.metrics.U9?.note === "string"
            ? home.metrics.U9.note
            : null,
        opdRevenueL: null,
        // A unit with no billing feed has only its leads' revenue, so the page says so.
        revenueFromLeads: filter.unitKeys.some(
          (key) => !UNIT_BY_KEY.get(key)?.master,
        ),
        pipelineValueL: get("pipelineValueL"),
        attribution: {
          tracked: get("admitted"),
          his: get("hisAdm"),
          pct: pct(get("admitted"), get("hisAdm")),
        },
        depts: departments,
        // Billed, HIS admissions and OP to IP come with the Conversion section read (sections.ts).
        cardiologyDoctors: doctors
          .filter((d) => d.department === "Cardiology")
          .map((d) => [
            d.doctor,
            null,
            null,
            null,
            d.captured,
            null,
            d.advised,
            pct(d.advised, d.captured),
            d.admitted,
            pct(d.admitted, d.advised),
          ]),
        leadLost: {
          vol: get("lost"),
          pct: pct(get("lost"), get("advised")),
          valueLacs: get("lostValueL"),
          window: window.label,
          reasons: reasonsRows,
          rows: [],
        },
        moveHospital: { vol: moveHospital, rows: [] },
        leadSourceBlank: null,
        trend,
      },
      pipeline: {
        vol: get("pipeline"),
        olderOpen: get("olderOpen"),
        valueLacs: get("pipelineValueL"),
        avgAge: get("pipelineAvgAge"),
        window: `snapshot as of ${today}`,
        ageBuckets,
        stale: {
          count: get("stale"),
          pct: pct(get("stale"), get("pipeline")),
          over1mo: get("pipelineOver30"),
        },
        estimate: { yes: null, no: null },
        challenges: [],
        slmRows: [],
        slmTotal: {
          vol: get("pipeline"),
          valLacs: get("pipelineValueL"),
          avgAge: get("pipelineAvgAge"),
        },
        fullDetail: [],
        staleHot: [],
        staleBySlm: [],
        caseMix: {
          surgical: { leads: null as number | null },
          medical: { leads: null as number | null },
          neverCalled: { leads: null as number | null },
        },
      },
      slm: {
        window: window.label,
        cards: {
          // Workload carried, as on today (D-25).
          slmRatio: val(home, "U6"),
          captured: get("captured"),
          capPct: val(home, "U4"),
          advised: get("advised"),
          advPct: val(home, "U5"),
          won: get("admitted"),
          wonPct: pct(get("admitted"), get("advised")),
          lost: get("lost"),
          lostPct: pct(get("lost"), get("advised")),
          pipe: pipelineSnapshot,
          // Owner decision 2026-11-07: current pipeline over advised, as v21; the heading says as on today.
          pipePct: pct(pipelineSnapshot, get("advised")),
          pipeVal: get("pipelineValueL"),
        },
        monthly: {
          labels: monthLabels,
          rxCapture: homeScorecard.kpiSeries.compliance!,
          advIP: homeScorecard.history.convPct,
          // KPI sheet K20 (with ER) and K21 (without ER), on the OP base.
          opipER:
            filter.base === "op"
              ? homeScorecard.kpiSeries.opip!
              : unavailableSeries(),
          opipNoER:
            filter.base === "op"
              ? homeScorecard.history.opipNoER
              : unavailableSeries(),
        },
        callCoverage: {
          labels: monthLabels,
          done: unavailableSeries(),
          donePct: unavailableSeries(),
          notAttempted: unavailableSeries(),
          naPct: unavailableSeries(),
          attemptedNC: unavailableSeries(),
        },
        converted: {
          labels: monthLabels,
          inorganic: unavailableSeries(),
          organic: unavailableSeries(),
          fuPerConv: null,
        },
        report: [],
        jethulaLDrill: [],
        reportTotal: {
          captured: null,
          advised: null,
          won: null,
          wonPct: null,
          lost: null,
          lostPct: null,
          pipe: null,
          pipePct: null,
          rxCap: null,
        },
        notAttempted: { vol: null },
        callDrill: [],
        convertedRows: [],
      },
    },
    cmdKpis: homeScorecard.cmdKpis,
    cmdMom: {
      Admission: [
        [
          filter.base === "op" ? "OP to IP %" : "Advised to IP %",
          homeScorecard.kpiSeries.opip,
        ],
      ],
      CT: [
        [
          filter.base === "op" ? "OP to CT %" : "Advised to CT %",
          homeScorecard.kpiSeries.ct,
        ],
      ],
    },
    focus: {
      compliance: {
        metric: "Compliance",
        bench: null,
        unit: "%",
        base: "OPD Billed",
        now: val(home, "U4"),
        short: "prescriptions",
        note: "",
        rows: [],
      },
      admission: {},
      advise: {},
    },
    diag: {},
    advised: {
      services: SCORECARDS.filter(
        (card) =>
          !["compliance", "advrate"].includes(card.key) &&
          (!card.capability ||
            filter.unitKeys.some((key) => capable(key, card.capability!))),
      ).map((card) => {
        const kpi = homeScorecard.cmdKpis.find((c) => c.key === card.key)!;
        return {
          id: card.key,
          label: kpi.label,
          sub: kpi.reason ?? "",
          unit: "%",
          series: kpi.series,
          target: null,
          targetLabel: null,
          best: null,
          bestVal: null,
          status: kpi.status,
          accent: null,
        };
      }),
      detail: {
        opip: {
          status: home.metrics.U12?.status ?? "source_unavailable",
          fulfilledLabel: "Admitted",
          funnel: {
            captured: get("captured"),
            advised: get("advised"),
            fulfilled: get("admitted"),
          },
          trendLabels: monthLabels,
          trend: homeScorecard.kpiSeries.opip,
          deptDoc: doctors.map((d) => [
            d.department,
            d.doctor,
            d.captured,
            d.advised,
            pct(d.advised, d.captured),
            pct(d.admitted, d.advised),
            null,
            d.admitted,
          ]),
          breakup: {
            title: "Advised share of captured",
            centerLbl: "Advised",
            aLbl: "Advised",
            aVal: null,
            bLbl: "Not advised",
            bVal: null,
            bestLbl: "BIC",
            bestVal: null,
            bestName: NOT_AVAILABLE,
          },
          topProc: [],
          topDx: [],
        },
      },
      dxConstant: [],
      deptBestUnit: {},
      doctorDirectory: { unit: [], cluster: [], group: [] },
    },
    // Launch scope: OPP stays visibly unavailable, so its grid stays empty.
    opp: {
      leakHeaders: [] as string[],
      procedures: [] as (string | number | null)[][],
      status: "source_unavailable",
      reason:
        "OPP service IDs are not loaded; OPP stays unavailable for launch",
      cards: {
        advised: null,
        converted: null,
        lost: null,
        notConverted: null,
        billed: null,
        rxIssued: null,
        rxIn: null,
        rxOut: null,
        oppPct: null,
        fillPct: null,
        revenueL: null,
        avgBasket: null,
      },
      depts: [],
      leak: [],
      trend: {
        labels: monthLabels,
        billed: unavailableSeries(),
        rxPct: unavailableSeries(),
        oppPct: unavailableSeries(),
        fillPct: unavailableSeries(),
        outPct: unavailableSeries(),
        revenue: unavailableSeries(),
      },
    },
    linac: null,
    // Filled by the Command Center section read (sections.ts deptEconomics).
    deptEcon: {},
    // Unit -> metric -> owner, configured entries only; an absent one reads "not configured".
    metricOwners: Object.fromEntries(
      filter.unitKeys.map((key) => [
        key,
        Object.fromEntries(
          Object.entries(configFor(key)?.owners ?? {}).flatMap(([metric, v]) =>
            v.value ? [[metric, v.value]] : [],
          ),
        ),
      ]),
    ),
    metricInsights: {},
    reports: {
      momHeaders,
      momData,
      flash,
      ...(flash.length ? { flashHeaders: FLASH_HEADERS } : {}),
    },
    units,
    scopes: Object.fromEntries(
      [...clusters.map((c) => c.name), "Group"].map((name) => [
        name,
        scorecard(
          result.units
            .filter(
              (u) =>
                name === "Group" ||
                clusters.find((c) => c.name === name)?.units.includes(u.label),
            )
            .map((u) => u.key),
        ),
      ]),
    ),
    config: {
      // Reference-only contract: preserve units/versions, never feed legacy
      // numerical engine/band/budget slots without approval provenance.
      effective: Object.fromEntries(
        filter.unitKeys.map((unitKey) => [
          unitKey,
          Object.fromEntries(
            configuration
              .filter((c) => c.unitKey === unitKey)
              .map((c) => [c.page, c]),
          ),
        ]),
      ) as Record<string, Record<string, EffectiveConfiguration>>,
      targetApproved: configuration.some((c) => c.targetApproved),
      engine: {
        approvedOnly: true,
        ...(homeConfig
          ? { COMPLIANCE_TARGET: approvedTarget(filter.unitKeys) }
          : {}),
      },
      statusBands: {
        on: homeConfig?.statusBands.on?.value ?? null,
        watch: homeConfig?.statusBands.watch?.value ?? null,
      },
      diagCfg: {},
      matrixBudgets: {},
      matrixPlan: matrixPlan(),
      admPctTarget: null,
      revTargetMult: null,
    },
    settings: { users: [], exceptions: {}, octaConvViews: {} },
    doctor: null,
  };
}
