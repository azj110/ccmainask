/** am-worklist unit tests: the ranking on fixtures, the reply sink, open items, the reads, keys, SQL, settings. */
import { describe, expect, it } from "vitest";
import {
  likelihood,
  qualifies,
  rankLeads,
  type RankSettings,
} from "../../src/action/worklist/rank.js";
import {
  leadsSql,
  parseLeads,
  type LeadRow,
} from "../../src/action/worklist/source.js";
import { itemId, parseItemId } from "../../src/action/worklist/keys.js";
import {
  WORKLIST_KEYS,
  WORKLIST_SETTING_DEFINITIONS,
} from "../../src/action/worklist/settings-defs.js";
import {
  checkAllowed,
  definitionFor,
} from "../../src/action/settings/definitions.js";
import { runWorklist } from "../../src/action/worklist/jobs.js";
import {
  cleanReason,
  createOpenItems,
  createReplySink,
} from "../../src/action/worklist/reply.js";
import { myWorklist, unitWorklist } from "../../src/action/worklist/read.js";
import type { Principal } from "../../src/action/contracts.js";
import { ist, setup, slmUser, TABLE } from "./worklist-fixtures.js";

const DAY = "2026-11-27";
const lead = (o: Partial<LeadRow> & { crmLeadId: string }): LeadRow => ({
  unitKey: "syn-north",
  slm: "SLM-A",
  consultDate: "2026-11-20",
  department: "Cardiology",
  doctor: "DR-N01",
  advisedService: "Surgery",
  outcome: "Open",
  lastCallAt: null,
  lastNoteAt: null,
  followUpAt: null,
  estimateValue: null,
  probability: null,
  ...o,
});
const S: RankSettings = {
  cap: 3,
  maxLeadAgeDays: 90,
  waitingFullDays: 14,
  weights: { value: 35, likelihood: 35, waiting: 20, overdue: 10 },
};

describe("ranking (US-2.4)", () => {
  it("keeps open, untouched or overdue leads within the lead life", () => {
    expect(qualifies(lead({ crmLeadId: "1" }), DAY, 90)).toBe(true);
    expect(
      qualifies(lead({ crmLeadId: "2", outcome: "Converted" }), DAY, 90),
    ).toBe(false);
    expect(qualifies(lead({ crmLeadId: "3", outcome: "Lost" }), DAY, 90)).toBe(
      false,
    );
    expect(
      qualifies(
        lead({ crmLeadId: "4", lastCallAt: "2026-11-21 10:00:00" }),
        DAY,
        90,
      ),
    ).toBe(false);
    expect(
      qualifies(
        lead({ crmLeadId: "5", lastNoteAt: "2026-11-21 10:00:00" }),
        DAY,
        90,
      ),
    ).toBe(false);
    expect(
      qualifies(
        lead({
          crmLeadId: "6",
          lastCallAt: "2026-11-21 10:00:00",
          followUpAt: "2026-11-26 09:00:00",
        }),
        DAY,
        90,
      ),
    ).toBe(true);
    expect(
      qualifies(lead({ crmLeadId: "7", consultDate: "2026-08-01" }), DAY, 90),
    ).toBe(false);
    expect(
      qualifies(lead({ crmLeadId: "8", consultDate: "2026-11-28" }), DAY, 90),
    ).toBe(false);
  });

  it("ranks by value and likelihood, caps, and is stable", () => {
    const leads = [
      lead({ crmLeadId: "A", estimateValue: 100_000, probability: "high" }),
      lead({ crmLeadId: "B", estimateValue: 50_000, probability: "low" }),
      lead({ crmLeadId: "C", estimateValue: 100_000, probability: "low" }),
      lead({ crmLeadId: "D", estimateValue: null, probability: null }),
      lead({ crmLeadId: "E", outcome: "Converted", estimateValue: 999_999 }),
    ];
    const r = rankLeads(leads, DAY, S);
    expect(r.qualifying).toBe(4);
    expect(r.ranked.map((x) => x.lead.crmLeadId)).toEqual(["A", "C", "B"]);
    expect(r.ranked.map((x) => x.rank)).toEqual([1, 2, 3]);
    expect(
      rankLeads([...leads].reverse(), DAY, S).ranked.map(
        (x) => x.lead.crmLeadId,
      ),
    ).toEqual(["A", "C", "B"]);
  });

  it("follows the weights: waiting only puts the longest-waiting first", () => {
    const leads = [
      lead({
        crmLeadId: "new",
        consultDate: "2026-11-26",
        estimateValue: 900_000,
      }),
      lead({ crmLeadId: "old", consultDate: "2026-11-10" }),
    ];
    const s = {
      ...S,
      weights: { value: 0, likelihood: 0, waiting: 1, overdue: 0 },
    };
    expect(rankLeads(leads, DAY, s).ranked[0]!.lead.crmLeadId).toBe("old");
    const v = {
      ...S,
      weights: { value: 1, likelihood: 0, waiting: 0, overdue: 0 },
    };
    expect(rankLeads(leads, DAY, v).ranked[0]!.lead.crmLeadId).toBe("new");
  });

  it("puts returned leads first (US-2.10), even when touched", () => {
    const leads = [
      lead({ crmLeadId: "top", estimateValue: 100_000, probability: "high" }),
      lead({ crmLeadId: "back", lastCallAt: "2026-11-25 10:00:00" }),
    ];
    const r = rankLeads(leads, DAY, S, new Set(["back"]));
    expect(r.ranked[0]).toMatchObject({ returned: true, daysSinceContact: 2 });
    expect(r.ranked[0]!.lead.crmLeadId).toBe("back");
  });

  it("reads lead probability as a number or a word", () => {
    expect(likelihood("80")).toBe(0.8);
    expect(likelihood("0.3")).toBe(0.3);
    expect(likelihood("High")).toBe(0.9);
    expect(likelihood("unknown")).toBeNull();
    expect(likelihood(null)).toBeNull();
  });
});

