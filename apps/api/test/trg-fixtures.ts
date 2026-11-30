// Sample triggers every phase 2 lane tests with (docs/whatsapp/PRD-phase2.md). Raw bodies as the
// builder screen sends them; parse with TriggerBody to get defaults filled in.
import {
  TriggerBody,
  type TriggerVersion,
} from "../src/octa/whatsapp/triggers/schema.js";

/** Each hospital whose Advised → IP fell by 5+ points this quarter vs last (like for like). */
export const quarterFall = {
  name: "Advised to IP fell this quarter",
  priority: "high",
  when: { kind: "data_refreshed" },
  conditions: {
    join: "and",
    items: [
      {
        id: "c1",
        kpi: "advip",
        form: "pct",
        period: { kind: "quarter_to_date" },
        compare: { kind: "period", which: "previous", likeForLike: true },
        operator: { op: "fell_by", amount: 5, unit: "points" },
      },
    ],
  },
  scope: { level: "unit", ids: "all" },
  actions: [
    {
      kind: "whatsapp",
      templateId: "t_0123456789abcdef",
      fields: {
        unit: "scope_name",
        kpi_name: "kpi_name",
        kpi_value: "kpi_value",
        change: "change",
        period: "period",
      },
    },
    { kind: "email", fallbackOnly: true },
  ],
  recipients: { roles: ["unit_head"] },
  escalation: {
    steps: [{ afterHours: 4, recipients: { roles: ["cluster_head"] } }],
  },
};

/** Doctors at Hitech whose conversion OR advice rate moved 10+ points this month vs last. */
export const doctorMonth = {
  name: "Doctor swing this month",
  priority: "normal",
  when: { kind: "daily", time: "09:00" },
  conditions: {
    join: "or",
    items: [
      {
        id: "c1",
        kpi: "advip",
        period: { kind: "month_to_date" },
        compare: { kind: "period", which: "previous" },
        operator: { op: "changed_by", amount: 10, unit: "points" },
      },
      {
        id: "c2",
        kpi: "advice",
        period: { kind: "month_to_date" },
        compare: { kind: "period", which: "previous" },
        operator: { op: "changed_by", amount: 10, unit: "points" },
      },
    ],
  },
  scope: {
    level: "doctor",
    ids: "all",
    units: ["hitech"],
    message: "one_list",
  },
  actions: [
    {
      kind: "whatsapp",
      templateId: "t_0123456789abcdef",
      fields: { unit: "unit", kpi_name: "match_list", change: "match_count" },
    },
  ],
  recipients: { roles: ["unit_head"] },
};

/** Cardiology across two hospitals combined, below target last closed month (several KPIs). */
export const specialtyCombined = {
  name: "Cardiology Hitech + Banjara below target",
  priority: "low",
  when: { kind: "monthly", day: "first_working_day", time: "10:00" },
  conditions: {
    join: "and",
    items: [
      {
        id: "c1",
        kpi: "compliance",
        period: { kind: "last_month" },
        compare: { kind: "target" },
        operator: { op: "below" },
      },
      {
        join: "or",
        items: [
          {
            id: "c2",
            kpi: "advip",
            period: { kind: "last_month" },
            compare: { kind: "band" },
            operator: { op: "entered_band", band: "off" },
          },
          {
            id: "c3",
            kpi: "admitted",
            form: "count",
            period: { kind: "last_month" },
            compare: { kind: "period", which: "same_last_year" },
            operator: { op: "fell_by", amount: 10, unit: "percent" },
          },
        ],
      },
    ],
  },
  persistence: { kind: "runs", n: 2 },
  scope: {
    level: "department",
    ids: ["cardiology"],
    units: ["hitech", "banjara"],
    mode: "combined",
  },
  actions: [{ kind: "report", reportId: "r_cardiology", via: "email" }],
  recipients: { roles: ["dept_slm"], users: ["ceo"] },
  limits: { cooldownHours: 168, rearm: { kind: "repeat_days", days: 30 } },
};

export const SAMPLES = { quarterFall, doctorMonth, specialtyCombined };

/** A parsed, active version of a sample, as the engine and actions lanes receive it. */
export function activeVersion(
  body: unknown,
  over: Partial<TriggerVersion> = {},
): TriggerVersion {
  return {
    ...TriggerBody.parse(body),
    triggerId: "g_0123456789abcdef",
    version: 1,
    status: "active",
    madeBy: "maker",
    madeAt: "2026-11-30T05:30:00.000Z",
    decidedBy: "checker",
    decidedAt: "2026-11-30T05:31:00.000Z",
    ...over,
  };
}
