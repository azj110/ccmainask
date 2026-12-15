import { requestWait } from "@aster/runtime";
import type express from "express";
import { z } from "zod";
import type { OctaContext } from "./context.js";
import {
  audit,
  octaProfile,
  resolveEffectiveConfiguration,
  ConfigurationForbiddenError,
} from "./platform-routes.js";
import type { Item } from "./platform/store.js";
import type { EffectiveConfiguration } from "./platform/configuration.js";
import { UNIT_BY_KEY, UNIT_GROUP_BY_KEY, UNIT_GROUPS, UNITS } from "./units.js";
import {
  loadMetrics,
  METRIC_IDS,
  type DataFilter,
  type MetricsResult,
  type MetricsPart,
  type MetricsUnit,
  type PeriodRead,
} from "./data/engine.js";
import {
  adviceFlagSchema,
  ageSubsetSchema,
  challengeSchema,
  departmentSchema,
  labelListJsonSchema,
  labelListSchema,
  labelSchema,
  listRequest,
  narrowingFits,
  pipelineFocusSchema,
  procedureSchema,
  reasonGroupSchema,
  type DrillFilter,
} from "./data/drill-filter.js";
import { loadDrill } from "./data/drill.js";
import { loadListSummary } from "./data/list-summary.js";
import {
  buildPagePayload,
  payloadPages,
  SLM_OWN_PAGES,
} from "./data/projection.js";
import {
  latePatch,
  lateUnavailable,
  type LatePart,
  type LateRequest,
} from "./data/late.js";
import { figuresLine, type Figures } from "./data/figure-cache.js";
import { SPECIALTIES } from "./data/specialty.js";
import type { KpiCounts } from "./data/payload.js";
import {
  loadSection,
  SECTION_PAGES,
  type CardFilter,
  type SectionOptions,
  type SectionPage,
} from "./data/sections.js";

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (s) =>
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
  );
const fields = {
  from: date.optional(),
  to: date.optional(),
  unit: z.string().min(1).max(100).optional(),
  /** A combined unit's sub-filter (units.ts UNIT_GROUPS): one member; absent is Both. */
  member: z.string().min(1).max(100).optional(),
  payor: z.enum(["All", "CTI", "Non-CTI"]).default("All"),
  casemix: z.enum(["All", "Medical", "Surgical"]).default("All"),
  base: z.enum(["op", "advised"]).default("op"),
  specialty: z.enum(SPECIALTIES).default("All"),
  period: z.enum(["MoM", "QoQ", "YoY", "off"]).default("MoM"),
};
const common = z.object(fields).strict();
// shell: data-free page structure, no source access. core: current window only.
// full: core plus trend history in one read, which needs more than one budget. The browser asks for
// core, then meta.late one at a time: service, the current window's service figures, and history, one
// part of the trends. Each answers only for its own figures.
const payloadQuery = common
  .extend({
    detail: z
      .enum(["shell", "core", "full", "service", "history"])
      .default("full"),
    part: z.enum(["leads", "headline", "service", "mom"]).optional(),
  })
  .strict()
  .refine((q) => (q.detail === "history") === (q.part !== undefined));
// Page filters narrow the tiles only. Scope and masking stay as for the unfiltered section.
// Several departments or doctors at once (a saved view, a multi-select): a JSON list of table labels.
const sectionQuery = common
  .extend({
    department: labelSchema.optional(),
    departments: labelListJsonSchema.optional(),
    doctor: labelSchema.optional(),
    doctors: labelListJsonSchema.optional(),
    coordinator: labelSchema.optional(),
    slm: labelSchema.optional(),
    age: labelSchema.optional(),
    challenge: labelSchema.optional(),
    // Command Center's doctor drill-down (overview only): one table row's specialties or doctors.
    // payor: the Payor Wise Conversion table's (section payorwise) hospital row or department row.
    drill: z.enum(["kpi", "congo", "payor"]).optional(),
    hospital: z
      .string()
      .regex(/^[a-z0-9-]{1,40}$/)
      .optional(),
    drillPart: z.enum(["rates", "capture"]).optional(),
    line: z
      .string()
      .regex(/^[a-z-]{1,40}$/)
      .optional(),
    drillDepartment: labelSchema.optional(),
    // Payor Wise Conversion's hero-card trendline: the dates' figures month by month (owner 2026-12-08).
    byMonth: z.literal("1").optional(),
  })
  .strict();
const doctorQuery = common
  .extend({ name: z.string().trim().min(1).max(200).optional() })
  .strict();
