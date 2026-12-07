/**
 * OCTA's CRM as the adapter sees it (lane am-crm-adapter). OCTA's API details (addresses, sign-in, rate limits)
 * are an outside dependency not yet known, so this is the interface only, plus the production stand-in that
 * says "not configured". The robot (am-rpa, later) implements the same interface. Ids, SLM names and dates
 * only: never a patient name, phone or UHID.
 */
import type { CrmChangeType } from "../contracts.js";

/** One write to one lead. `ref` is the adapter's id for the change: OCTA keeps it so a repeat is a no-op. */
export type OctaWrite =
  | { type: "reassign_lead"; crmLeadId: string; toSlm: string; ref: string }
  | {
      type: "set_follow_up";
      crmLeadId: string;
      followUpOn: string;
      ref: string;
    }
  | {
      type: "add_note";
      crmLeadId: string;
      note: string;
      outcome: string | null;
      ref: string;
    }
  | {
      type: "create_call_task";
      crmLeadId: string;
      slm: string;
      due: string;
      ref: string;
    };

/** A write without its ref (the adapter adds the change id). */
export type OctaWriteBody = OctaWrite extends infer W
  ? W extends OctaWrite
    ? Omit<W, "ref">
    : never
  : never;

/** A lead as OCTA shows it on read back. */
export interface OctaLeadRecord {
  crmLeadId: string;
  slm: string;
  followUpOn: string | null;
  /** Refs of the notes and call tasks on the lead (the adapter's change ids). */
  noteRefs: readonly string[];
  taskRefs: readonly string[];
}

export type OctaErrorKind =
  | "failed"
  | "timeout"
  | "not_configured"
  | "not_found";

export class OctaError extends Error {
  constructor(
    readonly kind: OctaErrorKind,
    message: string,
  ) {
    super(message);
  }
}

/** The API, or the robot: write one change, read one lead back. */
export interface OctaCrm {
  readonly route: "api" | "robot";
  write(w: OctaWrite, opts: { timeoutMs: number }): Promise<void>;
  read(crmLeadId: string): Promise<OctaLeadRecord | null>;
}

/** Whether a lead record shows the change. */
export function shows(w: OctaWrite, r: OctaLeadRecord | null): boolean {
  if (!r) return false;
  switch (w.type) {
    case "reassign_lead":
      return r.slm.trim().toLowerCase() === w.toSlm.trim().toLowerCase();
    case "set_follow_up":
      return r.followUpOn === w.followUpOn;
    case "add_note":
      return r.noteRefs.includes(w.ref);
    case "create_call_task":
      return r.taskRefs.includes(w.ref);
  }
}

/** Production until OCTA's API details arrive: every call fails as not configured, nothing is sent. */
export const notConfiguredOcta = (route: "api" | "robot"): OctaCrm => ({
  route,
  async write() {
    throw new OctaError(
      "not_configured",
      `The OCTA ${route === "api" ? "API" : "robot"} is not configured.`,
    );
  },
  async read() {
    throw new OctaError(
      "not_configured",
      `The OCTA ${route === "api" ? "API" : "robot"} is not configured.`,
    );
  },
});

/** The change types that write one lead (a transfer is many reassigns). */
export type LeadChangeType = Exclude<CrmChangeType, "transfer_pipeline">;
