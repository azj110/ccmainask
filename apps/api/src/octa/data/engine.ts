import {
  CAPTURE_MATCHED,
  COMPLIANCE_CUTOVER,
  captureKeysCte,
  captureMatchJoin,
} from "./capture-keys.js";
import {
  capturedFeedStart,
  capturedImport,
  SERVICES,
  COMPANY_TYPE,
  docConflictsSql,
  emrCapture,
  HEADLINE_MAPPING_BLOCKER,
  HEADLINE_SPECIALTY,
  headlineCtes,
  headlineVisitJoin,
  LABEL_FIELDS,
  FEED_ABSENT_BLOCKER,
  headlineCaveats,
  LABEL_PROFILE,
  LINAC_BILL,
  LINAC_DEPARTMENT_SELECT,
  linacAdvice,
  masterUhid,
  USG_BILL,
  BILL_PAYOR,
  pipelineDoctorJoin,
  pipelineLead,
  CENSUS_PAYOR_JOIN,
  lostReasonGroup,
  lostLead,
  agedOutWithinLost,
  MAPPED_DOCTORS,
  countedDoctor,
  mappedLeadJoin,
  mappedVisitJoin,
  payorIs,
  UNIT_LABEL_BLOCKER,
  unitLabelState,
  VISIT_ELIGIBLE,
  visitPayorOn,
  visitPayorSelect,
  VISIT_PAYOR,
  MASTER_PAYOR,
  ADMITTING_ADMISSION,
  pastLife,
  withinLife,
} from "./cohort.js";
import { withRedshift } from "../../redshift-source.js";
import { LIST_LEADS, withLeadSource, type LeadSource } from "./lead-source.js";
import {
  loadRedshiftCredentials,
  type RedshiftCredentials,
} from "../../redshift.js";
import { checkRequest } from "@aster/runtime";
import { UNITS, UNIT_BY_KEY } from "../units.js";
import { readFigures, type Figures } from "./figure-cache.js";
import { requestBackfill } from "./backfill.js";
import { withSplit } from "./split.js";
import { groupMatrixSql, specialtyPeerRate } from "./sections.js";
import {
  SPECIALTIES,
  masterSpecialty,
  withSpecialty,
  type Specialty,
  withReportedRules,
} from "./specialty.js";
import {
  arpdCte,
  canonicalUnits,
  inputSource,
  inputSources,
  savedInputs,
  serviceDays,
  type InputSource,
  type SavedInputs,
  type ServiceFlag,
} from "./saved-inputs.js";