describe("lead SQL", () => {
  it("selects lead ids and aggregates, never a UHID, name or phone", () => {
    const sql = leadsSql({ unitKeys: ["hitech"], from: "2026-09-01", to: DAY });
    const select = sql.slice(
      sql.lastIndexOf("SELECT"),
      sql.indexOf("FROM cc_ai.lead_followup"),
    );
    expect(select).not.toMatch(/uhid|name|phone|mobile|note_text|comment/i);
    expect(() =>
      leadsSql({ unitKeys: ["x'; drop"], from: DAY, to: DAY }),
    ).toThrow();
    expect(() =>
      leadsSql({ unitKeys: ["hitech"], from: DAY, to: "2026-01-01" }),
    ).toThrow();
  });

  it("parses rows; blanks are null", () => {
    const [r] = parseLeads({
      columns: [
        "unit_key",
        "slm",
        "crm_lead_id",
        "consult_date",
        "department",
        "doctor",
        "advised_service",
        "outcome",
        "last_call_at",
        "last_note_at",
        "follow_up_at",
        "estimate_value",
        "probability",
      ],
      rows: [
        [
          "hitech",
          "SLM-A",
          "T1",
          "2026-11-20",
          "Cardiology",
          "",
          "Surgery",
          "Open",
          "2026-11-21T10:00:00.000",
          null,
          null,
          "125000",
          "",
        ],
      ],
    });
    expect(r).toMatchObject({
      crmLeadId: "T1",
      doctor: null,
      lastCallAt: "2026-11-21 10:00:00",
      estimateValue: 125000,
      probability: null,
    });
  });
});

describe("keys and settings", () => {
  it("item ids split back", () => {
    const id = itemId("u.slm-a", DAY, 7);
    expect(parseItemId(id)).toEqual({ slmId: "u.slm-a", day: DAY, rank: 7 });
    expect(parseItemId("x~y")).toBeNull();
    expect(parseItemId(`a~${DAY}~0`)).toBeNull();
  });

  it("every worklist setting is registered and its best practice is allowed", () => {
    expect(WORKLIST_SETTING_DEFINITIONS.length).toBeGreaterThanOrEqual(17);
    for (const def of WORKLIST_SETTING_DEFINITIONS) {
      expect(definitionFor(def.key)).toBe(def);
      expect(checkAllowed(def, def.bestPractice)).toBeNull();
    }
    // am-worklist-ui: 10:30, after the 09:45 refresh and the 10:00 feed check (owner decision pending).
    expect(definitionFor(WORKLIST_KEYS.sendTime)!.bestPractice).toBe("10:30");
    expect(definitionFor(WORKLIST_KEYS.cap)!.bestPractice).toBe(20);
    expect(definitionFor(WORKLIST_KEYS.backlogThreshold)!.bestPractice).toBe(
      100,
    );
    expect(definitionFor(WORKLIST_KEYS.escalationHours)!.bestPractice).toBe(48);
  });

  it("reply words are checked as words", () => {
    const def = definitionFor(WORKLIST_KEYS.replyWords("done"))!;
    expect(checkAllowed(def, "done, ho gaya, 1")).toBeNull();
    expect(checkAllowed(def, "")).not.toBeNull();
    expect(checkAllowed(def, "a;b")).not.toBeNull();
    expect(checkAllowed(def, 5)).not.toBeNull();
  });
});

