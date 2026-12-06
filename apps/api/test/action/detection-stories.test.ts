/** am-detection acceptance tests: US-1.5, 1.6, 1.7, 1.9, 1.12, 1.13, 1.16 on the am-factory synthetic data. */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import { PLANTED } from "../../../../scripts/action-mcp/synthetic.js";
import { runDetect, readBacklog } from "../../src/action/jobs/detect.js";
import { runEscalate } from "../../src/action/jobs/escalate.js";
import { runVerify } from "../../src/action/jobs/verify.js";
import type { RaiseInput } from "../../src/action/ledger/types.js";
import {
  measureById,
  measureValue,
  sumRows,
} from "../../src/action/detection/measures.js";
import { principal, setDay, setup, TABLE } from "./detection-fixtures.js";

const ORTHO = PLANTED.leakingSpecialty;
const allActions = async (s: ReturnType<typeof setup>, unit: string) =>
  s.ledger.store.unitOpen(unit);

feature("am-detection: detection job", () => {
  story("US-1.5", "Detection proposes")
    .given("a complete data day for a unit (synthetic North, 30 Nov)", () =>
      setup("2026-12-01"),
    )
    .when("the detection job runs", async (s) => ({
      report: await runDetect(s.d),
      actions: await allActions(s, ORTHO.unitKey),
    }))
    .then(
      "the leaking specialty gets a proposal with its target, numbers, owner, target value and check date",
      ({ actions }) => {
        const a = actions.find(
          (x) =>
            x.target.key === ORTHO.specialty &&
            x.source?.rule === "admission-gap",
        );
        expect(a).toBeDefined();
        expect(a!).toMatchObject({
          status: "proposed",
          type: "performance",
          raisedBy: "system:detect",
          ownerId: "u-uh-north",
          unitKey: "syn-north",
          verification: "data",
          target: { kind: "specialty", key: "Orthopaedics" },
          metric: {
            measure: "surgical_advised_to_ip_pct",
            target: 80,
            measured: null,
          },
          dueDate: "2026-12-31",
          checkDate: "2026-12-31",
          source: { rule: "admission-gap", settingsVersion: 0 },
        });
        const ev = Object.fromEntries(
          a!.evidence.map((e) => [e.label, e.value]),
        );
        expect(ev.Window).toBe("2026-09-02 to 2026-11-30");
        expect(ev.Target).toBe("80%");
        const current = parseFloat(ev["Surgical advised-to-IP"]!);
        const peer = parseFloat(ev["Same specialty, other units"]!);
        expect(current).toBe(a!.metric!.baseline);
        // The planted leak: about a third of the same specialty elsewhere.
        expect(current).toBeLessThan(peer * 0.6);
      },
    )
    .then(
      "its first proposal is the leak, ranked by admissions at stake",
      ({ actions }) => {
        const perf = actions
          .filter((x) => x.type === "performance")
          .sort((x, y) => x.actionId.localeCompare(y.actionId));
        expect(perf[0]!.target.key).toBe(ORTHO.specialty);
      },
    )
    .then("nothing it wrote carries a patient identifier", (_r, s) => {
      expect(findPatientIdentifiers(s.db.items(TABLE))).toEqual([]);
    })
    .then(
      "compliance gaps become process actions for the Medical Director",
      ({ actions }) => {
        const p = actions.filter((x) => x.source?.rule === "compliance-gap");
        expect(p.length).toBeGreaterThan(0);
        expect(
          p.every((x) => x.type === "process" && x.ownerId === "u-md-north"),
        ).toBe(true);
      },
    );

  story("US-1.5", "Detection proposes")
    .given("a detection run already done today", async () => {
      const s = setup("2026-12-01");
      await runDetect(s.d);
      return { s, before: s.db.items(TABLE).length };
    })
    .when("the job runs again the same day", async ({ s }) => runDetect(s.d))
    .then("it writes nothing new", (report, { s, before }) => {
      expect(
        Object.values(report.units).every((u) => u.status === "already_ran"),
      ).toBe(true);
      expect(s.db.items(TABLE).length).toBe(before);
    });

  story("US-1.5", "Detection proposes")
    .given("an open proposal from yesterday's run", async () => {
      const s = setup("2026-11-30");
      await runDetect(s.d);
      const first = (await allActions(s, "syn-north")).length;
      setDay(s, "2026-12-01");
      return { s, first };
    })
    .when("today's run finds the same gaps", async ({ s }) => runDetect(s.d))
    .then("no open action is proposed twice", async (report, { s, first }) => {
      const u = report.units["syn-north"]!;
      expect(u.status).toBe("ran");
      const keys = (await allActions(s, "syn-north")).map(
        (a) => `${a.target.key}|${a.metric?.measure}`,
      );
      expect(new Set(keys).size).toBe(keys.length);
      expect(keys.length).toBeGreaterThanOrEqual(first);
    });

  story("US-1.5", "Detection proposes")
    .given("a rule switched off in settings", async () => {
      const s = setup("2026-12-01");
      await s.settings.apply(principal("u-admin"), {
        key: "detection.rule.admission_gap",
        unitKey: null,
        value: "off",
        startsOn: "2026-12-01",
      });
      return s;
    })
    .when("the detection job runs", async (s) => runDetect(s.d))
    .then(
      "that rule proposes nothing and the version is stamped on the others",
      async (_r, s) => {
        const actions = await allActions(s, "syn-north");
        expect(actions.some((a) => a.source?.rule === "admission-gap")).toBe(
          false,
        );
        expect(actions.every((a) => a.source!.settingsVersion === 1)).toBe(
          true,
        );
      },
    );

  story("US-1.6", "Detection respects the gate")
    .given(
      "an incomplete data day for a unit (South, 12 Nov: no admission rows)",
      () => setup("2026-11-13"),
    )
    .when("the detection job runs", async (s) => runDetect(s.d))
    .then(
      "no proposal is created for that unit, and the run is logged as skipped with the reason",
      async (report, s) => {
        expect(report.units[PLANTED.missingFeedDay.unitKey]).toEqual({
          status: "skipped",
        });
        expect(await allActions(s, PLANTED.missingFeedDay.unitKey)).toEqual([]);
        expect(await readBacklog(s.d, PLANTED.missingFeedDay.unitKey)).toEqual(
          [],
        );
        expect(s.logs).toContainEqual({
          event: "action_job_skip",
          job: "detect",
          unit: "syn-south",
          day: "2026-11-12",
          reason: "admission feed has no rows",
          kind: "incomplete",
        });
      },
    )
    .then("the complete unit is still detected", async (report, s) => {
      expect(report.units["syn-north"]!.status).toBe("ran");
      expect((await allActions(s, "syn-north")).length).toBeGreaterThan(0);
    });

  story("US-1.6", "Detection respects the gate")
    .given("the data status cannot be read", () =>
      setup("2026-12-01", {
        isActionable: async () => {
          throw new Error("boom");
        },
      }),
    )
    .when("the detection job runs", async (s) => runDetect(s.d))
    .then("nothing is written for any unit", (report, s) => {
      expect(
        Object.values(report.units).every((u) => u.status === "skipped"),
      ).toBe(true);
      expect(s.db.items(TABLE)).toEqual([]);
    });

  story("US-1.7", "Cap and backlog")
    .given("a unit whose cap of open performance actions is 1", async () => {
      const s = setup("2026-11-30");
      await s.settings.apply(principal("u-admin"), {
        key: "unit.open_performance_cap",
        unitKey: "syn-north",
        value: 1,
        startsOn: "2026-11-30",
      });
      return s;
    })
    .when("detection finds more performance gaps than that", async (s) =>
      runDetect(s.d),
    )
    .then(
      "one is proposed and the rest are held in a ranked backlog",
      async (report, s) => {
        const perf = (await allActions(s, "syn-north")).filter(
          (a) => a.type === "performance",
        );
        expect(perf).toHaveLength(1);
        expect(perf[0]!.target.key).toBe(ORTHO.specialty);
        const backlog = await readBacklog(s.d, "syn-north");
        expect(backlog.length).toBeGreaterThan(0);
        expect(backlog.map((b) => b.rank)).toEqual(
          backlog.map((_, i) => i + 1),
        );
        const worth = backlog.map((b) => b.admissions ?? -1);
        expect([...worth].sort((x, y) => y - x)).toEqual(worth);
        expect(report.units["syn-north"]).toMatchObject({
          status: "ran",
          backlog: backlog.length,
        });
      },
    );

  story("US-1.7", "Cap and backlog")
    .given("a unit at its cap with a backlog", async () => {
      const s = setup("2026-11-30");
      await s.settings.apply(principal("u-admin"), {
        key: "unit.open_performance_cap",
        unitKey: "syn-north",
        value: 1,
        startsOn: "2026-11-30",
      });
      await runDetect(s.d);
      const top = (await readBacklog(s.d, "syn-north"))[0]!;
      return { s, top };
    })
    .when(
      "a slot opens (the proposal is rejected) and the next day's run comes",
      async ({ s }) => {
        const open = (await allActions(s, "syn-north")).find(
          (a) => a.type === "performance",
        )!;
        expect(
          (
            await s.ledger.reject(
              principal("u-uh-north"),
              open.actionId,
              "Not this month",
            )
          ).ok,
        ).toBe(true);
        setDay(s, "2026-12-01");
        return runDetect(s.d);
      },
    )
    .then(
      "the top of the backlog is released as a proposal, and the rejected finding is not raised again",
      async (r, { s, top }) => {
        expect(r.units["syn-north"]).toMatchObject({ status: "ran", quiet: 1 });
        const perf = (await allActions(s, "syn-north")).filter(
          (a) => a.type === "performance",
        );
        expect(perf).toHaveLength(1);
        expect(`${perf[0]!.target.key}|${perf[0]!.metric!.measure}`).toBe(
          `${top.department}|${top.measure}`,
        );
      },
    );
});