const drillQuery = common
  .extend({
    ageSubset: ageSubsetSchema.optional(),
    reasonGroup: reasonGroupSchema.optional(),
    challenge: challengeSchema.optional(),
    procedure: procedureSchema.optional(),
    department: departmentSchema.optional(),
    deptLabel: labelSchema.optional(),
    doctorLabel: labelSchema.optional(),
    deptLabels: labelListJsonSchema.optional(),
    doctorLabels: labelListJsonSchema.optional(),
    slm: labelSchema.optional(),
    service: labelSchema.optional(),
    adviceFlag: adviceFlagSchema.optional(),
    // The Pipeline page's patient list (drill kind pipelineFocus) only.
    focus: pipelineFocusSchema.optional(),
    doctor: z.string().trim().min(1).max(200).optional(),
    page: z
      .string()
      .regex(/^[1-9]\d{0,4}$/)
      .default("1"),
    pageSize: z
      .string()
      .regex(/^[1-9]\d{0,2}$/)
      .refine((s) => Number(s) <= 500)
      .default("100"),
  })
  .strict();
const kinds = new Set([
  "recon",
  "billedNotCap",
  "billedVisits",
  "capNotBilled",
  "lost",
  "neverCalled",
  "pipeline",
  "olderOpen",
  "calls",
  "converted",
  "opp",
  "billed",
  "captured",
  "advised",
  "admitted",
  "pipelineFocus",
]);

const unavailableUnit = (key: string): MetricsUnit => ({
  key,
  label: UNIT_BY_KEY.get(key)!.label,
  metrics: Object.fromEntries(
    METRIC_IDS.map((id) => [
      id,
      { value: null, status: "unavailable", reason: "Not available" },
    ]),
  ),
  facts: {},
});
/** COPC conversion belongs to Banjara, so those two always load together. */
export function loadGroups(unitKeys: string[]): string[][] {
  const groups: string[][] = [];
  for (const key of unitKeys) {
    const family = UNIT_BY_KEY.get(key)?.conversionInto ?? key;
    const group = groups.find((g) =>
      g.some((k) => (UNIT_BY_KEY.get(k)?.conversionInto ?? k) === family),
    );
    if (group) group.push(key);
    else groups.push([key]);
  }
  return groups;
}
/**
 * Banjara plus COPC OPD volume, less Banjara's own, would reveal COPC's. For a user
 * without COPC, drop that combined count wherever it is displayed. Rates stay.
 */
function hideCombinedOpdVolume(
  payload: ReturnType<typeof buildPagePayload>,
  metrics: MetricsResult,
): void {
  // Compliance rolls COPC into Banjara (owner decision); a viewer not authorized for COPC sees
  // Banjara's own OPD billed instead, and no combined monthly volume.
  const own = metrics.units.filter((u) => u.key !== "copc");
  payload.db.compliance.billed =
    payload.db.compliance.billed === null ||
    !own.length ||
    own.some((u) => typeof u.facts.billed !== "number")
      ? null
      : own.reduce((n, u) => n + (u.facts.billed as number), 0);
  // Matched on the same own basis as that billed, so it never reads above it.
  payload.db.compliance.matched =
    payload.db.compliance.billed === null ||
    own.some((u) => typeof u.facts.matched !== "number")
      ? null
      : own.reduce((n, u) => n + (u.facts.matched as number), 0);
  payload.db.compliance.trend.billed = payload.db.compliance.trend.billed.map(
    () => null,
  );
  payload.db.compliance.trend.matched = payload.db.compliance.trend.matched.map(
    () => null,
  );
  payload.db.conversion.cards.billed = null;
  payload.db.conversion.trend.billed = payload.db.conversion.trend.billed.map(
    () => null,
  );
  payload.db.compliance.coordTotal.billed = null;
  payload.db.compliance.coordTotal.matched = null;
  for (const scorecard of [
    payload,
    ...Object.values(payload.units),
    ...Object.values(payload.scopes),
  ]) {
    for (const card of scorecard.cmdKpis ?? []) {
      card.numerator = null;
      card.denominator = null;
      card.previousNumerator = null;
      card.previousDenominator = null;
      if ("emrNow" in card)
        Object.assign(card, {
          emrNow: null,
          emrPrevious: null,
          previousCaptured: null,
        });
    }
    const counts = (scorecard as { kpiCounts?: KpiCounts }).kpiCounts ?? {};
    for (const c of Object.values(counts)) {
      c.n = c.n.map(() => null);
      c.d = c.d.map(() => null);
      c.lm = { n: null, d: null };
    }
  }
  for (const unit of Object.values(payload.units))
    if (unit.ruleInput) {
      unit.ruleInput.billed = null;
      unit.ruleInput.matched = null;
      unit.ruleInput.pageBilled = null;
    }
}
/**
 * One connection and one grouped read for every unit. Each statement already covers them all, and
 * parallel reads of the captured view would each cost a full evaluation on a 2-vCPU node.
 */
