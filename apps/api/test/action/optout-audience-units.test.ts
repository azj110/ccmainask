/** Lane am-optout-audience: the pieces under the stories (SQL, parsing, settings, failure paths). */
import { describe, expect, it } from "vitest";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import {
  audienceSql,
  parseAudienceLeads,
} from "../../src/action/journeys/audience-source.js";
import { audienceFor } from "../../src/action/journeys/audience-tool.js";
import { audienceDefinitionSchema } from "../../src/action/journeys/audience.js";
import { JOURNEY_SETTING_DEFINITIONS } from "../../src/action/journeys/settings-defs.js";
import {
  checkAllowed,
  definitionFor,
} from "../../src/action/settings/definitions.js";
import { OptOutRegister } from "../../src/action/journeys/optout.js";
import { fakePatientChannel } from "../../src/action/journeys/patient-send.js";
import {
  TABLE,
  UNIT_A,
  lead,
  pid,
  senderIn,
  world,
} from "./optout-audience-fixtures.js";

const def = (o: Record<string, unknown> = {}) =>
  audienceDefinitionSchema.parse({ kind: "cohort", ...o });

describe("audience source", () => {
  it("reads only the asked units and dates, from Command Center's lead tables", () => {
    const sql = audienceSql({
      unitKeys: [UNIT_A],
      from: "2026-09-01",
      to: "2026-12-07",
    });
    expect(sql).toContain("cc_ai.lead_followup");
    expect(sql).toContain("is_duplicate=0");
    expect(sql).toContain(`f.unit_key IN ('${UNIT_A}')`);
    expect(sql).toContain("BETWEEN '2026-09-01' AND '2026-12-07'");
    expect(sql).not.toMatch(/phone|mobile|patient_name/i);
  });
  it("refuses a unit key or date that is not one", () => {
    expect(() =>
      audienceSql({
        unitKeys: ["x'; drop"],
        from: "2026-09-01",
        to: "2026-12-07",
      }),
    ).toThrow();
    expect(() =>
      audienceSql({ unitKeys: [UNIT_A], from: "2026-12-08", to: "2026-12-07" }),
    ).toThrow();
  });
  it("parses rows and drops a row with no patient", () => {
    const leads = parseAudienceLeads({
      columns: [
        "patient_id",
        "unit_key",
        "consult_date",
        "specialty",
        "case_mix",
        "payor_group",
        "outcome",
        "lead_disposition",
        "call_disposition",
        "last_call_at",
        "last_note_at",
        "estimate_value",
      ],
      rows: [
        [
          pid(1),
          UNIT_A,
          "2026-11-27",
          "Cardiology",
          "Surgical",
          "CTI",
          "Open",
          null,
          "DND",
          "2026-12-06T09:00:00",
          null,
          "125000",
        ],
        [
          null,
          UNIT_A,
          "2026-11-27",
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
        ],
      ],
    });
    expect(leads).toEqual([
      lead(1, {
        callDisposition: "DND",
        lastCallAt: "2026-12-06 09:00:00",
        estimateValue: 125000,
      }),
    ]);
  });
});

describe("audience build", () => {
  it("is unavailable, not guessed, when the lead data is not connected", async () => {
    const w = world();
    const r = await audienceFor(
      { db: w.db, table: TABLE, now: w.now, settings: w.settings },
      [UNIT_A],
      def(),
    );
    expect(r).toMatchObject({ ok: false, answer: { status: "unavailable" } });
  });
  it("is refused when the opt-out register cannot be read", async () => {
    const w = world();
    const broken = {
      ...w.db,
      query: async () => {
        throw new Error("down");
      },
    };
    const r = await audienceFor(
      {
        db: broken,
        table: TABLE,
        now: w.now,
        settings: w.settings,
        journeys: { source: { leads: async () => [lead(1)] } },
      },
      [UNIT_A],
      def(),
    );
    expect(r).toMatchObject({
      ok: false,
      answer: { reason: "The opt-out register could not be read." },
    });
  });
  it("defaults to the window setting and keeps members on the server", async () => {
    const w = world();
    const asked: { from: string; to: string }[] = [];
    const r = await audienceFor(
      {
        db: w.db,
        table: TABLE,
        now: w.now,
        settings: w.settings,
        journeys: {
          source: { leads: async (q) => (asked.push(q), [lead(1), lead(2)]) },
        },
      },
      [UNIT_A],
      def(),
    );
    expect(asked[0]).toMatchObject({ from: "2026-09-09", to: "2026-12-07" });
    expect(r.ok && r.members).toEqual([pid(1), pid(2)]);
    expect(findPatientIdentifiers(r.answer)).toEqual([]);
  });
  it("refuses a trigger with no trigger named", () => {
    expect(
      audienceDefinitionSchema.safeParse({ kind: "trigger" }).success,
    ).toBe(false);
  });
});

