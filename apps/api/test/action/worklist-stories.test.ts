/** am-worklist acceptance tests: US-2.4, 2.5, 2.6, 2.9-2.13, 2.19 on the am-factory synthetic data. */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import { PLANTED } from "../../../../scripts/action-mcp/synthetic.js";
import { runWorklist } from "../../src/action/worklist/jobs.js";
import { createReplySink } from "../../src/action/worklist/reply.js";
import {
  CARRIED_NOTICE,
  listText,
  replyHint,
} from "../../src/action/worklist/messages.js";
import { DEFAULT_REPLY_WORDS } from "../../src/action/worklist/settings-defs.js";
import {
  worklistDigestHtml,
  worklistDigestSection,
} from "../../src/action/worklist/digest-section.js";
import { digestContent, digestMail } from "../../src/action/review/digest.js";
import { ActionStore } from "../../src/action/ledger/store.js";
import { ist, setup, slmUser, TABLE, type Setup } from "./worklist-fixtures.js";

const SAT = "2026-11-28"; // data day Friday 27 Nov, complete in the synthetic data
const E = PLANTED.untouchedLeads; // SLM-E, syn-south: leads advised 21-27 Nov never called

const listOf = (s: Setup, slmKey: string, day: string) =>
  s.store.items(slmUser(slmKey), day);
/** SLM-E's items whose lead is one of the planted never-called leads (no synthetic call can verify them). */
async function planted(s: Setup, day = SAT) {
  const rows = await s.leads.leads({
    unitKeys: [E.unitKey],
    from: E.fromDay,
    to: E.toDay,
  });
  const ids = new Set(
    rows.filter((l) => l.slm === E.slm).map((l) => l.crmLeadId),
  );
  const out = (await listOf(s, E.slm, day)).filter((r) =>
    ids.has(r.item.crmLeadId),
  );
  expect(out.length).toBeGreaterThanOrEqual(3);
  return out;
}
/** Built and sent on Saturday at 10:30 IST. */
async function sentSaturday() {
  const s = setup(ist(SAT, "10:30"));
  await runWorklist(s.d);
  return s;
}