export type DataFilter = {
  from: string;
  to: string;
  unitKeys: string[];
  doctor?: string;
  /**
   * The captured spellings a named doctor resolves to in each care.doc unit, set by metricsRead when
   * they differ from the name. A page table links a doctor by label, so nearly every link needs this.
   */
  doctorKeys?: Record<string, string[]>;
  payor: "All" | "CTI" | "Non-CTI";
  casemix: "All" | "Medical" | "Surgical";
  base: "op" | "advised";
  /** The Specialty filter (specialty.ts). Applied to the source tables by the read, not by a statement. */
  specialty?: Specialty;
  /**
   * An SLM's own leads: opd_captured.assigned, case-insensitive. Set only by the data route from the
   * signed-in SLM's profile, never from the query string. Visits and admissions have no SLM.
   */
  slmScope?: string;
  /**
   * Compliance statements only (owner decision, approved build): a capture's payor is its bill's
   * (BILL_PAYOR), the same basis as OPD billed, so CTI + Non-CTI equals All on that page.
   */
  payorBasis?: "bill";
  /**
   * Doctor page "How you compare" (owner decision 2026-11-19): peers are the same specialty in the
   * units the viewer is authorized for, never beyond. Set only by the data route from the profile.
   */
  peerUnitKeys?: string[];
  /**
   * A member of a split group on its own (units.ts UNIT_GROUPS, owner decision 2026-12-03): nothing rolls
   * into another unit, and admissions belong to the OPD that saw the patient (split.ts).
   */
  split?: true;
};
export type AggregateSource = (
  sql: string,
  params: unknown[],
) => Promise<Record<string, unknown>[]>;
export type MetricValue = {
  value: unknown;
  status: string;
  reason?: string;
  /** Available, with something the reader should know, for example a data-quality count. */
  note?: string;
  /** A pooled figure that leaves these units out because they have no billing feed. */
  excludes?: string[];
  numerator?: number;
  denominator?: number;
  /** Audit: whether a saved Settings value or the default source fed this figure. No amounts. */
  inputSource?: Partial<InputSource> & { service?: string };
};
/** What the billing feed holds for a unit. Dates are text, so no clock zone can shift them. */
export type BillingCoverage = {
  /** read: the dates below are known. none: the unit has no billing feed. failed: the read failed. */
  state: "read" | "none" | "failed";
  first: string | null;
  last: string | null;
};
export type MetricsUnit = {
  key: string;
  label: string;
  metrics: Record<string, MetricValue>;
  facts: Record<string, number | null>;
  billing?: BillingCoverage;
  /** On a pooled scope: units the Lab rate leaves out because they have no billing feed. */
  labExcludes?: string[];
};
export type MetricsPeriod = { from: string; to: string; units: MetricsUnit[] };
export type MetricsResult = {
  units: MetricsUnit[];
  generatedAt: string;
  /** Set by loadMetrics; absent when an injected source answers. */
  leadSource?: LeadSource;
  /** No doctor in the selected units goes by the name asked for, so the figures are nothing to read. */
  doctorMatch?: "none";
  /** The label a named doctor goes by, per care.doc unit, as the page tables show it. */
  doctorLabels?: Record<string, string>;
  /** Statements that failed on this read. A later part must not overwrite good figures with their blanks. */
  failed?: string[];
  /** Set when the figure cache is on: how old these figures are and where they came from. */
  figures?: Figures;
  /** Saved or database, per unit, for the values Settings can override. */
  inputSources?: Record<string, InputSource>;
  periods?: {
    months: MetricsPeriod[];
    previous: Record<"MoM" | "QoQ" | "YoY", MetricsPeriod>;
  };
};
export const METRIC_IDS = [
  "F1",
  "F2",
  "F3",
  "G1",
  "G2",
  "G3",
  "G4",
  "G5",
  "G6",
  "G7",
  "G8",
  "G9",
  "G10",
  "C1",
  "C2",
  "C3",
  "C4",
  "C5",
  "C6",
  "C7",
  "C8",
  "C9",
  "C10",
  "C11",
  "U1",
  "U2",
  "U3",
  "U4",
  "U5",
  "U6",
  "U7",
  "U8",
  "U9",
  "U10",
  "U11",
  "U12",
  "U13",
  "U14",
  "U15",
  "U16",
  "U17",
  "D1",
  "D2",
  "D3",
  "D4",
  "D5",
  "D6",
  "D7",
  "D8",
  "D9",
  "D10",
  "D11",
  "X1",
  "X2",
  "X3",
  "X4",
];
const unavailable = (reason: string, status = "unsupported"): MetricValue => ({
  value: null,
  status,
  reason,
});
const available = (value: unknown): MetricValue => ({
  value,
  status: "available",
});
const number = (row: Record<string, unknown>, key: string): number | null => {
  const v = row[key];
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const rate = (n: number | null, d: number | null): MetricValue =>
  n === null || d === null
    ? unavailable("Source aggregate unavailable", "unavailable")
    : {
        ...(d === 0
          ? unavailable("Zero denominator", "no-data")
          : available(Math.round((n / d) * 10000) / 100)),
        numerator: n,
        denominator: d,
      };
/** Explicit, source-resolved cohort only; never infer global specialty from local labels.
 * doctorId must be a canonical group-wide identity (including multi-unit doctors).
 * The caller supplies the complete eligible specialty/service cohort and authorized
 * aggregate units. This helper grants neither cross-unit nor patient access.
 */
export function pooledDoctorPeerConversion(
  scope: {
    doctorId: string;
    specialtyId: string;
    service: string;
    authorizedUnitKeys: readonly string[];
  },
  cohort:
    | readonly {
        doctorId: string;
        unitKey: string;
        specialtyId: string;
        service: string;
        eligible: boolean;
        converted: number | null;
        advised: number | null;
      }[]
    | null,
): MetricValue {
  if (!cohort || !scope.doctorId || !scope.specialtyId || !scope.service)
    return unavailable("Validated peer cohort unavailable", "unavailable");
  const members = cohort.filter(
    (row) =>
      row.eligible &&
      row.specialtyId === scope.specialtyId &&
      row.service === scope.service,
  );
  // Reject incomplete authorization, rather than silently relabel a local subset group-wide.
  if (members.some((row) => !scope.authorizedUnitKeys.includes(row.unitKey)))
    return unavailable("Peer cohort unit scope denied", "unavailable");
  const identities = new Set(members.map((row) => row.doctorId));
  const keys = members.map((row) =>
    JSON.stringify([row.unitKey, row.doctorId]),
  );
  if (
    identities.has("") ||
    new Set(keys).size !== keys.length ||
    !identities.has(scope.doctorId)
  )
    return unavailable("Validated peer cohort unavailable", "unavailable");
  // Spec E: fewer than two doctors in the specialty group-wide (not two peer rows).
  if (identities.size < 2)
    return unavailable(
      "Fewer than two doctors in specialty cohort",
      "suppressed",
    );
  const peers = members.filter((row) => row.doctorId !== scope.doctorId);
  let converted = 0;
  let advised = 0;
  for (const peer of peers) {
    if (
      peer.converted === null ||
      peer.advised === null ||
      !Number.isSafeInteger(peer.converted) ||
      !Number.isSafeInteger(peer.advised) ||
      peer.converted < 0 ||
      peer.advised < 0 ||
      peer.converted > peer.advised
    )
      return unavailable("Peer source aggregate unavailable", "unavailable");
    converted += peer.converted;
    advised += peer.advised;
  }
  if (!Number.isSafeInteger(converted) || !Number.isSafeInteger(advised))
    return unavailable("Peer source aggregate unavailable", "unavailable");
  // Only the anonymous pooled rate leaves this boundary, never peer counts or identities.
  const pooled = rate(converted, advised);
  return {
    value: pooled.value,
    status: pooled.status,
    ...(pooled.reason ? { reason: pooled.reason } : {}),
  };
}

// Owner-approved bands of the app's 0–89 day pipeline; 90+ is Lost (aged out, D-53).
export const PIPELINE_AGE_LABELS = [
  "0–7 days",
  "8–14 days",
  "15–30 days",
  "31–60 days",
  "61+ days",
] as const;
export const pipelineAgeBuckets = (
  facts: Record<string, number | null>,
): [string, number | null][] =>
  (
    [
      [PIPELINE_AGE_LABELS[0], "pipelineAge0To7"],
      [PIPELINE_AGE_LABELS[1], "pipelineAge8To14"],
      [PIPELINE_AGE_LABELS[2], "pipelineAge15To30"],
      [PIPELINE_AGE_LABELS[3], "pipelineAge31To60"],
      [PIPELINE_AGE_LABELS[4], "pipelineAge61To90"],
    ] as const
  ).map(([label, key]) => [label, facts[key] ?? null]);

// Marked lost by the source, or aged out at 90 days (cohort.lostLead, spec D-50/D-53).
const LOST = lostLead();

/** Lead facts and metrics read from the report window, not the undated pipeline snapshot. */
const WINDOW_LEAD_FACTS = [
  "leadCaptured",
  "advised",
  "admitted",
  "lost",
  "agedOut",
  "medical",
  "surgical",
];
const WINDOW_LEAD_METRICS = [
  "C5",
  "U5",
  "D3",
  "C7",
  "U8",
  "D6",
  "C9",
  "U10",
  "G9",
  "U11",
  "U12",
];

/**
 * Metric statements, measured on arete1 (ra3.large, 1 node), Hitech March 2026.
 * care.opd_captured_ultimate is a view: a window over joins that read care.master (8.1M rows),
 * octa_care1 and opp. A filter cannot reach below the window, so every reference costs about 7 s,
 * and a CTE referenced twice is evaluated twice. Plain fact-table aggregates cost about 1 s each.
 * So each fact table gets one statement grouped by unit and window, and a statement references the
 * view at most once. leadsSql pre-aggregates that one scan to the grain every lead metric can be
 * rolled up from, instead of scanning again for lost reasons, the matrix and the pipeline.
 */
type QueryKind =
  | "labels"
  | "visits"
  | "leads"
  | "headline"
  | "service"
  | "coverage"
  | "capture"
  | "flags";
type Period = { from: string; to: string; skip?: boolean };
type Statement = { sql: string; values: unknown[] };
type Source = {
  op: string;
  loc: string;
  adm: string;
  mst: string | null;
};

class StatementContext {
  readonly values: unknown[] = [];
  private doctorBind?: string;
  private selectedDocCte?: string;
  constructor(
    readonly filter: DataFilter,
    readonly periods: Period[],
  ) {}
  bind(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
  /** Selected doctor, bound once so a statement never declares an unused parameter. */
  doctor(): string | null {
    if (!this.filter.doctor || this.filter.doctorKeys) return null;
    this.doctorBind ??= `${this.bind(this.filter.doctor)}::varchar`;
    return this.doctorBind;
  }
  /** Never widens the authorized unitKeys: COPC contributes to Banjara only when explicitly selected. */
  scope(columns: (keyof Source)[], unitKeys = this.filter.unitKeys): string {
    const rows = unitKeys.flatMap((key) => {
      const unit = UNIT_BY_KEY.get(key)!;
      const roll = UNITS.find(
        (u) => u.conversionInto === key && unitKeys.includes(u.key),
      );
      return [unit, ...(roll ? [roll] : [])].map((source) => {
        const lowered = (value: string | null) =>
          `LOWER(${this.bind(value)}::varchar)`;
        const fields = {
          op: source.opvisit,
          loc: source.captured,
          adm: source.admission,
          mst: source.master,
        };
        return `SELECT ${this.bind(key)}::varchar unit_key,${source === unit ? 1 : 0} own,${lowered(unit.doc)} doc_unit,${lowered(unit.arpd)} arpd_unit${columns.map((c) => `,${lowered(fields[c])} ${c}`).join("")}`;
      });
    });
    return `scope AS (${rows.join(" UNION ALL ")})`;
  }
  windows(): string {
    // A skipped window keeps its position, so results still line up with the list of windows.
    return `windows AS (${this.periods
      .flatMap((p, i) =>
        p.skip
          ? []
          : [
              `SELECT ${i}::integer period_id,${this.bind(p.from)}::date f,${this.bind(p.to)}::date t`,
            ],
      )
      .join(" UNION ALL ")})`;
  }
  /** Constant range over all windows, so zone maps can skip blocks before the windows join. */
  bounds(): { lo: string; hi: string } {
    const read = this.periods.filter((p) => !p.skip);
    const from = read.map((p) => p.from).sort()[0];
    const to = read
      .map((p) => p.to)
      .sort()
      .at(-1);
    return {
      lo: `${this.bind(from)}::date`,
      hi: `${this.bind(to)}::date`,
    };
  }
  /** Unit rows for an aggregate a: every unit and window answers, with zeros when it has no rows. */
  filled(columns: string[], nullable: string[] = []): string {
    return `SELECT k.unit_key,k.period_id,${columns.map((c) => `COALESCE(a.${c},0) ${c}`).join(",")}${nullable.map((c) => `,a.${c}`).join("")} FROM (SELECT DISTINCT s.unit_key,w.period_id FROM scope s CROSS JOIN windows w) k LEFT JOIN a ON a.unit_key=k.unit_key AND a.period_id=k.period_id ORDER BY 1,2`;
  }
  /** Per unit, because the same label can be a different spelling, or nobody, in another unit. */
  private doctorKeysIn(
    unit: string,
    key: (spelling: string) => string,
    field: string,
  ) {
    return Object.entries(this.filter.doctorKeys!)
      .map(
        ([docUnit, spellings]) =>
          `(${unit}=LOWER(${this.bind(docUnit)}::varchar) AND ${field} IN (${spellings.map((s) => key(`${this.bind(s)}::varchar`)).join(",")}))`,
      )
      .join(" OR ");
  }
  private selectedDoc(doctor: string | null): string {
    if (this.filter.doctorKeys)
      return `selected_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,REGEXP_REPLACE(TRIM(op_doc),' +',' ') op_doc FROM care.doc GROUP BY LOWER(TRIM(unit)),REGEXP_REPLACE(TRIM(op_doc),' +',' ') HAVING ${this.doctorKeysIn("LOWER(TRIM(unit))", (s) => s, "MAX(octa_doc)")})`;
    return `selected_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,REGEXP_REPLACE(TRIM(op_doc),' +',' ') op_doc FROM care.doc GROUP BY LOWER(TRIM(unit)),REGEXP_REPLACE(TRIM(op_doc),' +',' ') HAVING MAX(octa_doc)=${doctor})`;
  }
  /** Doctor scope as LEFT JOIN + IS NOT NULL: Redshift rejects correlated OR EXISTS. */
  doctorScope(field: string): { cte: string; join: string; where: string } {
    const doctor = this.doctor();
    // One CTE for the statement, however many fields read it: a second copy's binds would go unreferenced.
    if (doctor || this.filter.doctorKeys)
      this.selectedDocCte ??= this.selectedDoc(doctor);
    return doctor || this.filter.doctorKeys
      ? {
          cte: `${this.selectedDocCte},`,
          join: `LEFT JOIN selected_doc sd ON sd.doc_unit=s.doc_unit AND sd.op_doc=REGEXP_REPLACE(TRIM(${field}),' +',' ')`,
          where: "sd.op_doc IS NOT NULL",
        }
      : { cte: "", join: "", where: "1=1" };
  }
  /** True for the selected payor group, or always for All. */
  payor(type: string): string {
    const payor = this.filter.payor;
    return payor === "All" ? "1=1" : payorIs(payor, type);
  }
  /** Selected doctor, case mix and payor on a captured row c; vp is the visit payor fallback. */
  leadCohort(withPayor = true): string {
    const doctor = this.doctor();
    const mix = this.filter.casemix;
    const lower = (value: string) =>
      `LOWER(REGEXP_REPLACE(TRIM(${value}),' +',' '))`;
    return [
      this.filter.doctorKeys
        ? `(${this.doctorKeysIn("s.doc_unit", lower, lower("c.doctor"))})`
        : doctor
          ? `c.doctor=${doctor}`
          : "",
      this.filter.slmScope
        ? `LOWER(TRIM(c.assigned))=LOWER(TRIM(${this.bind(this.filter.slmScope)}::varchar))`
        : "",
      mix === "Medical" ? "c.admissiontype='MM'" : "",
      mix === "Surgical" ? "c.admissiontype IN ('Surgery','DC')" : "",
      // Every page splits by Compliance's payor rule (owner decision 2026-12-03): the bill's, the
      // lead's own, then the census, so a capture with no admission payor is not Non-CTI by default.
      !withPayor || this.filter.payor === "All" ? "" : this.payor(BILL_PAYOR),
    ]
      .filter(Boolean)
      .join(" AND ");
  }
  /**
   * admission_payor is set for only 18% of Hitech March leads (1499 of 8211); the visit's comptype
   * covers most of the rest. Read only when a payor is selected, so All never pays for this join.
   * within: the consult dates (SQL date expressions) of every lead the statement reads; the visits are
   * then read for those dates only, which gives no lead in them another payor (grouped by patient and
   * date). Absent: every visit, as a read of every open lead needs.
   */
  visitPayor(within?: { lo: string; hi: string }): {
    cte: string;
    join: string;
  } {
    return this.filter.payor === "All"
      ? { cte: "", join: "" }
      : {
          cte: `visit_payor AS (${visitPayorSelect("scope", within ? `o.date BETWEEN ${within.lo} AND ${within.hi}` : "")}),`,
          join: `LEFT JOIN visit_payor vp ON ${visitPayorOn("s")} ${CENSUS_PAYOR_JOIN}`,
        };
  }
}

function labelsSql(filter: DataFilter): Statement {
  const ctx = new StatementContext(filter, []);
  const fields = LABEL_FIELDS.map((k) => `COALESCE(p.${k},0) ${k}`).join(",");
  return {
    sql: `WITH ${ctx.scope([])},
 ${LABEL_PROFILE}
 SELECT DISTINCT s.unit_key,${fields} FROM scope s LEFT JOIN label_profile p ON p.doc_unit=s.doc_unit`,
    values: ctx.values,
  };
}

function visitsSql(
  filter: DataFilter,
  periods: Period[],
  /** false: a read that shows no compliance (services, headline) skips the capture keys. */
  withMatched = true,
): Statement {
  const ctx = new StatementContext(filter, periods);
  const scope = ctx.scope(["op", "loc"]);
  const windows = ctx.windows();
  const { lo, hi } = ctx.bounds();
  const doctor = ctx.doctorScope("o.doctorname");
  // Compliance's numerator (owner decision 2026-12-01): the billed rows below with a capture on the
  // recon key, so matched <= billed (capture-keys.ts captureKeysCte). Not read: NULL, never a zero.
  const match = withMatched
    ? {
        cte: `
 ${captureKeysCte("SELECT loc FROM scope", lo, hi)},`,
        join: ` ${captureMatchJoin("s.doc_unit", "s.loc")}`,
        // From the cut-over only; the days before count their captures (leadsSql captured_pre).
        flag: `,CASE WHEN ${CAPTURE_MATCHED} AND o.date::date >= '${COMPLIANCE_CUTOVER}' THEN 1 ELSE 0 END has_capture`,
        counts:
          "COUNT(CASE WHEN in_cohort=1 AND own=1 AND doc_mapped=1 AND has_capture=1 THEN registrationno END) capture_matched,COUNT(CASE WHEN in_cohort=1 AND doc_mapped=1 AND has_capture=1 THEN registrationno END) conversion_matched",
      }
    : {
        cte: "",
        join: "",
        flag: "",
        counts:
          "CAST(NULL AS BIGINT) capture_matched,CAST(NULL AS BIGINT) conversion_matched",
      };
  // MATCHED is a Redshift reserved word: the column is capture_matched.
  const matchedColumns = ["capture_matched", "conversion_matched"];
  return {
    sql: `WITH ${scope},${windows},${doctor.cte}
 ${HEADLINE_SPECIALTY},
 ${MAPPED_DOCTORS},${match.cte}
 v AS (SELECT s.unit_key,s.own,w.period_id,o.registrationno,COALESCE(hs.conflict,0) specialty_conflict,CASE WHEN ${VISIT_ELIGIBLE} THEN 1 ELSE 0 END eligible,CASE WHEN ${countedDoctor("mv")} THEN 1 ELSE 0 END doc_mapped,CASE WHEN ${doctor.where} AND ${ctx.payor(VISIT_PAYOR)} THEN 1 ELSE 0 END in_cohort${match.flag} FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=s.op JOIN windows w ON o.date BETWEEN w.f AND w.t ${headlineVisitJoin("o.doctorname")} ${mappedVisitJoin("s.doc_unit", "o.doctorname")}${match.join} ${doctor.join} WHERE o.date BETWEEN ${lo} AND ${hi}),
 a AS (SELECT unit_key,period_id,COUNT(CASE WHEN in_cohort=1 AND own=1 AND doc_mapped=1 THEN registrationno END) billed,COUNT(CASE WHEN in_cohort=1 AND doc_mapped=1 THEN registrationno END) conversion_billed,${match.counts},SUM(in_cohort) headline_op_rows,COUNT(CASE WHEN in_cohort=1 AND eligible=1 THEN registrationno END) headline_billed,SUM(CASE WHEN in_cohort=1 AND registrationno IS NOT NULL AND specialty_conflict=1 THEN 1 ELSE 0 END) op_unknown,SUM(own) op_feed_rows FROM v GROUP BY unit_key,period_id)
 ${ctx.filled(["billed", "conversion_billed", ...(withMatched ? matchedColumns : []), "headline_op_rows", "headline_billed", "op_unknown", "op_feed_rows"], withMatched ? [] : matchedColumns)}`,
    values: ctx.values,
  };
}

function headlineSql(filter: DataFilter, periods: Period[]): Statement {
  const ctx = new StatementContext(filter, periods);
  const scope = ctx.scope(["loc", "adm"]);
  const windows = ctx.windows();
  const { lo, hi } = ctx.bounds();
  const doctor = ctx.doctorScope("a.doctorname");
  const company =
    filter.payor === "All"
      ? { cte: "", join: "" }
      : {
          cte: `${COMPANY_TYPE},`,
          join: "LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(a.companyname))",
        };
  // With a filter on, no eligible rows is not the same as no rows loaded, so count the feed itself.
  const filtered = !!filter.doctor || filter.payor !== "All";
  const feed = filtered
    ? `,
 admission_feed AS (SELECT s.unit_key,w.period_id,COUNT(*) admission_feed_rows FROM care.admission_report a JOIN scope s ON LOWER(TRIM(a.facility))=s.adm JOIN windows w ON a.admissiondate BETWEEN w.f AND w.t WHERE a.admissiondate BETWEEN ${lo} AND ${hi} GROUP BY s.unit_key,w.period_id)`
    : "";
  const totals = `SELECT unit_key,period_id,COUNT(*) headline_admission_rows,COUNT(CASE WHEN eligible=1 THEN registrationno END) headline_admitted,COUNT(CASE WHEN ${ADMITTING_ADMISSION} THEN registrationno END) admitting_admitted,COUNT(CASE WHEN COALESCE(UPPER(TRIM(admission_from)),'')<>'DIALYSIS' THEN 1 END) his_adm,COUNT(CASE WHEN er_only=1 THEN registrationno END) er_only,SUM(CASE WHEN registrationno IS NOT NULL AND (specialty_conflict=1 OR attribution_unknown=1) THEN 1 ELSE 0 END) admission_unknown${filtered ? "" : ",COUNT(*) admission_feed_rows"} FROM headline_admissions GROUP BY unit_key,period_id`;
  return {
    sql: `WITH ${scope},${windows},${doctor.cte}${company.cte}
 ${headlineCtes(`SELECT s.unit_key,s.doc_unit,w.period_id,a.registrationno,a.admissiondate,a.facility,a.admission_from,a.doctorname,a.speciality,a.ernumber FROM care.admission_report a JOIN scope s ON LOWER(TRIM(a.facility))=s.adm JOIN windows w ON a.admissiondate BETWEEN w.f AND w.t ${doctor.join} ${company.join} WHERE a.admissiondate BETWEEN ${lo} AND ${hi} AND ${doctor.where} AND ${ctx.payor("ct.t")}`)}${feed},
 ${
   filtered
     ? `h AS (${totals}),
 a AS (SELECT f.unit_key,f.period_id,f.admission_feed_rows,h.headline_admission_rows,h.headline_admitted,h.admitting_admitted,h.his_adm,h.er_only,h.admission_unknown FROM admission_feed f LEFT JOIN h ON h.unit_key=f.unit_key AND h.period_id=f.period_id)`
     : `a AS (${totals})`
 }
 ${ctx.filled(["headline_admission_rows", "headline_admitted", "admitting_admitted", "his_adm", "er_only", "admission_unknown", "admission_feed_rows"])}`,
    values: ctx.values,
  };
}

/**
 * The Conversion report's OP to IP variants by department (review 2026-12-02), on headlineSql's own
 * admissions and rules for the picked dates: HIS admissions (dialysis out, K20's numerator), K21's
 * (no ER, admitting specialties) and the admitting specialties' with ER kept. A department is the
 * admitting doctor's single care.doc label, as the department table's; anything else is unmapped.
 */
export function headlineDepartmentSql(filter: DataFilter): Statement {
  const ctx = new StatementContext(filter, [
    { from: filter.from, to: filter.to },
  ]);
  // COPC selected with Banjara is in scope twice: its own row and rolled into Banjara's. Totals by
  // unit drop the child's row; this read sums every unit, so it leaves the child's own rows out,
  // else each COPC admission counts twice (owner check, Nov 2026: 352 admissions).
  const rolled = filter.unitKeys.filter((k) => {
    const parent = UNIT_BY_KEY.get(k)?.conversionInto;
    return !!parent && filter.unitKeys.includes(parent);
  });
  const scope = ctx.scope(["loc", "adm"]);
  const windows = ctx.windows();
  const { lo, hi } = ctx.bounds();
  const doctor = ctx.doctorScope("a.doctorname");
  const company =
    filter.payor === "All"
      ? { cte: "", join: "" }
      : {
          cte: `${COMPANY_TYPE},`,
          join: "LEFT JOIN company_type ct ON ct.k=LOWER(TRIM(a.companyname))",
        };
  return {
    sql: `WITH ${scope},${windows},${doctor.cte}${company.cte}
 ${headlineCtes(`SELECT s.unit_key,s.doc_unit,w.period_id,a.registrationno,a.admissiondate,a.facility,a.admission_from,a.doctorname,a.speciality,a.ernumber FROM care.admission_report a JOIN scope s ON LOWER(TRIM(a.facility))=s.adm JOIN windows w ON a.admissiondate BETWEEN w.f AND w.t ${doctor.join} ${company.join} WHERE a.admissiondate BETWEEN ${lo} AND ${hi} AND ${doctor.where} AND ${ctx.payor("ct.t")}`)}
 SELECT COALESCE(INITCAP(headline_specialty),'(unmapped)') department,COUNT(CASE WHEN COALESCE(UPPER(TRIM(admission_from)),'')<>'DIALYSIS' THEN 1 END) his_adm,COUNT(CASE WHEN eligible=1 THEN registrationno END) headline_admitted,COUNT(CASE WHEN ${ADMITTING_ADMISSION} THEN registrationno END) admitting_admitted FROM headline_admissions${rolled.length ? ` WHERE unit_key NOT IN (${rolled.map((k) => `${ctx.bind(k)}::varchar`).join(",")})` : ""} GROUP BY 1 ORDER BY 1`,
    values: ctx.values,
  };
}

const LEAD_COLUMNS = [
  "lead_feed_rows",
  "row_count",
  "captured",
  "captured_pre",
  "captured_pre_own",
  "emr_captured",
  "lead_captured",
  "advised",
  "admitted",
  "revenue_l",
  "revenue_converted",
  "revenue_known",
  "lost",
  "aged_out",
  "surgical",
  "medical",
  "lost_reason_rows",
  "matrix_advised",
  "matrix_admitted",
  "matrix_lost",
  "pipeline",
  "older_open",
  "pipeline_age_0_7",
  "pipeline_age_8_14",
  "pipeline_age_0_14",
  "pipeline_age_15_30",
  "pipeline_age_31_60",
  "pipeline_age_61_90",
  "pipeline_over_30",
  "slms",
  "stale",
  "unpriced",
  "headline_capture_rows",
  "unknown_payor_leads",
  "unknown_payor_advised",
];
const GRAIN_COLUMNS = [
  "reason",
  "department",
  "doctor",
  "bi_department",
  "bi_doctor",
];

/**
 * One scan of the captured view for every unit and window. ranges tags a row with what it counts for:
 * report (a window), open (the undated pipeline snapshot, period -1, current read only) and capture
 * (the ER lookback that gates the headline, without doctor, case mix or payor).
 * Aggregates only; the pipeline has no report-date predicate. PRD v1.1 / D-19: calendar age >=14,
 * unaffected by SLM calls. Owner 2026-11-02: operational pipeline <90 days; owner 2026-12-02/03: every open
 * advised lead from cohort.PIPELINE_CUTOVER, the Pipeline page doctor rule before it (pipelineLead). Spec D-50/D-53 (owner 2026-11-19):
 * a lead the source still holds open at 90 days or more is Lost, reason Aged out (cohort.lostLead),
 * alongside the source's own lost marks and 60/90-day expirations; older_open counts the same leads
 * as an as-on-today snapshot. U12 is sliced by doc[department_bi] and doc[bi_Doc]: physical bi_doc and
 * department_bi through Text.Proper (doc.tmdl:127-130). octa_doc is non-unique, so one row per doctor
 * keeps totals additive; a doctor without a single value goes to the blank row.
 */
function leadsSql(
  filter: DataFilter,
  periods: Period[],
  snapshot: boolean,
  /** false: unit totals only, without the doctor grain and its joins. Trends need nothing more. */
  grain = true,
  inputs?: SavedInputs,
): Statement {
  const ctx = new StatementContext(filter, periods);
  const scope = ctx.scope(["loc", "adm", "op"]);
  const windows = ctx.windows();
  const { lo, hi } = ctx.bounds();
  const admissionDoctor = ctx.doctorScope("a.doctorname");
  // A snapshot reads every open lead, whatever its date; else leads from the ER lookback's 45 days on.
  const payor = ctx.visitPayor(snapshot ? undefined : { lo: `${lo}-45`, hi });
  const cohort = ctx.leadCohort();
  const gap = filter.payor !== "All";
  // Owner decision (approved build): under CTI or Non-CTI, captured counts each capture by its bill's
  // payor (the OPD visit's type, then BILL_PAYOR's fallbacks), as OPD billed does, on rows of their own
  // kind. Each capture is in exactly one group, so CTI + Non-CTI still equals All. Other lead figures
  // use the same rule (BILL_PAYOR, owner decision 2026-12-03).
  const captureKind = gap ? "bill" : "report";
  // With a filter on, no cohort rows does not mean no rows loaded, and counting the whole feed here
  // would double this statement's rows. Those reads use the feed's start date instead (see below).
  const filtered =
    !!filter.doctor ||
    !!filter.slmScope ||
    filter.payor !== "All" ||
    filter.casemix !== "All";
  const columns = filtered
    ? LEAD_COLUMNS.filter((c) => c !== "lead_feed_rows")
    : LEAD_COLUMNS;
  // KPI sheet K08-K13: every specialty. A user narrows by the Department filter (and its saved views).
  const leadPage = "1";
  const report = "kind='report' AND lead_page=1";
  const pipe = `kind='open' AND ${withinLife("cons_date::date")}`;
  const age = "current_date-cons_date::date";
  const single = (column: string, alias: string) =>
    `CASE WHEN COUNT(${column})=COUNT(*) AND COUNT(DISTINCT LOWER(${column}))=1 THEN MIN(INITCAP(${column})) END ${alias}`;
  return {
    sql: `WITH ${scope},${windows},${admissionDoctor.cte}${payor.cte}
 ${MAPPED_DOCTORS},
 price_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,MAX(LOWER(TRIM(bi_doc))) dept FROM care.doc GROUP BY LOWER(TRIM(unit)),LOWER(octa_doc)),
 ${arpdCte("SELECT LOWER(TRIM(unit)) arpd_unit,LOWER(TRIM(odep)) dept,MAX(arpd::float) price FROM care.arpd WHERE LOWER(TRIM(unit)) IN (SELECT arpd_unit FROM scope) GROUP BY LOWER(TRIM(unit)),LOWER(TRIM(odep))", snapshot ? inputs : undefined, filter.unitKeys, (v) => ctx.bind(v))},
 matrix_doc AS (SELECT LOWER(TRIM(unit)) doc_unit,LOWER(octa_doc) k,${single("bi_doc", "bi_department")},${single("department_bi", "bi_doctor")} FROM care.doc GROUP BY LOWER(TRIM(unit)),LOWER(octa_doc)),
 capture_bounds AS (SELECT s.unit_key,w.period_id,MIN(admissiondate)::date-45 f,MAX(admissiondate)::date t FROM care.admission_report a JOIN scope s ON LOWER(TRIM(a.facility))=s.adm JOIN windows w ON a.admissiondate BETWEEN w.f AND w.t ${admissionDoctor.join} WHERE a.admissiondate BETWEEN ${lo} AND ${hi} AND ${admissionDoctor.where} GROUP BY s.unit_key,w.period_id),
 ranges AS (SELECT DISTINCT s.unit_key,w.period_id,'report'::varchar kind,w.f,w.t FROM scope s CROSS JOIN windows w
 UNION ALL SELECT unit_key,period_id,'capture'::varchar,f,t FROM capture_bounds${gap ? `\n UNION ALL SELECT DISTINCT s.unit_key,w.period_id,'payor_gap'::varchar,w.f,w.t FROM scope s CROSS JOIN windows w\n UNION ALL SELECT DISTINCT s.unit_key,w.period_id,'bill'::varchar,w.f,w.t FROM scope s CROSS JOIN windows w` : ""}${snapshot ? `\n UNION ALL SELECT DISTINCT unit_key,-1,'open'::varchar,${ctx.bind("1900-01-01")}::date,current_date FROM scope` : ""}),
 scan AS (SELECT s.unit_key,s.own,s.doc_unit,s.arpd_unit,c.uhid,c.doctor,c.department,c.admission,c."admission converted",c."admission lost",c.lead_lost_reason,c.admission_rev,c.admissiontype,c.assigned,c.cons_date,CASE WHEN ${emrCapture("c.")} THEN 1 ELSE 0 END emr,CASE WHEN ${cohort || "1=1"} THEN 1 ELSE 0 END cohort,${gap ? `CASE WHEN ${ctx.leadCohort(false) || "1=1"} AND NULLIF(TRIM(${BILL_PAYOR}),'') IS NULL THEN 1 ELSE 0 END` : "0"} payor_gap,${gap ? `CASE WHEN ${ctx.leadCohort(false) || "1=1"} AND ${payorIs(filter.payor as "CTI" | "Non-CTI", BILL_PAYOR)} THEN 1 ELSE 0 END` : "0"} bill_cohort FROM care.opd_captured_ultimate c JOIN scope s ON LOWER(TRIM(c.location))=s.loc ${payor.join} WHERE ${capturedImport("c.")}),
 j AS (SELECT r.period_id,r.kind,v.*,${leadPage} lead_page,CASE WHEN ${countedDoctor("ml")} THEN 1 ELSE 0 END doc_mapped,${snapshot ? "ar.price" : "NULL::float price"},${grain ? "md.bi_department,md.bi_doctor" : "NULL::varchar bi_department,NULL::varchar bi_doctor"} FROM scan v JOIN ranges r ON r.unit_key=v.unit_key AND v.cons_date::date BETWEEN r.f AND r.t ${pipelineDoctorJoin("ld", "v.doc_unit", "v.doctor")} ${mappedLeadJoin("v.doc_unit", "v.doctor")}${snapshot ? "LEFT JOIN price_doc d ON d.doc_unit=v.doc_unit AND d.k=LOWER(v.doctor) LEFT JOIN ar ON ar.arpd_unit=v.arpd_unit AND ar.dept=d.dept" : ""} ${grain ? "LEFT JOIN matrix_doc md ON md.doc_unit=v.doc_unit AND md.k=LOWER(v.doctor)" : ""}
 WHERE r.kind='capture' OR (r.kind='payor_gap' AND v.payor_gap=1) OR (r.kind='bill' AND v.bill_cohort=1) OR (v.cohort=1 AND (r.kind='report' OR (r.kind='open' AND v.admission=1 AND v."admission converted"=0 AND v."admission lost"=0 AND ${pipelineLead("v.cons_date", "ld")})))),
 a AS (SELECT unit_key,period_id,kind,
 ${
   grain
     ? `CASE WHEN ${report} AND ${LOST} THEN ${lostReasonGroup()} END reason,
 CASE WHEN kind IN ('report','bill') THEN department END department,CASE WHEN kind IN ('report','bill') THEN doctor END doctor,CASE WHEN kind IN ('report','bill') THEN bi_department END bi_department,CASE WHEN kind IN ('report','bill') THEN bi_doctor END bi_doctor`
     : "NULL::varchar reason,NULL::varchar department,NULL::varchar doctor,NULL::varchar bi_department,NULL::varchar bi_doctor"
 },
 COUNT(*) row_count,
 ${filtered ? "" : "SUM(CASE WHEN kind='report' THEN 1 ELSE 0 END) lead_feed_rows,"}
 COUNT(CASE WHEN kind='${captureKind}' AND doc_mapped=1 THEN uhid END) captured,
 COUNT(CASE WHEN kind='${captureKind}' AND doc_mapped=1 AND cons_date::date < '${COMPLIANCE_CUTOVER}' THEN uhid END) captured_pre,
 COUNT(CASE WHEN kind='${captureKind}' AND doc_mapped=1 AND own=1 AND cons_date::date < '${COMPLIANCE_CUTOVER}' THEN uhid END) captured_pre_own,
 COUNT(CASE WHEN kind='${captureKind}' AND doc_mapped=1 AND emr=1 THEN uhid END) emr_captured,
 COUNT(CASE WHEN ${report} THEN uhid END) lead_captured,
 SUM(CASE WHEN ${report} THEN admission ELSE 0 END) advised,
 SUM(CASE WHEN ${report} AND admission=1 THEN "admission converted" ELSE 0 END) admitted,
 SUM(CASE WHEN kind='report' AND "admission converted"=1 THEN admission_rev::float ELSE 0 END)/1e5 revenue_l,
 SUM(CASE WHEN kind='report' AND "admission converted"=1 THEN 1 ELSE 0 END) revenue_converted,
 SUM(CASE WHEN kind='report' AND "admission converted"=1 AND admission_rev IS NOT NULL THEN 1 ELSE 0 END) revenue_known,
 SUM(CASE WHEN ${report} AND ${LOST} THEN 1 ELSE 0 END) lost,
 SUM(CASE WHEN ${report} AND ${LOST} AND ${agedOutWithinLost()} THEN 1 ELSE 0 END) aged_out,
 SUM(CASE WHEN ${report} AND admission=1 AND admissiontype IN ('Surgery','DC') THEN "admission converted" ELSE 0 END) surgical,
 SUM(CASE WHEN ${report} AND admission=1 AND admissiontype='MM' THEN "admission converted" ELSE 0 END) medical,
 SUM(CASE WHEN ${report} AND ${LOST} THEN 1 ELSE 0 END) lost_reason_rows,
 SUM(CASE WHEN kind='report' THEN admission ELSE 0 END) matrix_advised,
 SUM(CASE WHEN kind='report' AND admission=1 THEN "admission converted" ELSE 0 END) matrix_admitted,
 SUM(CASE WHEN kind='report' AND ${LOST} THEN 1 ELSE 0 END) matrix_lost,
 SUM(CASE WHEN ${pipe} THEN 1 ELSE 0 END) pipeline,
 SUM(CASE WHEN kind='open' AND ${pastLife("cons_date::date")} THEN 1 ELSE 0 END) older_open,
 AVG(CASE WHEN ${pipe} THEN (${age})::float END) pipeline_avg_age,
 SUM(CASE WHEN ${pipe} AND ${age} BETWEEN 0 AND 7 THEN 1 ELSE 0 END) pipeline_age_0_7,
 SUM(CASE WHEN ${pipe} AND ${age} BETWEEN 8 AND 14 THEN 1 ELSE 0 END) pipeline_age_8_14,
 SUM(CASE WHEN ${pipe} AND ${age} BETWEEN 0 AND 14 THEN 1 ELSE 0 END) pipeline_age_0_14,
 SUM(CASE WHEN ${pipe} AND ${age} BETWEEN 15 AND 30 THEN 1 ELSE 0 END) pipeline_age_15_30,
 SUM(CASE WHEN ${pipe} AND ${age} BETWEEN 31 AND 60 THEN 1 ELSE 0 END) pipeline_age_31_60,
 SUM(CASE WHEN ${pipe} AND ${age} >= 61 THEN 1 ELSE 0 END) pipeline_age_61_90,
 SUM(CASE WHEN ${pipe} AND ${age} > 30 THEN 1 ELSE 0 END) pipeline_over_30,
 COUNT(DISTINCT CASE WHEN ${pipe} THEN NULLIF(TRIM(assigned),'') END) slms,
 SUM(CASE WHEN ${pipe} AND ${age}>=14 THEN 1 ELSE 0 END) stale,
 SUM(CASE WHEN ${pipe} THEN price END)/1e5 pipeline_value_l,
 SUM(CASE WHEN ${report} AND ${LOST} THEN price END)/1e5 lost_value_l,
 SUM(CASE WHEN ${pipe} AND price IS NULL THEN 1 ELSE 0 END) unpriced,
 SUM(CASE WHEN kind='capture' THEN 1 ELSE 0 END) headline_capture_rows,
 SUM(CASE WHEN kind='payor_gap' THEN 1 ELSE 0 END) unknown_payor_leads,
 SUM(CASE WHEN kind='payor_gap' THEN admission ELSE 0 END) unknown_payor_advised
 FROM j GROUP BY unit_key,period_id,kind,${GRAIN_COLUMNS.map((_, i) => i + 4).join(",")})
 SELECT r.unit_key,r.period_id,r.kind,${GRAIN_COLUMNS.map((c) => `a.${c}`).join(",")},${columns.map((c) => `COALESCE(a.${c},0) ${c}`).join(",")},a.pipeline_avg_age,a.pipeline_value_l,a.lost_value_l FROM ranges r LEFT JOIN a ON a.unit_key=r.unit_key AND a.period_id=r.period_id AND a.kind=r.kind ORDER BY 1,2,3`,
    values: ctx.values,
  };
}

const FLAGS = SERVICES.map(([name]) => name);
function serviceSql(
  filter: DataFilter,
  periods: Period[],
  inputs?: SavedInputs,
): Statement | null {
  const unitKeys = filter.unitKeys.filter((k) => UNIT_BY_KEY.get(k)!.master);
  if (!unitKeys.length) return null;
  const ctx = new StatementContext(filter, periods);
  const scope = ctx.scope(["op", "loc", "mst"], unitKeys);
  const windows = ctx.windows();
  const { lo, hi } = ctx.bounds();
  const advised = filter.base === "advised";
  // A saved window replaces the 7 days for its service. Nothing saved leaves the statement as it was.
  const saved = serviceDays(inputs, unitKeys, FLAGS as ServiceFlag[]);
  const longest = saved?.longest ?? 7;
  const within = (flag: string) =>
    saved
      ? ` AND b.dt<=a.dt+${saved.limit(flag as ServiceFlag, "a.unit_key", (v) => ctx.bind(v))}`
      : "";
  const inPeriod = `m."invoice date">=${lo} AND m."invoice date"<${hi}+${longest + 1}`;
  // Deduplicate patient/date pairs BEFORE joining bills, so duplicate invoices cannot multiply
  // converted visits/advice. Billing-row metrics stay row counts.
  // A bill only ever joins to the visits or advice of this read. With a doctor selected those are few,
  // so reading only those patients' bills gives the same matches for far less.
  const bills = (only = "") =>
    `b AS (SELECT s.unit_key,${masterUhid()} r,m."invoice date"::date dt,${SERVICES.map(([name, , predicate]) => `MAX(CASE WHEN ${predicate} THEN 1 ELSE 0 END) ${name}`).join(",")} FROM care.master m JOIN scope s ON LOWER(TRIM(m."facility name"))=s.mst WHERE ${inPeriod} AND (${SERVICES.map(([, , predicate]) => predicate).join(" OR ")})${only && ` AND ${masterUhid()} IN (SELECT r FROM ${only})`} GROUP BY s.unit_key,${masterUhid()},m."invoice date"::date)`;
  const matched = (from: string) =>
    `SELECT a.unit_key,a.period_id,a.r,a.dt,${FLAGS.map((n) => `MAX(CASE WHEN ${from === "advice" ? `a.${n}=1 AND ` : ""}b.${n}=1${within(n)} THEN 1 ELSE 0 END) ${n}`).join(",")} FROM ${from} a JOIN b ON b.unit_key=a.unit_key AND b.r=a.r AND b.dt BETWEEN a.dt AND a.dt+${longest} GROUP BY a.unit_key,a.period_id,a.r,a.dt`;
  if (advised) {
    const payor = ctx.visitPayor({ lo, hi });
    const cohort = ctx.leadCohort();
    const advice = `advice AS (SELECT s.unit_key,w.period_id,TRIM(c.uhid::varchar) r,c.cons_date::date dt,${SERVICES.map(([name, flag]) => `MAX(CASE WHEN c."${flag}"=1 THEN 1 ELSE 0 END) ${name}`).join(",")} FROM care.opd_captured_ultimate c JOIN scope s ON LOWER(TRIM(c.location))=s.loc JOIN windows w ON c.cons_date::date BETWEEN w.f AND w.t ${payor.join} WHERE ${capturedImport("c.")} AND ${cohort || "1=1"} GROUP BY s.unit_key,w.period_id,TRIM(c.uhid::varchar),c.cons_date::date)`;
    const columns = [
      "master_source_rows",
      ...FLAGS.flatMap((n) => [`${n}_advised`, `${n}_converted`]),
    ];
    return {
      sql: `WITH ${scope},${windows},${payor.cte}
 ${filter.doctor ? `${advice},\n ${bills("advice")}` : `${bills()},\n ${advice}`},
 am AS (${matched("advice")}),
 ac AS (SELECT a.unit_key,a.period_id,${FLAGS.map((n) => `SUM(a.${n}) ${n}_advised,SUM(COALESCE(m.${n},0)) ${n}_converted`).join(",")} FROM advice a LEFT JOIN am m ON m.unit_key=a.unit_key AND m.period_id=a.period_id AND m.r=a.r AND m.dt=a.dt GROUP BY a.unit_key,a.period_id),
 mc AS (SELECT s.unit_key,w.period_id,COUNT(*) master_source_rows FROM care.master m JOIN scope s ON LOWER(TRIM(m."facility name"))=s.mst JOIN windows w ON m."invoice date">=w.f AND m."invoice date"<w.t+1 WHERE ${inPeriod} GROUP BY s.unit_key,w.period_id),
 a AS (SELECT COALESCE(mc.unit_key,ac.unit_key) unit_key,COALESCE(mc.period_id,ac.period_id) period_id,${columns.map((c) => c).join(",")} FROM mc FULL JOIN ac ON ac.unit_key=mc.unit_key AND ac.period_id=mc.period_id)
 ${ctx.filled(columns)}`,
      values: ctx.values,
    };
  }
  const columns = [
    "master_source_rows",
    ...FLAGS.flatMap((n) => [`${n}_rows`, `${n}_visits`, `${n}_billed`]),
  ];
  const visitDoctor = ctx.doctorScope("o.doctorname");
  const rowDoctor = ctx.doctorScope('m."advising doctor"');
  // The Specialty filter narrows the bills' service rows by their advising doctor, as it narrows the
  // visits they are divided by (specialty.ts); the feed's own row count stays whole.
  const spec = masterSpecialty(filter.specialty);
  const specJoin = spec ? ` ${spec.join}` : "";
  const specKeep = spec ? ` AND ${spec.keep}` : "";
  const visits = `v AS (SELECT DISTINCT s.unit_key,w.period_id,TRIM(o.registrationno::varchar) r,o.date dt FROM care.opvisit o JOIN scope s ON LOWER(TRIM(o.unitname))=s.op JOIN windows w ON o.date BETWEEN w.f AND w.t ${visitDoctor.join} WHERE o.date BETWEEN ${lo} AND ${hi} AND ${visitDoctor.where} AND ${ctx.payor(VISIT_PAYOR)})`;
  // With a doctor selected, the name match runs once per distinct name, not once per bill row.
  const rows = filter.doctor
    ? `rd AS (SELECT s.unit_key,s.doc_unit,w.period_id,m."advising doctor" d,COUNT(*) n,${SERVICES.map(([name, , predicate]) => `SUM(CASE WHEN ${predicate} AND ${ctx.payor(MASTER_PAYOR)}${specKeep} THEN 1 ELSE 0 END) ${name}_rows`).join(",")} FROM care.master m JOIN scope s ON LOWER(TRIM(m."facility name"))=s.mst JOIN windows w ON m."invoice date">=w.f AND m."invoice date"<w.t+1${specJoin} WHERE ${inPeriod} GROUP BY s.unit_key,s.doc_unit,w.period_id,m."advising doctor"),
 rc AS (SELECT r.unit_key,r.period_id,SUM(r.n) master_source_rows,${FLAGS.map((n) => `SUM(CASE WHEN sd.op_doc IS NOT NULL THEN r.${n}_rows ELSE 0 END) ${n}_rows`).join(",")} FROM rd r LEFT JOIN selected_doc sd ON sd.doc_unit=r.doc_unit AND sd.op_doc=REGEXP_REPLACE(TRIM(r.d),' +',' ') GROUP BY r.unit_key,r.period_id)`
    : `rc AS (SELECT s.unit_key,w.period_id,COUNT(*) master_source_rows,${SERVICES.map(([name, , predicate]) => `SUM(CASE WHEN ${predicate} AND ${rowDoctor.where} AND ${ctx.payor(MASTER_PAYOR)}${specKeep} THEN 1 ELSE 0 END) ${name}_rows`).join(",")} FROM care.master m JOIN scope s ON LOWER(TRIM(m."facility name"))=s.mst JOIN windows w ON m."invoice date">=w.f AND m."invoice date"<w.t+1 ${rowDoctor.join}${specJoin} WHERE ${inPeriod} GROUP BY s.unit_key,w.period_id)`;
  return {
    sql: `WITH ${scope},${windows},${visitDoctor.cte}
 ${filter.doctor ? `${visits},\n ${bills("v")}` : `${bills()},\n ${visits}`},
 vc AS (SELECT unit_key,period_id,COUNT(*) visits FROM v GROUP BY unit_key,period_id),
 vm AS (${matched("v")}),
 bc AS (SELECT unit_key,period_id,${FLAGS.map((n) => `SUM(${n}) ${n}_billed`).join(",")} FROM vm GROUP BY unit_key,period_id),
 ${rows},
 a AS (SELECT rc.unit_key,rc.period_id,rc.master_source_rows,${FLAGS.flatMap((n) => [`rc.${n}_rows`, `vc.visits ${n}_visits`, `bc.${n}_billed`]).join(",")} FROM rc LEFT JOIN vc ON vc.unit_key=rc.unit_key AND vc.period_id=rc.period_id LEFT JOIN bc ON bc.unit_key=rc.unit_key AND bc.period_id=rc.period_id)
 ${ctx.filled(columns)}`,
    values: ctx.values,
  };
}

/**
 * OPP, LINAC and ultrasound, per unit and window, beside the billed services. Their advice sits on
 * columns the cards' summary table does not carry (opp, "opp converted", usg), so this one statement
 * reads the lists' copy of the captured rows (care.octa_list_leads, rebuilt five times a day) by name.
 * - OPP: advised on the opp flag; converted when the unit marks the procedure converted (spec D-06).
 * - LINAC: advised is a captured prescription in Radiation Oncology; converted on a radiotherapy bill
 *   within the saved LINAC window. linac_dept says whether the unit names a Radiation Oncology department.
 * - USG: advised on the usg flag; converted on an ultrasound or doppler bill within the saved USG window.
 * Patient-date pairs, as the billed services count them.
 */
function conversionFlagsSql(
  filter: DataFilter,
  periods: Period[],
  inputs?: SavedInputs,
): Statement | null {
  // As the billed services: a unit with no billing feed is read by no statement that reads bills.
  const unitKeys = filter.unitKeys.filter((k) => UNIT_BY_KEY.get(k)!.master);
  if (!unitKeys.length) return null;
  const ctx = new StatementContext(filter, periods);
  const scope = ctx.scope(["op", "loc", "mst"], unitKeys);
  const windows = ctx.windows();
  const { lo, hi } = ctx.bounds();
  // LINAC's 15-day default (saved-inputs.defaultServiceDays) always gives this statement windows.
  const saved = serviceDays(inputs, unitKeys, ["usg", "linac"]);
  const longest = saved?.longest ?? 7;
  const days = (flag: ServiceFlag) =>
    saved ? saved.limit(flag, "a.unit_key", (v) => ctx.bind(v)) : "7";
  const payor = ctx.visitPayor({ lo, hi });
  const cohort = ctx.leadCohort();
  const counts = [
    "opp_advised",
    "opp_converted",
    "usg_advised",
    "usg_converted",
    "linac_advised",
    "linac_converted",
  ];
  return {
    sql: `WITH ${scope},${windows},${payor.cte}
 linac_units AS (${LINAC_DEPARTMENT_SELECT}),
 b AS (SELECT s.unit_key,${masterUhid()} r,m."invoice date"::date dt,MAX(CASE WHEN ${USG_BILL} THEN 1 ELSE 0 END) usg,MAX(CASE WHEN ${LINAC_BILL} THEN 1 ELSE 0 END) linac FROM care.master m JOIN scope s ON LOWER(TRIM(m."facility name"))=s.mst WHERE m."invoice date">=${lo} AND m."invoice date"<${hi}+${longest + 1} AND (${USG_BILL} OR ${LINAC_BILL}) GROUP BY s.unit_key,${masterUhid()},m."invoice date"::date),
 advice AS (SELECT s.unit_key,w.period_id,TRIM(c.uhid::varchar) r,c.cons_date::date dt,MAX(CASE WHEN c."opp"=1 THEN 1 ELSE 0 END) opp,MAX(CASE WHEN c."opp"=1 AND c."opp converted"=1 THEN 1 ELSE 0 END) opp_marked,MAX(CASE WHEN c."usg"=1 THEN 1 ELSE 0 END) usg,MAX(CASE WHEN ${linacAdvice("c.")} THEN 1 ELSE 0 END) linac FROM ${LIST_LEADS} c JOIN scope s ON LOWER(TRIM(c.location))=s.loc JOIN windows w ON c.cons_date::date BETWEEN w.f AND w.t ${payor.join} WHERE c.cons_date::date BETWEEN ${lo} AND ${hi} AND ${capturedImport("c.")} AND ${cohort || "1=1"} GROUP BY s.unit_key,w.period_id,TRIM(c.uhid::varchar),c.cons_date::date),
 am AS (SELECT a.unit_key,a.period_id,a.r,a.dt,MAX(CASE WHEN a.usg=1 AND b.usg=1 AND b.dt<=a.dt+${days("usg")} THEN 1 ELSE 0 END) usg,MAX(CASE WHEN a.linac=1 AND b.linac=1 AND b.dt<=a.dt+${days("linac")} THEN 1 ELSE 0 END) linac FROM advice a JOIN b ON b.unit_key=a.unit_key AND b.r=a.r AND b.dt BETWEEN a.dt AND a.dt+${longest} WHERE a.usg=1 OR a.linac=1 GROUP BY a.unit_key,a.period_id,a.r,a.dt),
 ag AS (SELECT a.unit_key,a.period_id,SUM(a.opp) opp_advised,SUM(a.opp_marked) opp_converted,SUM(a.usg) usg_advised,SUM(COALESCE(m.usg,0)) usg_converted,SUM(a.linac) linac_advised,SUM(COALESCE(m.linac,0)) linac_converted FROM advice a LEFT JOIN am m ON m.unit_key=a.unit_key AND m.period_id=a.period_id AND m.r=a.r AND m.dt=a.dt GROUP BY a.unit_key,a.period_id),
 k AS (SELECT DISTINCT s.unit_key,s.doc_unit,w.period_id FROM scope s CROSS JOIN windows w WHERE s.own=1)
 SELECT k.unit_key,k.period_id,${counts.map((c) => `COALESCE(ag.${c},0) ${c}`).join(",")},COALESCE(lu.linac_dept,0) linac_dept FROM k LEFT JOIN ag ON ag.unit_key=k.unit_key AND ag.period_id=k.period_id LEFT JOIN linac_units lu ON lu.doc_unit=k.doc_unit ORDER BY 1,2`,
    values: ctx.values,
  };
}

/**
 * What care.master holds per unit, as text dates. Reads no bills: revenue and service rates use it to
 * tell a real zero from days the feed has not reached. withServices adds each service's own dates,
 * since a unit can bill for months with no pharmacy rows at all (only Hitech has any since March 2026).
 */
function coverageSql(
  filter: DataFilter,
  withServices: boolean,
): Statement | null {
  const unitKeys = filter.unitKeys.filter((k) => UNIT_BY_KEY.get(k)!.master);
  if (!unitKeys.length) return null;
  const ctx = new StatementContext(filter, []);
  const scope = ctx.scope(["mst"], unitKeys);
  const day = (value: string) => `TO_CHAR(${value},'YYYY-MM-DD')`;
  const services = withServices
    ? SERVICES.map(
        ([name, , predicate]) =>
          `,${day(`MIN(CASE WHEN ${predicate} THEN m."invoice date" END)`)} ${name}_first`,
      ).join("")
    : "";
  const picked = withServices ? FLAGS.map((n) => `f.${n}_first`) : [];
  return {
    sql: `WITH ${scope},
 f AS (SELECT m."facility name" facility,${day('MIN(m."invoice date")')} first_billing,${day('MAX(m."invoice date")')} last_billing${services} FROM care.master m GROUP BY 1)
 SELECT ${["s.unit_key", "s.own", "f.first_billing", "f.last_billing", ...picked].join(",")} FROM scope s LEFT JOIN f ON LOWER(TRIM(f.facility))=s.mst ORDER BY 1,2`,
    values: ctx.values,
  };
}

/**
 * The ER lookback rows that gate the OP headline, as the leads statement counts them, without its
 * lead columns, so headline history can stand without the whole lead read.
 */
function captureSql(filter: DataFilter, periods: Period[]): Statement {
  const ctx = new StatementContext(filter, periods);
  const scope = ctx.scope(["loc", "adm"]);
  const windows = ctx.windows();
  const { lo, hi } = ctx.bounds();
  const doctor = ctx.doctorScope("a.doctorname");
  return {
    sql: `WITH ${scope},${windows},${doctor.cte}
 capture_bounds AS (SELECT s.unit_key,w.period_id,MIN(admissiondate)::date-45 f,MAX(admissiondate)::date t FROM care.admission_report a JOIN scope s ON LOWER(TRIM(a.facility))=s.adm JOIN windows w ON a.admissiondate BETWEEN w.f AND w.t ${doctor.join} WHERE a.admissiondate BETWEEN ${lo} AND ${hi} AND ${doctor.where} GROUP BY s.unit_key,w.period_id),
 a AS (SELECT r.unit_key,r.period_id,COUNT(*) headline_capture_rows FROM capture_bounds r JOIN scope s ON s.unit_key=r.unit_key JOIN care.opd_captured_ultimate c ON LOWER(TRIM(c.location))=s.loc AND c.cons_date::date BETWEEN r.f AND r.t WHERE ${capturedImport("c.")} GROUP BY r.unit_key,r.period_id)
 ${ctx.filled(["headline_capture_rows"])}`,
    values: ctx.values,
  };
}

/** Class, SQLSTATE and a message with quoted text and long digit runs removed: driver messages can
 * quote a failing value (for example a UHID in a cast error). Never logs SQL, parameters or rows. */
function logSourceFailure(kind: QueryKind, error: unknown): void {
  if ((error as Error | null)?.name === "FigureCacheMiss") return;
  const code = (error as { code?: unknown } | null)?.code;
  console.error(
    JSON.stringify({
      event: "octa_metrics_source_failed",
      kind,
      errorClass:
        error instanceof Error ? error.constructor.name : typeof error,
      ...(typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)
        ? { sqlState: code }
        : {}),
      message: (error instanceof Error ? error.message : "")
        .replace(/"[^"]*"|'[^']*'/g, "<quoted>")
        .replace(/\d{3,}/g, "<digits>")
        .slice(0, 300),
    }),
  );
}

export function validate(filter: DataFilter): void {
  const date = (s: string) =>
    typeof s === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
  if (!date(filter.from) || !date(filter.to) || filter.from > filter.to)
    throw new Error("Invalid metric date range");
  if (
    !Array.isArray(filter.unitKeys) ||
    !filter.unitKeys.length ||
    filter.unitKeys.some((k) => !UNIT_BY_KEY.has(k)) ||
    new Set(filter.unitKeys).size !== filter.unitKeys.length
  )
    throw new Error("Invalid metric unit keys");
  if (
    !["All", "CTI", "Non-CTI"].includes(filter.payor) ||
    !["All", "Medical", "Surgical"].includes(filter.casemix) ||
    !["op", "advised"].includes(filter.base) ||
    !SPECIALTIES.includes(filter.specialty ?? "All") ||
    (filter.doctor !== undefined &&
      (typeof filter.doctor !== "string" ||
        !filter.doctor.trim() ||
        filter.doctor.length > 200))
  )
    throw new Error("Invalid metric filters");
}
const QUERY_FAILED = "Aggregate source query failed";
const OP_FEED_ABSENT = "No OP visit rows for this unit in the selected dates";
const ADMISSION_FEED_ABSENT =
  "No admission rows for this unit in the selected dates";
const LEAD_FEED_ABSENT =
  "No captured-lead rows for this unit in the selected dates";
const NO_BILLING_FEED = "No billing source for this unit";
const SERVICE_LABEL: Record<string, string> = {
  pet: "PET CT",
  ct: "CT",
  mri: "MRI",
  pharmacy: "pharmacy",
  lab: "lab",
};
/** Shown on a figure that a later request on this page is still fetching. */
export const LATE_LOADING = "Loading…";
type Row = Record<string, unknown>;
const CORE_KINDS = ["labels", "visits", "leads", "headline"] as const;
const ROW_KINDS = [...CORE_KINDS, "capture"] as const;
const SNAPSHOT_PERIOD = -1;
const KEY_COLUMNS = new Set([
  "unit_key",
  "period_id",
  "kind",
  ...GRAIN_COLUMNS,
]);
/** Results of one load's statements, by kind; an Error marks a failed statement. */
type Batch = (
  kind: QueryKind,
  unitKey: string,
  period: number,
) => Row[] | Error | undefined;

const hasPeriod = (row: Row, period: number) => {
  const id = row.period_id;
  return (
    (typeof id === "number" ||
      (typeof id === "string" && /^-?\d+$/.test(id))) &&
    Number(id) === period
  );
};
/** Additive by construction: every statement emits counts and sums, and at most one average per snapshot row. */
function rollup(rows: Row[]): Row {
  const out: Row = {};
  for (const row of rows)
    for (const key of Object.keys(row)) {
      if (KEY_COLUMNS.has(key)) continue;
      const value = number(row, key);
      const prior = (out[key] ?? null) as number | null;
      out[key] = value === null ? prior : (prior ?? 0) + value;
    }
  return out;
}
function coreRow(batch: Batch, key: string, period: number): Row {
  const merged: Row = {};
  for (const kind of ROW_KINDS) {
    const rows = batch(kind, key, period);
    if (!rows || rows instanceof Error) continue;
    const totals = rollup(rows);
    // Labels carry no window, so they contribute nothing but the label counts.
    if (kind === "labels")
      for (const k of LABEL_FIELDS) {
        if (k in totals) merged[k] = totals[k];
      }
    else Object.assign(merged, totals);
  }
  // Conflicts from visits and admissions together; either statement may be missing.
  const parts = ["op_unknown", "admission_unknown"]
    .map((k) => number(merged, k))
    .filter((n) => n !== null);
  if (parts.length) merged.headline_unknown = parts.reduce((a, b) => a + b, 0);
  return merged;
}
function lostReasons(rows: Row[]): Row[] {
  const counts = new Map<unknown, number | null>();
  for (const row of rows) {
    if (row.reason === null || row.reason === undefined) continue;
    const n = number(row, "lost_reason_rows");
    const prior = counts.get(row.reason) ?? 0;
    counts.set(row.reason, n === null || prior === null ? null : prior + n);
  }
  return [...counts.entries()]
    .map(([reason, n]) => ({ reason, n }))
    .sort(
      (a, b) =>
        (b.n ?? 0) - (a.n ?? 0) ||
        String(a.reason).localeCompare(String(b.reason)),
    );
}
const compareNullsLast = (a: unknown, b: unknown) =>
  a === b
    ? 0
    : a === null || a === undefined
      ? 1
      : b === null || b === undefined
        ? -1
        : String(a) < String(b)
          ? -1
          : 1;
/** Report rows rolled up to one per doctor, in the old ORDER BY of the four grain columns. */
function doctorRows(rows: Row[]): Row[] {
  const keys = ["department", "doctor", "bi_department", "bi_doctor"];
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    if (row.kind !== undefined && row.kind !== "report" && row.kind !== "bill")
      continue;
    // The zero row of a unit without leads is not a doctor.
    if (number(row, "row_count") === 0) continue;
    const key = JSON.stringify(keys.map((k) => row[k] ?? null));
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()]
    .map((group) => {
      const totals = rollup(group);
      return {
        ...Object.fromEntries(keys.map((k) => [k, group[0][k] ?? null])),
        captured: totals.captured ?? null,
        advised: totals.matrix_advised ?? null,
        admitted: totals.matrix_admitted ?? null,
        lost: totals.matrix_lost ?? null,
      };
    })
    .sort((a: Row, b: Row) => {
      for (const k of keys) {
        const order = compareNullsLast(a[k], b[k]);
        if (order) return order;
      }
      return 0;
    });
}
const istDate = (now: Date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
const dayBefore = (date: string) =>
  new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
/**
 * The feed's dates for one unit. A window draws on every source behind it, so a unit with a rolled-up
 * source (Banjara with COPC) is covered only as far as both are. Undefined when not read on this request.
 */
function readBillingCoverage(
  batch: Batch,
  key: string,
  period: number,
): (BillingCoverage & { rows: Row[] }) | undefined {
  const unit = UNIT_BY_KEY.get(key)!;
  if (!unit.master) return { state: "none", first: null, last: null, rows: [] };
  const rows = batch("coverage", key, period);
  if (rows === undefined) return undefined;
  if (rows instanceof Error || !rows.length)
    return { state: "failed", first: null, last: null, rows: [] };
  const dates = (column: string) =>
    rows
      .map((r) => r[column])
      .filter((v): v is string => typeof v === "string")
      .sort();
  const firsts = dates("first_billing");
  const lasts = dates("last_billing");
  // A source with no rows at all leaves the whole unit uncovered.
  return firsts.length === rows.length && lasts.length === rows.length
    ? { state: "read", first: firsts.at(-1)!, last: lasts[0]!, rows }
    : { state: "read", first: null, last: lasts[0] ?? null, rows };
}
/** Null when billing supports every day of the window, otherwise what to tell the reader. */
function billingGap(
  billing: BillingCoverage,
  window: Period,
  now = new Date(),
): string | null {
  if (billing.state === "none") return NO_BILLING_FEED;
  if (billing.state === "failed") return "Billing dates could not be read";
  const { first, last } = billing;
  if (!first || !last) return "No billing rows for this unit";
  // Today's bills cannot have landed yet, so a window ending today is covered by yesterday's.
  const yesterday = dayBefore(istDate(now));
  const end = window.to > yesterday ? yesterday : window.to;
  if (window.to < first)
    return `Billing for this unit starts ${first}, after the selected dates`;
  if (window.from > last)
    return `Billing last landed ${last}, before the selected dates`;
  if (window.from < first)
    return `Billing for this unit starts ${first}, so it does not cover all the selected dates`;
  if (end > last)
    return `Billing last landed ${last}, so it does not cover all the selected dates`;
  return null;
}
/** Why a service rate cannot be stated though the unit bills: it never billed that service in this window. */
function serviceGap(rows: Row[], name: string, window: Period): string | null {
  if (!rows.length || !(`${name}_first` in rows[0]!)) return null;
  const firsts = rows
    .map((r) => r[`${name}_first`])
    .filter((v): v is string => typeof v === "string")
    .sort();
  if (!firsts.length)
    return `This unit's billing has no ${SERVICE_LABEL[name]} rows`;
  return window.to < firsts[0]!
    ? `${SERVICE_LABEL[name]} billing for this unit starts ${firsts[0]}, after the selected dates`
    : null;
}

const SERVICE_METRICS: Record<ServiceFlag, string[]> = {
  pet: ["G3", "U15", "D9"],
  ct: ["G4", "U16", "D10"],
  mri: ["G5", "U17", "D11"],
  pharmacy: ["G6", "U14", "D8"],
  lab: [],
  usg: [],
  linac: [],
};

/** false: current window. true: current and history in one read. "history": history only. */
export type PeriodRead = boolean | "history";
/**
 * Which statements one request runs. No part: everything, for callers that need one complete answer.
 * core: the page's first paint, without the service statement. service, leads, headline: one piece of
 * a later read, each with its own budget, so one failing costs only its own figures.
 */
export type MetricsPart =
  | "core"
  | "service"
  | "leads"
  | "headline"
  | "mom"
  /** The Doctor page: one budget, only what its D metrics need, its headline before its services. */
  | "doctor";

export function createMetricsLoader(source: AggregateSource) {
  const loadWindow = (
    filter: DataFilter,
    historical: boolean,
    batch: Batch,
    period: number,
    part?: MetricsPart,
    inputs?: SavedInputs,
  ): MetricsResult => {
    const units: MetricsUnit[] = [];
    for (const key of filter.unitKeys) {
      checkRequest();
      const unit = UNIT_BY_KEY.get(key)!;
      const metrics: Record<string, MetricValue> = Object.fromEntries(
        METRIC_IDS.map((id) => [
          id,
          unavailable("Definition or source mapping not implemented"),
        ]),
      );
      for (const [id, reason] of Object.entries({
        G7: "League requires validated conversion rates for the selected base",
        C10: "Comparison requires validated conversion rates for the selected base",
        G10: "Priority queue requires approved rule definitions and configured thresholds",
        U13: "Problem-doctor ranking formula is not approved",
        // Checked 2026-11-19: opd_captured_ultimate.servicename holds a 24-character object id on every
        // advised lead in every unit, with no lookup to a name; 0 of 624 Hitech advised leads (1 Sep to
        // 15 Oct) matched a care.master service or package name. Nothing honest to match on.
        D5: "Advised procedure is stored as an unnamed service id, so it cannot be matched to billed service names",
        // Set from the group-wide matrix in metricsRead for a named doctor (specialtyPeerRate).
        D7: "Specialty peer comparison is read for a named doctor only",
      }))
        metrics[id] = unavailable(reason);
      const facts: Record<string, number | null> = Object.fromEntries(
        [
          "billed",
          "conversionBilled",
          "matched",
          "conversionMatched",
          "captured",
          "complianceEmr",
          "leadCaptured",
          "headlineBilled",
          "advised",
          "admitted",
          "hisAdm",
          "headlineAdmitted",
          "admittingAdmitted",
          "revenueL",
          "pipeline",
          "olderOpen",
          "pipelineAvgAge",
          "pipelineAge0To7",
          "pipelineAge8To14",
          "pipelineAge0To14",
          "pipelineAge15To30",
          "pipelineAge31To60",
          "pipelineAge61To90",
          "pipelineOver30",
          "pipelineValueL",
          "lostValueL",
          "lost",
          "agedOut",
          "slms",
          "stale",
          "unpriced",
          "medical",
          "surgical",
          "labPct",
          "labNumerator",
          "labDenominator",
          "oppAdvised",
          "oppConverted",
          "linacDept",
          "linacAdvised",
          "linacConverted",
          "linacPct",
          "linacNumerator",
          "linacDenominator",
          "usgAdvised",
          "usgConverted",
          "usgPct",
          "usgNumerator",
          "usgDenominator",
          "headlineConflicts",
          "unknownPayorLeads",
          "unknownPayorAdvised",
        ].map((k) => [k, null]),
      );
      const set = (ids: string[], v: MetricValue) =>
        ids.forEach((id) => (metrics[id] = v));
      const billing = readBillingCoverage(batch, key, period);
      const billingWhy = billing
        ? billingGap(billing, { from: filter.from, to: filter.to })
        : null;
      metrics.F1 = available({ from: filter.from, to: filter.to });
      metrics.F2 = available(filter.payor);
      metrics.F3 = available(filter.casemix);
      const failed = new Set(
        CORE_KINDS.filter((kind) => batch(kind, key, period) instanceof Error),
      );
      const row = coreRow(batch, key, period);
      // Every core statement failed: nothing to show. One failure blanks only its own metrics.
      if (failed.size === CORE_KINDS.length) {
        for (const id of METRIC_IDS.filter((id) => !id.startsWith("F")))
          metrics[id] = unavailable(QUERY_FAILED, "unavailable");
        units.push({ key, label: unit.label, metrics, facts });
        continue;
      }
      const fields: Record<string, string> = {
        billed: "billed",
        conversionBilled: "conversion_billed",
        // Compliance's numerator: billed rows with a capture on the recon key (owner, 2026-12-01).
        matched: "capture_matched",
        conversionMatched: "conversion_matched",
        captured: "captured",
        // Captures from the EMR among them, on the same payor basis.
        complianceEmr: "emr_captured",
        leadCaptured: "lead_captured",
        headlineBilled: "headline_billed",
        advised: "advised",
        admitted: "admitted",
        hisAdm: "his_adm",
        headlineAdmitted: "headline_admitted",
        // OP to IP without non-admitting specialties, ER admissions kept (review 2026-12-02).
        admittingAdmitted: "admitting_admitted",
        revenueL: "revenue_l",
        pipeline: "pipeline",
        olderOpen: "older_open",
        pipelineAvgAge: "pipeline_avg_age",
        pipelineAge0To7: "pipeline_age_0_7",
        pipelineAge8To14: "pipeline_age_8_14",
        pipelineAge0To14: "pipeline_age_0_14",
        pipelineAge15To30: "pipeline_age_15_30",
        pipelineAge31To60: "pipeline_age_31_60",
        pipelineAge61To90: "pipeline_age_61_90",
        pipelineOver30: "pipeline_over_30",
        pipelineValueL: "pipeline_value_l",
        // KPI sheet K17: ARPD x lost leads, priced as the Pipeline Value card is.
        lostValueL: "lost_value_l",
        lost: "lost",
        agedOut: "aged_out",
        slms: "slms",
        stale: "stale",
        unpriced: "unpriced",
        medical: "medical",
        surgical: "surgical",
        headlineConflicts: "headline_unknown",
        ...(filter.payor === "All"
          ? {}
          : {
              unknownPayorLeads: "unknown_payor_leads",
              unknownPayorAdvised: "unknown_payor_advised",
            }),
      };
      for (const [k, column] of Object.entries(fields))
        facts[k] = number(row, column);
      // Compliance's cut-over (owner decision 2026-12-03): before 1 Dec 2026 the numerator is the
      // captures (the reported formula), from it the billed visits with a capture. Split by day.
      const capturedPre = number(row, "captured_pre");
      const capturedPreOwn = number(row, "captured_pre_own");
      if (facts.matched !== null && capturedPreOwn !== null)
        facts.matched = facts.matched + capturedPreOwn;
      if (facts.conversionMatched !== null && capturedPre !== null)
        facts.conversionMatched = facts.conversionMatched + capturedPre;
      // A count over a window its feed has no rows in is not a zero, for a doctor or a payor either.
      const opFeedAbsent = number(row, "op_feed_rows") === 0;
      const admissionFeedAbsent = number(row, "admission_feed_rows") === 0;
      const leadStart = capturedFeedStart(key);
      // A filtered read has no feed count, so its empty cohort is read against the feed's start date.
      const leadFeedAbsent =
        number(row, "lead_feed_rows") === 0 ||
        (number(row, "lead_feed_rows") === null &&
          (number(row, "captured") ?? 1) === 0 &&
          !!leadStart &&
          filter.to < leadStart);
      // Revenue is captured-lead, so a unit outside care.master may hold a real figure. Its zero is
      // not one, and a unit in care.master is only supported as far as that feed reaches.
      // Owner decision 2026-11-19: a feed that reaches part of the window (a day behind, or starting
      // inside it) still shows the revenue billed so far, with the gap as its note. Only a feed that
      // misses the window, or cannot be read, blanks it.
      const revenuePartial =
        billingWhy &&
        billing?.state !== "none" &&
        billing?.state !== "failed" &&
        !!billing?.first &&
        !!billing?.last &&
        filter.to >= billing.first &&
        filter.from <= billing.last
          ? billingWhy
          : null;
      const revenueWhy =
        (billing?.state === "none" && (number(row, "revenue_l") ?? 0) > 0) ||
        revenuePartial
          ? null
          : billingWhy;
      if (opFeedAbsent)
        for (const k of [
          "billed",
          "conversionBilled",
          "matched",
          "conversionMatched",
          "headlineBilled",
        ])
          facts[k] = null;
      if (admissionFeedAbsent) facts.hisAdm = null;
      // No captures loaded is not "no bill was captured".
      if (leadFeedAbsent)
        for (const k of [
          "captured",
          "complianceEmr",
          "matched",
          "conversionMatched",
          "revenueL",
        ])
          facts[k] = null;
      if (revenueWhy) facts.revenueL = null;
      // Revenue lands after discharge billing: converted leads with none of it yet have no
      // revenue figure, not a revenue of zero.
      if (
        (number(row, "revenue_converted") ?? 0) > 0 &&
        number(row, "revenue_known") === 0
      )
        facts.revenueL = null;
      // Labels that do not map make the page filter meaningless, and INNER semantics would turn
      // every lead into a silent zero. A selected doctor bypasses the filter, so stays computable.
      const labels = failed.has("labels")
        ? "unmapped"
        : unitLabelState(
            unit,
            number(row, "headline_label_mapped"),
            number(row, "headline_label_excluded"),
            number(row, "headline_label_variant"),
          );
      const labelBlocker = failed.has("labels")
        ? QUERY_FAILED
        : UNIT_LABEL_BLOCKER;
      const headlineBlocker = (["visits", "leads", "headline"] as const).some(
        (kind) => failed.has(kind),
      )
        ? QUERY_FAILED
        : HEADLINE_MAPPING_BLOCKER;
      // Lead metrics, the pipeline included (owner decision 2026-12-02), count every specialty and
      // every doctor, so unmapped labels never blank them.
      // Nothing loaded for this unit and window is not a zero. The pipeline is an undated snapshot, so stays.
      // A selected doctor with no rows is a real zero, so this reads only the unit as a whole.
      const feedAbsent =
        (opFeedAbsent && admissionFeedAbsent && leadFeedAbsent) ||
        (!filter.doctor &&
          [
            "headline_op_rows",
            "headline_admission_rows",
            "headline_capture_rows",
            "captured",
            // Under a payor, captured follows the bill's payor; the window's leads still say a feed ran.
            "lead_captured",
          ].every((k) => number(row, k) === 0));
      if (
        facts.conversionBilled === null &&
        unit.key !== "banjara" &&
        !opFeedAbsent
      )
        facts.conversionBilled = facts.billed;
      if (
        facts.conversionMatched === null &&
        unit.key !== "banjara" &&
        !opFeedAbsent &&
        !leadFeedAbsent
      )
        facts.conversionMatched = facts.matched;
      // PBI's SUM(arpd1) adds nothing for a blank price. Keep that total; the unpriced count travels with
      // it in C6/U7/D4 and the partial reason. Null only if the count itself is unknown, or nothing is priced.
      if (facts.unpriced === null) facts.pipelineValueL = null;
      if (facts.pipeline === 0) facts.pipelineValueL = 0;
      if (facts.lost === 0) facts.lostValueL = 0;
      const fact = (k: string) =>
        facts[k] === null
          ? unavailable("Source aggregate unavailable", "unavailable")
          : available(facts[k]);
      // Owner decision (approved build): Banjara compliance rolls COPC in, so the OPD Billed card, the
      // compliance % and the table read one basis. conversionBilled is billed everywhere else.
      set(["C3", "U3", "D1"], fact("conversionBilled"));
      // Owner decision 2026-12-01 (Ritesh Mittal): compliance is matched ÷ OPD billed, the billed rows
      // with a capture on the recon key, so it never exceeds 100%. Matched rolls COPC in as billed does.
      set(["C4", "U4"], rate(facts.conversionMatched, facts.conversionBilled));
      // KPI sheet K09: Advised % = advised / OPD captured (K02); on the OP base, of OPD billed.
      set(
        ["C5", "U5"],
        rate(
          facts.advised,
          // conversionBilled: billed, with COPC rolled into Banjara as the conversion figures are.
          filter.base === "advised" ? facts.captured : facts.conversionBilled,
        ),
      );
      // C2/U2 are the PBI card: same page filters as the G1 numerator, so they reconcile with it.
      // KPI sheet K19 counts admissions, not labels: only a missing feed or a failed read blanks it.
      const volumeBlocker = feedAbsent
        ? FEED_ABSENT_BLOCKER
        : failed.has("headline")
          ? QUERY_FAILED
          : null;
      if (volumeBlocker) facts.hisAdm = null;
      set(
        ["C2", "U2"],
        volumeBlocker
          ? unavailable(volumeBlocker, "unavailable")
          : fact("hisAdm"),
      );
      const headlineReady =
        labels === "mapped" &&
        number(row, "headline_unknown") !== null &&
        [
          "headline_op_rows",
          "headline_admission_rows",
          "headline_capture_rows",
        ].every((k) => (number(row, k) ?? 0) > 0);
      const headline = headlineReady
        ? rate(number(row, "headline_admitted"), number(row, "headline_billed"))
        : unavailable(
            feedAbsent
              ? FEED_ABSENT_BLOCKER
              : labels === "unmapped"
                ? labelBlocker
                : headlineBlocker,
            "unavailable",
          );
      // KPI sheet: on the OP base, OP to IP is K20 (with ER) = K19 / K01. K21 (without ER) is the
      // sheet's ideal logic, the headline rule: headlineAdmitted / headlineBilled, read in payload.ts.
      if (!headlineReady) {
        facts.headlineAdmitted = null;
        facts.admittingAdmitted = null;
      }
      set(
        ["G1", "C1", "U1", "D2"],
        filter.base === "advised"
          ? rate(facts.admitted, facts.advised)
          : facts.hisAdm === null
            ? unavailable(volumeBlocker ?? QUERY_FAILED, "unavailable")
            : rate(facts.hisAdm, facts.conversionBilled),
      );
      // Owner decision: conflicting care.doc mappings are counted and reported, not a blocker.
      // An ER admission whose attribution rests on one stays out of the numerator.
      const conflicts = facts.headlineConflicts ?? 0;
      const headlineNote = [
        ...(conflicts > 0
          ? [
              `${conflicts} rows rest on conflicting care.doc mappings and are not counted as eligible admissions`,
            ]
          : []),
        ...headlineCaveats(unit.key, filter.from),
      ].join(". ");
      if (headlineNote)
        for (const id of ["G1", "C1", "U1", "D2", "C2", "U2"])
          if (metrics[id].status === "available" && filter.base === "op")
            metrics[id] = { ...metrics[id], note: headlineNote };
      metrics.D3 = rate(facts.advised, facts.leadCaptured);
      set(["C7", "U8", "D6"], fact("lost"));
      set(
        ["C8", "U9"],
        revenueWhy
          ? unavailable(revenueWhy, "no-source")
          : billing || facts.revenueL === null
            ? fact("revenueL")
            : unavailable("Billing dates were not read", "no-source"),
      );
      if (revenuePartial)
        for (const id of ["C8", "U9"])
          if (metrics[id].status === "available")
            metrics[id] = { ...metrics[id], note: revenuePartial };
      set(
        ["C9", "U10"],
        facts.medical === null || facts.surgical === null
          ? unavailable("Source aggregate unavailable", "unavailable")
          : available({ medical: facts.medical, surgical: facts.surgical }),
      );
      const pipelineGaps = [
        ...(facts.olderOpen === null
          ? ["Older source-open aggregate unavailable"]
          : []),
        ...(facts.unpriced === null
          ? ["ARPD missing for one or more pipeline leads"]
          : facts.unpriced > 0 && facts.pipeline !== 0
            ? [
                `ARPD missing for ${facts.unpriced} pipeline lead${facts.unpriced === 1 ? "" : "s"}; value sums priced leads only`,
              ]
            : []),
        ...(pipelineAgeBuckets(facts).some(([, n]) => n === null) ||
        facts.pipelineOver30 === null ||
        facts.stale === null ||
        (facts.pipeline !== 0 && facts.pipelineAvgAge === null)
          ? ["Pipeline age aggregates unavailable"]
          : []),
      ];
      set(
        ["C6", "U7", "D4"],
        facts.pipeline === null
          ? unavailable("Source aggregate unavailable", "unavailable")
          : {
              value: {
                volume: facts.pipeline,
                olderOpen: facts.olderOpen,
                avgAge: facts.pipelineAvgAge,
                ageBuckets: pipelineAgeBuckets(facts),
                over30: facts.pipelineOver30,
                valueL: facts.pipelineValueL,
                unpriced: facts.unpriced,
                stale: facts.stale,
              },
              status: pipelineGaps.length ? "partial" : "available",
              ...(pipelineGaps.length
                ? { reason: pipelineGaps.join("; ") }
                : {}),
            },
      );
      metrics.U6 =
        facts.pipeline === null || facts.slms === null
          ? unavailable("Source aggregate unavailable", "unavailable")
          : {
              ...(facts.slms === 0
                ? unavailable("Zero SLM denominator", "no-data")
                : available(facts.pipeline / facts.slms)),
              numerator: facts.pipeline,
              denominator: facts.slms,
            };
      const leads = batch("leads", key, period);
      try {
        if (leads instanceof Error) throw leads;
        const reasons = lostReasons(leads ?? []);
        if (
          facts.lost === null ||
          reasons.some(
            (r) => typeof r.reason !== "string" || number(r, "n") === null,
          )
        )
          throw new Error("Incomplete lost reasons");
        set(
          ["G9", "U11"],
          available(
            reasons.map((r) => ({ reason: r.reason, count: number(r, "n") })),
          ),
        );
      } catch {
        set(
          ["G9", "U11"],
          unavailable("Lost-reason aggregate query failed", "unavailable"),
        );
      }
      {
        try {
          if (leads instanceof Error) throw leads;
          const matrix = doctorRows(leads ?? []);
          const doctors = matrix.map((r) => ({
            department: r.department ?? "(blank)",
            biDepartment: r.bi_department ?? "(blank)",
            biDoctor: r.bi_doctor ?? "(unmapped)",
            captured: number(r, "captured"),
            advised: number(r, "advised"),
            admitted: number(r, "admitted"),
            lost: number(r, "lost"),
          }));
          if (
            facts.captured === null ||
            facts.advised === null ||
            facts.admitted === null ||
            doctors.some(
              (r) =>
                r.captured === null ||
                r.advised === null ||
                r.admitted === null ||
                r.lost === null,
            )
          )
            throw new Error("Incomplete matrix");
          const mapped = new Map<
            string,
            {
              department: unknown;
              doctor: unknown;
              captured: number;
              advised: number;
              admitted: number;
              lost: number;
            }
          >();
          for (const r of doctors) {
            const key = JSON.stringify([r.biDepartment, r.biDoctor]);
            const row = mapped.get(key) ?? {
              department: r.biDepartment,
              doctor: r.biDoctor,
              captured: 0,
              advised: 0,
              admitted: 0,
              lost: 0,
            };
            row.captured += r.captured!;
            row.advised += r.advised!;
            row.admitted += r.admitted!;
            row.lost += r.lost!;
            mapped.set(key, row);
          }
          metrics.U12 = available(
            [...mapped.entries()]
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([, row]) => ({
                ...row,
                conversionPct: rate(row.admitted, row.advised).value,
              })),
          );
          const departments = new Map<
            unknown,
            {
              department: unknown;
              captured: number;
              advised: number;
              admitted: number;
            }
          >();
          for (const r of doctors) {
            const d = departments.get(r.department) ?? {
              department: r.department,
              captured: 0,
              advised: 0,
              admitted: 0,
            };
            d.captured += r.captured!;
            d.advised += r.advised!;
            d.admitted += r.admitted!;
            departments.set(r.department, d);
          }
          set(
            ["G8", "C11"],
            available(
              [...departments.values()].map((d) => ({
                ...d,
                conversionPct: rate(d.admitted, d.advised).value,
              })),
            ),
          );
        } catch {
          set(
            ["G8", "C11", "U12"],
            unavailable("Matrix aggregate query failed", "unavailable"),
          );
        }
      }
      if (filter.base !== "advised")
        set(
          ["G8", "C11"],
          unavailable(
            "OP-based matrix requires validated department attribution and headline exclusions",
          ),
        );
      const serviceIds = [
        "G3",
        "G4",
        "G5",
        "G6",
        "U14",
        "U15",
        "U16",
        "U17",
        "D8",
        "D9",
        "D10",
        "D11",
      ];
      if (!unit.master)
        set(
          serviceIds,
          unavailable("Not available for this unit", "no-source"),
        );
      else if (part === "core")
        set(serviceIds, unavailable(LATE_LOADING, "pending"));
      else {
        try {
          const rows = batch("service", key, period);
          if (rows instanceof Error) throw rows;
          const service = rollup(rows ?? []);
          for (const [name, ids] of [
            ["pet", ["G3", "U15", "D9"]],
            ["ct", ["G4", "U16", "D10"]],
            ["mri", ["G5", "U17", "D11"]],
            ["pharmacy", ["G6", "U14", "D8"]],
            ["lab", []],
          ] as [string, string[]][]) {
            const n = number(
              service,
              `${name}_${filter.base === "advised" ? "converted" : name === "pharmacy" || name === "lab" ? "billed" : "rows"}`,
            );
            const d =
              filter.base === "advised"
                ? number(service, `${name}_advised`)
                : name === "pharmacy" || name === "lab"
                  ? number(service, `${name}_visits`)
                  : facts.conversionBilled;
            // Owner decision 2026-11-19: billing that covers only part of the window (lands a day or
            // two behind, or starts inside it) keeps the rate, with the gap named; only a window the
            // feed doesn't reach at all, or a service the unit never billed, leaves it blank.
            const partialBilling =
              !!billingWhy &&
              /does not cover all the selected dates/.test(billingWhy);
            const noBilling =
              (partialBilling ? null : billingWhy) ??
              serviceGap(billing?.rows ?? [], name, {
                from: filter.from,
                to: filter.to,
              });
            const counted = rate(n, d);
            const result =
              (number(service, "master_source_rows") ?? 0) <= 0
                ? unavailable(
                    "No billing feed rows in selected period",
                    "no-source",
                  )
                : noBilling
                  ? unavailable(noBilling, "no-source")
                  : partialBilling && counted.status === "available"
                    ? { ...counted, note: billingWhy! }
                    : counted;
            set(ids, result);
            if (name === "lab") {
              facts.labPct =
                typeof result.value === "number" ? result.value : null;
              // Pooling needs the counts: a pooled percentage cannot be averaged from unit percentages.
              facts.labNumerator = result.numerator ?? null;
              facts.labDenominator = result.denominator ?? null;
            }
          }
        } catch {
          set(
            serviceIds,
            unavailable("Service aggregate query failed", "unavailable"),
          );
        }
      }
      // OPP (G2), LINAC and USG, from the flags read. Each base divides as the billed services do:
      // converted over advised, or over OPD billed on the OP base.
      if (!unit.master)
        metrics.G2 = unavailable("Not available for this unit", "no-source");
      else if (part === "core")
        metrics.G2 = unavailable(LATE_LOADING, "pending");
      else {
        const rows = batch("flags", key, period);
        // No row, or a row without the counts, is a read that didn't answer.
        if (
          !rows ||
          rows instanceof Error ||
          number(rollup(rows), "opp_advised") === null
        )
          metrics.G2 = unavailable(
            "OPP, LINAC and USG figures could not be read",
            "unavailable",
          );
        else {
          const flags = rollup(rows);
          const over = (name: string) =>
            rate(
              number(flags, `${name}_converted`),
              filter.base === "advised"
                ? number(flags, `${name}_advised`)
                : facts.conversionBilled,
            );
          const opp = over("opp");
          // The unit marks an OPP conversion by hand: none marked reads as a real zero, and says so.
          metrics.G2 =
            opp.status === "available" &&
            opp.value === 0 &&
            (number(flags, "opp_advised") ?? 0) > 0
              ? {
                  ...opp,
                  note: "No OPP conversion marked by the unit in these dates. OPP counts when the unit marks the procedure converted after advice.",
                }
              : opp;
          facts.oppAdvised = number(flags, "opp_advised");
          facts.oppConverted = number(flags, "opp_converted");
          facts.linacDept = number(flags, "linac_dept");
          for (const name of ["linac", "usg"]) {
            const result = over(name);
            facts[`${name}Advised`] = number(flags, `${name}_advised`);
            facts[`${name}Converted`] = number(flags, `${name}_converted`);
            facts[`${name}Numerator`] = result.numerator ?? null;
            facts[`${name}Denominator`] = result.denominator ?? null;
            facts[`${name}Pct`] =
              typeof result.value === "number" ? result.value : null;
          }
        }
      }
      set(
        ["X1", "X2", "X3"],
        unavailable("Special view dropped by D-36", "dropped"),
      );
      metrics.X4 =
        headlineNote && headline.status === "available"
          ? { ...headline, note: headlineNote }
          : headline;
      if (feedAbsent) {
        for (const k of WINDOW_LEAD_FACTS) facts[k] = null;
        set(
          [
            ...WINDOW_LEAD_METRICS,
            ...(filter.base === "advised"
              ? ["G1", "C1", "U1", "D2", "G8", "C11"]
              : []),
          ],
          unavailable(FEED_ABSENT_BLOCKER, "unavailable"),
        );
      }
      if (feedAbsent) {
        const gone = unavailable(FEED_ABSENT_BLOCKER, "no-source");
        set(["C3", "U3", "D1", "C4", "U4"], gone);
        if (!revenueWhy) set(["C8", "U9"], gone);
        for (const k of [
          "billed",
          "conversionBilled",
          "matched",
          "conversionMatched",
          "captured",
          "complianceEmr",
          "revenueL",
        ])
          facts[k] = null;
      } else {
        if (opFeedAbsent) {
          const gone = unavailable(OP_FEED_ABSENT, "no-source");
          set(["C3", "U3", "D1", "C4", "U4"], gone);
        }
        if (admissionFeedAbsent)
          set(["C2", "U2"], unavailable(ADMISSION_FEED_ABSENT, "no-source"));
        if (leadFeedAbsent) {
          for (const k of WINDOW_LEAD_FACTS) facts[k] = null;
          set(
            [
              ...WINDOW_LEAD_METRICS,
              "C4",
              "U4",
              ...(revenueWhy ? [] : ["C8", "U9"]),
              ...(filter.base === "advised"
                ? ["G1", "C1", "U1", "D2", "G8", "C11"]
                : []),
            ],
            unavailable(LEAD_FEED_ABSENT, "no-source"),
          );
        }
      }
      if (filter.casemix !== "All") {
        set(
          ["C2", "U2", "C3", "U3", "D1", "C4", "U4", "X4"],
          unavailable("Case mix applies to lead-based metrics only"),
        );
        facts.billed = null;
        facts.conversionBilled = null;
        facts.matched = null;
        facts.conversionMatched = null;
        facts.hisAdm = null;
        if (filter.base === "op") {
          set(
            ["G1", "C1", "U1", "D2", "C5", "U5", "G2", ...serviceIds],
            unavailable("OP denominator has no validated case-mix mapping"),
          );
          for (const name of ["lab", "linac", "usg"]) {
            facts[`${name}Pct`] = null;
            facts[`${name}Numerator`] = null;
            facts[`${name}Denominator`] = null;
          }
        }
      }
      if (
        !filter.split &&
        (unit.conversionInto ||
          (unit.key === "banjara" && !filter.unitKeys.includes("copc")))
      ) {
        const reason = unit.conversionInto
          ? "Conversion metrics rolled into Banjara; OPD volume remains separate"
          : "Banjara conversion requires COPC in the authorized selection";
        // COPC selected on its own keeps its own OPD figures: billed, captured and compliance
        // (captured / its own billed). Only conversion rolls into Banjara. Pools never double count:
        // poolMetrics leaves COPC out whenever Banjara is in the same selection.
        const ownOpd = !!unit.conversionInto;
        for (const id of METRIC_IDS.filter(
          (id) =>
            ![
              "F1",
              "F2",
              "F3",
              "C3",
              "U3",
              "D1",
              ...(ownOpd ? ["C4", "U4"] : []),
            ].includes(id),
        ))
          metrics[id] = unavailable(reason, "rolled-up");
        for (const k of Object.keys(facts).filter(
          (k) =>
            k !== "billed" &&
            k !== "matched" &&
            // Banjara without COPC: its billed card keeps its own visits (conversionBilled = billed).
            !(
              !ownOpd &&
              (k === "conversionBilled" || k === "conversionMatched")
            ) &&
            !(
              ownOpd &&
              [
                "captured",
                "complianceEmr",
                "conversionBilled",
                "conversionMatched",
              ].includes(k)
            ),
        ))
          facts[k] = null;
      }
      units.push({
        key,
        label: unit.label,
        metrics,
        facts,
        ...(billing
          ? {
              billing: {
                state: billing.state,
                first: billing.first,
                last: billing.last,
              },
            }
          : {}),
      });
    }
    if (historical) {
      for (const unit of units) {
        for (const key of Object.keys(unit.facts))
          if (
            key.startsWith("pipeline") ||
            ["olderOpen", "slms", "stale", "unpriced"].includes(key)
          )
            unit.facts[key] = null;
        for (const id of ["C6", "U7", "D4", "U6"])
          if (unit.metrics[id].status !== "rolled-up")
            unit.metrics[id] = unavailable(
              "Historical pipeline snapshots are not available",
              "unavailable",
            );
      }
    }
    if (filter.base === "advised" && filter.payor === "All") {
      const comparable = units.filter(
        (u) => !UNIT_BY_KEY.get(u.key)!.conversionInto,
      );
      const comparison = comparable.map((u) => ({
        key: u.key,
        label: u.label,
        cluster: UNIT_BY_KEY.get(u.key)!.cluster,
        ...u.facts,
        conversionPct: u.metrics.G1.value,
      }));
      const complete = comparable.every(
        (u) => u.facts.advised !== null && u.facts.admitted !== null,
      );
      const clusters = new Map<
        string,
        {
          cluster: string;
          advised: number;
          admitted: number;
          admissions: number;
        }
      >();
      if (complete)
        for (const u of comparable) {
          const key = UNIT_BY_KEY.get(u.key)!.cluster;
          const c = clusters.get(key) ?? {
            cluster: key,
            advised: 0,
            admitted: 0,
            admissions: 0,
          };
          c.advised += u.facts.advised!;
          c.admitted += u.facts.admitted!;
          // Case-mix is lead-only: tie-break uses converted-lead admission volume for that cohort.
          c.admissions +=
            filter.casemix === "All"
              ? (u.facts.hisAdm ?? u.facts.admitted!)
              : u.facts.admitted!;
          clusters.set(key, c);
        }
      const league = [...clusters.values()]
        .map((c) => ({
          ...c,
          conversionPct: rate(c.admitted, c.advised).value as number | null,
        }))
        .sort(
          (a, b) =>
            b.admitted / (b.advised || Infinity) -
              a.admitted / (a.advised || Infinity) ||
            b.admissions - a.admissions,
        )
        .map((c, i) => ({
          ...c,
          rank: c.conversionPct === null ? null : i + 1,
        }));
      for (const u of comparable) {
        if (u.metrics.G1.status === "rolled-up") continue;
        u.metrics.C10 = {
          value: comparison,
          status: complete ? "available" : "partial",
          ...(!complete
            ? {
                reason:
                  "One or more selected units have unavailable aggregates",
              }
            : {}),
        };
        u.metrics.G7 = complete
          ? available(league)
          : unavailable(
              "One or more selected units have unavailable conversion aggregates",
              "unavailable",
            );
      }
    }
    if (inputs && !historical)
      for (const unit of units) {
        const source = inputSource(inputs, unit.key);
        for (const id of ["C6", "U7", "D4"])
          unit.metrics[id] = {
            ...unit.metrics[id],
            inputSource: { arpd: source.arpd },
          };
        for (const [flag, ids] of Object.entries(SERVICE_METRICS))
          for (const id of ids)
            unit.metrics[id] = {
              ...unit.metrics[id],
              inputSource: {
                service: flag,
                serviceWindows: {
                  [flag]: source.serviceWindows[flag as ServiceFlag],
                } as InputSource["serviceWindows"],
              },
            };
      }
    return { units, generatedAt: new Date().toISOString() };
  };
  /**
   * Runs the statements once for all units and windows, cheapest first, so a slow view read cannot
   * starve fast reads of the 12 s budget. Results are request-local; a failure stays with its kind.
   */
  const readBatch = async (
    filter: DataFilter,
    periods: Period[],
    snapshot: boolean,
    part: MetricsPart | undefined,
    failed: string[],
    inputs?: SavedInputs,
  ): Promise<Batch> => {
    const results = new Map<QueryKind, Row[] | Error>();
    // Rows carry their unit, so one spelling of the unit list serves every request for those units.
    filter = { ...filter, unitKeys: canonicalUnits(filter.unitKeys) };
    const service = serviceSql(filter, periods, inputs);
    const op = filter.base === "op";
    const labels: [QueryKind, Statement] = ["labels", labelsSql(filter)];
    const visits: [QueryKind, Statement] = [
      "visits",
      visitsSql(filter, periods),
    ];
    // The service and headline parts show no compliance, so their visits skip the capture keys.
    const visitsOnly: [QueryKind, Statement] = [
      "visits",
      visitsSql(filter, periods, false),
    ];
    const serviceRead: [QueryKind, Statement | null] = ["service", service];
    // OPP, LINAC and USG: read with the services, after them, so a slow read costs only these three.
    const flagsRead: [QueryKind, Statement | null] = [
      "flags",
      conversionFlagsSql(filter, periods, inputs),
    ];
    const statements: [QueryKind, Statement | null][] =
      part === "service"
        ? [
            ["coverage", coverageSql(filter, true)],
            // Only the OP base divides by visits.
            ...(op ? [visitsOnly] : []),
            serviceRead,
            flagsRead,
          ]
        : part === "leads"
          ? [labels, visits, ["leads", leadsSql(filter, periods, false, false)]]
          : part === "mom"
            ? [labels, ["leads", leadsSql(filter, periods, false)]]
            : part === "headline"
              ? [
                  labels,
                  visitsOnly,
                  ["capture", captureSql(filter, periods)],
                  ["headline", headlineSql(filter, periods)],
                ]
              : [
                  labels,
                  // Core keeps it behind the figures: losing it costs revenue alone, and says so.
                  ...(part === "core"
                    ? []
                    : ([["coverage", coverageSql(filter, true)]] as [
                        QueryKind,
                        Statement | null,
                      ][])),
                  visits,
                  // On the OP base the service read does not touch the view, so it runs before the view reads.
                  ...(op && part !== "core" ? [serviceRead] : []),
                  ["leads", leadsSql(filter, periods, snapshot, true, inputs)],
                  ["headline", headlineSql(filter, periods)],
                  ...(part === "core"
                    ? ([["coverage", coverageSql(filter, false)]] as [
                        QueryKind,
                        Statement | null,
                      ][])
                    : []),
                  ...(!op && part !== "core" ? [serviceRead] : []),
                  ...(part !== "core" ? [flagsRead] : []),
                ];
    // The Doctor page: no doctor-by-doctor grain, since its figures are one doctor's, and its headline
    // ahead of its services, so a slow month costs the services, which say so, and not the headline.
    const doctorPage: [QueryKind, Statement | null][] = [
      labels,
      ["coverage", coverageSql(filter, true)],
      visits,
      ["leads", leadsSql(filter, periods, snapshot, false, inputs)],
      ["headline", headlineSql(filter, periods)],
      serviceRead,
      flagsRead,
    ];
    for (const [kind, statement] of part === "doctor"
      ? doctorPage
      : statements) {
      if (!statement) continue;
      checkRequest();
      try {
        results.set(kind, await source(statement.sql, statement.values));
      } catch (error) {
        logSourceFailure(kind, error);
        // OPP, LINAC and USG say so on their own cards; the rest of the read still stands.
        if (kind !== "flags") failed.push(kind);
        results.set(kind, new Error("Metric statement unavailable"));
      }
    }
    return (kind, unitKey, period) => {
      const rows = results.get(kind);
      if (!rows || rows instanceof Error) return rows;
      return rows.filter(
        (row) =>
          (row.unit_key === undefined || row.unit_key === unitKey) &&
          // Labels have no window. Only the current window may read a row that omits one:
          // a history window must not mistake it for its own.
          (kind === "labels" ||
            kind === "coverage" ||
            (row.period_id === undefined && period === 0 && snapshot) ||
            (row.period_id === undefined && periods.length === 1) ||
            hasPeriod(row, period) ||
            // The pipeline snapshot is a row of its own and belongs to the current window only.
            (period === 0 && snapshot && hasPeriod(row, SNAPSHOT_PERIOD))),
      );
    };
  };
  return async (
    filter: DataFilter,
    includePeriods: PeriodRead = false,
    part?: MetricsPart,
    inputs?: SavedInputs,
  ): Promise<MetricsResult> => {
    validate(filter);
    const current = includePeriods !== "history";
    const history: Period[] = [];
    if (includePeriods) {
      const selectedMonth = filter.to.slice(0, 8) + "01";
      for (let offset = 12; offset >= 0; offset--) {
        const from = shiftMonth(selectedMonth, -offset, false);
        const end = new Date(shiftMonth(from, 1, false));
        end.setUTCDate(0);
        const to = offset === 0 ? filter.to : end.toISOString().slice(0, 10);
        history.push({ from, to });
      }
      for (const offset of [1, 3, 12])
        history.push({
          from: shiftMonth(filter.from, -offset),
          to: shiftMonth(filter.to, -offset),
        });
    }
    // Period 0 is the current window when it is read. One scan serves every window: overlapping
    // windows keep their own cohorts (never sum monthly rates).
    const periods: Period[] = [
      ...(current ? [{ from: filter.from, to: filter.to }] : []),
      ...history,
    ];
    // Doctor rows are the costly reading, and MoM shows nine months of them.
    if (part === "mom")
      history.forEach((window, index) => {
        if (index < 4 || index >= 13) window.skip = true;
      });
    const failed: string[] = [];
    const batch = await readBatch(
      filter,
      periods,
      current,
      part,
      failed,
      inputs,
    );
    const first = current ? 1 : 0;
    const result: MetricsResult = {
      ...(current
        ? loadWindow(filter, false, batch, 0, part, inputs)
        : { units: [], generatedAt: new Date().toISOString() }),
      failed,
    };
    if (!includePeriods) return result;
    const windows = history.map((window, index) => {
      checkRequest();
      return {
        ...window,
        units: loadWindow(
          { ...filter, ...window },
          true,
          batch,
          index + first,
          part,
          inputs,
        ).units,
      };
    });
    const months = windows.slice(0, 13);
    const previous = { MoM: windows[13], QoQ: windows[14], YoY: windows[15] };
    result.periods = { months, previous };
    return result;
  };
}

