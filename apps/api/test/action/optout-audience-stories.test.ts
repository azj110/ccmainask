/**
 * Lane am-optout-audience: US-3.1, 3.2, 3.11, 3.17, 3.26 as GIVEN / WHEN / THEN on synthetic data.
 * Every tool answer and every log line is checked with tests/action-mcp/pii.ts.
 */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import { checkScope } from "../../src/action/scope.js";
import {
  callLedgerTool,
  LedgerToolRefused,
} from "../../src/action/tools/dispatch.js";
import { toolsFor, listing } from "../../src/action/tools/defs.js";
import {
  ACTION_TOOL_BUDGET_BYTES,
  type Principal,
} from "../../src/action/contracts.js";
import {
  onPatientInbound,
  recordCallOptOut,
  OPT_OUT_KEYS,
  patientHash,
  type OptOutDeps,
} from "../../src/action/journeys/optout.js";
import {
  fakePatientChannel,
  type PatientMessage,
} from "../../src/action/journeys/journey-send.js";
import type { AudienceLead } from "../../src/action/journeys/audience.js";
import { JOURNEY_KEYS } from "../../src/action/journeys/settings-defs.js";
import {
  NOW,
  TABLE,
  UNIT_A,
  UNIT_B,
  lead,
  logsOf,
  pid,
  principal,
  senderIn,
  world,
  type World,
} from "./optout-audience-fixtures.js";

const call = (
  w: World,
  p: Principal,
  args: unknown,
  leads: AudienceLead[],
  live?: Parameters<World["deps"]>[1],
) => callLedgerTool("build_audience", args, p, w.deps(leads, live), checkScope);

/** An IST time `hours` before NOW, as the CRM gives it. */
const istAgo = (hours: number) =>
  new Date(Date.parse(NOW) - hours * 3_600_000 + 330 * 60_000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);

const clean = (v: unknown) => expect(findPatientIdentifiers(v)).toEqual([]);

const msg = (n: number, priority = 5, step = "s1"): PatientMessage => ({
  patientId: pid(n),
  content: { template: { name: "advice_reminder", params: ["Cardiology"] } },
  priority,
  ref: { journeyId: "j1", stepId: step },
});

function optDeps(w: World) {
  const { sender, channel } = senderIn(w);
  const removed: string[] = [];
  const deps: OptOutDeps = {
    register: w.register,
    settings: w.settings,
    now: w.now,
    removeFromJourneys: async (id) => {
      removed.push(id);
      return 2;
    },
    confirm: (id, text, key) => sender.confirmation(id, text, key),
  };
  return { deps, sender, channel, removed };
}

