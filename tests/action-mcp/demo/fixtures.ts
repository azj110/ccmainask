/**
 * Synthetic data only. The "real" names below are invented stand-ins for the owner's real-name list
 * (which is supplied at run time from a file outside git and never committed); the demo names are
 * invented too. No real unit, doctor, SLM, city, brand, patient name, phone or ID appears here.
 */
import type { DemoTable, RealNames } from "../../../apps/api/src/demo/leak.js";
import type { Snapshot } from "../../../apps/api/src/demo/snapshot.js";

export const SYN_CLUSTERS = [
  { key: "north", label: "North" },
  { key: "south", label: "South" },
];
export const SYN_UNITS = [
  { key: "d01", label: "Riverside General", cluster: "north" },
  { key: "d02", label: "Oakfield Medical", cluster: "north" },
  { key: "d03", label: "Lakeshore Hospital", cluster: "south" },
];
export const SYN_ENV: Record<string, string> = {
  CC_DEMO_MODE: "1",
  CC_DEMO_GROUP_NAME: "Meridian Health",
  CC_DEMO_UNITS: JSON.stringify(SYN_UNITS),
  CC_DEMO_CLUSTERS: JSON.stringify(SYN_CLUSTERS),
};

/** Stand-in for the real-name list (invented). */
export const SYN_REAL: RealNames = {
  group: ["Stellar Health Group"],
  brands: ["Stellarwell"],
  units: ["Zenith Point Hospital", "Harborvale Clinic", "Ridgeway Institute"],
  unitKeys: ["zenithpt", "harborvale", "ridgeway"],
  cities: ["Glenmoor", "Ashbridge"],
  doctors: ["Dr Quill Harrow", "Dr Odile Brandt"],
  slms: ["Bramwell", "Tamsin"],
};

const DOCTORS = ["Dr Ivo Marlow", "Dr Lena Ostrova", "Dr Pax Whitlow"];
const SLMS = ["Rosa", "Teodor"];

function visits(): unknown[][] {
  const rows: unknown[][] = [];
  const plan: [string, string, number][] = [
    ["d01", "2026-01", 40],
    ["d01", "2026-02", 35],
    ["d02", "2026-01", 25],
    ["d02", "2026-02", 30],
    ["d03", "2026-01", 15],
    ["d03", "2026-02", 18],
  ];
  let n = 0;
  for (const [unit, month, count] of plan)
    for (let i = 0; i < count; i += 1) {
      n += 1;
      const u = SYN_UNITS.find((x) => x.key === unit)!;
      rows.push([
        unit,
        u.label,
        u.cluster,
        `${month}-${String((i % 27) + 1).padStart(2, "0")}`,
        `P${String(n).padStart(11, "0")}`,
        DOCTORS[n % DOCTORS.length],
        n % 2 ? "Cardiology" : "Orthopaedics",
        n % 3 ? "CTI" : "Non-CTI",
        1,
      ]);
    }
  return rows;
}

export function synSnapshot(): Snapshot {
  const tables: DemoTable[] = [
    {
      table: "unit_map",
      columns: ["unit_key", "unit", "cluster", "conversion_unit_key"],
      rows: SYN_UNITS.map((u) => [u.key, u.label, u.cluster, u.key]),
    },
    {
      table: "opd_visit",
      columns: [
        "unit_key",
        "unit",
        "cluster",
        "visit_date",
        "uhid",
        "doctor",
        "specialty",
        "payor_group",
        "headline_eligible",
      ],
      rows: visits(),
    },
    {
      table: "advice",
      columns: [
        "unit_key",
        "consult_date",
        "uhid",
        "department",
        "doctor",
        "slm",
        "lead_outcome",
        "admission_advised",
        "is_duplicate",
      ],
      rows: Array.from({ length: 12 }, (_, i) => [
        SYN_UNITS[i % 3]!.key,
        `2026-0${(i % 2) + 1}-1${i % 9}`,
        `P${String(i + 1).padStart(11, "0")}`,
        "Cardiology",
        DOCTORS[i % 3],
        SLMS[i % 2],
        ["Converted", "Lost", "Open"][i % 3],
        1,
        0,
      ]),
    },
    {
      table: "lead_notes",
      columns: ["unit_key", "uhid", "slm", "source", "note_text"],
      rows: Array.from({ length: 6 }, (_, i) => [
        SYN_UNITS[i % 3]!.key,
        `P${String(i + 1).padStart(11, "0")}`,
        SLMS[i % 2],
        "synthetic note",
        [
          "Patient raised a cost concern; estimate shared.",
          "Wants a second opinion before deciding.",
          "Not reachable; will call again.",
        ][i % 3],
      ]),
    },
    {
      table: "slm_month",
      columns: ["unit_key", "slm", "month_start", "advised", "converted"],
      rows: SLMS.map((s, i) => ["d01", s, "2026-01-01", 10 + i, 4 + i]),
    },
  ];
  return {
    label: "synthetic snapshot 2026-02",
    tables,
    access: ["cc_ai", "cc_ai_m", "cc_demo_key", "ttd", "public"].map(
      (schema) => ({ schema, refused: true }),
    ),
    aliases: [
      ...DOCTORS.map((alias) => ({ kind: "doctor" as const, alias })),
      ...SLMS.map((alias) => ({ kind: "slm" as const, alias })),
    ],
    // Real monthly volumes (invented): none equals a demo figure, and the ranking differs.
    realVolumes: [
      { unit: "zenithpt", month: "2026-01", volume: 50 },
      { unit: "zenithpt", month: "2026-02", volume: 44 },
      { unit: "harborvale", month: "2026-01", volume: 20 },
      { unit: "harborvale", month: "2026-02", volume: 21 },
      { unit: "ridgeway", month: "2026-01", volume: 31 },
      { unit: "ridgeway", month: "2026-02", volume: 33 },
    ],
    realOf: { d01: "zenithpt", d02: "harborvale", d03: "ridgeway" },
    months: { from: "2026-01", to: "2026-02" },
    doctor: "Marlow",
  };
}
