/**
 * am-worklist-ui: the Flow 2.1 edge cases the worklist jobs lacked — the one not-opened reminder (14:00) and the
 * flag for an SLM silent for 2 working days — and the send time after the feed check. Synthetic data only
 * (am-factory's SLM-A..F as u-slm-a..f, leads LD-nnnnn).
 */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import { runWorklist } from "../../src/action/worklist/jobs.js";
import {
  REMINDER_NOTICE,
  reminderMessage,
} from "../../src/action/worklist/messages.js";
import {
  worklistDigestHtml,
  worklistDigestSection,
} from "../../src/action/worklist/digest-section.js";
import { createReplySink } from "../../src/action/worklist/reply.js";
import { definitionFor } from "../../src/action/settings/definitions.js";
import { WORKLIST_KEYS } from "../../src/action/worklist/settings-defs.js";
import { ist, setup, slmUser, TABLE, type Setup } from "./worklist-fixtures.js";

const SAT = "2026-11-28"; // data day Friday 27 Nov, complete in the synthetic data
const MON = "2026-11-30";
const TUE = "2026-12-01";

async function sentSaturday() {
  const s = setup(ist(SAT, "10:30"));
  await runWorklist(s.d);
  expect(s.sent.length).toBeGreaterThanOrEqual(5);
  s.sent.length = 0;
  return s;
}
const reminders = (s: Setup) =>
  s.sent.filter((m) => m.ref.id.endsWith("~remind"));

feature("am-worklist-ui: the worklist time after the data check", () => {
  story("US-2.5", "Send the worklist")
    .given("the worklist settings as shipped", () => null)
    .when("the send time is read", () => ({
      send: definitionFor(WORKLIST_KEYS.sendTime)!.bestPractice,
      reminder: definitionFor(WORKLIST_KEYS.reminderTime)!.bestPractice,
    }))
    .then(
      "lists go at 09:30 (PRD; owner decision 7 Dec 2026); the reminder at 14:00",
      (r) => {
        expect(r).toEqual({ send: "09:30", reminder: "14:00" });
      },
    );

  story("US-2.5", "Send the worklist")
    .given("built worklists on a complete data day", () =>
      setup(ist(SAT, "08:30")),
    )
    .when(
      "the 08:30 wake runs, then the 09:30 wake (the PRD's time)",
      async (s) => {
        await runWorklist(s.d);
        const early = s.sent.length;
        s.clock.now = ist(SAT, "09:30");
        await runWorklist(s.d);
        return { early, s };
      },
    )
    .then(
      "nothing is sent before 09:30, and the lists go at 09:30",
      ({ early, s }) => {
        expect(early).toBe(0);
        expect(s.sent.length).toBeGreaterThan(0);
      },
    );
});

feature("am-worklist-ui: the not-opened reminder (Flow 2.1)", () => {
  story("F-2.1", "The daily worklist")
    .given(
      "lists sent at 10:30; SLM-E opened theirs on the website",
      async () => {
        const s = await sentSaturday();
        await s.store.markOpened({
          slmId: slmUser("SLM-E"),
          day: SAT,
          at: ist(SAT, "11:00").toISOString(),
          via: "website",
        });
        return s;
      },
    )
    .when("the 14:30 wake runs, then the 15:30 wake", async (s) => {
      s.clock.now = ist(SAT, "13:30");
      await runWorklist(s.d);
      const early = s.sent.length;
      s.clock.now = ist(SAT, "14:30");
      const report = await runWorklist(s.d);
      const first = reminders(s).length;
      s.clock.now = ist(SAT, "15:30");
      await runWorklist(s.d);
      return { early, report, first };
    })
    .then("no reminder goes before the reminder time", ({ early }) => {
      expect(early).toBe(0);
    })
    .then(
      "every SLM with a sent, unopened, unanswered list is reminded once; SLM-E is not",
      async ({ report, first }, s) => {
        const sums = (
          await Promise.all(
            ["syn-north", "syn-south"].map((u) => s.store.summaries(u, SAT)),
          )
        )
          .flat()
          .filter((x) => x.sentAt && x.count);
        expect(first).toBe(sums.length - 1);
        expect(reminders(s)).toHaveLength(first);
        expect(reminders(s).map((m) => m.toUserId)).not.toContain(
          slmUser("SLM-E"),
        );
        const n = Object.values(report.units).reduce(
          (a, u) => a + u.reminded,
          0,
        );
        expect(n).toBe(first);
        for (const m of reminders(s)) {
          expect(m.template).toBe("daily_worklist");
          expect(m.params?.[1]).toBe(REMINDER_NOTICE);
          expect(findPatientIdentifiers(JSON.stringify(m))).toEqual([]);
        }
      },
    );

  story("F-2.1", "The daily worklist")
    .given("lists sent; an SLM answered one lead on WhatsApp", async () => {
      const s = await sentSaturday();
      const [rec] = await s.store.items(slmUser("SLM-B"), SAT);
      const sink = createReplySink(s.store, () => ist(SAT, "12:00"));
      const r = await sink({
        fromUserId: slmUser("SLM-B"),
        itemId: rec!.item.id,
        code: "not_reachable",
        rawText: "1 nr",
        at: ist(SAT, "12:00").toISOString(),
      });
      expect(r.ok).toBe(true);
      return s;
    })
    .when("the reminder time comes", async (s) => {
      s.clock.now = ist(SAT, "14:30");
      await runWorklist(s.d);
      return s;
    })
    .then(
      "the SLM who answered is not reminded (a reply opens the list)",
      async (s) => {
        expect(reminders(s).map((m) => m.toUserId)).not.toContain(
          slmUser("SLM-B"),
        );
        expect(await s.store.opened(slmUser("SLM-B"), SAT)).toMatchObject({
          via: "reply",
        });
      },
    );

  story("F-2.1", "The daily worklist")
    .given("the reminder switched off", async () => {
      const s = await sentSaturday();
      s.settings.overrides.set(WORKLIST_KEYS.reminder, "off");
      return s;
    })
    .when("the reminder time comes", async (s) => {
      s.clock.now = ist(SAT, "14:30");
      await runWorklist(s.d);
      return s;
    })
    .then("no reminder is sent", (s) => {
      expect(reminders(s)).toEqual([]);
    });

  story("US-2.6", "No patient identity in staff messages")
    .given("the reminder message", () => reminderMessage("u-slm-a", SAT, 12))
    .when("it is composed", (m) => JSON.stringify(m))
    .then("it carries a count and a notice, never a patient detail", (t) => {
      expect(findPatientIdentifiers(t)).toEqual([]);
      expect(t).toContain('"12"');
    });
});

