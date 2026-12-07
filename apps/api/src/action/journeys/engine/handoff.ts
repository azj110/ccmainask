/**
 * A journey hand-off (lane am-journey-engine, US-3.16): the patient's lead goes to its SLM as a worklist item,
 * with the conversation so far, then the CRM call task is asked for through am-audit-rules' automatic writes
 * (`automaticWrites(...).handOff`, within the automatic-write limits; the CRM route defaults to manual, so in
 * production it makes a ticket and does not change OCTA).
 *
 * - The lead: the patient's latest advised lead in the unit (CRM lead id, SLM name, department, doctor), read
 *   on the server's cc_ai reader. The UHID is used only inside the SQL join; nothing else carries it.
 * - The item joins the SLM's list for today at a rank from 900 up (the daily list uses 1 to its cap), so the
 *   worklist's verification and escalation apply to it as to any item.
 * - The conversation is kept on the item's row and in the engine's hand-off record, numbers masked.
 * - The SLM is told through Notify (link and lead only).
 */
import type { Notify, WorklistItem } from "../../contracts.js";
import type { Db } from "../../../octa/platform/store.js";
import type { Runner } from "../../detection/measures.js";
import type { AutomaticWrites } from "../../audit/auto-writes.js";
import type { SlmPerson } from "../../worklist/jobs.js";
import { itemId, itemSk, listPk } from "../../worklist/keys.js";
import { istDay } from "../../settings/calendar.js";
import type { HandOffPort } from "./engine.js";

export interface LeadFacts {
  crmLeadId: string;
  slmName: string;
  department: string;
  doctor: string | null;
}
export type LeadLookup = (
  patientId: string,
  unitKey: string,
) => Promise<LeadFacts | null>;

const UNIT = /^[a-z0-9-]{1,40}$/;
const PID = /^[A-Za-z0-9/_-]{1,40}$/;

export function leadLookupSql(patientId: string, unitKey: string): string {
  if (!UNIT.test(unitKey)) throw new Error("unit key must be a known key");
  if (!PID.test(patientId)) throw new Error("patient id is not well formed");
  return `SELECT f.ticket_id::varchar AS crm_lead_id, f.slm, f.department_label AS department, f.doctor_label AS doctor
FROM cc_ai.lead_followup f
WHERE f.unit_key='${unitKey}' AND f.uhid='${patientId}' AND f.ticket_id IS NOT NULL AND f.slm IS NOT NULL
ORDER BY f.consult_date DESC LIMIT 1`;
}

export const sqlLeadLookup =
  (run: Runner): LeadLookup =>
  async (patientId, unitKey) => {
    const t = await run(leadLookupSql(patientId, unitKey));
    const r = t.rows[0];
    if (!r) return null;
    const col = (c: string) => {
      const v = r[t.columns.indexOf(c)];
      return v === null || v === undefined ? null : String(v).trim() || null;
    };
    const crmLeadId = col("crm_lead_id");
    const slmName = col("slm");
    return crmLeadId && slmName
      ? {
          crmLeadId,
          slmName,
          department: col("department") ?? "(unmapped)",
          doctor: col("doctor"),
        }
      : null;
  };

export interface HandOffDeps {
  db: Db;
  table: string;
  now: () => Date;
  lookup: LeadLookup;
  slms: () => Promise<readonly SlmPerson[]>;
  automatic: () => Promise<Pick<AutomaticWrites, "handOff">>;
  notify: Notify;
}

const FIRST_RANK = 900;

export function worklistHandOff(d: HandOffDeps): HandOffPort {
  return async (h) => {
    const lead = await d.lookup(h.patientId, h.unitKey);
    if (!lead)
      return {
        worklistItemId: null,
        slmId: null,
        crmStatus: null,
        note: "no CRM lead with an SLM for this patient in the unit",
      };
    const name = lead.slmName.trim().toLowerCase();
    const slm = (await d.slms()).find(
      (s) =>
        s.slmName.trim().toLowerCase() === name &&
        s.unitKeys.includes(h.unitKey),
    );
    if (!slm)
      return {
        worklistItemId: null,
        slmId: null,
        crmStatus: null,
        note: "the lead's SLM has no Command Center account",
      };
    const day = istDay(d.now());
    let item: WorklistItem | null = null;
    for (let rank = FIRST_RANK; rank <= 999 && !item; rank++) {
      const candidate: WorklistItem = {
        id: itemId(slm.userId, day, rank),
        slmId: slm.userId,
        unitKey: h.unitKey,
        day,
        crmLeadId: lead.crmLeadId,
        department: lead.department,
        doctor: lead.doctor,
        advisedService: null,
        daysSinceContact: null,
        rank,
        status: "queued",
        reason: h.urgent ? "Journey hand-off (urgent)" : "Journey hand-off",
        firstListedOn: day,
        version: 1,
      };
      const ok = await d.db.transact([
        {
          table: d.table,
          item: {
            pk: listPk(slm.userId),
            sk: itemSk(day, rank),
            entity: "worklist_item",
            version: 1,
            item: candidate,
            slmName: slm.slmName,
            carried: false,
            journey: { journeyId: h.journeyId, patientRef: h.ref },
            conversation: h.conversation,
          },
          ifNew: true,
        },
      ]);
      if (ok) item = candidate;
    }
    if (!item)
      return {
        worklistItemId: null,
        slmId: slm.userId,
        crmStatus: null,
        note: "the SLM's list for today is full",
      };
    try {
      await d.notify({
        kind: "worklist",
        toUserId: slm.userId,
        link: "/octa/ws/worklist",
        summary: `Journey hand-off${h.urgent ? " (urgent)" : ""}: lead CRM ${lead.crmLeadId}, ${lead.department}. The conversation is on your worklist.`,
      });
    } catch {
      // The item stands; the daily list shows it.
    }
    const crm = await (
      await d.automatic()
    ).handOff({
      journeyId: h.journeyId,
      unitKey: h.unitKey,
      crmLeadId: lead.crmLeadId,
      slmId: slm.userId,
      worklistItemId: item.id,
      due: h.due,
    });
    return {
      worklistItemId: item.id,
      slmId: slm.userId,
      crmStatus: crm.status,
      note: crm.reason ?? null,
    };
  };
}