/** Shift calendar dates, preserving month-end and clamping other days. */
export function shiftMonth(
  value: string,
  offset: number,
  preserveEnd = true,
): string {
  const date = new Date(value);
  const day = date.getUTCDate();
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + offset);
  const targetEnd = new Date(date);
  targetEnd.setUTCMonth(targetEnd.getUTCMonth() + 1, 0);
  date.setUTCDate(
    preserveEnd && day === end.getUTCDate()
      ? targetEnd.getUTCDate()
      : Math.min(day, targetEnd.getUTCDate()),
  );
  return date.toISOString().slice(0, 10);
}

/** Data-quality note, best effort: doctor and department labels only, never patient rows. */
export async function logDocConflicts(
  query: AggregateSource,
  filter: DataFilter,
): Promise<void> {
  const units = [
    ...new Set(
      filter.unitKeys.map((k) => UNIT_BY_KEY.get(k)!.doc.toLowerCase()),
    ),
  ];
  const values: unknown[] = [];
  const list = units
    .map((unit) => {
      values.push(unit);
      return `$${values.length}`;
    })
    .join(",");
  try {
    const rows = await query(docConflictsSql(list), values);
    if (rows.length)
      console.warn(
        JSON.stringify({
          event: "octa_doc_mapping_conflicts",
          count: rows.length,
          pairs: rows.map((r) => ({
            unit: r.doc_unit,
            mapping: r.mapping,
            key: r.k,
            values: [r.lowest_label, r.highest_label],
            valueCount: Number(r.value_count),
          })),
        }),
      );
  } catch (error) {
    logSourceFailure("labels", error);
  }
}