/**
 * Lists sent Saturday and Monday (Sunday is not a working day); nobody opens or answers, and the CRM shows no
 * call or note on them (the synthetic calls are taken away, so nothing is verified either).
 */
async function twoSilentDays(opener?: string) {
  const s = setup(ist(SAT, "10:30"));
  const source = s.d.leads;
  s.d.leads = {
    leads: async (q) =>
      (await source.leads(q)).map((r) => ({
        ...r,
        lastCallAt: null,
        lastNoteAt: null,
      })),
  };
  await runWorklist(s.d);
  s.clock.now = ist(MON, "10:30");
  await runWorklist(s.d);
  if (opener)
    await s.store.markOpened({
      slmId: slmUser(opener),
      day: MON,
      at: ist(MON, "11:00").toISOString(),
      via: "whatsapp",
    });
  return s;
}

feature("am-worklist-ui: the SLM silent for 2 working days (Flow 2.1)", () => {
  story("F-2.1", "The daily worklist")
    .given(
      "two working days of sent lists nobody opened or answered, except SLM-E on Monday",
      () => twoSilentDays("SLM-E"),
    )
    .when("Tuesday's first wake runs (00:30), and again", async (s) => {
      s.clock.now = ist(TUE, "00:30");
      const report = await runWorklist(s.d);
      s.clock.now = ist(TUE, "01:30");
      const again = await runWorklist(s.d);
      return { report, again };
    })
    .then(
      "each silent SLM is flagged once, with the two list days; SLM-E is not",
      async ({ report, again }, s) => {
        const flags = (
          await Promise.all(
            ["syn-north", "syn-south"].map((u) => s.store.silentFlags(u, TUE)),
          )
        ).flat();
        expect(flags.length).toBeGreaterThanOrEqual(3);
        expect(flags.map((f) => f.slmId)).not.toContain(slmUser("SLM-E"));
        for (const f of flags) expect(f.listDays).toEqual([MON, SAT]);
        const n = Object.values(report.units).reduce((a, u) => a + u.silent, 0);
        expect(n).toBe(flags.length);
        expect(
          Object.values(again.units).reduce((a, u) => a + u.silent, 0),
        ).toBe(0);
      },
    )
    .then(
      "the Unit Head's digest names them, with staff names and days only",
      async (_r, s) => {
        const section = await worklistDigestSection(
          { db: s.db, table: TABLE },
          { role: "unit-head", unitKeys: ["syn-north"] },
          TUE,
        );
        expect(section?.silent?.length).toBeGreaterThanOrEqual(1);
        const html = worklistDigestHtml(section!, (k) => k);
        expect(html).toContain("SLMs not opening their worklist");
        expect(findPatientIdentifiers(html)).toEqual([]);
      },
    );

  story("F-2.1", "The daily worklist")
    .given("two silent working days, and the flag switched off", async () => {
      const s = await twoSilentDays();
      s.settings.overrides.set(WORKLIST_KEYS.silentFlag, "off");
      return s;
    })
    .when("Tuesday's first wake runs", async (s) => {
      s.clock.now = ist(TUE, "00:30");
      await runWorklist(s.d);
      return s;
    })
    .then("nobody is flagged", async (s) => {
      expect(await s.store.silentFlags("syn-north", TUE)).toEqual([]);
      expect(await s.store.silentFlags("syn-south", TUE)).toEqual([]);
    });

  story("F-2.1", "The daily worklist")
    .given("only one sent list so far", () => sentSaturday())
    .when("Monday's first wake runs", async (s) => {
      s.clock.now = ist(MON, "00:30");
      await runWorklist(s.d);
      return s;
    })
    .then("one silent day is not enough to flag anyone", async (s) => {
      expect(await s.store.silentFlags("syn-north", MON)).toEqual([]);
    });
});