const raised = (over: Partial<RaiseInput> = {}): RaiseInput => ({
  type: "performance",
  title: "Lift Orthopaedics compliance",
  expectedResult: "Orthopaedics compliance at target",
  ownerId: "u-uh-north",
  unitKey: "syn-north",
  target: { kind: "specialty", key: "Orthopaedics", label: "Orthopaedics" },
  metric: {
    measure: "compliance_pct",
    baseline: 90,
    target: 50,
    measured: null,
  },
  verification: "data",
  dueDate: "2026-11-20",
  checkDate: "2026-11-20",
  ...over,
});

feature("am-detection: escalation job", () => {
  story("US-1.9", "Unanswered proposal")
    .given("a proposal raised on Monday 7 Dec with no answer", async () => {
      const s = setup("2026-12-07");
      const r = await s.ledger.propose(
        "system:detect",
        raised({ dueDate: "2026-12-31", checkDate: "2026-12-31" }),
        { rule: "admission-gap", settingsVersion: 0 },
      );
      if (!r.ok) throw new Error(r.code);
      s.sent.length = 0;
      return { s, id: r.action.actionId };
    })
    .when(
      "the escalation job runs on the next two working days, twice each",
      async ({ s }) => {
        setDay(s, "2026-12-08");
        const day1 = [await runEscalate(s.d), await runEscalate(s.d)];
        setDay(s, "2026-12-09");
        const day2 = [await runEscalate(s.d), await runEscalate(s.d)];
        return { day1, day2 };
      },
    )
    .then(
      "the Unit Head is reminded after 1 working day, and their manager is told after the second",
      ({ day1, day2 }, { s, id }) => {
        expect(day1[0]!.sent).toEqual([
          { actionId: id, rung: "proposal-reminder", to: "u-uh-north" },
        ]);
        expect(day2[0]!.sent).toEqual([
          { actionId: id, rung: "proposal-manager", to: "u-cluster" },
        ]);
        expect(day1[1]!.sent).toEqual([]);
        expect(day2[1]!.sent).toEqual([]);
        expect(s.sent.map((n) => [n.kind, n.toUserId])).toEqual([
          ["action_reminder", "u-uh-north"],
          ["escalation", "u-cluster"],
        ]);
      },
    )
    .then("each reminder is in the action's thread", async (_r, { s, id }) => {
      const thread = await s.ledger.store.thread(id);
      expect(
        thread.filter((e) => e.kind === "reminder_sent").map((e) => e.mentions),
      ).toEqual([["u-uh-north"], ["u-cluster"]]);
    });

  story("US-1.9", "Unanswered proposal")
    .given("a pending proposal and a Sunday", async () => {
      const s = setup("2026-12-10");
      await s.ledger.propose(
        "system:detect",
        raised({ dueDate: "2026-12-31", checkDate: "2026-12-31" }),
        { rule: "admission-gap", settingsVersion: 0 },
      );
      setDay(s, "2026-12-13");
      return s;
    })
    .when("the escalation job runs", async (s) => runEscalate(s.d))
    .then("it does nothing on a day that is not a working day", (r, s) => {
      expect(r).toMatchObject({ workingDay: false, sent: [] });
      expect(s.logs).toContainEqual({
        event: "action_job_skip",
        job: "escalate",
        day: "2026-12-13",
        reason: "not a working day",
      });
    });

  story("US-1.16", "Overdue reminders")
    .given(
      "an accepted action raised by the cluster head, due Tuesday 8 Dec, never claimed",
      async () => {
        const s = setup("2026-12-01");
        const r = await s.ledger.raise(
          principal("u-cluster"),
          raised({ dueDate: "2026-12-08", checkDate: "2026-12-08" }),
        );
        if (!r.ok) throw new Error(r.code);
        expect(
          (await s.ledger.accept(principal("u-uh-north"), r.action.actionId))
            .ok,
        ).toBe(true);
        s.sent.length = 0;
        return { s, id: r.action.actionId };
      },
    )
    .when(
      "the escalation job runs on 8, 10, 13 (Sunday) and 14 Dec",
      async ({ s }) => {
        const out: Record<string, string[]> = {};
        for (const day of [
          "2026-12-08",
          "2026-12-10",
          "2026-12-13",
          "2026-12-14",
          "2026-12-14",
        ]) {
          setDay(s, day);
          out[day] = [
            ...(out[day] ?? []),
            ...(await runEscalate(s.d)).sent.map((x) => `${x.rung}>${x.to}`),
          ];
        }
        return out;
      },
    )
    .then(
      "the owner is reminded on the due date, the raiser 2 days later and the raiser's manager 5 days later",
      (out) => {
        expect(out).toEqual({
          "2026-12-08": ["overdue-owner>u-uh-north"],
          "2026-12-10": ["overdue-raiser>u-cluster"],
          "2026-12-13": [],
          "2026-12-14": ["overdue-raiser-manager>u-ceo"],
        });
      },
    );
});

