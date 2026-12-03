import { z } from "zod";

/**
 * Phase 2 trigger model (docs/whatsapp/PRD-phase2.md): WHEN + IF + FOR + THEN + LIMITS.
 * This file is the single source: the API validates with these schemas, the engine and actions
 * read these types, and the builder screen sends exactly these shapes. Change it only in the
 * contracts lane. WhatsApp carries totals and rates only: nothing here names a patient.
 */

// ---------- shared pieces ----------

const id = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const label = z.string().trim().min(1).max(120);

/** Every KPI a condition can watch. `form` picks the rate or the count behind it. */
export const KPIS = [
  "compliance", // Compliance % (U4)
  "advice", // Admission advice % (U5)
  "advip", // Advised → IP (U1 on advised basis)
  "opip", // OP → IP (U1 on OP basis)
  "opp", // OPP (G2)
  "petct", // U15
  "ct", // U16
  "mri", // U17
  "lab", // labPct
  "pharmacy", // U14
  "linac", // linacPct
  "opd_billed",
  "captured",
  "advised",
  "admitted",
  "pipeline", // open pipeline
  "stale", // stale leads (aged ≥ 14 days)
  "lost",
] as const;
export type Kpi = (typeof KPIS)[number];
/** KPIs that are counts only; the rest are rates that also have a count behind them. */
export const COUNT_ONLY: readonly Kpi[] = [
  "opd_billed",
  "captured",
  "advised",
  "admitted",
  "pipeline",
  "stale",
  "lost",
];
export const KPI_FORMS = ["pct", "count"] as const;

export const LEVELS = [
  "group",
  "cluster",
  "unit",
  "department",
  "doctor",
] as const;
export type Level = (typeof LEVELS)[number];

export const SPECIALTY_GROUPS = [
  "All",
  "CONGO",
  "Admitting",
  "Non-admitting",
] as const;
export const Filters = z
  .object({
    specialtyGroup: z.enum(SPECIALTY_GROUPS).default("All"),
    payor: z.enum(["All", "CTI", "Non-CTI"]).default("All"),
    basis: z.enum(["op", "advised"]).default("op"),
  })
  .strict();
export type Filters = z.infer<typeof Filters>;

// ---------- periods ----------

/**
 * A window of days, resolved in IST by the engine. Quarters are Indian financial-year quarters
 * (Q1 = Apr–Jun … Q4 = Jan–Mar), owner decision 2026-11-30.
 */
export const Period = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("yesterday") }).strict(),
  z.object({ kind: z.literal("week_to_date") }).strict(),
  z.object({ kind: z.literal("last_week") }).strict(),
  z.object({ kind: z.literal("month_to_date") }).strict(),
  z.object({ kind: z.literal("last_month") }).strict(),
  z.object({ kind: z.literal("quarter_to_date") }).strict(),
  z.object({ kind: z.literal("last_quarter") }).strict(),
  z
    .object({
      kind: z.literal("rolling"),
      days: z.number().int().min(1).max(90),
    })
    .strict(),
  z.object({ kind: z.literal("custom"), from: isoDay, to: isoDay }).strict(),
]);
export type Period = z.infer<typeof Period>;

/** What a figure is compared with. */
export const Compare = z.discriminatedUnion("kind", [
  /** No comparison: the operator works on the value itself (above 80, top 3, no data…). */
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("target") }).strict(),
  /** The status band (on / watch / off) from the approved target and bands. */
  z.object({ kind: z.literal("band") }).strict(),
  /**
   * Another period of the same scope: `previous` is the period just before the condition's period
   * (month_to_date vs last month, quarter_to_date vs last quarter, last_month vs the month before,
   * last_quarter vs the quarter before …); `same_last_year` is the same dates a year earlier.
   * `likeForLike` (default true) trims a running period and the one it is compared with to the same
   * number of days, so a half-finished month never looks like a fall.
   */
  z
    .object({
      kind: z.literal("period"),
      which: z.enum(["previous", "same_last_year"]),
      likeForLike: z.boolean().default(true),
    })
    .strict(),
  z
    .object({ kind: z.literal("custom_period"), from: isoDay, to: isoDay })
    .strict(),
  z.object({ kind: z.literal("group_average") }).strict(),
  z.object({ kind: z.literal("cluster_average") }).strict(),
]);
export type Compare = z.infer<typeof Compare>;

