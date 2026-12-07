/**
 * The lead rows an audience is built from (lane am-optout-audience), read from the connector's cc_ai daily
 * tables through the same read-only runner as the worklist (worklist/source.ts) and detection.
 *
 * - Outcome: `lead_followup.lead_outcome`, Command Center's own rule (v_advice: Open, Converted, Lost,
 *   Aged out, Not counted), advised leads with duplicates out.
 * - SLM contact: the last call (`lead_followup.last_call_at`, from octa_call) and the last ticket note
 *   (`lead_notes.note_at`), the same reads am-worklist uses.
 * - Do not disturb: the CRM lead disposition and the last call disposition.
 * - Specialty, case mix, payor group and estimate: cc_ai.advice on unit, patient, consult date and specialty.
 *
 * The UHID is selected as the patient ID because the opt-out register and the engine key on it; it never
 * leaves the server (no tool answer, log line or page). Never a name, phone or note text.
 */
import type { Runner, Table } from "../detection/measures.js";
import type { AudienceLead } from "./audience.js";

export interface AudienceQuery {
  unitKeys: readonly string[];
  /** Consult days in [from, to]. */
  from: string;
  to: string;
}

export interface AudienceSource {
  leads(q: AudienceQuery): Promise<AudienceLead[]>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UNIT = /^[a-z0-9-]{1,40}$/;

export function audienceSql(q: AudienceQuery): string {
  if (!DAY.test(q.from) || !DAY.test(q.to) || q.to < q.from)
    throw new Error("from and to must be days, from first");
  if (!q.unitKeys.length || !q.unitKeys.every((u) => UNIT.test(u)))
    throw new Error("unit keys must be known keys");
  const units = q.unitKeys.map((u) => `'${u}'`).join(",");
  const span = `unit_key IN (${units}) AND consult_date BETWEEN '${q.from}' AND '${q.to}'`;
  return `WITH a AS (SELECT unit_key, uhid, consult_date, department_label, MAX(case_mix) case_mix, MAX(payor_group) payor_group, MAX(estimate_value) estimate_value
  FROM cc_ai.advice WHERE admission_advised=1 AND is_duplicate=0 AND ${span} GROUP BY 1, 2, 3, 4),
n AS (SELECT ticket_id, MAX(note_at) last_note_at FROM cc_ai.lead_notes WHERE ${span} AND ticket_id IS NOT NULL AND note_at IS NOT NULL GROUP BY 1)
SELECT f.uhid AS patient_id, f.unit_key, f.consult_date, f.department_label AS specialty, a.case_mix, a.payor_group,
  f.lead_outcome AS outcome, f.lead_disposition, f.last_call_disposition AS call_disposition, f.last_call_at, n.last_note_at, a.estimate_value
FROM cc_ai.lead_followup f
LEFT JOIN a ON a.unit_key=f.unit_key AND a.uhid=f.uhid AND a.consult_date=f.consult_date AND a.department_label=f.department_label
LEFT JOIN n ON n.ticket_id=f.ticket_id
WHERE f.unit_key IN (${units}) AND f.consult_date BETWEEN '${q.from}' AND '${q.to}' AND f.uhid IS NOT NULL
ORDER BY 2, 3`;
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
const stamp = (v: unknown) => {
  const t = text(v);
  return t ? t.replace("T", " ").slice(0, 19) : null;
};

export function parseAudienceLeads(t: Table): AudienceLead[] {
  const at = (c: string) => t.columns.indexOf(c);
  const col = (r: unknown[], c: string) => (at(c) < 0 ? null : r[at(c)]);
  return t.rows
    .map((r) => ({
      patientId: text(col(r, "patient_id")) ?? "",
      unitKey: String(col(r, "unit_key")),
      consultDate: String(col(r, "consult_date") ?? "").slice(0, 10),
      specialty: text(col(r, "specialty")) ?? "(unmapped)",
      caseMix: text(col(r, "case_mix")) ?? "Unclassified",
      payorGroup: text(col(r, "payor_group")) ?? "Non-CTI",
      outcome: text(col(r, "outcome")) ?? "Open",
      leadDisposition: text(col(r, "lead_disposition")),
      callDisposition: text(col(r, "call_disposition")),
      lastCallAt: stamp(col(r, "last_call_at")),
      lastNoteAt: stamp(col(r, "last_note_at")),
      estimateValue: num(col(r, "estimate_value")),
    }))
    .filter((l) => l.patientId !== "");
}

/** The production source: the server's read-only cc_ai runner. */
export const sqlAudienceSource = (run: Runner): AudienceSource => ({
  async leads(q) {
    return parseAudienceLeads(await run(audienceSql(q)));
  },
});
