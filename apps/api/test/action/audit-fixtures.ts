/**
 * Fixtures for lane am-audit-rules: the real Ledger, SettingsService and WorklistStore on a memory table,
 * the locked record over the memory sink, a fake CRM adapter (am-crm-adapter builds the real one) that
 * keeps each lead's follow-up date and reads it back, and a fake journey book (am-journey-engine). Invented
 * ids and synthetic units only: no patient name, phone or UHID.
 */
import type {
  CrmAdapter,
  CrmChangeRequest,
  CrmChangeResult,
  LockedRecord,
  WorklistItem,
} from "../../src/action/contracts.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { Ledger } from "../../src/action/ledger/service.js";
import { SettingsService } from "../../src/action/settings/service.js";
import { checkScope } from "../../src/action/scope.js";
import { peopleFrom } from "../../src/action/detection/people.js";
import { WorklistStore } from "../../src/action/worklist/store.js";
import { itemId } from "../../src/action/worklist/keys.js";
import {
  lockedRecord,
  memoryLockedSink,
} from "../../src/action/audit/locked-record.js";
import { automaticWrites } from "../../src/action/audit/auto-writes.js";
import { PEOPLE } from "./detection-fixtures.js";

export const TABLE = "audit-test";
export const T0 = "2026-12-01T04:30:00.000Z";

/** A fake CRM: every change it accepts is "made", and a follow-up is read back from its own records. */
export function fakeCrm() {
  const calls: CrmChangeRequest[] = [];
  const followUps = new Map<string, string>();
  const tasks: {
    crmLeadId: string;
    toSlm: string;
    worklistItemId: string;
    due: string;
  }[] = [];
  const crm: CrmAdapter & {
    calls: CrmChangeRequest[];
    followUps: Map<string, string>;
    tasks: typeof tasks;
    readBacks: number;
    breakReadBack: boolean;
  } = {
    calls,
    followUps,
    tasks,
    readBacks: 0,
    breakReadBack: false,
    async preview() {
      throw new Error("automatic writes never preview");
    },
    async apply(r): Promise<CrmChangeResult> {
      if (!("type" in r)) throw new Error("person confirms are not used here");
      calls.push(structuredClone(r));
      if (r.type === "create_call_task") {
        tasks.push({
          crmLeadId: r.crmLeadId!,
          toSlm: r.fields.toSlm!,
          worklistItemId: r.fields.worklistItemId!,
          due: r.fields.due!,
        });
        return { status: "done", route: "api" };
      }
      if (r.type === "set_follow_up") {
        if (!crm.breakReadBack)
          followUps.set(r.crmLeadId!, r.fields.followUpOn!);
        crm.readBacks += 1;
        return followUps.get(r.crmLeadId!) === r.fields.followUpOn
          ? { status: "done", route: "api" }
          : {
              status: "mismatch",
              route: "api",
              ticketId: "T-1",
              reason: "read back differs",
            };
      }
      return { status: "done", route: "api" };
    },
  };
  return crm;
}

export function auditFixture(now = T0) {
  const clock = { ms: Date.parse(now) };
  const nowFn = () => new Date(clock.ms);
  const db = memoryDb();
  const sink = memoryLockedSink(nowFn);
  const notify = async () => ({ delivered: [], failed: [] });
  // The record reads its retention from the settings, and the settings write to the record.
  const lazy: LockedRecord = (e) => record(e);
  const settings = new SettingsService({
    db,
    table: TABLE,
    scopeCheck: checkScope,
    notify,
    processAdmins: async () => ["u-admin"],
    now: nowFn,
    lockedRecord: lazy,
  });
  const logs: Record<string, unknown>[] = [];
  const record = lockedRecord({ sink, settings });
  const people = peopleFrom(PEOPLE, "u-ceo");
  let n = 0;
  const ledger = new Ledger({
    db,
    table: TABLE,
    scopeCheck: checkScope,
    notify,
    directory: people,
    now: nowFn,
    newId: () => `act-${String(++n).padStart(3, "0")}`,
    lockedRecord: record,
  });
  const worklist = new WorklistStore(db, TABLE);
  const crm = fakeCrm();
  const approved = new Set<string>(["J-approved"]);
  const auto = automaticWrites({
    crm,
    settings,
    journeys: { isApproved: async (id) => approved.has(id) },
    worklistItem: async (id) => (await worklist.item(id))?.item ?? null,
    lockedRecord: record,
    now: nowFn,
    log: (e) => logs.push(e),
  });

  /** One item on an SLM's list (synthetic lead id). */
  async function listItem(over: Partial<WorklistItem> = {}) {
    const slmId = over.slmId ?? "u-slm-b";
    const day = over.day ?? "2026-12-01";
    const rank = over.rank ?? 1;
    const item: WorklistItem = {
      id: itemId(slmId, day, rank),
      slmId,
      unitKey: "syn-north",
      day,
      crmLeadId: "LD-00042",
      department: "Cardiology",
      doctor: "Doctor A",
      advisedService: null,
      daysSinceContact: 2,
      rank,
      status: "sent",
      firstListedOn: day,
      version: 1,
      ...over,
    };
    await worklist.putList(
      {
        unitKey: item.unitKey,
        slmId,
        slmName: "SLM-B",
        day,
        count: 1,
        qualifying: 1,
        carried: false,
        notice: null,
        sentAt: null,
        sendStatus: null,
      },
      [{ item, slmName: "SLM-B", carried: false }],
    );
    return item;
  }

  return {
    db,
    sink,
    settings,
    record,
    ledger,
    worklist,
    crm,
    approved,
    auto,
    logs,
    clock,
    now: nowFn,
    listItem,
  };
}
export type AuditFixture = ReturnType<typeof auditFixture>;
