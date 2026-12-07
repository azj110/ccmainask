/**
 * The patient side of the WhatsApp webhook (lane am-journey-engine). Staff replies keep going to the staff
 * handler first (am-staff-wa, and through it the worklist sink); only a message the staff handler does not take
 * is offered to the journeys, as a patient ID: the number is resolved to OCTA's patient ID by the patient
 * channel (OCTA keeps the number) and never stored, logged or passed on.
 */
import type { StaffInboundEvent } from "../../../octa/whatsapp/webhook.js";
import type { PatientInbound } from "../optout.js";

export type StaffInbound = (m: StaffInboundEvent) => Promise<boolean>;

export function chainPatientInbound(
  staff: StaffInbound | null,
  /** OCTA's patient ID for the sending number, or null when it is not a patient OCTA knows. */
  patientIdFor: (from: string) => Promise<string | null>,
  onInbound: (m: PatientInbound) => Promise<{ handled: boolean }>,
): StaffInbound {
  return async (m) => {
    if (staff && (await staff(m))) return true;
    const patientId = await patientIdFor(m.from);
    if (!patientId) return false;
    const r = await onInbound({
      patientId,
      ...(m.text !== undefined ? { text: m.text } : {}),
      ...(m.button !== undefined ? { buttonId: m.button } : {}),
      at: m.at,
    });
    return r.handled;
  };
}