feature("am-optout-audience: audiences", () => {
  const leads = [
    lead(1),
    lead(2, { specialty: "Orthopaedics", caseMix: "Medical" }),
    lead(3, { unitKey: UNIT_B }),
    lead(4, { outcome: "Lost" }),
  ];

  story("US-3.1", "Build an audience")
    .given("a Unit Head of one unit, with leads in two units", () => world())
    .when("they define a cohort of open leads", async (w) =>
      logsOf(() => call(w, principal("unit-head"), { kind: "cohort" }, leads)),
    )
    .then(
      "the tool returns counts by unit, specialty and segment, limited to their unit",
      ({ result }) => {
        const a = result.result as Record<string, unknown>;
        expect(result.scope).toEqual([UNIT_A]);
        expect(a).toMatchObject({ status: "ok", qualifying: 2, included: 2 });
        expect(a.cells).toEqual([
          {
            unit: UNIT_A,
            specialty: "Cardiology",
            segment: "Surgical",
            patients: 1,
          },
          {
            unit: UNIT_A,
            specialty: "Orthopaedics",
            segment: "Medical",
            patients: 1,
          },
        ]);
        expect(a.byUnit).toEqual([{ unit: UNIT_A, patients: 2 }]);
      },
    )
    .then(
      "no patient name, phone or ID is in the answer or the logs",
      ({ result, lines }) => {
        clean(result.result);
        clean(lines);
        expect(JSON.stringify(result.result)).not.toContain("members");
      },
    );

  story("US-3.1", "Build an audience")
    .given("a Unit Head of one unit", () => world())
    .when("they ask for another unit", (w) =>
      call(
        w,
        principal("unit-head"),
        { kind: "cohort", units: [UNIT_B] },
        leads,
      ).catch((e: unknown) => e),
    )
    .then("the call is refused as out of scope", (e) => {
      expect(e).toBeInstanceOf(LedgerToolRefused);
      expect((e as LedgerToolRefused).code).toBe("out_of_scope");
    });

  story("US-3.1", "Build an audience")
    .given("an SLM", () => world())
    .when("they try to build an audience", (w) =>
      call(w, principal("slm"), { kind: "cohort" }, leads).catch(
        (e: unknown) => e,
      ),
    )
    .then(
      "the tool is not available to their role and not in their list",
      (e) => {
        expect((e as LedgerToolRefused).code).toBe("role_not_allowed");
        expect(toolsFor("slm").map((t) => t.name)).not.toContain(
          "build_audience",
        );
        const list = toolsFor("marketing").map(listing);
        expect(list.map((t) => t.name)).toContain("build_audience");
        expect(JSON.stringify(list).length).toBeLessThanOrEqual(
          ACTION_TOOL_BUDGET_BYTES,
        );
      },
    );

  story("US-3.1", "Build an audience")
    .given(
      "open leads, some touched and some consulted within the last day",
      () => world(),
    )
    .when("a Unit Head evaluates the untouched-lead trigger", (w) =>
      call(
        w,
        principal("unit-head"),
        {
          kind: "trigger",
          trigger: "untouched_lead",
          segmentBy: "lead_status",
        },
        [
          lead(1),
          lead(2, { lastNoteAt: "2026-11-28 10:00:00" }),
          lead(3, { consultDate: "2026-12-07" }),
          lead(4, { outcome: "Lost" }),
        ],
      ),
    )
    .then(
      "only open leads with no call or note after the set hours count",
      ({ result }) => {
        expect(result).toMatchObject({
          status: "ok",
          trigger: "untouched_lead",
          qualifying: 1,
          included: 1,
          cells: [
            {
              unit: UNIT_A,
              specialty: "Cardiology",
              segment: "Open",
              patients: 1,
            },
          ],
        });
      },
    );

  story("US-3.1", "Build an audience")
    .given("lost leads and open leads", () => world())
    .when("marketing evaluates the win-back trigger by payor group", (w) =>
      call(
        w,
        principal("marketing"),
        { kind: "trigger", trigger: "win_back", segmentBy: "payor_group" },
        [
          lead(1),
          lead(2, { outcome: "Lost" }),
          lead(3, { outcome: "Aged out", payorGroup: "Non-CTI" }),
        ],
      ),
    )
    .then(
      "only lost and aged-out patients count, by payor group",
      ({ result }) => {
        expect(result).toMatchObject({ qualifying: 2, included: 2 });
        const segs = (result as { cells: { segment: string }[] }).cells
          .map((c) => c.segment)
          .sort();
        expect(segs).toEqual(["CTI", "Non-CTI"]);
      },
    );
});

feature("am-optout-audience: exclusions", () => {
  async function setup() {
    const w = world();
    await w.register.record(pid(2), {
      action: "opt_out",
      source: "keyword",
      by: "patient",
    });
    const leads = [
      lead(1),
      lead(2), // opted out
      lead(3, { leadDisposition: "Do Not Disturb" }),
      lead(4, { lastCallAt: istAgo(47) }), // SLM called 47 hours ago
      lead(5, { lastNoteAt: istAgo(49) }), // a note 49 hours ago: not recent
      lead(6), // in a live journey
      lead(7), // converted on another lead
      lead(7, {
        specialty: "Orthopaedics",
        outcome: "Converted",
        consultDate: "2026-11-20",
      }),
      lead(8, { outcome: "Converted" }),
      lead(9, { callDisposition: "patient said DND" }),
    ];
    return { w, leads };
  }

  story("US-3.2", "Exclusions")
    .given(
      "an audience with converted, opted-out, do-not-disturb, recently contacted and live-journey patients",
      setup,
    )
    .when("it is built", ({ w, leads }) =>
      call(
        w,
        principal("unit-head"),
        { kind: "cohort" },
        leads,
        async (ids) => new Set(ids.filter((i) => i === pid(6))),
      ),
    )
    .then("each is left out and each count is reported", ({ result }) => {
      expect(result).toMatchObject({
        status: "ok",
        qualifying: 9,
        included: 2,
        excluded: {
          converted: 2,
          opted_out: 1,
          do_not_disturb: 2,
          slm_contacted_recently: 1,
          in_live_journey: 1,
        },
      });
      clean(result);
    });

  story("US-3.2", "Exclusions")
    .given(
      "the same audience with the live-journey switch off and a 0-hour contact window",
      setup,
    )
    .when("it is built", async ({ leads }) => {
      const off = world({
        [JOURNEY_KEYS.excludeLiveJourney]: "off",
        [JOURNEY_KEYS.recentContactHours]: 0,
      });
      await off.register.record(pid(2), {
        action: "opt_out",
        source: "keyword",
        by: "patient",
      });
      return call(
        off,
        principal("unit-head"),
        { kind: "cohort" },
        leads,
        async () => new Set([pid(6)]),
      );
    })
    .then(
      "those patients are kept and the answer says the switch is off",
      ({ result }) => {
        const r = result as {
          excluded: Record<string, number>;
          included: number;
          notes: string[];
        };
        expect(r.excluded.in_live_journey).toBe(0);
        expect(r.excluded.slm_contacted_recently).toBe(0);
        expect(r.included).toBe(4);
        expect(r.notes.join(" ")).toContain("setting off");
      },
    );

  story("US-3.2", "Exclusions")
    .given("a trigger evaluated each morning", setup)
    .when("the untouched-lead trigger is evaluated", ({ w, leads }) =>
      call(
        w,
        principal("unit-head"),
        { kind: "trigger", trigger: "untouched_lead" },
        leads,
      ),
    )
    .then("the same exclusions apply and are counted", ({ result }) => {
      const r = result as { excluded: Record<string, number> };
      expect(r.excluded.converted).toBe(2);
      expect(r.excluded.opted_out).toBe(1);
      expect(r.excluded.do_not_disturb).toBe(2);
    });
});

