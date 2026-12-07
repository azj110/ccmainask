/**
 * The scheduled entry reaches lane am-staff-wa's quiet-hours flush with the production wiring, on an in-memory
 * table. Nothing reaches Meta: the queued message is for a person with no Command Center record, and the
 * WhatsApp master switch is off.
 */
import { afterEach, beforeEach, expect } from "vitest";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { StaffStore } from "../../src/action/notify/staff-store.js";
import { createScheduledEntry } from "../../src/octa/platform/scheduled-entry.js";
import { deps } from "../../src/octa/platform/store.js";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";

const saved = { ...deps };
let db: ReturnType<typeof memoryDb>;
beforeEach(async () => {
  db = memoryDb();
  deps.db = db;
  deps.tables = { config: "cfg-test", auth: "auth-test" };
  deps.sendMail = async () => {
    throw new Error("no mail in this test");
  };
  deps.now = () => new Date("2026-12-01T16:30:00.000Z");
  await new StaffStore(db, "cfg-test", deps.now).enqueue("staff:k1", {
    message: {
      toUserId: "u-synthetic",
      template: "reminder",
      params: ["A synthetic reminder", "syn-north", "2026-12-10"],
      ref: { kind: "action", id: "A-1" },
    },
    alsoEmail: true,
  });
});
afterEach(() => Object.assign(deps, saved));

const entry = createScheduledEntry({
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "cfg-test",
});

feature("am-staff-wa: scheduled flush", () => {
  story("US-2.17", "Quiet hours")
    .given("a message held at 22:00 IST", () => null)
    .when("EventBridge wakes the flush inside quiet hours", () =>
      entry({ octaScheduled: true, job: "staff-wa-flush" }),
    )
    .then("it keeps waiting", (r) =>
      expect(r).toMatchObject({
        job: "staff-wa-flush",
        flushed: 0,
        waiting: 1,
      }),
    );

  story("US-2.17", "Quiet hours")
    .given("a message held overnight", () => {
      deps.now = () => new Date("2026-12-02T04:00:00.000Z");
    })
    .when("EventBridge wakes the flush at 09:30 IST", () =>
      entry({ octaScheduled: true, job: "staff-wa-flush" }),
    )
    .then("the queue is emptied and the message is settled once", (r) => {
      expect(r).toMatchObject({ job: "staff-wa-flush", flushed: 1 });
      expect(
        db.items("cfg-test").filter((i) => i.pk === "STAFFWA#QUIET"),
      ).toHaveLength(0);
    });
});
