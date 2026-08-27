import type { ShellUrlState } from "../../shell/types.js";

export const CHART_TYPE_OPTIONS = [
  { value: "", label: "None" },
  { value: "bar", label: "Bar" },
  { value: "line", label: "Line" },
  { value: "pie", label: "Pie" },
  { value: "doughnut", label: "Doughnut" },
] as const;

export const REPORT_GROUP_BY_OPTIONS = [
  { value: "dept", label: "Department" },
  { value: "doctor", label: "Doctor (top 12)" },
] as const;

export const OPP_FULFILMENT_OPTIONS = [
  { value: "", label: "All" },
  { value: "in-house", label: "In-house" },
  { value: "outside", label: "Outside" },
] as const;

export const EXCEPTION_DIRECTION_OPTIONS = [
  { value: "below", label: "falls below" },
  { value: "above", label: "exceeds" },
] as const;

export const REPORT_BUILDER_METRIC_PLACEHOLDER = "Not configured";
export const REPORT_UNIT_PLACEHOLDER = "Not configured";
export const CONVERSION_TEMPLATE_PLACEHOLDER = "View: All columns";

export const STATUS_BAND_FIELDS = [
  {
    id: "sb-on",
    label: "On track",
    hint: "% of target",
    appliesTo: "every KPI card, all personas",
    description: "When the KPI reaches at least this share of its target.",
  },
  {
    id: "sb-watch",
    label: "Watch",
    hint: "% of target",
    appliesTo: "below this, the card reads Off track",
    description: "When it reaches at least this share of its target.",
  },
] as const;

export const INSIGHT_DIAGNOSTIC_FIELDS = [
  {
    id: "dg-share",
    label: "1. Specialty volume",
    hint: "% share",
    firesWhen:
      "specialty is above this share and its own volume fell more than the drop below",
    description:
      "Minimum share of monthly volume for a specialty to count as material.",
  },
  {
    id: "dg-drop",
    label: "1. Specialty volume",
    hint: "% fall",
    firesWhen: "applied to that specialty's own volume",
    description: "Month-on-month drop that triggers the flag.",
  },
  {
    id: "dg-fuAlert",
    label: "4. Stale pipeline",
    hint: "%",
    firesWhen: "normal band runs 5-7%; crossing this routes to SLM performance",
    description: "Follow-up-not-attempted level that breaks the normal band.",
  },
  {
    id: "dg-staleJump",
    label: "4. Stale pipeline",
    hint: "pts",
    firesWhen: "month-on-month change in stale share",
    description:
      "Rise in stale share of open leads that counts as disproportionate.",
  },
] as const;

export type ReportsDraftState = {
  reportUnit: string;
  chartType: (typeof CHART_TYPE_OPTIONS)[number]["value"];
  chartMetric: string;
  chartGroup: (typeof REPORT_GROUP_BY_OPTIONS)[number]["value"];
  conversionTemplateName: string;
  oppDepartment: string;
  oppFulfilment: (typeof OPP_FULFILMENT_OPTIONS)[number]["value"];
};

export type SettingsDraftState = {
  statusBands: Record<(typeof STATUS_BAND_FIELDS)[number]["id"], string>;
  diagnostics: Record<(typeof INSIGHT_DIAGNOSTIC_FIELDS)[number]["id"], string>;
};

export function sanitizeDraftText(value: string, maxLength: number): string {
  const compact = value.replace(/\s+/g, " ").trimStart();
  const safe = compact.replace(/[^A-Za-z0-9 %&()+,./-]/g, "");
  return safe.slice(0, maxLength);
}

export function sanitizeDraftNumber(value: string, maxLength: number): string {
  let seenDecimal = false;
  let safe = "";

  for (const char of value.trim()) {
    if (/[0-9]/.test(char)) {
      safe += char;
      continue;
    }

    if (char === "." && !seenDecimal) {
      safe += char;
      seenDecimal = true;
    }
  }

  return safe.slice(0, maxLength);
}

export function getGovernedDraftScopeKey(state: ShellUrlState): string {
  return [
    state.scopeLevel,
    state.cluster ?? "",
    state.unit ?? "",
    state.doctor ?? "",
  ].join("|");
}

export function getDraftReportUnitOptions() {
  return [
    {
      value: "",
      label: REPORT_UNIT_PLACEHOLDER,
    },
  ];
}

export function createInitialReportsDraft(
  state: ShellUrlState,
): ReportsDraftState {
  void state;

  return {
    reportUnit: "",
    chartType: "",
    chartMetric: "",
    chartGroup: "dept",
    conversionTemplateName: "",
    oppDepartment: "",
    oppFulfilment: "",
  };
}

export function createInitialSettingsDraft(): SettingsDraftState {
  return {
    statusBands: Object.fromEntries(
      STATUS_BAND_FIELDS.map((field) => [field.id, ""]),
    ) as SettingsDraftState["statusBands"],
    diagnostics: Object.fromEntries(
      INSIGHT_DIAGNOSTIC_FIELDS.map((field) => [field.id, ""]),
    ) as SettingsDraftState["diagnostics"],
  };
}