describe("settings", () => {
  it("registers every number, list and switch with an allowed best practice", () => {
    for (const d of JOURNEY_SETTING_DEFINITIONS) {
      expect(definitionFor(d.key), d.key).toBeDefined();
      expect(
        checkAllowed(definitionFor(d.key)!, d.bestPractice),
        d.key,
      ).toBeNull();
    }
  });
});

describe("opt-out register", () => {
  it("fails closed when a patient's state cannot be read", async () => {
    const w = world();
    const r = new OptOutRegister(
      {
        ...w.db,
        get: async () => {
          throw new Error("down");
        },
      },
      TABLE,
      w.now,
    );
    expect(await r.isOptedOut(pid(1))).toBe(true);
  });
  it("ignores a message older than the last change", async () => {
    const w = world();
    await w.register.record(pid(1), {
      action: "opt_out",
      source: "keyword",
      by: "patient",
      at: "2026-12-07T04:00:00.000Z",
    });
    const r = await w.register.record(pid(1), {
      action: "opt_in",
      source: "patient_message",
      by: "patient",
      at: "2026-12-07T03:00:00.000Z",
    });
    expect(r).toEqual({ ok: true, changed: false, state: "opted_out" });
  });
  it("never deletes: every change is a new row", async () => {
    const w = world();
    await w.register.record(pid(1), {
      action: "opt_out",
      source: "keyword",
      by: "patient",
    });
    w.clock.now = new Date(w.clock.now.getTime() + 60_000);
    await w.register.record(pid(1), {
      action: "opt_in",
      source: "patient_message",
      by: "patient",
    });
    w.clock.now = new Date(w.clock.now.getTime() + 60_000);
    await w.register.record(pid(1), {
      action: "opt_out",
      source: "button",
      by: "patient",
    });
    expect((await w.register.history(pid(1))).map((e) => e.source)).toEqual([
      "keyword",
      "patient_message",
      "button",
    ]);
  });
});

describe("patient sender", () => {
  it("never resends an uncertain send, and a retry is a duplicate", async () => {
    const w = world();
    const ch = fakePatientChannel(() => ({ status: "uncertain" }));
    const { sender } = senderIn(w, ch);
    const m = {
      patientId: pid(1),
      content: { template: { name: "t", params: [] } },
      priority: 1,
      ref: { journeyId: "j", stepId: "s" },
    };
    expect(await sender.send(m)).toBe("failed");
    expect(await sender.send(m)).toBe("duplicate");
    expect(ch.sent).toHaveLength(1);
  });
  it("two drains at once never send a message twice", async () => {
    const w = world({
      "staff_wa.daily_limit": 50,
      "journeys.patient_share_pct": 0,
    });
    const { sender, channel } = senderIn(w);
    for (let n = 1; n <= 3; n++)
      await sender.send({
        patientId: pid(n),
        content: { template: { name: "t", params: [] } },
        priority: 2,
        ref: { journeyId: "j", stepId: "s" },
      });
    w.settings.get = async (key: string) =>
      key === "journeys.patient_share_pct"
        ? { value: 90, version: 2 }
        : key === "staff_wa.daily_limit"
          ? { value: 50, version: 1 }
          : null;
    await Promise.all([sender.drain(), sender.drain()]);
    expect(channel.sent).toHaveLength(3);
    expect(
      new Set(channel.sent.map((s) => (s as { patientId: string }).patientId))
        .size,
    ).toBe(3);
  });
});
