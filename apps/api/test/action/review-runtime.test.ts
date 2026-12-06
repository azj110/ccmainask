/**
 * The scheduled entry reaches lane am-review's jobs with the production wiring, on an in-memory table and a
 * fake mailer. cc_ai is not configured here, so the feed gate reports every day not actionable: the pack is
 * built from the ledger only and no warehouse is read.
 */
import { afterEach, beforeEach, expect } from "vitest";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { packPk } from "../../src/action/review/pack.js";
import { createScheduledEntry } from "../../src/octa/platform/scheduled-entry.js";
import { deps } from "../../src/octa/platform/store.js";
import type { Mail } from "../../src/octa/platform/smtp.js";
import { UNITS } from "../../src/octa/units.js";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";

const saved = { ...deps };
let db: ReturnType<typeof memoryDb>;
let sent: Mail[];
beforeEach(() => {
  db = memoryDb();
  sent = [];
  deps.db = db;
  deps.tables = { config: "cfg-test", auth: "auth-test" };
  deps.sendMail = async (m) => void sent.push(m);
  deps.appUrl = "https://cc.example.test";
});
afterEach(() => Object.assign(deps, saved));

const entry = createScheduledEntry({
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "cfg-test",
});

feature("am-review: scheduled jobs", () => {
  story("US-1.20", "Review pack")
    .given(
      "Monday 18:00 IST, no staff records and no cc_ai configuration",
      () => {
        deps.now = () => new Date("2026-12-07T12:30:00.000Z");
      },
    )
    .when("EventBridge sends the review-pack job", () =>
      entry({ octaScheduled: true, job: "review-pack" }),
    )
    .then(
      "every unit's pack is stored with its figures marked not available, and nothing is emailed",
      (r) => {
        expect(r).toMatchObject({
          job: "review-pack",
          outcome: "ran",
          built: UNITS.length,
          sent: 0,
        });
        const packs = db.items("cfg-test").filter((i) => i.sk === "PACK");
        expect(packs).toHaveLength(UNITS.length);
        const one = db
          .items("cfg-test")
          .find((i) => i.pk === packPk(UNITS[0]!.key, "2026-11-30"));
        expect((one!.pack as { bottleneck: unknown }).bottleneck).toBeNull();
        expect((one!.pack as { dataNote: string }).dataNote).toContain(
          "cc_ai is not configured",
        );
        expect(sent).toHaveLength(0);
      },
    );

  story("F-1.2", "Daily digest")
    .given("Tuesday 09:00 IST and no staff records", () => {
      deps.now = () => new Date("2026-12-08T03:30:00.000Z");
    })
    .when("EventBridge sends the digest job", () =>
      entry({ octaScheduled: true, job: "digest" }),
    )
    .then("it runs and sends nothing", (r) => {
      expect(r).toMatchObject({ job: "digest", outcome: "ran", sent: 0 });
      expect(sent).toHaveLength(0);
    });
});