feature("am-optout-audience: phone numbers stay out", () => {
  story("US-3.11", "Phone numbers stay out")
    .given("a journey message for a patient", () => world())
    .when("the server calls OCTA's WhatsApp integration", async (w) => {
      const { sender, channel } = senderIn(w);
      const { result, lines } = await logsOf(() => sender.send(msg(1)));
      return { result, lines, channel };
    })
    .then(
      "it passes only the patient ID and the content",
      ({ result, channel }) => {
        expect(result).toBe("sent");
        expect(channel.sent).toHaveLength(1);
        const r = channel.sent[0] as unknown as Record<string, unknown>;
        expect(Object.keys(r).sort()).toEqual([
          "content",
          "patientId",
          "requestKey",
        ]);
        expect(r.patientId).toBe(pid(1));
        expect(findPatientIdentifiers(r.content)).toEqual([]);
      },
    )
    .then("no log line carries the patient ID or a number", ({ lines }) => {
      clean(lines);
    });

  story("US-3.11", "Phone numbers stay out")
    .given("a send OCTA refuses", () => world())
    .when("the server sends", async (w) => {
      const channel = fakePatientChannel(() => ({
        status: "failed",
        reasonCode: "no_number",
      }));
      const { sender } = senderIn(w, channel);
      return logsOf(() => sender.send(msg(1)));
    })
    .then("the failure is logged by reason only", ({ result, lines }) => {
      expect(result).toBe("failed");
      expect(lines.join("\n")).toContain("no_number");
      clean(lines);
    });
});

