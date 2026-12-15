import { buildPayload } from "./payload.js";
import type { OctaProfile } from "../platform-routes.js";

/** The pages an SLM sees without unit totals: each is read for the SLM's own leads only. */
export const SLM_OWN_PAGES = ["slm", "pipeline", "advised"];

/** Roles that get Command Center when an account has no page ticks saved. */
export const LEADERSHIP_ROLES = [
  "admin",
  "cxo",
  "cluster-head",
  "unit-head",
  "ops-head",
];

/**
 * The pages an account opens; platform navigation (/me) and the data routes both use this list.
 * Owner 2026-12-09: page access follows the Settings ticks, not the role. An account with ticks saved
 * gets exactly the ticked pages, Command Center included, whatever its role; its units still bound
 * every figure. Unchanged: Settings is for admins only, a doctor sees only the doctor page (their own
 * patients), and an SLM without unit totals keeps the pages read for their own leads. An account with
 * no ticks saved keeps its role's pages.
 */
export function payloadPages(
  profile: OctaProfile,
  ticks: string[] | undefined = profile.pages,
): string[] {
  if (profile.role === "none") return [];
  const core = [
    "compliance",
    "conversion",
    "advised",
    "pipeline",
    "slm",
    "reports",
    "doctor",
  ];
  const narrowed = (pages: string[]) =>
    pages.filter((page) => !ticks || ticks.includes(page));
  if (profile.role === "doctor") return narrowed(["doctor"]);
  if (profile.role === "slm" && !profile.slmUnitTotals)
    return narrowed(SLM_OWN_PAGES);
  const settings = profile.admin ? ["settings"] : [];
  if (ticks)
    return ["command-center", ...core, ...settings].filter((p) =>
      ticks.includes(p),
    );
  return [
    ...(LEADERSHIP_ROLES.includes(profile.role) ? ["command-center"] : []),
    ...core,
    ...settings,
  ];
}

// Actual octa-app.js page reads, not client-selected paths. Only currently
// implemented numeric aggregates cross this boundary. No wholesale DB sections,
// canonical metric blobs, diagnostic/rule results, reports or embedded PHI.
const PAGE_NUMBERS: Record<string, string[]> = {
  compliance: [
    "db.compliance.billed",
    "db.compliance.captured",
    "db.compliance.matched",
    "db.compliance.rate",
    ...["billed", "captured", "matched", "rate"].map(
      (k) => `db.compliance.coordTotal.${k}`,
    ),
  ],
  conversion: [
    ...[
      "billed",
      "captured",
      "capPct",
      "advised",
      "advPct",
      "admitted",
      "convPct",
      "pipeline",
      "hisAdm",
      "opip",
      "revenue",
    ].map((k) => `db.conversion.cards.${k}`),
    "db.conversion.opdRevenueL",
    "db.conversion.pipelineValueL",
    ...["tracked", "his", "pct"].map((k) => `db.conversion.attribution.${k}`),
    ...["vol", "pct", "valueLacs"].map((k) => `db.conversion.leadLost.${k}`),
    "db.conversion.moveHospital.vol",
    "db.conversion.leadSourceBlank",
  ],
  pipeline: [
    ...["vol", "valueLacs", "avgAge", "olderOpen"].map(
      (k) => `db.pipeline.${k}`,
    ),
    ...["count", "pct", "over1mo"].map((k) => `db.pipeline.stale.${k}`),
    "db.pipeline.estimate.yes",
    "db.pipeline.estimate.no",
    ...["vol", "valLacs", "avgAge"].map((k) => `db.pipeline.slmTotal.${k}`),
  ],
  slm: [
    ...[
      "captured",
      "capPct",
      "advised",
      "advPct",
      "won",
      "wonPct",
      "lost",
      "lostPct",
      "pipe",
      // Owner decision 2026-11-07: open leads as on today over the window's advised.
      "pipePct",
      "pipeVal",
      "slmRatio",
    ].map((k) => `db.slm.cards.${k}`),
  ],
  advised: ["captured", "advised", "fulfilled"].map(
    (k) => `advised.detail.opip.funnel.${k}`,
  ),
};

function copyNumber(from: object, to: object, path: string): boolean {
  const parts = path.split(".");
  let source = from as Record<string, unknown>,
    target = to as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) {
    if (
      !source[part] ||
      typeof source[part] !== "object" ||
      !target[part] ||
      typeof target[part] !== "object"
    )
      return false;
    source = source[part] as Record<string, unknown>;
    target = target[part] as Record<string, unknown>;
  }
  const key = parts.at(-1)!;
  const value = source[key];
  target[key] =
    typeof value === "number" && Number.isFinite(value) ? value : null;
  return target[key] !== null;
}

