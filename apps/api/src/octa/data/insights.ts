import { SHEET_NON_ADMITTING } from "./overview.js";

/**
 * The Insights page: top 3 specialties to focus on, by compliance, advice and admission (review meeting
 * 2026-11-25). Admitting specialties only, two doctors each, with the unit impact of closing the gap and
 * what closing it is worth. Pure arithmetic on the section's own rows, so a test can drive it.
 */
export const INSIGHT_SPECIALTIES = 3;
export const INSIGHT_DOCTORS = 2;
/** Used while a target is not approved in Settings; the page names it a benchmark. */
export const INSIGHT_BENCHMARK = {
  compliance: 0.95,
  advice: 0.09,
  admission: 0.8,
} as const;
/** No procedures or surgeries to convert: never on the Admission tab (the meeting's list and its kin). */
const MEDICAL = [
  "internal medicine",
  "general medicine",
  "critical care and internal medicine",
  "critical care medicine",
  "nephrology",
  "gastroenterology",
  "paediatrics",
  "pulmonology",
  "rheumatology",
  "neurology",
  "diabetology",
  "medical oncology",
  "haemato oncology",
] as const;

export type InsightDoctor = {
  name: string;
  /** Per cent. */
  val: number | null;
  base: number;
  gapN: number;
};
export type InsightRow = {
  dept: string;
  val: number | null;
  /** What it is measured against, per cent: the target, or the organization's average (advice). */
  bench: number;
  base: number;
  /** Per cent of the scope's base. */
  share: number | null;
  /** Prescriptions, advices or admissions short. */
  gapN: number;
  /** What closing the gap adds to the scope's own rate. */
  pts: number | null;
  docs: InsightDoctor[];
  /** Rupees; null with the reason in oppWhy. */
  opp: number | null;
  oppWhy: string | null;
  /** The formula's own numbers, as the page prints them. */
  steps: Record<string, number | null> | null;
};
/** One department and doctor: what it is out of, and how many of them. */
export type InsightCount = {
  dept: string;
  doctor: string;
  base: number;
  out: number;
};
export type InsightEcon = {
  opd3mo: number;
  captured: number;
  adv: number | null;
  conv: number | null;
  arpd: number | null;
};

const low = (s: string) => s.trim().toLowerCase();
/** Emergency is no OPD specialty to work on, though its admissions are the hospital's. */
const EMERGENCY = "emergency and acute care";
const named = (dept: string) =>
  !["(unmapped)", "(blank)", ""].includes(low(dept));
export const isAdmitting = (dept: string) =>
  named(dept) &&
  low(dept) !== EMERGENCY &&
  !(SHEET_NON_ADMITTING as readonly string[]).includes(low(dept));
export const isProcedural = (dept: string) =>
  isAdmitting(dept) && !(MEDICAL as readonly string[]).includes(low(dept));
const pct = (n: number, d: number) => (d ? (n / d) * 100 : null);

const groups = (rows: InsightCount[]) => {
  const out = new Map<string, InsightCount[]>();
  for (const r of rows) out.set(r.dept, [...(out.get(r.dept) ?? []), r]);
  return out;
};
/**
 * shortfall: how many each department is short, and per doctor at the same rate. A department's gap is
 * given (advice adds its hospitals' own), or is its rate against bench.
 */