async function sentList() {
  const s = setup(ist("2026-11-28", "10:30"));
  await runWorklist(s.d);
  const items = (await s.store.items(slmUser("SLM-E"), "2026-11-28")).map(
    (r) => r.item,
  );
  return { s, items, sink: createReplySink(s.store, () => s.clock.now) };
}
const reply = (o: {
  fromUserId: string;
  itemId: string;
  code: "done" | "lost" | "call_back" | "not_reachable";
  reason?: string;
  callbackOn?: string;
}) => ({
  rawText: "x",
  at: "2026-11-28T06:00:00.000Z",
  ...o,
});

describe("reply sink and open items", () => {
  it("records a code with its reason or date, and bumps the version", async () => {
    const { items, sink } = await sentList();
    const me = slmUser("SLM-E");
    const lost = await sink(
      reply({
        fromUserId: me,
        itemId: items[0]!.id,
        code: "lost",
        reason: "went elsewhere, call 9876543210",
      }),
    );
    expect(lost).toMatchObject({
      ok: true,
      result: { status: "replied", code: "lost", version: 3 },
    });
    expect(lost.ok && lost.result.reason).toBe("went elsewhere, call [number]");
    const cb = await sink(
      reply({
        fromUserId: me,
        itemId: items[1]!.id,
        code: "call_back",
        callbackOn: "2026-12-02",
      }),
    );
    expect(cb).toMatchObject({
      ok: true,
      result: { code: "call_back", callbackOn: "2026-12-02" },
    });
  });

  it("refuses with the reason", async () => {
    const { items, sink } = await sentList();
    const me = slmUser("SLM-E");
    expect(
      await sink(
        reply({
          fromUserId: slmUser("SLM-D"),
          itemId: items[0]!.id,
          code: "done",
        }),
      ),
    ).toMatchObject({
      ok: false,
      reason: "out_of_scope",
      code: "not_your_item",
    });
    expect(
      await sink(reply({ fromUserId: me, itemId: "nope", code: "done" })),
    ).toMatchObject({ ok: false, reason: "not_found" });
    expect(
      await sink(reply({ fromUserId: me, itemId: items[0]!.id, code: "lost" })),
    ).toMatchObject({ ok: false, code: "reason_required" });
    expect(
      await sink(
        reply({
          fromUserId: me,
          itemId: items[0]!.id,
          code: "call_back",
          callbackOn: "2026-11-01",
        }),
      ),
    ).toMatchObject({ ok: false, code: "callback_date_required" });
  });

  it("open items are the SLM's latest answerable items", async () => {
    const { s, items, sink } = await sentList();
    const me = slmUser("SLM-E");
    const open = createOpenItems(s.store, () => s.clock.now);
    expect((await open(me)).map((i) => i.id)).toEqual(items.map((i) => i.id));
    await sink(reply({ fromUserId: me, itemId: items[0]!.id, code: "done" }));
    expect((await open(me)).length).toBe(items.length);
    s.clock.now = ist("2026-11-29", "10:30");
    expect((await open(me)).length).toBe(items.length);
    expect(await open("u-nobody")).toEqual([]);
  });

  it("masks phone-like digits in a reason", () => {
    expect(cleanReason("  +91 98765 43210 said later  ")).toBe(
      "[number] said later",
    );
  });
});

const P = (
  userId: string,
  role: Principal["role"],
  unitKeys: string[],
): Principal => ({
  userId,
  role,
  unitKeys,
  seesRealPatientIds: false,
  channel: "email",
});

describe("workspace reads", () => {
  it("an SLM reads their own list; a Unit Head their unit; others are refused", async () => {
    const { s, items } = await sentList();
    const d = { db: s.db, table: TABLE, now: () => s.clock.now };
    const mine = await myWorklist(d, P(slmUser("SLM-E"), "slm", ["syn-south"]));
    expect(mine).toMatchObject({ ok: true, day: "2026-11-28", notice: null });
    expect(mine.ok && mine.items.map((i) => i.id)).toEqual(
      items.map((i) => i.id),
    );
    expect(mine.ok && mine.items[0]!.line).toMatch(/^1\. CRM /);
    const unit = await unitWorklist(
      d,
      P("u-uh-south", "unit-head", ["syn-south"]),
      "syn-south",
    );
    expect(unit.ok && unit.lists.map((l) => l.slmName).sort()).toEqual([
      "SLM-D",
      "SLM-E",
      "SLM-F",
    ]);
    expect(
      await unitWorklist(
        d,
        P("u-uh-north", "unit-head", ["syn-north"]),
        "syn-south",
      ),
    ).toMatchObject({ ok: false, reason: "out_of_scope" });
    expect(
      await unitWorklist(
        d,
        P(slmUser("SLM-E"), "slm", ["syn-south"]),
        "syn-south",
      ),
    ).toMatchObject({ ok: false, code: "role_not_allowed" });
    expect(
      await myWorklist(d, P("x", "slm", ["syn-south"]), "bad"),
    ).toMatchObject({ ok: false, code: "bad_day" });
  });
});
