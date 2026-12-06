/**
 * Action MCP synthetic dataset (lane am-factory, US-0.13).
 *
 * Deterministic: one seed, one fixed date window, no clock and no Math.random. Two invented units, 40
 * invented doctors, 6 invented SLMs and 90 days of OPD visits, admission advice (leads), calls, lead
 * notes and admissions, shaped like the cc_ai daily tables (`opd_visit`, `advice`, `admission`,
 * `lead_followup`, `lead_notes`, `data_status`), with the same column names where those exist.
 *
 * Nothing here is real. There are no names, phone numbers, ages or addresses: doctors are codes
 * (`DR-N07`), SLMs are codes (`SLM-A`), patients are synthetic UHIDs (`SYN000123`), and notes carry a
 * category code, never free text.
 *
 * Planted patterns (exported as `PLANTED` so tests know the truth):
 * - a leaking specialty: one specialty in one unit converts at about a third of its rate elsewhere;
 * - a lagging SLM: first call days late and fewer conversions;
 * - untouched leads: one SLM's recent leads have no call at all;
 * - a missing feed day: one unit and day with no admission rows.
 */

export const SYNTHETIC_SEED = 20261207;
/** Last day of the window (inclusive); the window is the 90 days ending here. */
export const SYNTHETIC_END_DAY = "2026-11-30";
export const SYNTHETIC_DAYS = 90;

export const SPECIALTIES = [
  "Cardiology",
  "Orthopaedics",
  "Neurology",
  "Gastroenterology",
  "General Surgery",
  "Urology",
  "Nephrology",
  "Medical Oncology",
] as const;
export type Specialty = (typeof SPECIALTIES)[number];

export interface SynUnit {
  unitKey: string;
  label: string;
  cluster: string;
}
export interface SynDoctor {
  doctorKey: string;
  unitKey: string;
  specialty: Specialty;
  slm: string;
}
export interface SynSlm {
  slmKey: string;
  unitKey: string;
}

/** cc_ai.opd_visit (subset). */
export interface OpdVisitRow {
  unit_key: string;
  visit_date: string;
  uhid: string;
  doctor_label: string;
  department_label: Specialty;
  payor_group: "CTI" | "Non-CTI";
  is_captured: 0 | 1;
}
export type LeadOutcome = "Converted" | "Lost" | "Open";
/** cc_ai.advice joined with lead_followup (subset): one row per advised lead. */
export interface AdviceRow {
  unit_key: string;
  consult_date: string;
  uhid: string;
  lead_id: string;
  doctor_label: string;
  department_label: Specialty;
  slm: string;
  admission_advised: 1;
  is_duplicate: 0;
  payor_group: "CTI" | "Non-CTI";
  lead_outcome: LeadOutcome;
  converted_date: string | null;
  first_call_date: string | null;
  last_activity_date: string | null;
}
/** cc_ai.octa_call (subset). */
export interface CallRow {
  unit_key: string;
  lead_id: string;
  slm: string;
  call_date: string;
  disposition: "connected" | "not_reachable" | "callback";
}
/** cc_ai.lead_notes (subset): a category code, never free text. */
export interface NoteRow {
  unit_key: string;
  lead_id: string;
  slm: string;
  note_date: string;
  category:
    | "callback_requested"
    | "cost_concern"
    | "thinking"
    | "other_hospital";
}
/** cc_ai.admission (subset). */
export interface AdmissionRow {
  unit_key: string;
  admission_date: string;
  uhid: string;
  encounter_no: string;
  department_label: Specialty;
  doctor_label: string;
  is_er: 0 | 1;
  lead_id: string | null;
}

export interface SyntheticData {
  seed: number;
  days: string[];
  units: SynUnit[];
  doctors: SynDoctor[];
  slms: SynSlm[];
  opd_visit: OpdVisitRow[];
  advice: AdviceRow[];
  octa_call: CallRow[];
  lead_notes: NoteRow[];
  admission: AdmissionRow[];
}

export const PLANTED = {
  leakingSpecialty: {
    unitKey: "syn-north",
    specialty: "Orthopaedics" as Specialty,
  },
  laggingSlm: { unitKey: "syn-north", slm: "SLM-B" },
  /** Leads advised on these days (inclusive) to this SLM get no call at all. */
  untouchedLeads: {
    unitKey: "syn-south",
    slm: "SLM-E",
    fromDay: "2026-11-21",
    toDay: "2026-11-27",
  },
  missingFeedDay: {
    unitKey: "syn-south",
    day: "2026-11-12",
    feed: "admission" as const,
  },
} as const;

