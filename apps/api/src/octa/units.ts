// Single source of truth for CARE units, clusters and per-source identifiers.
// Identifiers verified against Redshift 2026-11-01 (docs/product_truth/metric_spec.md §4).
// Clusters: owner decision 2026-11-01 (docs/decisions/2026-11-01-owner-decisions.md).

// Two clusters (owner, 2026-12-05): Hyderabad, and every unit outside it.
export type ClusterKey = "hyderabad" | "outside-hyderabad";

export type UnitDef = {
  key: string;
  label: string;
  cluster: ClusterKey;
  /** care.opvisit.unitname (exact, compare with TRIM) */
  opvisit: string;
  /** care.admission_report.facility */
  admission: string;
  /** care.opd_captured_ultimate.location (compare case-insensitively) */
  captured: string;
  /** care.master."facility name"; null = feed absent for this unit */
  master: string | null;
  /** doc.unit (doctor master) */
  doc: string;
  /** arpd.unit */
  arpd: string;
  /** slmop.unitname; null = absent */
  slmop: string | null;
  /** erfootfall_new.location; null = ER feed absent */
  er: string | null;
  /** Conversion metrics roll this unit into another (COPC -> Banjara). */
  conversionInto?: string;
  /**
   * First day the unit is counted (owner decision 2026-12-04: match Power BI, which counts each unit
   * from its go-live). Rows before it are left out of every figure (data/specialty.ts withReportedRules).
   */
  goLive: string;
};

export const CLUSTERS: { key: ClusterKey; label: string }[] = [
  { key: "hyderabad", label: "Hyderabad" },
  { key: "outside-hyderabad", label: "Outside Hyderabad" },
];
/**
 * The four clusters before 2026-12-05. A Settings cluster assignment or a Cluster Head saved with one
 * of these is read as Outside Hyderabad, so nothing stored earlier stops validating.
 */
const LEGACY_CLUSTERS: Record<string, ClusterKey> = {
  "andhra-pradesh": "outside-hyderabad",
  odisha: "outside-hyderabad",
  central: "outside-hyderabad",
};
/** Each outside unit's cluster before 2026-12-05: Settings saved at that level still reach it. */
export const LEGACY_UNIT_CLUSTER: Record<string, string> = {
  "vizag-ramnagar": "andhra-pradesh",
  "vizag-healthcity": "andhra-pradesh",
  bhubaneswar: "odisha",
  raipur: "central",
  indore: "central",
};
export const canonicalCluster = <T>(key: T): T | ClusterKey =>
  typeof key === "string" && key in LEGACY_CLUSTERS
    ? LEGACY_CLUSTERS[key]!
    : key;