const amount = z.number().finite().min(0).max(1_000_000);
/** The test applied to (value, compared value). */
export const Operator = z.discriminatedUnion("op", [
  z
    .object({ op: z.literal("above"), value: z.number().finite().optional() })
    .strict(),
  z
    .object({ op: z.literal("below"), value: z.number().finite().optional() })
    .strict(),
  z
    .object({
      op: z.literal("between"),
      low: z.number().finite(),
      high: z.number().finite(),
    })
    .strict(),
  /** Change against the compared value: in points (rates), % of the compared value, or a count. */
  z
    .object({
      op: z.enum(["rose_by", "fell_by", "changed_by"]),
      amount,
      unit: z.enum(["points", "percent", "count"]),
    })
    .strict(),
  /** True only on the run where the value moves across the compared value. */
  z
    .object({
      op: z.literal("crossed"),
      direction: z.enum(["up", "down", "either"]),
    })
    .strict(),
  z
    .object({
      op: z.enum(["entered_band", "left_band"]),
      band: z.enum(["on", "watch", "off"]),
    })
    .strict(),
  z
    .object({
      op: z.enum(["top_n", "bottom_n"]),
      n: z.number().int().min(1).max(50),
    })
    .strict(),
  z.object({ op: z.literal("no_data") }).strict(),
]);
export type Operator = z.infer<typeof Operator>;

export const Condition = z
  .object({
    id: z.string().regex(/^c[0-9]{1,3}$/),
    kpi: z.enum(KPIS),
    form: z.enum(KPI_FORMS).default("pct"),
    filters: Filters.prefault({}),
    period: Period,
    compare: Compare,
    operator: Operator,
  })
  .strict();
export type Condition = z.infer<typeof Condition>;

/** One level of grouping: (c1 AND c2) OR c3. */
export const ConditionGroup = z
  .object({
    join: z.enum(["and", "or"]),
    items: z
      .array(
        z.union([
          Condition,
          z
            .object({
              join: z.enum(["and", "or"]),
              items: z.array(Condition).min(1).max(10),
            })
            .strict(),
        ]),
      )
      .max(20),
  })
  .strict();
export type ConditionGroup = z.infer<typeof ConditionGroup>;

export const Persistence = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("now") }).strict(),
  z
    .object({ kind: z.literal("runs"), n: z.number().int().min(2).max(30) })
    .strict(),
  z
    .object({
      kind: z.literal("n_of_m"),
      n: z.number().int().min(1).max(30),
      m: z.number().int().min(2).max(60),
    })
    .strict(),
]);
export type Persistence = z.infer<typeof Persistence>;

// ---------- WHEN ----------

export const When = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("data_refreshed") }).strict(),
  z.object({ kind: z.literal("once"), at: z.string().datetime() }).strict(),
  z.object({ kind: z.literal("daily"), time: hhmm }).strict(),
  z
    .object({
      kind: z.literal("weekly"),
      time: hhmm,
      /** 1 = Monday … 7 = Sunday (ISO). */
      days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    })
    .strict(),
  z
    .object({
      kind: z.literal("monthly"),
      time: hhmm,
      day: z.union([
        z.number().int().min(1).max(28),
        z.enum(["last_day", "first_working_day"]),
      ]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("every_hours"),
      hours: z.number().int().min(1).max(24),
    })
    .strict(),
  z
    .object({
      kind: z.literal("system"),
      event: z.enum(["data_late", "message_failed", "template_problem"]),
    })
    .strict(),
]);
export type When = z.infer<typeof When>;

// ---------- FOR ----------

/**
 * Which scopes a trigger checks. `units` narrows every level (a department or doctor inside chosen
 * hospitals); `ids` picks particular clusters / units / departments / doctors, or "all".
 * `mode: "combined"` adds the chosen scopes up and checks them as one.
 */
export const Scope = z
  .object({
    level: z.enum(LEVELS),
    ids: z.union([
      z.literal("all"),
      z.array(z.string().min(1).max(160)).min(1).max(200),
    ]),
    units: z
      .union([z.literal("all"), z.array(id).min(1).max(100)])
      .default("all"),
    mode: z.enum(["each", "combined"]).default("each"),
    /** One message per matching scope, or one message listing all matches. */
    message: z.enum(["per_scope", "one_list"]).default("per_scope"),
  })
  .strict();
export type Scope = z.infer<typeof Scope>;

// ---------- THEN ----------

/** Roles resolved for the scope that fired. `dept_slm` is the department's SLM / HCO. */
export const ROLE_REFS = [
  "unit_head",
  "cluster_head",
  "ops_head",
  "slm_head",
  "cxo",
  "dept_slm",
] as const;
export const Recipients = z
  .object({
    users: z.array(id).max(100).default([]),
    roles: z.array(z.enum(ROLE_REFS)).max(ROLE_REFS.length).default([]),
    /** WhatsApp groups of users (Settings → WhatsApp), by group id. */
    groups: z.array(id).max(20).default([]),
  })
  .strict();
export type Recipients = z.infer<typeof Recipients>;

/** Where a template field's value comes from when a trigger fires. */
export const FIELD_SOURCES = [
  "scope_name", // unit / cluster / department / doctor name
  "unit",
  "cluster",
  "kpi_name",
  "kpi_value",
  "compare_value", // target, previous period value, average …
  "change",
  "period",
  "date",
  "cc_link",
  "first_name",
  "match_list", // "Hitech 81%, Banjara 79%" for one_list messages
  "match_count",
] as const;
export const Action = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("whatsapp"),
      templateId: z.string().min(1).max(128),
      /** Template catalogue field → value source. */
      fields: z.record(z.string().max(64), z.enum(FIELD_SOURCES)),
    })
    .strict(),
  z
    .object({
      kind: z.literal("email"),
      /** Only when WhatsApp to that person is refused or fails. */
      fallbackOnly: z.boolean().default(false),
      subject: z.string().trim().max(150).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("report"),
      reportId: z.string().min(1).max(128),
      /** Excel by email always works; a WhatsApp PDF only for reports with no patient rows. */
      via: z.enum(["email", "whatsapp_pdf"]),
    })
    .strict(),
]);
export type Action = z.infer<typeof Action>;