/** mulberry32: small, fast, deterministic. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

const UNITS: SynUnit[] = [
  { unitKey: "syn-north", label: "Synthetic North", cluster: "syn-cluster" },
  { unitKey: "syn-south", label: "Synthetic South", cluster: "syn-cluster" },
];
const SLMS: SynSlm[] = [
  { slmKey: "SLM-A", unitKey: "syn-north" },
  { slmKey: "SLM-B", unitKey: "syn-north" },
  { slmKey: "SLM-C", unitKey: "syn-north" },
  { slmKey: "SLM-D", unitKey: "syn-south" },
  { slmKey: "SLM-E", unitKey: "syn-south" },
  { slmKey: "SLM-F", unitKey: "syn-south" },
];
const NOTE_CATEGORIES: NoteRow["category"][] = [
  "callback_requested",
  "cost_concern",
  "thinking",
  "other_hospital",
];

/** Base chance an advised lead converts, before the planted patterns. */
const BASE_CONVERSION = 0.45;
/** Share of a unit's OPD visits advised admission each day. */
const ADVICE_SHARE = 0.1;

export function makeSynthetic(seed: number = SYNTHETIC_SEED): SyntheticData {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const between = (lo: number, hi: number) =>
    lo + Math.floor(r() * (hi - lo + 1));

  const days = Array.from({ length: SYNTHETIC_DAYS }, (_, i) =>
    addDays(SYNTHETIC_END_DAY, i - SYNTHETIC_DAYS + 1),
  );
  const end = SYNTHETIC_END_DAY;

  const doctors: SynDoctor[] = [];
  for (const unit of UNITS) {
    const prefix = unit.unitKey === "syn-north" ? "N" : "S";
    const unitSlms = SLMS.filter((s) => s.unitKey === unit.unitKey);
    for (let i = 0; i < 20; i++) {
      doctors.push({
        doctorKey: `DR-${prefix}${String(i + 1).padStart(2, "0")}`,
        unitKey: unit.unitKey,
        specialty: SPECIALTIES[i % SPECIALTIES.length]!,
        slm: unitSlms[i % unitSlms.length]!.slmKey,
      });
    }
  }

  const opd_visit: OpdVisitRow[] = [];
  const advice: AdviceRow[] = [];
  const octa_call: CallRow[] = [];
  const lead_notes: NoteRow[] = [];
  const admission: AdmissionRow[] = [];
  let patient = 0;
  let leadSeq = 0;
  let encounter = 0;
  const uhid = () => `SYN${String(++patient).padStart(6, "0")}`;

  for (const day of days) {
    const sunday = new Date(`${day}T00:00:00Z`).getUTCDay() === 0;
    // OPD visits first; then each unit's advised visits are a fixed share of its day (so feed volumes
    // are steady and only the planted gaps look incomplete).
    const today: { doc: SynDoctor; row: OpdVisitRow }[] = [];
    for (const doc of doctors) {
      const visits = sunday ? between(2, 5) : between(4, 10);
      for (let v = 0; v < visits; v++) {
        const row: OpdVisitRow = {
          unit_key: doc.unitKey,
          visit_date: day,
          uhid: uhid(),
          doctor_label: doc.doctorKey,
          department_label: doc.specialty,
          payor_group: r() < 0.55 ? "CTI" : "Non-CTI",
          is_captured: r() < 0.93 ? 1 : 0,
        };
        opd_visit.push(row);
        today.push({ doc, row });
      }
    }
    const advised = new Set<OpdVisitRow>();
    for (const unit of UNITS) {
      const pool = today.filter((t) => t.doc.unitKey === unit.unitKey);
      const k = Math.round(pool.length * ADVICE_SHARE);
      for (let i = 0; i < k; i++) {
        const j = i + Math.floor(r() * (pool.length - i));
        [pool[i], pool[j]] = [pool[j]!, pool[i]!];
        advised.add(pool[i]!.row);
      }
    }
    for (const { doc, row } of today) {
      if (!advised.has(row)) continue;
      const id = row.uhid;
      const payor_group = row.payor_group;
      const lead_id = `LD-${String(++leadSeq).padStart(5, "0")}`;
      const leaking =
        doc.unitKey === PLANTED.leakingSpecialty.unitKey &&
        doc.specialty === PLANTED.leakingSpecialty.specialty;
      const lagging = doc.slm === PLANTED.laggingSlm.slm;
      const untouched =
        doc.slm === PLANTED.untouchedLeads.slm &&
        day >= PLANTED.untouchedLeads.fromDay &&
        day <= PLANTED.untouchedLeads.toDay;

      // Calls: first call the same or next day; the lagging SLM 3-6 days late; untouched never.
      const calls: string[] = [];
      if (!untouched) {
        let c = addDays(day, lagging ? between(3, 6) : between(0, 1));
        const n = between(1, 4);
        for (let k = 0; k < n && c <= end; k++) {
          calls.push(c);
          c = addDays(c, between(2, 4));
        }
      }

      let p = BASE_CONVERSION;
      if (leaking) p *= 0.33;
      if (lagging) p *= 0.6;
      if (untouched) p = 0;
      let lead_outcome: LeadOutcome = "Open";
      let converted_date: string | null = null;
      if (r() < p) {
        const c = addDays(day, between(1, 20));
        if (c <= end) {
          lead_outcome = "Converted";
          converted_date = c;
        }
      }
      if (lead_outcome === "Open" && daysBetween(day, end) > 30 && r() < 0.7)
        lead_outcome = "Lost";

      for (const c of calls) {
        octa_call.push({
          unit_key: doc.unitKey,
          lead_id,
          slm: doc.slm,
          call_date: c,
          disposition: pick([
            "connected",
            "not_reachable",
            "callback",
          ] as const),
        });
        if (r() < 0.5)
          lead_notes.push({
            unit_key: doc.unitKey,
            lead_id,
            slm: doc.slm,
            note_date: c,
            category: pick(NOTE_CATEGORIES),
          });
      }
      const lastCall = calls.length ? calls[calls.length - 1]! : null;
      advice.push({
        unit_key: doc.unitKey,
        consult_date: day,
        uhid: id,
        lead_id,
        doctor_label: doc.doctorKey,
        department_label: doc.specialty,
        slm: doc.slm,
        admission_advised: 1,
        is_duplicate: 0,
        payor_group,
        lead_outcome,
        converted_date,
        first_call_date: calls[0] ?? null,
        last_activity_date:
          converted_date && (!lastCall || converted_date > lastCall)
            ? converted_date
            : lastCall,
      });
      if (converted_date)
        admission.push({
          unit_key: doc.unitKey,
          admission_date: converted_date,
          uhid: id,
          encounter_no: `ENC${String(++encounter).padStart(6, "0")}`,
          department_label: doc.specialty,
          doctor_label: doc.doctorKey,
          is_er: 0,
          lead_id,
        });
    }
    // Emergency admissions not tied to a lead: a steady base load.
    for (const unit of UNITS) {
      const n = between(6, 8);
      for (let k = 0; k < n; k++) {
        const doc = pick(doctors.filter((d) => d.unitKey === unit.unitKey));
        admission.push({
          unit_key: unit.unitKey,
          admission_date: day,
          uhid: uhid(),
          encounter_no: `ENC${String(++encounter).padStart(6, "0")}`,
          department_label: doc.specialty,
          doctor_label: doc.doctorKey,
          is_er: 1,
          lead_id: null,
        });
      }
    }
  }

  // The missing feed day: the admission feed for one unit and day never arrived.
  const miss = PLANTED.missingFeedDay;
  const keptAdmissions = admission.filter(
    (a) => !(a.unit_key === miss.unitKey && a.admission_date === miss.day),
  );

  return {
    seed,
    days,
    units: UNITS.map((u) => ({ ...u })),
    doctors,
    slms: SLMS.map((s) => ({ ...s })),
    opd_visit,
    advice,
    octa_call,
    lead_notes,
    admission: keptAdmissions,
  };
}

/** Rows each feed holds for a unit and day: the input the feed gate (am-feedgate) reads. */
export function feedRows(
  data: SyntheticData,
  unitKey: string,
  day: string,
): { opd: number; admission: number; advice: number; crm: number } {
  const count = <T>(rows: T[], f: (row: T) => boolean) =>
    rows.reduce((n, row) => n + (f(row) ? 1 : 0), 0);
  return {
    opd: count(
      data.opd_visit,
      (v) => v.unit_key === unitKey && v.visit_date === day,
    ),
    admission: count(
      data.admission,
      (a) => a.unit_key === unitKey && a.admission_date === day,
    ),
    advice: count(
      data.advice,
      (a) => a.unit_key === unitKey && a.consult_date === day,
    ),
    crm: count(
      data.octa_call,
      (c) => c.unit_key === unitKey && c.call_date === day,
    ),
  };
}

let cached: SyntheticData | null = null;
/** The dataset for the default seed, built once per process (tests must not mutate it). */
export function synthetic(): SyntheticData {
  cached ??= makeSynthetic(SYNTHETIC_SEED);
  return cached;
}