feature("am-worklist: the daily worklist", () => {
  story("US-2.4", "Build the worklist")
    .given(
      "a complete data day (synthetic, 27 Nov) and the unit switched on",
      () => setup(ist(SAT, "08:30")),
    )
    .when("the worklist job runs for each SLM", async (s) => ({
      report: await runWorklist(s.d),
      e: await listOf(s, E.slm, SAT),
      all: await Promise.all(
        ["A", "B", "C", "D", "E", "F"].map((k) => listOf(s, `SLM-${k}`, SAT)),
      ),
      leads: await s.leads.leads({
        unitKeys: ["syn-north", "syn-south"],
        from: "2026-08-01",
        to: "2026-11-27",
      }),
    }))
    .then(
      "every SLM's list keeps at most the cap (20) of open leads",
      ({ all, leads }) => {
        const byId = new Map(leads.map((l) => [l.crmLeadId, l]));
        for (const list of all) {
          expect(list.length).toBeLessThanOrEqual(20);
          for (const r of list)
            expect(byId.get(r.item.crmLeadId)!.outcome).toBe("Open");
        }
      },
    )
    .then(
      "each lead has no call and no note by the data day",
      ({ all, leads }) => {
        const byId = new Map(leads.map((l) => [l.crmLeadId, l]));
        for (const r of all.flat()) {
          expect(byId.get(r.item.crmLeadId)!.lastCallAt).toBeNull();
          expect(r.item.daysSinceContact).toBeNull();
        }
      },
    )
    .then(
      "the planted untouched leads are on SLM-E's list, ranked 1..n",
      ({ e }) => {
        expect(e.map((r) => r.item.rank)).toEqual(e.map((_, i) => i + 1));
        expect(e.every((r) => r.item.slmId === slmUser(E.slm))).toBe(true);
        const planted = e.filter(
          (r) => r.item.firstListedOn === SAT && r.item.status === "queued",
        );
        expect(planted.length).toBe(e.length);
      },
    )
    .then("nothing is sent before the worklist time", (_r, s) => {
      expect(s.sent).toEqual([]);
    });

  story("US-2.4", "Build the worklist")
    .given("a unit whose worklist switch is off (the default)", () => {
      const s = setup(ist(SAT, "10:30"));
      s.settings.overrides.delete("worklist.enabled");
      return s;
    })
    .when("the job runs", async (s) => ({ report: await runWorklist(s.d), s }))
    .then("it builds and sends nothing", ({ report }, s) => {
      expect(report.units["syn-south"]!.status).toBe("off");
      expect(s.sent).toEqual([]);
      expect(s.db.items(TABLE)).toEqual([]);
    });

  story("US-2.5", "Send the worklist")
    .given("built worklists", () => setup(ist(SAT, "08:30")))
    // am-worklist-ui: the send time's best practice is 10:30 (after the 09:45 refresh and the 10:00 feed check).
    .when("the worklist time (10:30) arrives", async (s) => {
      await runWorklist(s.d);
      s.clock.now = ist(SAT, "10:30");
      await runWorklist(s.d);
      return s;
    })
    .then(
      "each SLM receives the worklist template with the count, once",
      async (s) => {
        const lists = await Promise.all(
          ["A", "B", "C", "D", "E", "F"].map((k) => listOf(s, `SLM-${k}`, SAT)),
        );
        expect(s.sent).toHaveLength(lists.filter((l) => l.length).length);
        expect(s.sent.length).toBeGreaterThanOrEqual(5);
        for (const m of s.sent) {
          expect(m.template).toBe("daily_worklist");
          const list = await s.store.items(m.toUserId, SAT);
          expect(m.params).toEqual([String(list.length), ""]);
          expect(m.ref).toEqual({
            kind: "worklist",
            id: `${m.toUserId}~${SAT}`,
          });
        }
      },
    )
    .then(
      "after a tap, the list shows CRM ID, department, doctor, advised service and days since contact",
      async (s) => {
        const list = (await listOf(s, E.slm, SAT)).map((r) => r.item);
        expect(list.every((i) => i.status === "sent" && i.sentAt)).toBe(true);
        const text = listText(list, replyHint(DEFAULT_REPLY_WORDS));
        const first = text.split("\n")[0]!;
        expect(first).toMatch(
          /^1\. CRM LD-\d{5} \| [^|]+ \| [^|]+ \| (Surgery|MM) \| never contacted$/,
        );
        expect(text).toContain("Reply with the lead number and done");
      },
    )
    .then(
      "a second wake the same day sends nothing more and changes nothing",
      async (s) => {
        const before = JSON.stringify(s.db.items(TABLE));
        const sent = s.sent.length;
        s.clock.now = ist(SAT, "11:30");
        await runWorklist(s.d);
        expect(s.sent).toHaveLength(sent);
        expect(JSON.stringify(s.db.items(TABLE))).toBe(before);
      },
    );

  story("US-2.6", "No patient identity in staff messages")
    .given(
      "a day of worklists sent, a done not verified and an escalation",
      async () => {
        const s = await sentSaturday();
        const e = await planted(s);
        await createReplySink(
          s.store,
          () => s.clock.now,
        )({
          fromUserId: slmUser(E.slm),
          itemId: e[0]!.item.id,
          code: "done",
          rawText: "1 done",
          at: s.clock.now.toISOString(),
        });
        s.clock.now = ist("2026-11-30", "10:30");
        await runWorklist(s.d);
        return s;
      },
    )
    .when("every message and list is composed", async (s) => ({
      messages: s.sent,
      lists: await Promise.all(
        s.sent.map(async (m) =>
          listText(
            (await s.store.items(m.toUserId, SAT)).map((r) => r.item),
            replyHint(DEFAULT_REPLY_WORDS),
          ),
        ),
      ),
      stored: s.db.items(TABLE),
    }))
    .then(
      "none contains a patient name, phone or UHID",
      ({ messages, lists, stored }) => {
        expect(messages.length).toBeGreaterThan(6);
        expect(findPatientIdentifiers(messages)).toEqual([]);
        expect(findPatientIdentifiers(lists)).toEqual([]);
        expect(findPatientIdentifiers(stored)).toEqual([]);
      },
    );
});

