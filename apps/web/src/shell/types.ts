export type ShellView =
  | "overview"
  | "compliance"
  | "conversion"
  | "advised"
  | "pipeline"
  | "slm"
  | "doctor";

export type ScopeLevel = "group" | "cluster" | "unit" | "doctor";
export type PeriodKey = "MTD" | "QTD" | "YTD" | "CUSTOM";
export type PayorKey = "all" | "cti" | "non-cti";
export type CaseMixKey = "all" | "medical" | "surgical";
export type BasisKey = "advised" | "op";
export type DepartmentKey = "all" | "medicine" | "surgery" | "cardiology";
export type ServiceLineKey = "all" | "slm-alpha" | "slm-beta";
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
  from: string;
  to: string;
  payor: PayorKey;
  payorIds: string[];
  payorGroupIds: string[];
  caseMix: CaseMixKey;
  basis: BasisKey;
  department: DepartmentKey;
  serviceLine: ServiceLineKey;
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
  windowLabel: string;
  description: string;
};

export type ShellHistoryState = {
  backView: ShellView | null;
};