export const UNITS: UnitDef[] = [
  {
    key: "hitech",
    goLive: "2025-11-06",
    label: "Hitech City",
    cluster: "hyderabad",
    opvisit: "HITECH CITY",
    admission: "CARE Hospital Hi-Tech City",
    captured: "hitech",
    master: "CARE Hospital Hi-Tech City",
    doc: "HITECH",
    arpd: "Hi-Tech",
    slmop: null,
    er: "Hitech",
  },
  {
    key: "banjara",
    goLive: "2026-05-22",
    label: "Banjara Hills",
    cluster: "hyderabad",
    opvisit: "Banjara",
    admission: "CARE Hospital Banjara Hills",
    captured: "banjaraip",
    master: "CARE Hospital Banjara Hills",
    doc: "BANJARA",
    arpd: "banjara",
    slmop: "Banjara",
    er: null,
  },
  {
    key: "copc",
    goLive: "2026-05-22",
    label: "COPC Banjara",
    cluster: "hyderabad",
    opvisit: "COPC",
    admission: "CARE Hospital COPC",
    captured: "banjaracopc",
    master: "CARE Hospital COPC",
    doc: "BANJARA",
    arpd: "banjara",
    slmop: "COPC",
    er: null,
    conversionInto: "banjara",
  },
  {
    key: "nampally",
    goLive: "2025-12-01",
    label: "Nampally",
    cluster: "hyderabad",
    opvisit: "NAMPALLY",
    admission: "CARE Hospital,Nampally",
    captured: "nampally",
    master: "CARE Hospital Nampally",
    doc: "NAMPALLY",
    arpd: "Namapally",
    slmop: "NAMPALLY",
    er: "Nampally",
  },
  {
    key: "malakpet",
    goLive: "2026-05-29",
    label: "Malakpet",
    cluster: "hyderabad",
    opvisit: "MALAKPET",
    admission: "CARE Hospital Malakpet",
    captured: "malakpet",
    master: "CARE Hospital Malakpet",
    doc: "Malakpet",
    arpd: "Malakpet",
    slmop: "Malakpet",
    er: null,
  },
  {
    key: "musheerabad",
    goLive: "2026-05-28",
    label: "Musheerabad",
    cluster: "hyderabad",
    opvisit: "MSRD",
    admission: "CARE Hospital Musheerabad",
    captured: "musheerabad",
    master: "CARE Hospital Musheerabad",
    doc: "Musheerabad",
    arpd: "Musheerabad",
    slmop: "Musheerabad",
    er: null,
  },
  {
    key: "vizag-ramnagar",
    goLive: "2026-08-24",
    label: "Vizag Ramnagar",
    cluster: "outside-hyderabad",
    opvisit: "VISAKHA1",
    admission: "CARE Hospital Ramnagar-Vizag",
    captured: "vizag_ramnagar",
    master: "CARE Hospital Ramnagar-Vizag",
    doc: "Vizag",
    arpd: "Ramnagar",
    slmop: "Vizag Ramnagar",
    er: null,
  },
  {
    key: "vizag-healthcity",
    goLive: "2026-08-24",
    label: "Vizag Health City",
    cluster: "outside-hyderabad",
    opvisit: "VizagHC",
    admission: "CARE Hospital Healthcity-Vizag",
    captured: "vizag_healthcity",
    master: "CARE Hospital Healthcity-Vizag",
    doc: "Vizag",
    arpd: "Health City",
    slmop: "Vizag HealthCity",
    er: null,
  },
  {
    key: "bhubaneswar",
    goLive: "2026-08-29",
    label: "Bhubaneswar",
    cluster: "outside-hyderabad",
    opvisit: "BBSR2",
    admission: "CARE Hospital Bhubaneswar",
    captured: "care hospital bhubaneswar",
    master: "CARE Hospital Bhubaneswar",
    doc: "Bhubaneswar",
    arpd: "Bhubaneswar",
    slmop: "Bhubaneswar",
    er: null,
  },
  {
    key: "raipur",
    goLive: "2026-08-21",
    label: "Raipur",
    cluster: "outside-hyderabad",
    opvisit: "RAIPUR",
    admission: "Ramkrishna CARE Hospital-Raipur",
    captured: "ramkrishna care hospital-raipur",
    // Raipur's billing reached care.master on 2026-10-01 (owner request 2026-11-19 to map it).
    master: "Ramkrishna CARE Hospital-Raipur",
    doc: "Raipur",
    arpd: "Raipur",
    slmop: "Raipur",
    er: null,
  },
  {
    key: "indore",
    goLive: "2026-08-17",
    label: "Indore",
    cluster: "outside-hyderabad",
    opvisit: "CARECHL",
    admission: "CARE CHL Hospital-Indore",
    captured: "care chl hospital-indore",
    master: "CARE CHL Hospital-Indore",
    doc: "INDORE",
    arpd: "Indore",
    slmop: "Indore",
    er: null,
  },
];

export const UNIT_BY_KEY = new Map(UNITS.map((u) => [u.key, u]));

export function unitsInCluster(cluster: string): UnitDef[] {
  return UNITS.filter((u) => u.cluster === cluster);
}

/**
 * Owner decision 2026-12-03: two pairs are one hospital in the Unit filter, with a sub-filter for each
 * member (docs/combined-units-spec.md). The members stay real units everywhere in the data.
 * split: the member views count by where the patient was seen (data/split.ts), so they add up to Both.
 */
export type UnitGroup = {
  key: string;
  label: string;
  members: { key: string; label: string }[];
  split?: true;
  /**
   * One unit for access (owner 2026-12-09, Banjara Hills and Vizag): a user given either member has both, and Settings offers
   * the pair as one choice. See withLinkedUnits.
   */
  together?: true;
};
export const UNIT_GROUPS: UnitGroup[] = [
  {
    key: "banjara-hills",
    label: "Banjara Hills",
    members: [
      { key: "banjara", label: "Banjara Hills (IP)" },
      { key: "copc", label: "COPC" },
    ],
    split: true,
    together: true,
  },
  {
    key: "vizag",
    label: "Vizag",
    members: [
      { key: "vizag-healthcity", label: "Health City" },
      { key: "vizag-ramnagar", label: "Ramnagar" },
    ],
    together: true,
  },
];
export const UNIT_GROUP_BY_KEY = new Map(UNIT_GROUPS.map((g) => [g.key, g]));
export const groupOfUnit = (key: string) =>
  UNIT_GROUPS.find((g) => g.members.some((m) => m.key === key));

/**
 * A user's units with every `together` pair made whole (owner 2026-12-09: giving Banjara Hills gives
 * COPC too, and either Vizag hospital gives both). Order follows UNITS; keys that are not units are kept as they were, at the end.
 */
export function withLinkedUnits(keys: readonly string[]): string[] {
  const held = new Set(keys);
  for (const g of UNIT_GROUPS)
    if (g.together && g.members.some((m) => held.has(m.key)))
      for (const m of g.members) held.add(m.key);
  const known = UNITS.map((u) => u.key).filter((k) => held.has(k));
  return [...known, ...keys.filter((k) => !UNIT_BY_KEY.has(k))];
}
