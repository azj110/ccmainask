export type ShellView =
  | "overview"
  | "compliance"
  | "conversion"
  | "advised"
  | "pipeline"
  | "slm"
  | "reports"
  | "settings"
  | "doctor";

export type ScopeLevel = "group" | "cluster" | "unit" | "doctor";
export type PeriodKey = "MTD" | "QTD" | "YTD" | "CUSTOM";
export type PayorKey = "all" | "cti" | "non-cti";
export type CaseMixKey = "all" | "medical" | "surgical";
export type BasisKey = "advised" | "op";
export type ComparisonKey = "mom" | "qoq" | "yoy";
export type DatePresetKey =
  | "custom-range"
  | "today"
  | "yesterday"
  | "last-7-days"
  | "last-30-days"
  | "this-month"
  | "last-month"
  | "this-quarter"
  | "this-year";
export type DepartmentKey = "all";
export type RoutePayorKey =
  | "all"
  | "cash-self-pay"
  | "ehs"
  | "cghs"
  | "aarogyasri"
  | "tpa-star-health";
export type LeadAgeKey =
  | "all"
  | "0-1-day"
  | "2-7-days"
  | "8-14-days"
  | "14-days-1-month"
  | "more-than-1-month";
export type ChallengeKey =
  | "all"
  | "no-decision-yet"
  | "not-marked"
  | "surgery-date-set"
  | "awaiting-test-results"
  | "awaiting-tpa-approvals"
  | "under-mm";
export type ShellStatusTone =
  | "loading"
  | "empty"
  | "error"
  | "stale"
  | "not-connected"
  | "not-configured";

export type ShellScopeSelection = {
  scopeLevel: ScopeLevel;
  cluster: string | null;
  unit: string | null;
  doctor: string | null;
};

export type ShellUrlState = ShellScopeSelection & {
  view: ShellView;
  period: PeriodKey;
  comparison: ComparisonKey;
  datePreset: DatePresetKey;
  from: string;
  to: string;
  payor: PayorKey;
  payorIds: string[];
  payorGroupIds: string[];
  caseMix: CaseMixKey;
  basis: BasisKey;
  department: DepartmentKey;
  filterDoctor: string | null;
  filterPayor: RoutePayorKey;
  filterLeadAge: LeadAgeKey;
  filterChallenge: ChallengeKey;
};

export type ShellDoctor = {
  id: string;
  label: string;
  unitId: string;
};

export type ShellUnit = {
  id: string;
  label: string;
  clusterId: string;
  petEnabled: boolean;
  doctors: ShellDoctor[];
};

export type ShellCluster = {
  id: string;
  label: string;
  units: ShellUnit[];
};

export type ShellAuthority = {
  group: {
    id: string;
    label: string;
  };
  clusters: ShellCluster[];
};

export type ViewMeta = {
  title: string;
  crumb: string;
  description: string;
};

export type ShellHistoryState = {
  backView: ShellView | null;
  backState: ShellUrlState | null;
};