export function loadScopedMetrics(
  filter: DataFilter,
  includePeriods: PeriodRead,
  load: typeof loadMetrics = loadMetrics,
  part?: MetricsPart,
): Promise<MetricsResult> {
  return part
    ? load(filter, includePeriods, part)
    : load(filter, includePeriods);
}

type EffectiveTarget = { approval?: string; value?: unknown } | undefined;

/** Age beside the figures; the source of a Settings-driven value, for this viewer's own units only. */
function ageAndSource(
  payload: ReturnType<typeof buildPagePayload>,
  metrics: MetricsResult,
  selected: string[],
): void {
  if (metrics.figures)
    payload.meta.freshness = [
      figuresLine(metrics.figures),
      ...payload.meta.freshness,
    ];
  const sources = ownSources(metrics.inputSources, selected);
  if (sources) (payload.meta as Record<string, unknown>).inputSources = sources;
}
const ownSources = <T>(
  sources: Record<string, T> | undefined,
  selected: string[],
) =>
  sources &&
  Object.fromEntries(
    Object.entries(sources).filter(([key]) => selected.includes(key)),
  );
const ageFields = (figures: Figures | undefined) =>
  figures ? { figures } : {};

/**
 * His own, from his scoped facts: a doctor's sign-in cannot read the unit-wide table. Banjara's captures
 * include COPC's, so its billed must too. A viewer without COPC can't be given that billed, and the
 * facts hold no Banjara-only captures, so for him it says why rather than mixing the two.
 */
function doctorCompliance(u: MetricsUnit, conversionOnlyCopc: boolean) {
  if (
    conversionOnlyCopc &&
    UNITS.some((child) => child.conversionInto === u.key)
  )
    return {
      billed: null,
      captured: null,
      matched: null,
      reason:
        "Not available because this unit's captures include COPC, which isn't among your units.",
    };
  // Owner decision 2026-12-01: compliance is matched ÷ billed, his billed visits with a capture on
  // the recon key, on the same basis as the billed beside it.
  const rolled = typeof u.facts.conversionBilled === "number";
  return {
    billed: rolled ? u.facts.conversionBilled! : (u.facts.billed ?? null),
    captured: u.facts.captured ?? null,
    matched: rolled
      ? (u.facts.conversionMatched ?? null)
      : (u.facts.matched ?? null),
  };
}