// Cache only a completed value: pending/abandoned SDK work is invocation-local.
let credentials: RedshiftCredentials | undefined;
/** Shared with the warmer, so it connects the same way. */
export const metricsCredentials = async (signal?: AbortSignal) => {
  const value = credentials ?? (await loadRedshiftCredentials(signal));
  checkRequest();
  credentials = value;
  return value;
};
/**
 * Who a name means, unit by unit, and only ever by exact match. A spelling equal to care.doc octa_doc wins;
 * otherwise it is the label the page tables show, a doctor's one department_bi value, compared without
 * case or repeated spaces. Several spellings with one label count as that one row in those tables, so
 * they count as one doctor here, however he was named. Anything else matches nobody: a wrong doctor's
 * figures are a privacy bug. Figures and patient lists both read this.
 */
export async function resolveDoctor(
  query: AggregateSource,
  filter: DataFilter,
): Promise<{
  filter: DataFilter;
  matched: boolean;
  labels: Record<string, string>;
  spellings: string[];
}> {
  const values: unknown[] = [];
  const bind = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };
  const units = [
    ...new Set(filter.unitKeys.map((key) => UNIT_BY_KEY.get(key)!.doc)),
  ];
  const name = bind(filter.doctor);
  const rows = await query(
    `WITH d AS (SELECT LOWER(TRIM(unit)) doc_unit,octa_doc,CASE WHEN COUNT(department_bi)=COUNT(*) AND COUNT(DISTINCT LOWER(department_bi))=1 THEN LOWER(REGEXP_REPLACE(TRIM(MIN(department_bi)),' +',' ')) END lbl,CASE WHEN COUNT(department_bi)=COUNT(*) AND COUNT(DISTINCT LOWER(department_bi))=1 THEN MIN(INITCAP(department_bi)) END doc_label FROM care.doc WHERE octa_doc IS NOT NULL AND LOWER(TRIM(unit)) IN (${units.map((u) => `LOWER(${bind(u)}::varchar)`).join(",")}) GROUP BY 1,2),
 hit AS (SELECT DISTINCT doc_unit,lbl FROM d WHERE octa_doc=${name}::varchar AND lbl IS NOT NULL)
 SELECT d.doc_unit,d.octa_doc,d.doc_label,CASE WHEN d.octa_doc=${name}::varchar THEN 1 ELSE 0 END exact,CASE WHEN h.lbl IS NOT NULL THEN 1 ELSE 0 END shares FROM d LEFT JOIN hit h ON h.doc_unit=d.doc_unit AND h.lbl=d.lbl WHERE d.octa_doc=${name}::varchar OR h.lbl IS NOT NULL OR d.lbl=LOWER(REGEXP_REPLACE(TRIM(${name}::varchar),' +',' ')) ORDER BY 1,2`,
    values,
  );
  const keys: Record<string, string[]> = {};
  const labels: Record<string, string> = {};
  for (const unit of new Set(rows.map((r) => String(r.doc_unit)))) {
    const own = rows.filter((r) => String(r.doc_unit) === unit);
    const named = own.filter(
      (r) => Number(r.exact) === 1 || Number(r.shares) === 1,
    );
    const held = named.length ? named : own;
    keys[unit] = held.map((r) => String(r.octa_doc));
    const label = held.find((r) => r.doc_label)?.doc_label;
    if (label) labels[unit] = String(label);
  }
  const all = Object.values(keys).flat();
  // The name is the spelling everywhere it matched: today's plain statement, and today's cache entry.
  return {
    matched: all.length > 0,
    labels,
    spellings: all,
    filter:
      all.length && all.some((s) => s !== filter.doctor)
        ? { ...filter, doctorKeys: keys }
        : filter,
  };
}