feature("am-optout-audience: opt-out", () => {
  story("US-3.17", "Opt-out")
    .given("a patient in journeys", () => world())
    .when("they reply with an opt-out keyword", async (w) => {
      const o = optDeps(w);
      const { result, lines } = await logsOf(() =>
        onPatientInbound(o.deps, { patientId: pid(1), text: "  Stop! " }),
      );
      return { w, o, result, lines };
    })
    .then(
      "they are removed from every journey and recorded in the register",
      async ({ w, o, result }) => {
        expect(result).toMatchObject({
          handled: true,
          action: "opt_out",
          changed: true,
          removedFrom: 2,
        });
        expect(o.removed).toEqual([pid(1)]);
        expect(await w.register.isOptedOut(pid(1))).toBe(true);
      },
    )
    .then("they are sent one confirmation", ({ o, result }) => {
      expect(result).toMatchObject({ confirmation: "sent" });
      expect(o.channel.sent).toHaveLength(1);
      const c = o.channel.sent[0] as {
        content: { text: string; template?: unknown };
      };
      expect(c.content.template).toBeUndefined();
      expect(c.content.text).toContain("START");
    })
    .then("the log holds no patient ID", ({ lines }) => clean(lines))
    .then("no journey messages them again", async ({ w, o }) => {
      const { sender, channel } = senderIn(w);
      expect(await sender.send(msg(1))).toBe("opted_out");
      expect(channel.sent).toHaveLength(0);
      // A repeat STOP changes nothing and sends no second confirmation.
      const again = await onPatientInbound(o.deps, {
        patientId: pid(1),
        text: "STOP",
      });
      expect(again).toMatchObject({
        handled: true,
        changed: false,
        confirmation: null,
      });
      expect(o.channel.sent).toHaveLength(1);
    });

  story("US-3.17", "Opt-out")
    .given(
      "a patient with a message waiting for tomorrow's share",
      async () => {
        const w = world({
          [JOURNEY_KEYS.dailyLimit]: 50,
          [JOURNEY_KEYS.patientSharePct]: 0,
        });
        const { sender, channel } = senderIn(w);
        expect(await sender.send(msg(1))).toBe("queued_limit");
        return { w, sender, channel };
      },
    )
    .when("they tap the opt-out button", async ({ w, sender }) => {
      const o = optDeps(w);
      await onPatientInbound(o.deps, { patientId: pid(1), buttonId: "STOP" });
      w.clock.now = new Date(Date.parse(NOW) + 86_400_000);
      return sender.drain();
    })
    .then("the waiting message is dropped, never sent", (r, { channel }) => {
      expect([...r.values()]).toEqual(["opted_out"]);
      expect(channel.sent).toHaveLength(0);
    });

  story("US-3.17", "Opt-out")
    .given("an opted-out patient", async () => {
      const w = world();
      await w.register.record(pid(1), {
        action: "opt_out",
        source: "keyword",
        by: "patient",
      });
      return w;
    })
    .when("a journey or a member of staff tries to opt them back in", (w) =>
      Promise.all([
        w.register.record(pid(1), {
          action: "opt_in",
          source: "call",
          by: "u-slm",
        }),
        w.register.record(pid(1), {
          action: "opt_in",
          source: "keyword",
          by: "journey:j1",
        }),
      ]),
    )
    .then("it is refused and they stay opted out", async (rs, w) => {
      for (const r of rs)
        expect(r).toEqual({ ok: false, reason: "opt_in_patient_only" });
      expect(await w.register.isOptedOut(pid(1))).toBe(true);
    });

  story("US-3.17", "Opt-out")
    .given("an opted-out patient", async () => {
      const w = world();
      await w.register.record(pid(1), {
        action: "opt_out",
        source: "keyword",
        by: "patient",
      });
      return w;
    })
    .when("the patient's own message says start", async (w) => {
      const o = optDeps(w);
      return {
        o,
        r: await onPatientInbound(o.deps, { patientId: pid(1), text: "start" }),
      };
    })
    .then(
      "they are opted back in, with one confirmation, and the register keeps both events",
      async ({ o, r }, w) => {
        expect(r).toMatchObject({
          handled: true,
          action: "opt_in",
          changed: true,
          removedFrom: 0,
          confirmation: "sent",
        });
        expect(o.removed).toEqual([]);
        expect(await w.register.isOptedOut(pid(1))).toBe(false);
        const h = await w.register.history(pid(1));
        expect(h.map((e) => e.action)).toEqual(["opt_out", "opt_in"]);
        // Keyed by a hash: the patient ID itself is not a key in the register.
        const keys = w.db.items(TABLE).map((i) => `${i.pk}|${i.sk}`);
        expect(keys.join(" ")).not.toContain(pid(1));
        expect(keys).toContain(`${OPT_OUT_KEYS.state}|${patientHash(pid(1))}`);
      },
    );

  story("US-3.17", "Opt-out")
    .given("a patient who told their SLM on a call", () => world())
    .when(
      "the SLM, a unit staff member and an SLM of another unit record it",
      async (w) => {
        const o = optDeps(w);
        const patient = { patientId: pid(1), unitKey: UNIT_A };
        return {
          slm: await recordCallOptOut(o.deps, principal("slm"), patient),
          staff: await recordCallOptOut(
            o.deps,
            principal("unit-staff"),
            patient,
          ),
          other: await recordCallOptOut(
            o.deps,
            principal("slm", [UNIT_B], "u-slm-b"),
            patient,
          ),
          o,
        };
      },
    )
    .then(
      "only the SLM of the unit records it, and the patient leaves every journey",
      async (r, w) => {
        expect(r.slm).toEqual({ ok: true, changed: true, removedFrom: 2 });
        expect(r.staff).toEqual({ ok: false, reason: "role_not_allowed" });
        expect(r.other).toEqual({ ok: false, reason: "out_of_scope" });
        expect(await w.register.isOptedOut(pid(1))).toBe(true);
        expect((await w.register.history(pid(1)))[0]).toMatchObject({
          source: "call",
          by: "u-slm",
        });
      },
    );

  story("US-3.17", "Opt-out")
    .given("a patient reply that only mentions stopping", () => world())
    .when("it is received", (w) =>
      onPatientInbound(optDeps(w).deps, {
        patientId: pid(1),
        text: "please stop the medicine?",
      }),
    )
    .then(
      "it is not an opt-out and is left for the journey engine",
      async (r, w) => {
        expect(r).toEqual({ handled: false });
        expect(await w.register.isOptedOut(pid(1))).toBe(false);
      },
    );
});