/** All source reads are session scoped and audit-gated; query values never grant access. */
export function mountOctaData(app: express.Express, ctx: OctaContext): void {
  for (const mode of ["payload", "doctor", "drill", "section"] as const) {
    const path =
      mode === "drill"
        ? "/api/octa/drill/:kind"
        : mode === "section"
          ? "/api/octa/section/:section"
          : `/api/octa/${mode}`;
    app.get(
      path,
      ctx.guarded(async (req, res) => {
        res.set("Cache-Control", "private, no-store");
        const session = await requestWait(() => ctx.session(req, res));
        if (!session) return;
        const resolved = await requestWait(() =>
          octaProfile(session.principal),
        );
        // Owner decision: names and UHIDs show to authorized roles, audited below.
        // The role and unit checks here decide it. The nonclinical principal cannot
        // carry scope.patientDetail: assertNonclinicalPrincipal rejects it at login.
        const profile = resolved;
        const parsed = (
          mode === "drill"
            ? drillQuery
            : mode === "doctor"
              ? doctorQuery
              : mode === "payload"
                ? payloadQuery
                : sectionQuery
        ).safeParse(req.query);
        if (!parsed.success) {
          res.status(400).json({ error: "invalid_query" });
          return;
        }
        const q = parsed.data;
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Kolkata",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date());
        const from = q.from ?? today.slice(0, 8) + "01",
          to = q.to ?? today;
        if (from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000) {
          res.status(400).json({ error: "invalid_date_range", maxDays: 367 });
          return;
        }
        const allowed = profile.unitKeys.filter((k) => UNIT_BY_KEY.has(k));
        // A combined unit (owner decision 2026-12-03): Both, or one member. Only members the viewer
        // holds; a split member view needs the whole pair, else it reads as the masked view today.
        const group = q.unit ? UNIT_GROUP_BY_KEY.get(q.unit) : undefined;
        const held = group
          ? group.members.map((m) => m.key).filter((k) => allowed.includes(k))
          : [];
        const split =
          !!group?.split && !!q.member && held.length === group.members.length;
        // A viewer whose units are exactly one split pair (owner 2026-12-09: Banjara Hills holds COPC)
        // opens on that pair's Both, named Banjara Hills with its sub-filter, as an admin picking it does.
        const ownPair = UNIT_GROUPS.find(
          (g) =>
            g.split &&
            new Set(allowed).size === g.members.length &&
            g.members.every((m) => allowed.includes(m.key)),
        );
        const selected = !group
          ? q.member
            ? []
            : q.unit
              ? [q.unit]
              : ownPair
                ? [ownPair.members[0]!.key]
                : [...new Set(allowed)]
          : q.member
            ? held.includes(q.member)
              ? [q.member]
              : []
            : group.split && held.includes(group.members[0]!.key)
              ? [group.members[0]!.key]
              : held;
        // In a section, doctor is a page filter on row labels, not the source's doctor scope.
        let doctor =
          mode === "doctor" && "name" in q
            ? q.name
            : mode !== "section" && "doctor" in q
              ? q.doctor
              : undefined;
        if (profile.role === "doctor") {
          if (
            !profile.doctorName ||
            (doctor && doctor !== profile.doctorName)
          ) {
            res.status(403).json({ error: "doctor_scope_denied" });
            return;
          }
          doctor = profile.doctorName;
        }
        if (mode === "doctor" && !doctor) {
          res.status(400).json({ error: "doctor_name_required" });
          return;
        }
        if (!selected.length || selected.some((k) => !allowed.includes(k))) {
          res.status(403).json({ error: "unit_scope_denied" });
          return;
        }
        // One member of a combined unit reads under the pair's name: the page asked for that unit, and
        // its sub-filter says which member (owner decision 2026-12-03).
        const underGroupName = (r: MetricsResult) => {
          if (group && selected.length === 1)
            for (const u of r.units)
              if (u.key === selected[0]) u.label = group.label;
        };
        const detailLevel = "detail" in q ? q.detail : "full";
        const section = String(req.params.section ?? "");
        if (
          mode === "section" &&
          !SECTION_PAGES.includes(section as SectionPage)
        ) {
          res.status(400).json({ error: "invalid_section" });
          return;
        }
        const kind = String(req.params.kind ?? "");
        if (
          mode === "drill" &&
          (!kinds.has(kind) ||
            ("department" in q &&
              q.department !== undefined &&
              (selected.length !== 1 ||
                !["pipeline", "olderOpen", "lost"].includes(kind))) ||
            ("ageSubset" in q &&
              q.ageSubset !== undefined &&
              kind !== "pipeline") ||
            ("challenge" in q &&
              q.challenge !== undefined &&
              !["pipeline", "olderOpen", "pipelineFocus"].includes(kind)) ||
            (kind === "pipelineFocus") !==
              ("focus" in q && q.focus !== undefined) ||
            ("procedure" in q && q.procedure !== undefined && kind !== "opp") ||
            ("reasonGroup" in q &&
              q.reasonGroup !== undefined &&
              kind !== "lost") ||
            !narrowingFits(kind, q as Parameters<typeof narrowingFits>[1]))
        ) {
          res.status(400).json({ error: "invalid_drill_kind" });
          return;
        }
        // Role defaults are a ceiling; stored page ticks never grant a new role.
        const pages = payloadPages(profile);
        const drillPage: Record<string, string> = {
          // Admission recon is on Conversion – Admission; the two capture recons on Compliance.
          recon: "conversion",
          billedNotCap: "compliance",
          // The Flash report's Billed cells.
          billedVisits: "reports",
          capNotBilled: "compliance",
          lost: "conversion",
          pipeline: "pipeline",
          olderOpen: "pipeline",
          pipelineFocus: "pipeline",
          neverCalled: "slm",
          calls: "slm",
          converted: "slm",
          opp: "conversion",
          billed: "conversion",
          captured: "conversion",
          // Reached from both the Conversion funnel and the Advised page.
          advised: pages.includes("advised") ? "advised" : "conversion",
          // The Compliance split bar opens this list too. Only the page changes: unit, doctor and
          // patient-detail checks are all still this route's, and narrowing never widens them.
          ...(!pages.includes("conversion") &&
          pages.includes("compliance") &&
          (listRequest.getStore()?.narrowing.capturedSource ||
            listRequest.getStore()?.narrowing.pageCohort === "all")
            ? { captured: "compliance" }
            : {}),
          admitted: "conversion",
        };
        const requiredPage =
          profile.role === "doctor" || mode === "doctor"
            ? "doctor"
            : mode === "drill"
              ? drillPage[kind]!
              : mode === "section"
                ? ["command", "overview", "insights"].includes(section)
                  ? "command-center"
                  : // Payor Wise Conversion opens from Command Center and from Conversion (owner 2026-12-07).
                    section === "payorwise"
                    ? pages.includes("command-center")
                      ? "command-center"
                      : "conversion"
                    : // The Conversion page's service tabs read the Advised section's service rows.
                      section === "advised" && !pages.includes("advised")
                      ? "conversion"
                      : section
                : undefined;
        if (!pages.length || (requiredPage && !pages.includes(requiredPage))) {
          res.status(403).json({ error: "page_scope_denied" });
          return;
        }
        // Page tables are unit-wide; a doctor's scope is his own patients only.
        // The doctor drill-down is the overview's alone, and names its row.
        const overviewDrill =
          mode === "section" && "drill" in q && q.drill !== undefined
            ? {
                table: q.drill,
                hospital: q.hospital ?? "",
                ...(q.drillPart !== undefined ? { part: q.drillPart } : {}),
                ...(q.line !== undefined ? { line: q.line } : {}),
                ...(q.drillDepartment !== undefined
                  ? { department: q.drillDepartment }
                  : {}),
              }
            : undefined;
        if (
          mode === "section" &&
          (overviewDrill
            ? overviewDrill.table === "payor"
              ? section !== "payorwise" ||
                !overviewDrill.hospital ||
                "part" in overviewDrill ||
                "line" in overviewDrill
              : section !== "overview" ||
                !overviewDrill.hospital ||
                (overviewDrill.table === "congo"
                  ? !overviewDrill.line || "department" in overviewDrill
                  : !("part" in overviewDrill))
            : ["hospital", "drillPart", "line", "drillDepartment"].some(
                (k) => (q as Record<string, unknown>)[k] !== undefined,
              ))
        ) {
          res.status(400).json({ error: "invalid_query" });
          return;
        }
        // A month-by-month read is Payor Wise Conversion's alone, for its hero cards, never with a drill.
        if (
          mode === "section" &&
          "byMonth" in q &&
          q.byMonth !== undefined &&
          (section !== "payorwise" || overviewDrill)
        ) {
          res.status(400).json({ error: "invalid_query" });
          return;
        }
        if (mode === "section" && profile.role === "doctor") {
          res.status(403).json({ error: "page_scope_denied" });
          return;
        }
        // An SLM reads only the leads assigned to them. Lists, the doctor view and the own-lead pages
        // always; with the admin's slmAccess.unitTotals on, the other pages and the page payload keep
        // their unit-wide counts. No name set means no data, never the whole unit.
        let slmScope: string | undefined;
        if (profile.role === "slm") {
          if (!profile.slmName) {
            res.status(403).json({ error: "slm_name_required" });
            return;
          }
          const own = profile.slmName.trim().toLowerCase();
          if (
            "slm" in q &&
            q.slm !== undefined &&
            q.slm.trim().toLowerCase() !== own
          ) {
            res.status(403).json({ error: "slm_scope_denied" });
            return;
          }
          const unitWide =
            !!profile.slmUnitTotals &&
            (mode === "payload" ||
              (mode === "section" && !SLM_OWN_PAGES.includes(section)));
          if (!unitWide) slmScope = profile.slmName;
        }
        // Resolve before any source access. Each resolution rechecks the current
        // profile; persisted settings never constitute business approval.
        const configuration: EffectiveConfiguration[] = [];
        if (mode === "payload" && detailLevel !== "shell") {
          try {
            const recordsRead = new Map<string, Item | undefined>();
            for (const unitKey of selected)
              for (const page of pages)
                configuration.push(
                  await requestWait(() =>
                    resolveEffectiveConfiguration(
                      { actor: session.principal, unitKey, page },
                      recordsRead,
                    ),
                  ),
                );
          } catch (error) {
            res
              .status(error instanceof ConfigurationForbiddenError ? 403 : 503)
              .json({
                error:
                  error instanceof ConfigurationForbiddenError
                    ? "configuration_scope_denied"
                    : "configuration_unavailable",
              });
            return;
          }
        }
        // COPC conversion is part of Banjara, so every Banjara user gets it (owner
        // decision 2026-11-06). That grants conversion aggregates only: without COPC
        // in the profile there is no COPC selection, OPD volume or patient row.
        const copc = UNITS.find((u) => u.conversionInto === "banjara")!.key;
        const sourceUnits =
          !split && selected.includes("banjara") && !selected.includes(copc)
            ? [...selected, copc]
            : selected;
        const conversionOnlyCopc =
          sourceUnits.includes(copc) && !allowed.includes(copc);
        const patientUnits = sourceUnits.filter((key) => allowed.includes(key));
        const filter: DrillFilter = {
          from,
          to,
          unitKeys: selected,
          ...(split ? { split: true as const } : {}),
          payor: q.payor,
          casemix: q.casemix,
          base: q.base,
          // All is left out, so an unfiltered read keeps the shape (and cache entries) it always had.
          ...(q.specialty === "All" ? {} : { specialty: q.specialty }),
          ...(typeof doctor === "string" ? { doctor } : {}),
          ...(slmScope ? { slmScope } : {}),
          // How you compare: peers only from units this viewer may see.
          ...(mode === "doctor" ? { peerUnitKeys: [...new Set(allowed)] } : {}),
          ...("department" in q && q.department !== undefined
            ? { department: departmentSchema.parse(q.department) }
            : {}),
          ...("ageSubset" in q && q.ageSubset !== undefined
            ? { ageSubset: ageSubsetSchema.parse(q.ageSubset) }
            : {}),
          ...("challenge" in q && q.challenge !== undefined
            ? { challenge: challengeSchema.parse(q.challenge) }
            : {}),
          ...("procedure" in q && q.procedure !== undefined
            ? { procedure: procedureSchema.parse(q.procedure) }
            : {}),
          ...("reasonGroup" in q && q.reasonGroup !== undefined
            ? { reasonGroup: reasonGroupSchema.parse(q.reasonGroup) }
            : {}),
          ...("deptLabel" in q && q.deptLabel !== undefined
            ? { deptLabel: labelSchema.parse(q.deptLabel) }
            : {}),
          ...("doctorLabel" in q && q.doctorLabel !== undefined
            ? { doctorLabel: labelSchema.parse(q.doctorLabel) }
            : {}),
          ...("deptLabels" in q && q.deptLabels !== undefined
            ? { deptLabels: labelListSchema.parse(q.deptLabels) }
            : {}),
          ...("doctorLabels" in q && q.doctorLabels !== undefined
            ? { doctorLabels: labelListSchema.parse(q.doctorLabels) }
            : {}),
          ...("slm" in q && q.slm !== undefined
            ? { slm: labelSchema.parse(q.slm) }
            : {}),
          ...("service" in q && q.service !== undefined
            ? { service: labelSchema.parse(q.service) }
            : {}),
          ...("adviceFlag" in q && q.adviceFlag !== undefined
            ? { adviceFlag: adviceFlagSchema.parse(q.adviceFlag) }
            : {}),
          ...("focus" in q && q.focus !== undefined
            ? { focus: pipelineFocusSchema.parse(q.focus) }
            : {}),
        };
        const page = "page" in q ? Number(q.page) : 1,
          pageSize = "pageSize" in q ? Number(q.pageSize) : 100;
        // No patient values, doctor names, raw queries, or notes in audit details.
        const detail = {
          unitKeys: sourceUnits,
          from,
          to,
          role: profile.role,
          doctorScoped:
            !!doctor ||
            filter.doctorLabel !== undefined ||
            filter.doctorLabels !== undefined ||
            listRequest.getStore()?.narrowing.listDoctors !== undefined,
          ...(slmScope ? { slmScoped: true } : {}),
          departmentScoped:
            filter.department !== undefined ||
            filter.deptLabel !== undefined ||
            filter.deptLabels !== undefined ||
            listRequest.getStore()?.narrowing.listDepartments !== undefined,
          ...(filter.ageSubset ? { ageSubset: filter.ageSubset } : {}),
          ...(conversionOnlyCopc ? { copcConversionOnly: true } : {}),
          ...(mode === "drill"
            ? { kind, page, pageSize, patientDetail: profile.patientDetail }
            : {}),
        };
        await requestWait(() =>
          audit({
            actor: session.principal.userId,
            action: `octa.${mode}.read`,
            detail,
          }),
        );
        if (mode === "section") {
          // Only an Admin-approved value, the same for every selected unit, is a target.
          const approved = (name: string, rows: EffectiveConfiguration[]) => {
            const values = rows.map(
              (c) => (c.targets as Record<string, EffectiveTarget>)[name],
            );
            return values.length &&
              values.every(
                (v) =>
                  v?.approval === "approved" &&
                  typeof v.value === "number" &&
                  v.value === values[0]!.value,
              )
              ? (values[0]!.value as number)
              : null;
          };
          const sectionTargets: SectionOptions["targets"] = {};
          if (["compliance", "command", "insights"].includes(section)) {
            try {
              const rows = [];
              for (const unitKey of selected)
                rows.push(
                  await requestWait(() =>
                    resolveEffectiveConfiguration({
                      actor: session.principal,
                      unitKey,
                      page:
                        section === "compliance" ? section : "command-center",
                    }),
                  ),
                );
              sectionTargets.compliance = approved("COMPLIANCE_TARGET", rows);
              sectionTargets.advised = approved("ADVISED_TARGET", rows);
              sectionTargets.advisedToIp = approved(
                "ADVISED_TO_IP_TARGET",
                rows,
              );
            } catch {
              // Unreadable targets leave focus and diagnostics unavailable, never guessed.
            }
          }
          const pageFilter = Object.fromEntries(
            (
              [
                "department",
                "departments",
                "doctor",
                "doctors",
                "coordinator",
                "slm",
                "age",
                "challenge",
              ] as const
            ).flatMap((key) => {
              const value = (q as Partial<CardFilter>)[key];
              return value === undefined ? [] : [[key, value]];
            }),
          ) as CardFilter;
          const cardFilter = Object.keys(pageFilter).length
            ? pageFilter
            : undefined;
          let body;
          try {
            body = await requestWait(() =>
              loadSection(
                section as SectionPage,
                {
                  ...filter,
                  // Compliance reads OPD volume by doctor: own units only here.
                  unitKeys:
                    section === "compliance" && conversionOnlyCopc
                      ? selected
                      : sourceUnits,
                },
                {
                  maskOpdVolume: conversionOnlyCopc,
                  targets: sectionTargets,
                  ...(cardFilter ? { cardFilter } : {}),
                  ...(overviewDrill ? { overviewDrill } : {}),
                  ...("byMonth" in q && q.byMonth === "1"
                    ? { byMonth: true }
                    : {}),
                },
              ),
            );
          } catch {
            res.json({
              schemaVersion: "v21.1",
              section,
              status: "source_unavailable",
              patch: {},
              available: [],
              unavailable: { [section]: "Not available" },
            });
            return;
          }
          res.json({
            ...body,
            ...(body.inputSources
              ? { inputSources: ownSources(body.inputSources, selected) }
              : {}),
          });
          return;
        }
        if (mode === "drill") {
          // Older-open and pipeline lists follow the same Banjara cohort as their cards.
          const drillFilter = {
            ...filter,
            unitKeys: filter.department === undefined ? patientUnits : selected,
          };
          // A list's summary is aggregates only, so it reads through the figure cache; its rows never do.
          const result = await requestWait(() =>
            listRequest.getStore()?.view === "summary"
              ? loadListSummary(kind, drillFilter, profile.patientDetail)
              : loadDrill(
                  drillFilter,
                  kind,
                  page,
                  pageSize,
                  profile.patientDetail,
                ),
          );
          await requestWait(() =>
            audit({
              actor: session.principal.userId,
              action: "octa.drill.result",
              detail: {
                ...detail,
                rows: result.rows.length,
                status: result.status,
              },
            }),
          );
          // Storage/source awaits can outlive a unit/page/PHI revocation.
          // Recheck after the result audit, immediately before disclosure.
          const current = await requestWait(() => ctx.session(req, res));
          if (!current) return;
          const fresh = await requestWait(() => octaProfile(current.principal));
          if (
            current.principal.userId !== session.principal.userId ||
            fresh.role !== profile.role ||
            patientUnits.some((key) => !fresh.unitKeys.includes(key)) ||
            !payloadPages(fresh).includes(requiredPage!) ||
            (fresh.role === "doctor" && fresh.doctorName !== doctor) ||
            (fresh.role === "slm" && fresh.slmName !== profile.slmName) ||
            (profile.patientDetail && !fresh.patientDetail)
          ) {
            res.status(403).json({ error: "drill_scope_revoked" });
            return;
          }
          res.json({
            ...result,
            status:
              result.status === "unavailable"
                ? "source_unavailable"
                : result.status,
          });
          return;
        }
        if (detailLevel === "service" || detailLevel === "history") {
          const late: LateRequest = {
            detail: detailLevel as LateRequest["detail"],
            ...("part" in q && q.part ? { part: q.part as LatePart } : {}),
          };
          const part = late.part ?? "service";
          let answer;
          try {
            // OP to IP is an OP-base figure on either base's trend, so this part always reads as OP.
            const figureBase = part === "headline" ? "op" : filter.base;
            // MoM rows list the current window's doctors, so it reads that window as well.
            const metrics = await requestWait(() =>
              loadScopedMetrics(
                { ...filter, base: figureBase, unitKeys: sourceUnits },
                detailLevel === "service"
                  ? false
                  : part === "mom"
                    ? true
                    : "history",
                loadMetrics,
                part,
              ),
            );
            if (metrics.failed?.length)
              answer = lateUnavailable(late.detail, late.part);
            else {
              underGroupName(metrics);
              const payload = buildPagePayload(
                metrics,
                { ...filter, base: figureBase },
                profile,
                q.period,
                today,
                configuration,
              );
              if (conversionOnlyCopc) hideCombinedOpdVolume(payload, metrics);
              ageAndSource(payload, metrics, selected);
              answer = {
                ...latePatch(payload, late, q.base),
                ...ageFields(metrics.figures),
              };
            }
          } catch {
            answer = lateUnavailable(late.detail, late.part);
          }
          res.json(answer);
          return;
        }
        const dataFree = (): MetricsResult => ({
          generatedAt: new Date().toISOString(),
          units: filter.unitKeys.map(unavailableUnit),
        });
        let result: MetricsResult;
        let sourceFailed = detailLevel === "shell";
        if (detailLevel === "shell") result = dataFree();
        else {
          try {
            result = await requestWait(() =>
              mode === "payload"
                ? loadScopedMetrics(
                    { ...filter, unitKeys: sourceUnits },
                    detailLevel === "full",
                    loadMetrics,
                    detailLevel === "core" ? "core" : undefined,
                  )
                : loadMetrics(
                    { ...filter, unitKeys: sourceUnits },
                    false,
                    "doctor",
                  ),
            );
          } catch {
            // Doctor has no page shell to degrade into; the payload does, and
            // Settings and the rest of the app must keep working (PRD: explicit states).
            if (mode === "doctor") {
              res.status(503).json({ error: "source_unavailable" });
              return;
            }
            result = dataFree();
            sourceFailed = true;
          }
        }
        if (mode === "doctor") {
          const offersPet = new Map<string, boolean>();
          for (const unit of result.units) {
            try {
              const config = await requestWait(() =>
                resolveEffectiveConfiguration({
                  actor: session.principal,
                  unitKey: unit.key,
                  page: "doctor",
                }),
              );
              offersPet.set(unit.key, config.capabilities.pet?.value === true);
            } catch {
              offersPet.set(unit.key, false);
            }
          }
          res.json({
            schemaVersion: "v21.1",
            asOf: result.generatedAt,
            ...ageFields(result.figures),
            name: doctor,
            base: q.base,
            window: { from, to },
            status:
              result.doctorMatch === "none"
                ? "no_match"
                : result.units.some((u) =>
                      Object.entries(u.metrics).some(
                        ([id, m]) =>
                          id.startsWith("D") &&
                          ["available", "partial"].includes(m.status),
                      ),
                    )
                  ? "partial"
                  : "source_unavailable",
            units: result.units
              .filter((u) => selected.includes(u.key))
              .map((u) => ({
                key: u.key,
                name: u.label,
                doctorLabel:
                  result.doctorLabels?.[
                    UNIT_BY_KEY.get(u.key)!.doc.trim().toLowerCase()
                  ] ?? null,
                compliance: doctorCompliance(u, conversionOnlyCopc),
                metrics: Object.fromEntries(
                  Object.entries(u.metrics)
                    .filter(
                      ([id]) =>
                        id.startsWith("D") &&
                        (id !== "D9" || offersPet.get(u.key)),
                    )
                    .map(([id, m]) => [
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
              })),
            procedureMix: null,
            comparison: null,
          });
          return;
        }
        underGroupName(result);
        // Role ceilings apply even without explicit page ticks (including doctors).
        const payload = buildPagePayload(
          result,
          filter,
          profile,
          q.period,
          today,
          configuration,
        );
        if (conversionOnlyCopc) hideCombinedOpdVolume(payload, result);
        ageAndSource(payload, result, selected);
        res.json({
          ...payload,
          ...ageFields(result.figures),
          meta: {
            ...payload.meta,
            detail: detailLevel,
            ...(sourceFailed ? { sourceStatus: "source_unavailable" } : {}),
            // Some figures ran out of time and are being read in the background (backfill.ts):
            // the page keeps its loader up and asks again.
            // How many reads are still missing, so the page can tell a fuller answer.
            ...(detailLevel !== "shell" &&
            (sourceFailed || result.failed?.length)
              ? { incomplete: sourceFailed ? 99 : result.failed!.length }
              : {}),
          },
        });
      }),
    );
  }
}