export const Escalation = z
  .object({
    steps: z
      .array(
        z
          .object({
            afterHours: z.number().int().min(1).max(168),
            recipients: Recipients,
          })
          .strict(),
      )
      .max(3)
      .default([]),
  })
  .strict();
export type Escalation = z.infer<typeof Escalation>;

// ---------- LIMITS ----------

export const Limits = z
  .object({
    /** Do not fire again for the same scope within this many hours. */
    cooldownHours: z
      .number()
      .int()
      .min(0)
      .max(24 * 90)
      .default(24),
    rearm: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("after_clear") }).strict(),
        z
          .object({
            kind: z.literal("repeat_days"),
            days: z.number().int().min(1).max(90),
          })
          .strict(),
      ])
      .default({ kind: "after_clear" }),
    /** Follow the global quiet hours, or send anyway (High priority does by default). */
    quietHours: z.enum(["follow", "ignore"]).default("follow"),
    activeFrom: isoDay.optional(),
    activeTo: isoDay.optional(),
  })
  .strict();
export type Limits = z.infer<typeof Limits>;

// ---------- the trigger ----------

export const TriggerBody = z
  .object({
    name: label,
    description: z.string().trim().max(500).default(""),
    priority: z.enum(["high", "normal", "low"]).default("normal"),
    when: When,
    conditions: ConditionGroup,
    persistence: Persistence.default({ kind: "now" }),
    /** Skip a scope whose base count is under this; null = the level's default (owner defaults). */
    minBase: z.number().int().min(0).max(100_000).nullable().default(null),
    scope: Scope,
    actions: z.array(Action).min(1).max(5),
    recipients: Recipients,
    escalation: Escalation.default({ steps: [] }),
    /** Always on: every firing writes an in-app alert row. */
    limits: Limits.prefault({}),
  })
  .strict();
export type TriggerBody = z.infer<typeof TriggerBody>;

export const TRIGGER_STATUSES = [
  "draft",
  "awaiting_admin",
  "rejected_by_admin",
  "approved", // approved, not yet switched on
  "active",
  "paused",
  "retired",
] as const;
export type TriggerStatus = (typeof TRIGGER_STATUSES)[number];

export type TriggerVersion = TriggerBody & {
  triggerId: string;
  version: number;
  status: TriggerStatus;
  madeBy: string;
  madeAt: string;
  decidedBy?: string;
  decidedAt?: string;
  decisionComment?: string;
};

/** Owner defaults (2026-11-30). */
export const DEFAULTS = {
  minBase: {
    group: 20,
    cluster: 20,
    unit: 20,
    department: 20,
    doctor: 10,
  } as Record<Level, number>,
  quietHours: { from: "21:00", to: "08:00" },
  dailyCapPerPerson: 10,
  escalationHours: 4,
  tickMinutes: 15,
  backtestMaxDays: 90,
  /** Doctor backtests: monthly / quarterly points only, at most 6 months. */
  doctorBacktestMaxDays: 183,
} as const;

// ---------- what the engine produces ----------

/** One figure the engine read for a scope. Rates are percentages (0–100). */
export type Figure = {
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  /** The base count the minimum-base rule looks at. */
  base: number | null;
};

export type ScopeRef = {
  level: Level;
  /** Stable key: "unit:hitech", "department:hitech:cardiology", "doctor:hitech:dr x", "combined:…". */
  key: string;
  label: string;
  unitKey?: string;
  clusterKey?: string;
  department?: string;
  doctor?: string;
  /** Every unit a combined scope covers, so its alerts reach those units' users. */
  unitKeys?: string[];
};

export type ConditionResult = {
  conditionId: string;
  kpi: Kpi;
  value: number | null;
  compared: number | null;
  change: number | null;
  passed: boolean | null; // null = could not be checked
  reason?: string;
};

export type ScopeVerdict = {
  scope: ScopeRef;
  verdict: "fired" | "clear" | "not_checked";
  /** Plain code when not_checked: stale_data, no_data, below_min_base, unmapped_doctor, … */
  reason?: string;
  conditions: ConditionResult[];
};

export type RunResult = {
  runId: string;
  triggerId: string;
  version: number;
  at: string;
  /** What started it: schedule, data_refreshed, system:<event>, test, backtest. */
  cause: string;
  /** The data stamp the figures came from, when known. */
  dataStamp?: string;
  periodLabel: string;
  verdicts: ScopeVerdict[];
};
