// Single source of truth for CARE units, clusters and per-source identifiers.
// Identifiers verified against Redshift 2026-11-01 (docs/product_truth/metric_spec.md §4).
// Clusters: owner decision 2026-11-01 (docs/decisions/2026-11-01-owner-decisions.md).

export type ClusterKey = "hyderabad" | "andhra-pradesh" | "odisha" | "central";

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
};

export const CLUSTERS: { key: ClusterKey; label: string }[] = [
  { key: "hyderabad", label: "Hyderabad" },
  { key: "andhra-pradesh", label: "Andhra Pradesh" },
  { key: "odisha", label: "Odisha" },
  { key: "central", label: "Central" },
];

export const UNITS: UnitDef[] = [
  {
    key: "hitech",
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
    label: "Vizag Ramnagar",
    cluster: "andhra-pradesh",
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
    label: "Vizag Health City",
    cluster: "andhra-pradesh",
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
    label: "Bhubaneswar",
    cluster: "odisha",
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
    label: "Raipur",
    cluster: "central",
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
    label: "Indore",
    cluster: "central",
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
