/**
 * A fake OCTA for tests and the local dev server (lane am-crm-adapter). It holds lead records and can fail,
 * time out (with or without the change landing) and show a wrong value on read back. It counts every write
 * by ref, so a test can prove a change was made at most once. Synthetic ids only.
 */
import {
  OctaError,
  type OctaCrm,
  type OctaLeadRecord,
  type OctaWrite,
} from "./octa-api.js";

type Fault =
  | { kind: "failed" }
  /** The call times out; `landed` says whether OCTA made the change anyway. */
  | { kind: "timeout"; landed: boolean };

export class FakeOcta implements OctaCrm {
  readonly records = new Map<string, OctaLeadRecord>();
  /** Every write call, in order (including failed ones). */
  readonly calls: OctaWrite[] = [];
  /** Times each ref actually changed a record. */
  readonly applied = new Map<string, number>();
  private faults: Fault[] = [];
  private alwaysFail = false;
  private wrongReads = new Set<string>();
  private failLeads = new Set<string>();

  constructor(readonly route: "api" | "robot" = "api") {}

  /** Adds or replaces a lead. */
  lead(crmLeadId: string, slm: string, followUpOn: string | null = null) {
    this.records.set(crmLeadId, {
      crmLeadId,
      slm,
      followUpOn,
      noteRefs: [],
      taskRefs: [],
    });
    return this;
  }

  /** The next calls fail in this order. */
  failNext(...faults: Fault[]) {
    this.faults.push(...faults);
    return this;
  }
  /** Every write fails until `heal()`. */
  down() {
    this.alwaysFail = true;
    return this;
  }
  heal() {
    this.alwaysFail = false;
    this.failLeads.clear();
    return this;
  }
  /** Writes to this lead fail until `heal()`. */
  failLead(crmLeadId: string) {
    this.failLeads.add(crmLeadId);
    return this;
  }
  /** Read back of this lead shows a value other than the one written. */
  wrongReadBack(crmLeadId: string) {
    this.wrongReads.add(crmLeadId);
    return this;
  }

  /** How many times a ref changed a record. */
  timesApplied(ref: string): number {
    return this.applied.get(ref) ?? 0;
  }

  private apply(w: OctaWrite) {
    const r = this.records.get(w.crmLeadId);
    if (!r) throw new OctaError("not_found", "No such lead in OCTA.");
    // OCTA keeps the ref: the same ref twice changes nothing the second time.
    if (this.applied.has(w.ref)) return;
    this.applied.set(w.ref, 1);
    switch (w.type) {
      case "reassign_lead":
        this.records.set(w.crmLeadId, { ...r, slm: w.toSlm });
        break;
      case "set_follow_up":
        this.records.set(w.crmLeadId, { ...r, followUpOn: w.followUpOn });
        break;
      case "add_note":
        this.records.set(w.crmLeadId, {
          ...r,
          noteRefs: [...r.noteRefs, w.ref],
        });
        break;
      case "create_call_task":
        this.records.set(w.crmLeadId, {
          ...r,
          taskRefs: [...r.taskRefs, w.ref],
        });
        break;
    }
  }

  async write(w: OctaWrite): Promise<void> {
    this.calls.push(w);
    if (this.alwaysFail || this.failLeads.has(w.crmLeadId))
      throw new OctaError("failed", `OCTA ${this.route} refused the change.`);
    const f = this.faults.shift();
    if (f?.kind === "failed")
      throw new OctaError("failed", `OCTA ${this.route} refused the change.`);
    if (f?.kind === "timeout") {
      if (f.landed) this.apply(w);
      throw new OctaError("timeout", `OCTA ${this.route} timed out.`);
    }
    this.apply(w);
  }

  async read(crmLeadId: string): Promise<OctaLeadRecord | null> {
    const r = this.records.get(crmLeadId);
    if (!r) return null;
    return this.wrongReads.has(crmLeadId)
      ? {
          ...r,
          slm: `${r.slm}-other`,
          followUpOn: "1999-01-01",
          noteRefs: [],
          taskRefs: [],
        }
      : { ...r };
  }
}