const AGE_LABELS = [
  "0–7 days",
  "8–14 days",
  "15–30 days",
  "31–60 days",
  "61+ days",
];
function copyAgeBuckets(value: unknown): [string, number | null][] {
  return AGE_LABELS.map((label, i) => {
    const row =
      Array.isArray(value) && value.length === AGE_LABELS.length
        ? value[i]
        : null;
    const count =
      Array.isArray(row) &&
      row.length === 2 &&
      row[0] === label &&
      typeof row[1] === "number" &&
      Number.isSafeInteger(row[1]) &&
      row[1] >= 0
        ? row[1]
        : null;
    return [label, count];
  });
}

/** The legacy renderer dereferences every page container during boot. Keep a
 * data-free structural shell, then copy only the authorized aggregate leaves.
 * ponytail: other positional arrays stay unavailable until validated schemas
 * exist; never pass through arbitrary nested objects.
 */
export function buildPagePayload(...args: Parameters<typeof buildPayload>) {
  const [result, filter, profile, period, today, configuration = []] = args;
  const pages = payloadPages(profile);
  const full = buildPayload(
    result,
    filter,
    profile,
    period,
    today,
    configuration.filter((c) => pages.includes(c.page)),
  );
  // The shell's own target-free U13 is replaced below for Command Center readers.
  const shell = buildPayload(
    {
      ...result,
      periods: undefined,
      units: result.units.map((u) => ({ ...u, facts: {}, metrics: {} })),
    },
    filter,
    profile,
    period,
    today,
  );
  shell.config = full.config;
  // Capability labels only, governed by configuration; cards hide on these.
  shell.scope.units = full.scope.units;
  // Settings' cluster assignment, also read from configuration.
  shell.scope.clusters = full.scope.clusters;
  shell.scope.homeCluster = full.scope.homeCluster;
  if (pages.includes("command-center") || pages.includes("settings"))
    shell.metricOwners = full.metricOwners;
  shell.meta.metrics = {};
  shell.meta.opipNote = full.meta.opipNote;
  shell.focus = {} as typeof shell.focus;
  let available = false;
  for (const page of pages) {
    for (const path of PAGE_NUMBERS[page] ?? [])
      available = copyNumber(full, shell, path) || available;
  }
  if (pages.includes("pipeline")) {
    shell.db.pipeline.ageBuckets = copyAgeBuckets(full.db.pipeline.ageBuckets);
    const complete = shell.db.pipeline.ageBuckets.every(
      ([, count]) => count !== null,
    );
    if (complete) delete shell.meta.unavailable.pipelineAgeBuckets;
    available = complete || available;
  }
  for (const [name, unit] of Object.entries(shell.units)) {
    const source = full.units[name]!;
    unit.metrics = {};
    if (pages.includes("command-center")) {
      // Command Center reads these inputs without detail-page access; its
      // renderer gates rule evaluation on approved targets and approvedOnly.
      for (const key of [
        "billed",
        "captured",
        "matched",
        "pageBilled",
        "pageCaptured",
        "advisedN",
        "trackedAdmits",
        "hisAdmits",
        "convPct",
        "opipWithER",
        "pipelineOpenN",
        "olderOpenN",
        "pipelineValueL",
        "staleN",
        "over1moN",
        "lost.n",
      ]) {
        available = copyNumber(source, unit, `ruleInput.${key}`) || available;
      }
      unit.ruleInput.ageBuckets = copyAgeBuckets(source.ruleInput.ageBuckets);
      unit.problemDoctors = source.problemDoctors;
      available = copyNumber(source, unit, "leagueOpip") || available;
      for (const key of Object.keys(unit.matrix)) {
        for (const basis of ["op", "adv"])
          available =
            copyNumber(source, unit, `matrix.${key}.${basis}`) || available;
      }
    } else {
      Reflect.deleteProperty(unit, "ruleInput");
      unit.matrix = {};
      // Command Center only, so a doctor account can never receive the list.
      Reflect.deleteProperty(unit, "problemDoctors");
      Reflect.deleteProperty(unit, "leagueOpip");
    }
  }
  // Copy only generated scorecard numeric leaves; never canonical/source blobs.
  const copyScorecard = (
    source: (typeof full.scopes)[string],
    target: (typeof full.scopes)[string],
  ) => {
    target.metrics = {};
    // Read through db.*.trend on the pages allowed them, not per scorecard.
    Reflect.deleteProperty(target, "history");
    if (!pages.includes("command-center")) {
      Reflect.deleteProperty(target, "cmdKpis");
      Reflect.deleteProperty(target, "kpiSeries");
      Reflect.deleteProperty(target, "kpiCounts");
      Reflect.deleteProperty(target, "momRows");
      target.matrix = {};
      Reflect.deleteProperty(target, "totals");
      Reflect.deleteProperty(target, "reasons");
      Reflect.deleteProperty(target, "admissionVolume");
      return;
    }
    // Admission Volume (D-33): its count, previous count, monthly series and approved target only.
    {
      const from = source.admissionVolume;
      const card = target.admissionVolume;
      for (const key of ["currentValue", "previousValue"])
        available = copyNumber(from, card, key) || available;
      card.series = from.series.map((n) =>
        typeof n === "number" && Number.isFinite(n) ? n : null,
      );
      card.status =
        from.status === "available" ? "available" : "source_unavailable";
      card.reason = typeof from.reason === "string" ? from.reason : null;
      card.comparisonLabel =
        typeof from.comparisonLabel === "string" &&
        /^\d{4}-\d{2}-\d{2} – \d{4}-\d{2}-\d{2}$/.test(from.comparisonLabel)
          ? from.comparisonLabel
          : null;
      card.target =
        from.target &&
        Number.isFinite(from.target.monthly) &&
        Number.isFinite(from.target.window)
          ? { monthly: from.target.monthly, window: from.target.window }
          : null;
      card.targetReason = card.target
        ? null
        : typeof from.targetReason === "string"
          ? from.targetReason
          : "Target not set";
    }
    for (const key of ["billed", "admissions", "lost", "revenueL", "olderOpen"])
      available = copyNumber(source, target, `totals.${key}`) || available;
    target.reasons = Array.isArray(source.reasons)
      ? source.reasons
          .filter(
            (r) => typeof r.reason === "string" && Number.isFinite(r.count),
          )
          .map((r) => ({ reason: r.reason, count: r.count }))
      : null;
    for (const card of target.cmdKpis) {
      const original = source.cmdKpis.find((c) => c.key === card.key);
      if (!original) continue;
      card.targetApproved = original.targetApproved === true;
      card.target = card.targetApproved ? original.target : null;
      card.statusBands = original.statusBands;
      card.reason =
        typeof original.reason === "string" ? original.reason : null;
      card.note = typeof original.note === "string" ? original.note : null;
      card.status = ["available", "no-data", "partial", "rolled-up"].includes(
        original.status,
      )
        ? original.status
        : "source_unavailable";
      card.comparisonLabel =
        typeof original.comparisonLabel === "string" &&
        /^\d{4}-\d{2}-\d{2} – \d{4}-\d{2}-\d{2}$/.test(original.comparisonLabel)
          ? original.comparisonLabel
          : null;
      for (const key of [
        "currentValue",
        "previousValue",
        "numerator",
        "denominator",
        "previousNumerator",
        "previousDenominator",
      ])
        available = copyNumber(original, card, key) || available;
      if (card.key === "compliance")
        for (const key of ["emrNow", "emrPrevious", "previousCaptured"])
          available = copyNumber(original, card, key) || available;
      card.series = (source.kpiSeries[card.key] ?? []).map((n) =>
        typeof n === "number" && Number.isFinite(n) ? n : null,
      );
      target.kpiSeries[card.key] = card.series;
    }
    const counted = (values: (number | null)[]) =>
      values.map((n) =>
        typeof n === "number" && Number.isFinite(n) ? n : null,
      );
    target.kpiCounts = Object.fromEntries(
      Object.entries(source.kpiCounts).map(([key, c]) => [
        key,
        {
          n: counted(c.n),
          d: counted(c.d),
          lm: { n: counted([c.lm.n])[0]!, d: counted([c.lm.d])[0]! },
        },
      ]),
    );
    // Labels and numeric series only, generated above.
    target.momRows = Object.fromEntries(
      Object.entries(source.momRows).map(([service, rows]) => [
        service,
        rows.map(
          ([label, values, kind]) =>
            [
              label,
              values &&
                values.map((n) =>
                  typeof n === "number" && Number.isFinite(n) ? n : null,
                ),
              kind,
            ] as (typeof rows)[number],
        ),
      ]),
    );
    for (const key of Object.keys(target.matrix))
      for (const basis of ["op", "adv"])
        available =
          copyNumber(source, target, `matrix.${key}.${basis}`) || available;
  };
  // The shell was built without configuration, so a saved cluster may be a new scope name.
  shell.scopes = Object.fromEntries(
    Object.keys(full.scopes).map((name) => [
      name,
      shell.scopes[name] ?? structuredClone(shell.scopes.Group!),
    ]),
  );
  for (const [name, target] of Object.entries(shell.scopes))
    copyScorecard(full.scopes[name]!, target);
  for (const [name, target] of Object.entries(shell.units))
    copyScorecard(full.units[name]!, target);
  shell.cmdKpis = shell.units[shell.scope.homeUnit]!.cmdKpis ?? [];
  shell.cmdMom = pages.includes("command-center")
    ? {
        Admission: [
          [
            "Admission conversion",
            shell.units[shell.scope.homeUnit]!.kpiSeries.opip,
          ],
        ],
        CT: [
          ["CT conversion", shell.units[shell.scope.homeUnit]!.kpiSeries.ct],
        ],
      }
    : { Admission: [], CT: [] };
  const rows = (value: unknown, size: number, textColumns: number) =>
    Array.isArray(value)
      ? value
          .filter(
            (r) =>
              Array.isArray(r) &&
              r.length === size &&
              r.every((v, i) =>
                i < textColumns
                  ? typeof v === "string"
                  : v === null || (typeof v === "number" && Number.isFinite(v)),
              ),
          )
          .map((r) => [...r])
      : [];
  if (pages.includes("conversion")) {
    shell.db.conversion.revenueFromLeads = full.db.conversion.revenueFromLeads;
    shell.db.conversion.depts = rows(full.db.conversion.depts, 16, 1);
    shell.db.conversion.cardiologyDoctors = rows(
      full.db.conversion.cardiologyDoctors,
      10,
      1,
    );
    shell.db.conversion.leadLost.reasons = rows(
      full.db.conversion.leadLost.reasons,
      2,
      1,
    );
  }
  const series = (value: unknown) =>
    Array.isArray(value)
      ? value.map((n) =>
          typeof n === "number" && Number.isFinite(n) ? n : null,
        )
      : [];
  if (pages.includes("compliance")) {
    shell.db.compliance.trend.capture = series(
      full.db.compliance.trend.capture,
    );
    shell.db.compliance.trend.billed = series(full.db.compliance.trend.billed);
    shell.db.compliance.trend.matched = series(
      full.db.compliance.trend.matched,
    );
    shell.db.compliance.trend.captured = series(
      full.db.compliance.trend.captured,
    );
  }
  if (pages.includes("slm"))
    for (const key of ["rxCapture", "advIP", "opipER", "opipNoER"] as const)
      shell.db.slm.monthly[key] = series(full.db.slm.monthly[key]);
  if (pages.includes("conversion")) {
    for (const key of [
      "advIP",
      "opipER",
      "opipNoER",
      "billed",
      "capPct",
      "advPct",
      "lostPct",
      // The trend pop-up's counts (review 2026-12-02).
      "matched",
      "captured",
      "advised",
      "admitted",
      "lost",
      "hisAdm",
      "headlineAdmitted",
      "headlineBilled",
      "admittingAdmitted",
    ] as const)
      shell.db.conversion.trend[key] = series(full.db.conversion.trend[key]);
  }
  if (pages.includes("advised")) {
    shell.advised.detail.opip.deptDoc = rows(
      full.advised.detail.opip.deptDoc,
      8,
      2,
    );
    shell.advised.detail.opip.trend = series(full.advised.detail.opip.trend);
    // Generated from the scorecards: labels, statuses and numeric series only.
    shell.advised.services = full.advised.services.map((service) => ({
      ...service,
      series: series(service.series),
    }));
    if (full.advised.detail.opip.status === "available") {
      shell.advised.detail.opip.status = "available";
    }
  }
  if (pages.includes("reports")) shell.reports = full.reports;
  // Reports has no core figures: its tables load on demand, so read the source state.
  if (pages.includes("reports"))
    available = available || full.meta.sourceStatus === "partial";
  shell.meta.sourceStatus = available ? "partial" : "source_unavailable";
  return shell;
}