function rank(
  rows: InsightCount[],
  bench: (dept: string) => number | null,
  keep: (dept: string) => boolean,
  gapOf?: (dept: string) => number,
): InsightRow[] {
  const total = rows.reduce((n, r) => n + r.base, 0);
  const short = (base: number, out: number, rate: number) =>
    Math.max(0, Math.round(base * rate - out));
  return [...groups(rows)]
    .flatMap(([dept, list]) => {
      const rate = keep(dept) ? bench(dept) : null;
      if (rate === null) return [];
      const base = list.reduce((n, r) => n + r.base, 0);
      const out = list.reduce((n, r) => n + r.out, 0);
      const gapN = gapOf ? Math.round(gapOf(dept)) : short(base, out, rate);
      if (gapN <= 0) return [];
      return [
        {
          dept,
          val: pct(out, base),
          bench: rate * 100,
          base,
          share: pct(base, total),
          gapN,
          pts: pct(gapN, total),
          docs: list
            .map((r) => ({
              name: r.doctor,
              val: pct(r.out, r.base),
              base: r.base,
              gapN: short(r.base, r.out, rate),
            }))
            .filter((d) => d.gapN > 0 && named(d.name))
            .sort((a, b) => b.gapN - a.gapN)
            .slice(0, INSIGHT_DOCTORS),
          opp: null,
          oppWhy: null,
          steps: null,
        },
      ];
    })
    .sort((a, b) => (b.pts ?? 0) - (a.pts ?? 0))
    .slice(0, INSIGHT_SPECIALTIES);
}
const price = (
  row: InsightRow,
  e: InsightEcon | undefined,
  extraAdvised: (e: InsightEcon) => number | null,
  steps: (e: InsightEcon) => Record<string, number | null>,
): InsightRow => {
  if (!e) return { ...row, oppWhy: "No 90-day figures for this specialty" };
  const advised = extraAdvised(e);
  const admissions =
    advised === null || e.conv === null ? null : advised * e.conv;
  const opp =
    admissions === null || e.arpd === null ? null : admissions * e.arpd;
  return {
    ...row,
    opp,
    oppWhy:
      opp !== null
        ? null
        : e.arpd === null
          ? "No ARPD for this specialty"
          : "No advice or conversion rate in the 90 days",
    steps: { ...steps(e), advised, conv: e.conv, admissions, arpd: e.arpd },
  };
};

/** Captures short of the target; worth them advised, converted and paid at the department's own rates. */
export const complianceInsight = (
  rows: InsightCount[],
  target: number,
  econ: Record<string, InsightEcon>,
): InsightRow[] =>
  rank(rows, () => target, isAdmitting).map((row) => {
    // The share of OPD not captured up to the target, on 90 days of OPD (the capacity-gap formula).
    const gap = Math.max(0, target - (row.val ?? 0) / 100);
    return price(
      row,
      econ[row.dept],
      (e) => (e.adv === null ? null : gap * e.opd3mo * e.adv),
      (e) => ({ gap, opd: e.opd3mo, captures: gap * e.opd3mo, adv: e.adv }),
    );
  });

/** A hospital's captured and advised in one specialty, for the organization's average. */
export type AdviceCount = {
  unit: string;
  dept: string;
  captured: number;
  advised: number;
};
/**
 * Advice short of the organization's average for the specialty, hospital by hospital: those above it
 * owe nothing. Worth them converted and paid, on 90 days of captures.
 */
export function adviceInsight(
  rows: InsightCount[],
  organization: AdviceCount[],
  scope: readonly string[],
  econ: Record<string, InsightEcon>,
): InsightRow[] {
  const average = new Map<string, number>();
  for (const dept of new Set(organization.map((o) => o.dept))) {
    const list = organization.filter((o) => o.dept === dept);
    const captured = list.reduce((n, o) => n + o.captured, 0);
    if (captured)
      average.set(dept, list.reduce((n, o) => n + o.advised, 0) / captured);
  }
  const shortOf = (dept: string) =>
    organization
      .filter((o) => o.dept === dept && scope.includes(o.unit))
      .reduce(
        (n, o) =>
          n + Math.max(0, o.captured * (average.get(dept) ?? 0) - o.advised),
        0,
      );
  return rank(
    rows,
    (dept) => average.get(dept) ?? null,
    isAdmitting,
    shortOf,
  ).map((row) => {
    const gap = row.base ? row.gapN / row.base : 0;
    return price(
      row,
      econ[row.dept],
      (e) => gap * e.captured,
      (e) => ({ gap, captured: e.captured }),
    );
  });
}

/**
 * Surgical advice not admitted, against the target. Ranked by unit impact until the pipeline logic is
 * given (the meeting left it open), so it carries no revenue yet.
 */
export const admissionInsight = (
  surgical: InsightCount[],
  target: number,
): InsightRow[] =>
  rank(surgical, () => target, isProcedural).map((row) => ({
    ...row,
    oppWhy: "Logic to be confirmed",
  }));