feature("am-worklist: verify and escalate", () => {
  story("US-2.9", "Verify against the CRM")
    .given("a worklist item sent on Saturday", sentSaturday)
    .when(
      "the next complete data day shows a call on that lead after the item was sent",
      async (s) => {
        const item = (await listOf(s, E.slm, SAT))[0]!.item;
        s.leads.touch(item.crmLeadId, `${SAT} 15:10:00`);
        s.clock.now = ist("2026-11-29", "10:30");
        const report = await runWorklist(s.d);
        return { report, after: await s.store.item(item.id) };
      },
    )
    .then("the item is marked verified", ({ after, report }) => {
      expect(after!.item.status).toBe("verified");
      expect(after!.item.verifiedOn).toBe(SAT);
      expect(report.units["syn-south"]!.verified).toBeGreaterThanOrEqual(1);
    });

  story("US-2.9", "Verify against the CRM")
    .given("a worklist item sent on Saturday at 10:30", sentSaturday)
    .when(
      "the only call on the lead came before the list was sent",
      async (s) => {
        const item = (await planted(s))[0]!.item;
        s.leads.touch(item.crmLeadId, `${SAT} 09:00:00`);
        s.clock.now = ist("2026-11-29", "10:30");
        await runWorklist(s.d);
        return s.store.item(item.id);
      },
    )
    .then("it is not verified", (after) => {
      expect(after!.item.status).toBe("sent");
    });

  story("US-2.10", "Done without proof")
    .given("an item the SLM marked done on Saturday", async () => {
      const s = await sentSaturday();
      const item = (await planted(s))[2]!.item;
      const r = await createReplySink(
        s.store,
        () => s.clock.now,
      )({
        fromUserId: slmUser(E.slm),
        itemId: item.id,
        code: "done",
        rawText: "3 done",
        at: s.clock.now.toISOString(),
      });
      expect(r.ok).toBe(true);
      return { s, item };
    })
    .when(
      "the next complete data day shows no call or note",
      async ({ s, item }) => {
        s.clock.now = ist("2026-11-29", "10:30"); // Sunday: verified, no new list
        await runWorklist(s.d);
        await runWorklist(s.d);
        s.clock.now = ist("2026-11-30", "10:30"); // Monday's list
        await runWorklist(s.d);
        return { s, item };
      },
    )
    .then(
      "the item is marked not verified and the SLM is told once",
      async ({ s, item }) => {
        expect((await s.store.item(item.id))!.item.status).toBe("not_verified");
        const told = s.sent.filter(
          (m) => m.template === "verification_request",
        );
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({
          toUserId: slmUser(E.slm),
          params: [
            item.crmLeadId,
            expect.stringContaining("back on your list"),
          ],
        });
      },
    )
    .then("the lead returns to the list, first", async ({ s, item }) => {
      const monday = await listOf(s, E.slm, "2026-11-30");
      expect(monday[0]!.item.crmLeadId).toBe(item.crmLeadId);
    });

  story("US-2.11", "Escalate at 48 hours")
    .given(
      "a lead first sent on Saturday 10:30 and never touched",
      sentSaturday,
    )
    .when("the escalation job runs 48 hours later", async (s) => {
      s.clock.now = ist("2026-11-29", "10:30");
      const sunday = await runWorklist(s.d);
      s.clock.now = ist("2026-11-30", "10:30");
      const monday = await runWorklist(s.d);
      const section = await worklistDigestSection(
        { db: s.db, table: TABLE },
        { role: "unit-head", unitKeys: ["syn-south"] },
        "2026-12-01",
      );
      return { s, sunday, monday, section };
    })
    .then("nothing escalates before 48 hours", ({ sunday }) => {
      expect(sunday.units["syn-south"]!.escalated).toBe(0);
    })
    .then(
      "it appears in the Unit Head's digest with the SLM's name",
      async ({ s, monday, section }) => {
        expect(monday.units["syn-south"]!.escalated).toBeGreaterThan(0);
        const first = (await planted(s))[0]!.item;
        const row = section!.untouched.find(
          (u) => u.crmLeadId === first.crmLeadId,
        );
        expect(row).toMatchObject({
          slmName: E.slm,
          firstListedOn: SAT,
          unitKey: "syn-south",
        });
        expect(row!.hours).toBeGreaterThanOrEqual(48);
        expect(worklistDigestHtml(section!, (u) => u)).toContain(
          `on ${E.slm}'s list since ${SAT}`,
        );
      },
    );

  story("US-2.12", "Backlog review")
    .given(
      "an SLM with more qualifying leads than the backlog threshold (set to 10)",
      () => {
        const s = setup(ist(SAT, "10:30"));
        s.settings.overrides.set("worklist.backlog_threshold", 10);
        return s;
      },
    )
    .when("the worklist job runs on two days", async (s) => {
      await runWorklist(s.d);
      const first = await s.ledger.store.unitOpen("syn-south");
      s.clock.now = ist("2026-11-30", "10:30");
      await runWorklist(s.d);
      return { first, second: await s.ledger.store.unitOpen("syn-south") };
    })
    .then("one review action is raised for the Unit Head", ({ first }) => {
      const e = first.filter(
        (a) => a.type === "review" && a.target.key === E.slm,
      );
      expect(e).toHaveLength(1);
      expect(e[0]).toMatchObject({
        raisedBy: "system:worklist",
        ownerId: "u-uh-south",
        status: "proposed",
        target: { kind: "slm", key: E.slm },
        source: { rule: "worklist-backlog" },
      });
    })
    .then("no second one while it is open", ({ second }) => {
      expect(
        second.filter((a) => a.type === "review" && a.target.key === E.slm),
      ).toHaveLength(1);
    });

  story("US-2.13", "Incomplete data day")
    .given(
      "Saturday's list sent, and Sunday's data for syn-south incomplete",
      async () => {
        const s = await sentSaturday();
        const real = s.gate.fn;
        s.gate.fn = async (u, day) =>
          u === "syn-south" && day === "2026-11-29"
            ? {
                actionable: false,
                reason: "admission feed has no rows",
                kind: "incomplete",
              }
            : real(u, day);
        return s;
      },
    )
    .when("the worklist job runs on Monday", async (s) => {
      const reads = s.leads.reads;
      s.clock.now = ist("2026-11-30", "10:30");
      const report = await runWorklist(s.d);
      return { s, report, reads };
    })
    .then("no new ranking is made for that unit", async ({ s, report }) => {
      expect(report.units["syn-south"]!.built).toBe(0);
      expect(report.units["syn-south"]!.carried).toBe(3);
      expect(report.units["syn-north"]!.built).toBe(3);
      const mon = await listOf(s, E.slm, "2026-11-30");
      expect(mon.every((r) => r.carried)).toBe(true);
    })
    .then(
      "yesterday's unfinished items are sent again with a notice",
      async ({ s }) => {
        const sat = await listOf(s, E.slm, SAT);
        const mon = await listOf(s, E.slm, "2026-11-30");
        expect(mon.map((r) => r.item.crmLeadId)).toEqual(
          sat.map((r) => r.item.crmLeadId),
        );
        expect(mon.every((r) => r.item.firstListedOn === SAT)).toBe(true);
        const m = s.sent.find(
          (x) =>
            x.toUserId === slmUser(E.slm) && x.ref.id.endsWith("2026-11-30"),
        );
        expect(m!.params).toEqual([String(mon.length), CARRIED_NOTICE]);
      },
    )
    .then("re-running the job that day changes nothing", async ({ s }) => {
      const before = JSON.stringify(s.db.items(TABLE));
      const sent = s.sent.length;
      await runWorklist(s.d);
      expect(s.sent.length).toBe(sent);
      expect(JSON.stringify(s.db.items(TABLE))).toBe(before);
    });

  story("US-2.13", "Incomplete data day")
    .given("data for the day not checked yet at 10:30", async () => {
      const s = await sentSaturday();
      s.gate.fn = async () => ({
        actionable: false,
        reason: "no check yet",
        kind: "unchecked",
      });
      return s;
    })
    .when(
      "the job wakes before and after worklist.data_wait_until (12:00)",
      async (s) => {
        s.clock.now = ist("2026-11-30", "10:30");
        const early = await runWorklist(s.d);
        s.clock.now = ist("2026-11-30", "12:30");
        const late = await runWorklist(s.d);
        return { early, late };
      },
    )
    .then("it waits, then carries the unfinished list", ({ early, late }) => {
      expect(early.units["syn-south"]!.carried).toBe(0);
      expect(late.units["syn-south"]!.carried).toBe(3);
    });
});