feature("am-optout-audience: messaging limit", () => {
  // Daily limit 50: staff keep 15 (30%), patients may start 5 (10%), other sends the rest.
  const LIMITS = {
    [JOURNEY_KEYS.dailyLimit]: 50,
    [JOURNEY_KEYS.patientSharePct]: 10,
  };

  story("US-3.26", "Messaging limit")
    .given("a patient share of 5 new conversations today", () => world(LIMITS))
    .when(
      "journeys queue 7 new conversations and 2 free-text replies",
      async (w) => {
        const { sender, channel } = senderIn(w);
        const out = [];
        for (let n = 1; n <= 7; n++) out.push(await sender.send(msg(n)));
        for (let n = 1; n <= 2; n++)
          out.push(
            await sender.send({
              ...msg(n),
              content: { text: "Thank you, the team will call you." },
            }),
          );
        return { out, channel, sender };
      },
    )
    .then(
      "5 are sent, 2 wait, and the free-text replies do not use the share",
      async ({ out, channel, sender }) => {
        expect(out.slice(0, 7)).toEqual([
          "sent",
          "sent",
          "sent",
          "sent",
          "sent",
          "queued_limit",
          "queued_limit",
        ]);
        expect(out.slice(7)).toEqual(["sent", "sent"]);
        expect(channel.sent).toHaveLength(7);
        expect(await sender.today()).toEqual({ used: 5, cap: 5, waiting: 2 });
      },
    );

  story("US-3.26", "Messaging limit")
    .given(
      "messages waiting past today's share, of priorities 5, 1 and 3",
      async () => {
        const w = world({
          [JOURNEY_KEYS.dailyLimit]: 50,
          [JOURNEY_KEYS.patientSharePct]: 4,
        });
        const { sender, channel } = senderIn(w);
        expect(await sender.send(msg(1))).toBe("sent");
        expect(await sender.send(msg(2))).toBe("sent");
        for (const [n, p] of [
          [3, 5],
          [4, 1],
          [5, 3],
        ] as const)
          expect(await sender.send(msg(n, p))).toBe("queued_limit");
        return { w, sender, channel };
      },
    )
    .when("the next day comes", async ({ w, sender }) => {
      w.clock.now = new Date(Date.parse(NOW) + 86_400_000);
      return sender.drain();
    })
    .then(
      "they go in priority order while the share lasts and the rest wait",
      (r, { channel }) => {
        expect(
          channel.sent
            .slice(2)
            .map((s) => (s as { patientId: string }).patientId),
        ).toEqual([pid(4), pid(5)]);
        expect([...r.values()]).toEqual(["sent", "sent"]);
      },
    );

  story("US-3.26", "Messaging limit")
    .given("a message that has waited longer than the set days", async () => {
      const w = world({
        [JOURNEY_KEYS.dailyLimit]: 50,
        [JOURNEY_KEYS.patientSharePct]: 0,
      });
      const { sender, channel } = senderIn(w);
      await sender.send(msg(1));
      return { w, sender, channel };
    })
    .when("the queue drains after that", async ({ w, sender }) => {
      w.clock.now = new Date(Date.parse(NOW) + 4 * 86_400_000);
      return sender.drain();
    })
    .then("it is dropped and counted as expired", (r, { channel }) => {
      expect([...r.values()]).toEqual(["expired"]);
      expect(channel.sent).toHaveLength(0);
    });

  story("US-3.26", "Messaging limit")
    .given(
      "the patient share is unused and staff have used none of theirs",
      () => world(LIMITS),
    )
    .when("other WhatsApp sends go out", async (w) => {
      const { sender } = senderIn(w);
      const { StaffStore } = await import(
        "../../src/action/notify/staff-store.js"
      );
      const staff = new StaffStore(w.db, TABLE, w.now);
      const inner = async () => {
        await staff.takeBudget("other", 50, 15);
        return { status: "sent" as const, messageId: "m" };
      };
      const guarded = sender.reservePatientShare(inner as never, () =>
        staff.budgetUsed("2026-12-07"),
      );
      const out = [];
      for (let n = 0; n < 32; n++)
        out.push((await guarded({ requestKey: `alert:${n}` } as never)).status);
      return out;
    })
    .then("they stop where the patient and staff shares start", (out) => {
      // 50 − 15 staff − 5 patient = 30 for other sends.
      expect(out.filter((s) => s === "sent")).toHaveLength(30);
      expect(out.slice(30)).toEqual(["refused", "refused"]);
    });
});