/** One read from any source: the same run() answers a request, a cache replay and the warmer. */
export function metricsRead(
  filter: DataFilter,
  includePeriods: PeriodRead,
  part: MetricsPart | undefined,
  inputs: SavedInputs | undefined,
) {
  return async (query: AggregateSource): Promise<MetricsResult> => {
    const lead = withLeadSource(query);
    const leads = {
      info: lead.info,
      query: withSpecialty(
        withReportedRules(withSplit(lead.query, filter)),
        filter.specialty,
      ),
    };
    const named = filter.doctor ? await resolveDoctor(query, filter) : null;
    const result = await createMetricsLoader(leads.query)(
      named?.filter ?? filter,
      includePeriods,
      part,
      inputs,
    );
    // D7, How You Compare: the doctor's specialty across the viewer's authorized units, pooled
    // without him (owner decision 2026-11-19).
    if (part === "doctor" && named?.matched) {
      const read = groupMatrixSql(filter);
      const peers = await leads.query(read.sql, read.values).catch(() => null);
      for (const unit of result.units) {
        const label =
          named.labels[UNIT_BY_KEY.get(unit.key)!.doc.trim().toLowerCase()];
        unit.metrics.D7 = !peers
          ? unavailable("Peer source aggregate unavailable", "unavailable")
          : label
            ? specialtyPeerRate(peers, label, filter.base)
            : unavailable(
                "Doctor has no single label in this unit's doctor master",
                "unavailable",
              );
      }
    }
    return {
      ...result,
      ...(named && !named.matched ? { doctorMatch: "none" as const } : {}),
      ...(named?.matched ? { doctorLabels: named.labels } : {}),
      leadSource: leads.info,
      ...(inputs
        ? { inputSources: inputSources(inputs, filter.unitKeys)! }
        : {}),
    };
  };
}
/** Lazy connection; importing never loads credentials or source data. */
export async function loadMetrics(
  filter: DataFilter,
  includePeriods: PeriodRead = false,
  part?: MetricsPart,
): Promise<MetricsResult> {
  checkRequest();
  validate(filter);
  const inputs = await savedInputs(filter.unitKeys);
  const { value, figures } = await readFigures(
    metricsRead(filter, includePeriods, part, inputs),
    {
      connect: (work) =>
        withRedshift(work, metricsCredentials, { reserveMs: 1000 }),
      // Once per page load, on the first read that reaches the source.
      ...(!part || part === "core"
        ? { after: (query: AggregateSource) => logDocConflicts(query, filter) }
        : {}),
      short: () =>
        requestBackfill({ filter, metrics: { periods: includePeriods, part } }),
      to: filter.to,
    },
  );
  return figures ? { ...value, figures, generatedAt: figures.asOf } : value;
}