feature("am-worklist: digest", () => {
  story("US-2.19", "Digest")
    .given(
      "Saturday's worklists, two replies and Monday's escalations",
      async () => {
        const s = await sentSaturday();
        const sink = createReplySink(s.store, () => s.clock.now);
        const e = await planted(s);
        await sink({
          fromUserId: slmUser(E.slm),
          itemId: e[0]!.item.id,
          code: "not_reachable",
          rawText: "1 nr",
          at: "",
        });
        await sink({
          fromUserId: slmUser(E.slm),
          itemId: e[1]!.item.id,
          code: "done",
          rawText: "2 done",
          at: "",
        });
        s.clock.now = ist("2026-11-30", "10:30");
        await runWorklist(s.d);
        return s;
      },
    )
    .when(
      "the 9:00 digest is built for the Unit Head on Sunday and an SLM",
      async (s) => {
        const deps = {
          store: new ActionStore(s.db, TABLE),
          db: s.db,
          table: TABLE,
        };
        const uh = await digestContent(
          deps,
          {
            userId: "u-uh-south",
            role: "unit-head",
            unitKeys: ["syn-south"],
            email: "uh@example.test",
            channel: "email",
          },
          "2026-11-29",
          0,
          async () => [],
        );
        const slm = await digestContent(
          deps,
          {
            userId: slmUser(E.slm),
            role: "slm",
            unitKeys: ["syn-south"],
            email: "slm@example.test",
            channel: "email",
          },
          "2026-11-29",
          0,
          async () => [],
        );
        const tuesday = await digestContent(
          deps,
          {
            userId: "u-uh-south",
            role: "unit-head",
            unitKeys: ["syn-south"],
            email: "uh@example.test",
            channel: "email",
          },
          "2026-12-01",
          0,
          async () => [],
        );
        return { uh: uh.content, slm: slm.content, tuesday: tuesday.content };
      },
    )
    .then("the Unit Head sees yesterday's completion by SLM", ({ uh }) => {
      const e = uh.worklist!.completion.find((c) => c.slmName === E.slm)!;
      expect(e).toMatchObject({ day: SAT, replied: 2, carried: false });
      expect(uh.worklist!.completion.map((c) => c.slmName).sort()).toEqual([
        "SLM-D",
        "SLM-E",
        "SLM-F",
      ]);
      const html = digestMail(
        uh,
        "uh@example.test",
        "2026-11-29",
        "https://cc.example.test",
      ).html;
      expect(html).toContain(`${E.slm}, syn-south: 2 of`);
    })
    .then(
      "and the leads untouched for 48 hours, with the SLM's name",
      ({ tuesday }) => {
        expect(tuesday.worklist!.untouched.length).toBeGreaterThan(0);
        expect(
          tuesday.worklist!.untouched.every((u) =>
            u.slmName.startsWith("SLM-"),
          ),
        ).toBe(true);
      },
    )
    .then("an SLM's own digest has no worklist section", ({ slm }) => {
      expect(slm.worklist).toBeUndefined();
    })
    .then("the digest carries no patient identity", ({ uh, tuesday }) => {
      expect(findPatientIdentifiers([uh, tuesday])).toEqual([]);
    });
});