feature("am-detection: verification job", () => {
  const claimed = async (start: string, input: RaiseInput) => {
    const s = setup(start);
    const r = await s.ledger.raise(principal("u-cluster"), input);
    if (!r.ok) throw new Error(r.code);
    const id = r.action.actionId;
    const owner = principal(input.ownerId);
    expect((await s.ledger.accept(owner, id)).ok).toBe(true);
    expect((await s.ledger.claimDone(owner, id, "Done")).ok).toBe(true);
    return { s, id };
  };
  const expected = async (
    s: ReturnType<typeof setup>,
    measure: string,
    from: string,
    to: string,
  ) => {
    const rows = (
      await s.source.counts({ unitKeys: ["syn-north"], from, to })
    ).filter((r) => r.department === "Orthopaedics");
    return measureValue(measureById(measure)!, sumRows(rows));
  };

  story("US-1.12", "Verify on data")
    .given(
      "a claimed compliance action whose check date (20 Nov) has arrived and whose data day is complete",
      () => claimed("2026-11-01", raised()),
    )
    .when("the verification job runs on 21 Nov", async ({ s }) => {
      setDay(s, "2026-11-21");
      return runVerify(s.d);
    })
    .then(
      "it is landed with the baseline, the target and the measured value",
      async (r, { s, id }) => {
        const want = await expected(
          s,
          "compliance_pct",
          "2026-11-01",
          "2026-11-20",
        );
        expect(want.value).not.toBeNull();
        expect(r.results).toEqual([
          expect.objectContaining({
            actionId: id,
            outcome: "landed",
            measured: want.value,
          }),
        ]);
        const a = (await s.ledger.store.get(id))!;
        expect(a.status).toBe("landed");
        expect(a.metric).toEqual({
          measure: "compliance_pct",
          baseline: 90,
          target: 50,
          measured: want.value,
        });
      },
    );

  story("US-1.12", "Verify on data")
    .given("a claimed action with a target the data does not reach", () =>
      claimed(
        "2026-11-01",
        raised({
          metric: {
            measure: "compliance_pct",
            baseline: 90,
            target: 99.5,
            measured: null,
          },
        }),
      ),
    )
    .when("the verification job runs on 21 Nov", async ({ s }) => {
      setDay(s, "2026-11-21");
      return runVerify(s.d);
    })
    .then("it is slipped with the measured value", async (r, { s, id }) => {
      expect(r.results[0]).toMatchObject({ actionId: id, outcome: "slipped" });
      expect((await s.ledger.store.get(id))!.status).toBe("slipped");
    });

  story("US-1.12", "Verify on data")
    .given(
      "a claimed action in a unit whose data day is incomplete (South, 12 Nov)",
      () =>
        claimed(
          "2026-11-01",
          raised({
            ownerId: "u-uh-south",
            unitKey: "syn-south",
            dueDate: "2026-11-12",
            checkDate: "2026-11-12",
          }),
        ),
    )
    .when("the verification job runs on 13 Nov", async ({ s }) => {
      setDay(s, "2026-11-13");
      return runVerify(s.d);
    })
    .then(
      "it waits: nothing is written and the skip is logged",
      async (r, { s, id }) => {
        expect(r.results).toEqual([
          {
            actionId: id,
            outcome: "skipped",
            reason: "data day not actionable",
          },
        ]);
        expect((await s.ledger.store.get(id))!.status).toBe("done_claimed");
        expect(
          s.logs.some(
            (l) =>
              l.event === "action_job_skip" &&
              l.job === "verify" &&
              l.unit === "syn-south",
          ),
        ).toBe(true);
      },
    );

  story("US-1.13", "Wait for a mature window")
    .given(
      "a claimed conversion action whose 90-day window is not mature",
      () =>
        claimed(
          "2026-11-01",
          raised({
            metric: {
              measure: "surgical_advised_to_ip_pct",
              baseline: 15,
              target: 40,
              measured: null,
            },
          }),
        ),
    )
    .when("the check date arrives and the job runs, twice", async ({ s }) => {
      setDay(s, "2026-11-21");
      return [await runVerify(s.d), await runVerify(s.d)];
    })
    .then(
      "the action shows as awaiting data, with leading indicators in place of the metric",
      async ([first, second], { s, id }) => {
        const a = (await s.ledger.store.get(id))!;
        expect(a.status).toBe("awaiting_data");
        expect(a.metric!.measured).toBeNull();
        const lead = await expected(
          s,
          "lead_contact_rate",
          "2026-11-01",
          "2026-11-20",
        );
        expect(first!.results[0]!.reason).toContain("matures on 2027-02-18");
        expect(first!.results[0]!.reason).toContain(
          `Leading indicator Leads called %: ${lead.value}%`,
        );
        const verified = (await s.ledger.store.thread(id)).filter(
          (e) => e.kind === "verified",
        );
        expect(verified).toHaveLength(1);
        expect(verified[0]!.reason).toContain("not final");
        expect(second!.results).toEqual([{ actionId: id, outcome: "waiting" }]);
      },
    );

  story("US-1.13", "Wait for a mature window")
    .given("an action awaiting data whose window has now matured", async () => {
      const c = await claimed(
        "2026-09-01",
        raised({
          dueDate: "2026-09-10",
          checkDate: "2026-09-10",
          metric: {
            measure: "surgical_advised_to_ip_pct",
            baseline: 15,
            target: 40,
            measured: null,
          },
        }),
      );
      setDay(c.s, "2026-09-11");
      await runVerify(c.s.d);
      expect((await c.s.ledger.store.get(c.id))!.status).toBe("awaiting_data");
      return c;
    })
    .when(
      "the window (set to 60 days) has passed and the verification job runs",
      async ({ s }) => {
        await s.settings.apply(principal("u-admin"), {
          key: "verification.window_days",
          unitKey: null,
          value: 60,
          startsOn: "2026-09-11",
        });
        setDay(s, "2026-11-20");
        return runVerify(s.d);
      },
    )
    .then(
      "it is measured on the mature cohort and marked landed or slipped",
      async (r, { s, id }) => {
        const want = await expected(
          s,
          "surgical_advised_to_ip_pct",
          "2026-09-01",
          "2026-09-10",
        );
        expect(r.results[0]).toMatchObject({
          actionId: id,
          outcome: want.value! >= 40 ? "landed" : "slipped",
          measured: want.value,
        });
      },
    );
});
