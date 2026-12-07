/**
 * The lead data the worklist reads (lane am-worklist): one row per advised lead, from the connector's cc_ai
 * daily tables, through the same read-only runner as detection (detection/measures.ts). Command Center's own
 * lead rules: `lead_outcome` from v_advice (Open, Converted, Lost, Not counted; aged out only while
 * cohort.ts switches it on), duplicates out, and the lead life (`worklist.max_lead_age_days`, LEAD_LIFE_DAYS).
 *
 * Selected: the CRM lead id (OCTA ticket id), unit, SLM name as the CRM holds it, department, doctor label,
 * advised service, dates of the last call and the last ticket note, follow-up date, estimate value and lead
 * probability. Never a UHID, patient name, phone or note text: the UHID is used only inside the join.
 */
import type { Runner, Table } from "../detection/measures.js";

export interface LeadRow {
  unitKey: string;
  /** The SLM the CRM assigns the lead to (users' `slmName`). */
  slm: string;
  crmLeadId: string;
  consultDate: string;
  department: string;
  doctor: string | null;
  advisedService: string | null;
  /** Open, Converted, Lost, Not counted, Aged out (v_advice lead_outcome). */
  outcome: string;
  /** IST timestamps "YYYY-MM-DD HH:MM:SS"; null when none. */
  lastCallAt: string | null;
  lastNoteAt: string | null;
  /** OCTA rescheduler's next follow-up (IST), when one is set and not completed. */
  followUpAt: string | null;
  estimateValue: number | null;
  /** OCTA lead probability as the CRM gives it (number or word); parsed by rank.ts. */
  probability: string | null;
}

export interface LeadQuery {
  unitKeys: readonly string[];
  /** Consult days in [from, to]. */
  from: string;
  to: string;
}

export interface LeadSource {
  leads(q: LeadQuery): Promise<LeadRow[]>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UNIT = /^[a-z0-9-]{1,40}$/;

export function leadsSql(q: LeadQuery): string {
  if (!DAY.test(q.from) || !DAY.test(q.to) || q.to < q.from)
    throw new Error("from and to must be days, from first");
  if (!q.unitKeys.length || !q.unitKeys.every((u) => UNIT.test(u)))
    throw new Error("unit keys must be known keys");
  const units = q.unitKeys.map((u) => `'${u}'`).join(",");
  const span = `unit_key IN (${units}) AND consult_date BETWEEN '${q.from}' AND '${q.to}'`;
  return `WITH a AS (SELECT unit_key, uhid, consult_date, department_label, MAX(advice_type) advice_type, MAX(estimate_value) estimate_value, MAX(lead_probability) lead_probability
  FROM cc_ai.advice WHERE admission_advised=1 AND is_duplicate=0 AND ${span} GROUP BY 1, 2, 3, 4),
n AS (SELECT ticket_id, MAX(note_at) last_note_at FROM cc_ai.lead_notes WHERE ${span} AND ticket_id IS NOT NULL AND note_at IS NOT NULL GROUP BY 1)
SELECT f.unit_key, f.slm, f.ticket_id::varchar AS crm_lead_id, f.consult_date, f.department_label AS department, f.doctor_label AS doctor,
  a.advice_type AS advised_service, f.lead_outcome AS outcome, f.last_call_at, n.last_note_at,
  CASE WHEN f.followup_completed=0 THEN f.next_followup_at END AS follow_up_at, a.estimate_value, a.lead_probability::varchar AS probability
FROM cc_ai.lead_followup f
LEFT JOIN a ON a.unit_key=f.unit_key AND a.uhid=f.uhid AND a.consult_date=f.consult_date AND a.department_label=f.department_label
LEFT JOIN n ON n.ticket_id=f.ticket_id
WHERE f.unit_key IN (${units}) AND f.consult_date BETWEEN '${q.from}' AND '${q.to}' AND f.ticket_id IS NOT NULL AND f.slm IS NOT NULL
ORDER BY 1, 2, 3`;
}

const text = (v: unknown) =>
  v === null || v === undefined || String(v).trim() === ""
    ? null
    : String(v).trim();
const num = (v: unknown) => {
  const t = text(v);
  if (t === null) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};
/** Redshift timestamps come back as "YYYY-MM-DD HH:MM:SS[.fff]" (IST here); dates as "YYYY-MM-DD". */
const stamp = (v: unknown) => {
  const t = text(v);
  return t ? t.replace("T", " ").slice(0, 19) : null;
};

export function parseLeads(t: Table): LeadRow[] {
  const at = (c: string) => t.columns.indexOf(c);
  const col = (r: unknown[], c: string) => (at(c) < 0 ? null : r[at(c)]);
  return t.rows.map((r) => ({
    unitKey: String(col(r, "unit_key")),
    slm: String(col(r, "slm") ?? "").trim(),
    crmLeadId: String(col(r, "crm_lead_id") ?? "").trim(),
    consultDate: String(col(r, "consult_date") ?? "").slice(0, 10),
    department: text(col(r, "department")) ?? "(unmapped)",
    doctor: text(col(r, "doctor")),
    advisedService: text(col(r, "advised_service")),
    outcome: text(col(r, "outcome")) ?? "Open",
    lastCallAt: stamp(col(r, "last_call_at")),
    lastNoteAt: stamp(col(r, "last_note_at")),
    followUpAt: stamp(col(r, "follow_up_at")),
    estimateValue: num(col(r, "estimate_value")),
    probability: text(col(r, "probability")),
  }));
}

/** The production source: the connector's Redshift runner (read-only). */
export const sqlLeadSource = (run: Runner): LeadSource => ({
  async leads(q) {
    return parseLeads(await run(leadsSql(q)));
  },
});

/** An IST "YYYY-MM-DD HH:MM:SS" (or a bare day, read as its start) as epoch milliseconds. */
export function istMs(ist: string): number {
  const s = ist.length === 10 ? `${ist} 00:00:00` : ist;
  return Date.parse(`${s.replace(" ", "T")}+05:30`);
}

/** The latest CRM touch (call or ticket note), IST; null when the lead was never touched. */
export const lastTouch = (l: LeadRow): string | null =>
  [l.lastCallAt, l.lastNoteAt]
    .filter((x): x is string => !!x)
    .sort()
    .at(-1) ?? null;
