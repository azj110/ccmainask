/** US-1.20 review pack (lane am-review), on am-factory's synthetic data, the real ledger and a fake mailer. */
import { expect } from "vitest";
import { PLANTED } from "../../../../scripts/action-mcp/synthetic.js";
import {
  buildReviewPack,
  packPk,
  readReviewPack,
  stagesFrom,
  type PackDeps,
} from "../../src/action/review/pack.js";
import {
  packMail,
  runReviewPack,
  type ReviewJobDeps,
} from "../../src/action/review/job.js";
import { REVIEW_KEYS } from "../../src/action/review/settings-defs.js";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import {
  APP_URL,
  TABLE,
  people,
  principal,
  raise,
  setSetting,
  setup,
  syntheticGate,
  syntheticInsights,
} from "./review-fakes.js";

const P = principal;
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`expected ok: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};
/** Monday 9 Nov 2026, 18:00 IST: the pack covers Mon 2 to Sun 8 Nov. */
const MON_18 = new Date("2026-11-09T12:30:00.000Z");
const WEEK = { from: "2026-11-02", to: "2026-11-08" };
/** Monday 16 Nov: its week holds the planted missing feed day (South, 12 Nov). */
const NEXT_MON_18 = new Date("2026-11-16T12:30:00.000Z");

async function world() {
  const s = setup("2026-11-03T04:30:00.000Z"); // Tue 3 Nov, 10:00 IST
  const overdue = ok(
    await s.ledger.raise(
      P("u-ceo"),
      raise({
        title: "Weekly ortho case review",
        dueDate: "2026-11-06",
        checkDate: "2026-11-20",
      }),
    ),
  ).action;
  ok(await s.ledger.accept(P("u-uh-north"), overdue.actionId));
  const closing = ok(
    await s.ledger.raise(
      P("u-ceo"),
      raise({
        title: "Meet the ortho team",
        type: "process",
        verification: "raiser",
        metric: null,
        checkDate: null,
        dueDate: "2026-11-10",
      }),
    ),
  ).action;
  ok(await s.ledger.accept(P("u-uh-north"), closing.actionId));
  ok(
    await s.ledger.addEvidence(P("u-uh-north"), closing.actionId, {
      text: "Met on Wednesday",
    }),
  );
  ok(await s.ledger.claimDone(P("u-uh-north"), closing.actionId));
  ok(await s.ledger.confirmDone(P("u-ceo"), closing.actionId));
  const proposal = ok(
    await s.ledger.propose(
      "detection",
      raise({
        title: "Orthopaedics converts below its peers",
        evidence: [
          {
            label: "Advised to IP, last 30 days",
            value: "15% against 45% at peers",
          },
        ],
      }),
      { rule: "leaking_specialty", settingsVersion: 1 },
    ),
  ).action;
  ok(
    await s.ledger.raise(
      P("u-ceo"),
      raise({
        title: "South cardiology push",
        unitKey: "syn-south",
        ownerId: "u-uh-south",
      }),
    ),
  );
  s.clock.now = MON_18;
  const pack: PackDeps = {
    store: s.ledger.store,
    db: s.db,
    table: TABLE,
    insights: syntheticInsights(),
    isActionable: syntheticGate(),
    now: s.now,
  };
  const job: ReviewJobDeps = {
    ...pack,
    sendMail: s.mail.sendMail,
    settings: s.settings,
    people: async () => people(),
    units: async () => ["syn-north", "syn-south"],
    appUrl: APP_URL,
  };
  return {
    s,
    pack,
    job,
    ids: {
      overdue: overdue.actionId,
      closing: closing.actionId,
      proposal: proposal.actionId,
    },
  };
}

feature("am-review: weekly review pack (US-1.20)", () => {
  story("US-1.20", "Review pack")
    .given(
      "a week of actions and a detection proposal at the north unit, complete data",
      () => world(),
    )
    .when("the pack is built for the north unit", ({ pack }) =>
      buildReviewPack(pack, "syn-north", WEEK),
    )
    .then(
      "it opens with last week's actions and their status, overdue first",
      (p, { ids }) => {
        expect(p.week).toEqual(WEEK);
        expect(p.actions.map((a) => [a.actionId, a.status, a.overdue])).toEqual(
          [
            [ids.overdue, "accepted", true],
            [ids.closing, "closed", false],
          ],
        );
        expect(
          p.actions.find((a) => a.actionId === ids.closing)!.movedLastWeek,
        ).toBe(true);
        expect(p.actions.map((a) => a.title)).not.toContain(
          "South cardiology push",
        );
      },
    )
    .then("then the bottleneck: the stage furthest below its target", (p) => {
      expect(p.dataNote).toBeNull();
      expect(p.stages.map((s) => s.stage)).toEqual([
        "compliance",
        "advice",
        "admission",
      ]);
      expect(p.bottleneck).toMatchObject({
        stage: "admission",
        target: 80,
        targetKind: "benchmark",
      });
      expect(p.stages.every((s) => s.now !== null)).toBe(true);
    })
    .then(
      "then the cause by specialty and doctor: the planted leaking specialty leads",
      (p) => {
        expect(p.cause!.stage).toBe("admission");
        expect(p.cause!.specialties[0]!.dept).toBe(
          PLANTED.leakingSpecialty.specialty,
        );
        expect(p.cause!.specialties[0]!.docs.length).toBeGreaterThan(0);
        expect(p.cause!.specialties[0]!.docs[0]!.name).toMatch(/^DR-N\d\d$/);
      },
    )
    .then(
      "then the open proposals from detection, with their evidence",
      (p, { ids }) => {
        expect(p.proposals).toEqual([
          expect.objectContaining({
            actionId: ids.proposal,
            rule: "leaking_specialty",
            evidence: [
              {
                label: "Advised to IP, last 30 days",
                value: "15% against 45% at peers",
              },
            ],
          }),
        ]);
        expect(Object.keys(p)).toEqual([
          "schema",
          "unitKey",
          "unitLabel",
          "week",
          "builtAt",
          "dataNote",
          "actions",
          "bottleneck",
          "bottleneckReason",
          "stages",
          "cause",
          "causeReason",
          "proposals",
        ]);
        expect(findPatientIdentifiers(p)).toEqual([]);
      },
    );

  story("US-1.20", "Review pack")
    .given(
      "a week with the south unit's admission feed missing on 12 Nov",
      async () => {
        const w = await world();
        w.s.clock.now = NEXT_MON_18;
        return w;
      },
    )
    .when("the south pack is built", ({ pack }) =>
      buildReviewPack(pack, PLANTED.missingFeedDay.unitKey, {
        from: "2026-11-09",
        to: "2026-11-15",
      }),
    )
    .then(
      "one line names the day, figures are not available (never estimated), and the actions still show",
      (p) => {
        expect(p.dataNote).toContain(PLANTED.missingFeedDay.day);
        expect(p.dataNote).toContain("admission feed has no rows");
        expect(p.bottleneck).toBeNull();
        expect(p.cause).toBeNull();
        expect(p.stages.every((s) => s.now === null && s.reason)).toBe(true);
        expect(p.actions.map((a) => a.title)).toEqual([
          "South cardiology push",
        ]);
      },
    );

  story("US-1.20", "Review pack")
    .given("Monday at 18:00 IST with the best-practice settings", () => world())
    .when("the pack job runs", ({ job }) => runReviewPack(job, MON_18))
    .then(
      "each unit's pack is stored for the workspace page",
      async (run, { s }) => {
        expect(run).toMatchObject({
          outcome: "ran",
          week: WEEK,
          built: 2,
          failedUnits: 0,
        });
        const north = await readReviewPack(s.db, TABLE, "syn-north", WEEK.from);
        expect(north?.unitKey).toBe("syn-north");
        expect(
          s.db
            .items(TABLE)
            .some((i) => i.pk === packPk("syn-south", WEEK.from)),
        ).toBe(true);
      },
    )
    .then(
      "the review owner, each unit head and the cluster head get one email with links to their units' packs",
      (run, { s }) => {
        expect(run.sent).toBe(4);
        const to = s.mail.sent.map((m) => m.to[0]).sort();
        expect(to).toEqual([
          "u-cluster@example.test",
          "u-review@example.test",
          "u-uh-north@example.test",
          "u-uh-south@example.test",
        ]);
        const review = s.mail.sent.find(
          (m) => m.to[0] === "u-review@example.test",
        )!;
        expect(review.html).toContain(
          `${APP_URL}/octa/review/syn-north/2026-11-02`,
        );
        expect(review.html).toContain(
          `${APP_URL}/octa/review/syn-south/2026-11-02`,
        );
        const uh = s.mail.sent.find(
          (m) => m.to[0] === "u-uh-north@example.test",
        )!;
        expect(uh.html).not.toContain("/octa/review/syn-south/");
        for (const m of s.mail.sent)
          expect(findPatientIdentifiers(m)).toEqual([]);
      },
    );

  story("US-1.20", "Review pack")
    .given("the pack job already ran this Monday evening", async () => {
      const w = await world();
      await runReviewPack(w.job, MON_18);
      return w;
    })
    .when("it runs again an hour later", ({ job }) =>
      runReviewPack(job, new Date(MON_18.getTime() + 3_600_000)),
    )
    .then("nothing is rebuilt and nothing is sent twice", (run, { s }) => {
      expect(run).toMatchObject({ built: 0, kept: 2, sent: 0, already: 4 });
      expect(s.mail.sent).toHaveLength(4);
    });

  story("US-1.20", "Review pack")
    .given("the best-practice day and hour (Monday 18:00 IST)", () => world())
    .when(
      "the job runs on Monday at 17:00 and on Tuesday at 18:00",
      async ({ job }) => [
        await runReviewPack(job, new Date("2026-11-09T11:30:00.000Z")),
        await runReviewPack(job, new Date("2026-11-10T12:30:00.000Z")),
      ],
    )
    .then("it is not due and nothing is built or sent", (runs, { s }) => {
      expect(runs.map((r) => r.outcome)).toEqual(["not_due", "not_due"]);
      expect(s.mail.sent).toHaveLength(0);
    });

  story("US-1.20", "Review pack")
    .given(
      "a process admin moved the pack to Tuesday 09:00 and stopped sending it to unit heads",
      async () => {
        const w = await world();
        await setSetting(w.s, REVIEW_KEYS.packWeekday, "tuesday", "2026-11-09");
        await setSetting(w.s, REVIEW_KEYS.packHour, 9, "2026-11-09");
        await setSetting(w.s, REVIEW_KEYS.packToUnitHead, "off", "2026-11-09");
        return w;
      },
    )
    .when("the job runs on Tuesday at 09:00 IST", ({ job }) =>
      runReviewPack(job, new Date("2026-11-10T03:30:00.000Z")),
    )
    .then(
      "the pack covers the seven days before and goes to the review owner and cluster head only",
      (run, { s }) => {
        expect(run).toMatchObject({
          outcome: "ran",
          week: { from: "2026-11-03", to: "2026-11-09" },
        });
        expect(s.mail.sent.map((m) => m.to[0]).sort()).toEqual([
          "u-cluster@example.test",
          "u-review@example.test",
        ]);
      },
    );

  story("US-1.20", "Review pack")
    .given("the pack is switched off", async () => {
      const w = await world();
      await setSetting(w.s, REVIEW_KEYS.packEnabled, "off", "2026-11-09");
      return w;
    })
    .when("the job runs on Monday at 18:00", ({ job }) =>
      runReviewPack(job, MON_18),
    )
    .then("nothing is built or sent", (run, { s }) => {
      expect(run.outcome).toBe("disabled");
      expect(s.mail.sent).toHaveLength(0);
      expect(s.db.items(TABLE).some((i) => i.pk.startsWith("REVIEW#"))).toBe(
        false,
      );
    });

  story("US-1.20", "Review pack")
    .given(
      "Insights where every stage meets its target, and one where a stage did not load",
      () => ({
        fine: {
          ok: true as const,
          compliance: { now: 96, target: 95, rows: [] },
          advice: { now: 10, rows: [] },
          admission: { now: 85, target: 80, rows: [] },
          unavailable: {},
        },
        partial: {
          ok: true as const,
          compliance: { now: 90, target: 95, rows: [] },
          unavailable: {
            insightAdvice: "No advice data",
            insightAdmission: "No leads",
          },
        },
      }),
    )
    .when("stages are read", (r) => ({
      fine: stagesFrom(r.fine),
      partial: stagesFrom(r.partial),
    }))
    .then(
      "there is no bottleneck when all meet target, and a missing stage is null with its reason",
      (r) => {
        expect(r.fine.bottleneck).toBeNull();
        expect(r.fine.bottleneckReason).toBe(
          "Every stage with figures is at or above its target.",
        );
        expect(r.partial.bottleneck).toMatchObject({
          stage: "compliance",
          now: 90,
        });
        expect(r.partial.stages[1]).toMatchObject({
          now: null,
          reason: "No advice data",
        });
      },
    );

  story("US-1.20", "Review pack")
    .given(
      "a pack whose action and proposal titles were typed with patient detail",
      async () => {
        const w = await world();
        const p = await buildReviewPack(w.pack, "syn-north", WEEK);
        p.actions[0]!.title = "Call SYN000123 on 9876543210";
        return p;
      },
    )
    .when("the pack email is rendered", (p) =>
      packMail([p], "u@example.test", APP_URL),
    )
    .then(
      "it carries counts and links only, never a patient identifier or a title",
      (m) => {
        expect(findPatientIdentifiers(m)).toEqual([]);
        expect(m.html).not.toContain("Call SYN");
      },
    );
});
