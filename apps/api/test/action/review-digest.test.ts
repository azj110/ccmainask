/** The daily digest (lane am-review; PRD Phase 1 digest, playbook B2/K1), on synthetic people and a fake mailer. */
import { expect } from "vitest";
import type { IsActionable } from "../../src/action/contracts.js";
import { digestQueuePk } from "../../src/action/notify/email.js";
import {
  digestMail,
  runDigest,
  type DigestDeps,
} from "../../src/action/review/digest.js";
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
} from "./review-fakes.js";

const MON_10 = "2026-12-07T04:30:00.000Z";
const TUE_08 = new Date("2026-12-08T02:30:00.000Z");
const TUE_09 = new Date("2026-12-08T03:30:00.000Z");
const TUE_10 = new Date("2026-12-08T04:30:00.000Z");
const P = principal;
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`expected ok: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};
const allComplete: IsActionable = async () => ({ actionable: true });

/** A proposal, an action due Tuesday, a claim for the CEO to confirm and one queued update. */
async function world(isActionable: IsActionable = allComplete) {
  const s = setup(MON_10);
  ok(
    await s.ledger.propose(
      "detection",
      raise({
        title: "Ortho advised to IP below peers",
        dueDate: "2026-12-21",
      }),
      { rule: "leaking_specialty", settingsVersion: 1 },
    ),
  );
  const due = ok(
    await s.ledger.raise(
      P("u-ceo"),
      raise({ title: "Daily SLM huddle", dueDate: "2026-12-08" }),
    ),
  ).action;
  ok(await s.ledger.accept(P("u-uh-north"), due.actionId));
  const claim = ok(
    await s.ledger.raise(
      P("u-ceo"),
      raise({
        title: "Meet the ortho team",
        type: "process",
        verification: "raiser",
        metric: null,
        checkDate: null,
      }),
    ),
  ).action;
  ok(await s.ledger.accept(P("u-uh-north"), claim.actionId));
  ok(
    await s.ledger.addEvidence(P("u-uh-north"), claim.actionId, {
      text: "Met on Monday",
    }),
  );
  ok(await s.ledger.claimDone(P("u-uh-north"), claim.actionId));
  await s.emailNotify()({
    kind: "action_update",
    toUserId: "u-uh-north",
    link: `/octa/actions/${due.actionId}`,
    summary: "New note: Daily SLM huddle",
    actionId: due.actionId,
  });
  const deps: DigestDeps = {
    db: s.db,
    table: TABLE,
    sendMail: s.mail.sendMail,
    store: s.ledger.store,
    settings: s.settings,
    people: async () => people(),
    isActionable,
    appUrl: APP_URL,
  };
  return { s, deps };
}

feature("am-review: daily digest", () => {
  story("F-1.2", "Daily digest")
    .given(
      "a Unit Head with a proposal, an action due today and a queued update; a CEO with a claim to confirm",
      () => world(),
    )
    .when("the digest job runs at 09:00 IST on a working day", ({ deps }) =>
      runDigest(deps, TUE_09),
    )
    .then(
      "each gets one email listing what waits for them, with links",
      (run, { s }) => {
        expect(run).toMatchObject({ outcome: "ran", sent: 2 });
        const uh = s.mail.sent.find(
          (m) => m.to[0] === "u-uh-north@example.test",
        )!;
        expect(uh.html).toContain("Proposals to decide (1)");
        expect(uh.html).toContain("Ortho advised to IP below peers");
        expect(uh.html).toContain("Your actions due (1)");
        expect(uh.html).toContain("Daily SLM huddle");
        expect(uh.html).toContain("Updates (1)");
        expect(uh.html).toContain(`${APP_URL}/octa/actions/act-`);
        const ceo = s.mail.sent.find((m) => m.to[0] === "u-ceo@example.test")!;
        expect(ceo.html).toContain("Claims to confirm (1)");
        expect(ceo.html).toContain("Meet the ortho team");
        // The queue is cleared once its digest is sent.
        expect(
          s.db.items(TABLE).filter((i) => i.pk === digestQueuePk("u-uh-north")),
        ).toEqual([]);
        for (const m of s.mail.sent)
          expect(findPatientIdentifiers(m)).toEqual([]);
      },
    )
    .then(
      "the unit head of the other unit, with nothing waiting, gets nothing",
      (_run, { s }) => {
        expect(s.mail.sent.map((m) => m.to[0])).not.toContain(
          "u-uh-south@example.test",
        );
      },
    );

  story("F-1.2", "Daily digest")
    .given("the digest already went out this morning", async () => {
      const w = await world();
      await runDigest(w.deps, TUE_09);
      return w;
    })
    .when("the job runs again an hour later", ({ deps }) =>
      runDigest(deps, TUE_10),
    )
    .then("nothing is sent twice", (run, { s }) => {
      expect(run).toMatchObject({ sent: 0, already: 2 });
      expect(s.mail.sent).toHaveLength(2);
    });

  story("F-1.2", "Daily digest")
    .given("the best-practice send hour (09:00 IST)", () => world())
    .when("the job runs at 08:00 IST", ({ deps }) => runDigest(deps, TUE_08))
    .then("it is not yet time and nothing is sent", (run, { s }) => {
      expect(run.outcome).toBe("not_yet");
      expect(s.mail.sent).toHaveLength(0);
    });

  story("F-1.2", "Daily digest")
    .given("a process admin moved the digest to 08:00 IST", async () => {
      const w = await world();
      await setSetting(w.s, REVIEW_KEYS.digestHour, 8, "2026-12-07");
      return w;
    })
    .when("the job runs at 08:00 IST", ({ deps }) => runDigest(deps, TUE_08))
    .then("the digest goes out at the new time", (run) => {
      expect(run).toMatchObject({ outcome: "ran", sent: 2 });
    });

  story("F-1.2", "Daily digest")
    .given("a Sunday, and a holiday in the calendar setting", async () => {
      const w = await world();
      await setSetting(w.s, "calendar.holidays", "2026-12-08", "2026-12-07");
      return w;
    })
    .when("the job runs at 09:00 IST on each", async ({ deps }) => [
      await runDigest(deps, new Date("2026-12-13T03:30:00.000Z")),
      await runDigest(deps, TUE_09),
    ])
    .then(
      "no digest goes on a day that is not a working day",
      (runs, { s }) => {
        expect(runs.map((r) => r.outcome)).toEqual([
          "not_working_day",
          "not_working_day",
        ]);
        expect(s.mail.sent).toHaveLength(0);
      },
    );

  story("F-1.2", "Daily digest")
    .given("the digest is switched off in settings", async () => {
      const w = await world();
      await setSetting(w.s, REVIEW_KEYS.digestEnabled, "off", "2026-12-07");
      return w;
    })
    .when("the job runs", ({ deps }) => runDigest(deps, TUE_09))
    .then("nothing is sent", (run, { s }) => {
      expect(run.outcome).toBe("disabled");
      expect(s.mail.sent).toHaveLength(0);
    });

  story("F-1.2", "Daily digest")
    .given("yesterday's data for the north unit is incomplete", () =>
      world(async (unit) =>
        unit === "syn-north"
          ? {
              actionable: false,
              reason: "admission feed has no rows",
              kind: "incomplete",
            }
          : { actionable: true },
      ),
    )
    .when("the digest runs", ({ deps }) => runDigest(deps, TUE_09))
    .then(
      "the Unit Head's digest says so in one line and still lists the open actions",
      (_run, { s }) => {
        const uh = s.mail.sent.find(
          (m) => m.to[0] === "u-uh-north@example.test",
        )!;
        expect(uh.html).toContain(
          "data for 2026-12-07 is not complete (admission feed has no rows)",
        );
        expect(uh.html).toContain("Daily SLM huddle");
      },
    );

  story("F-1.2", "Daily digest")
    .given("a Unit Head who chose WhatsApp only", async () => {
      const w = await world();
      w.deps.people = async () =>
        people({ "u-uh-north": { channel: "whatsapp" } });
      return w;
    })
    .when("the digest runs", ({ deps }) => runDigest(deps, TUE_09))
    .then("they get no email digest", (_run, { s }) => {
      expect(s.mail.sent.map((m) => m.to[0])).toEqual(["u-ceo@example.test"]);
    });

  story("F-1.2", "Daily digest")
    .given("the transport refuses the first time", async () => {
      const w = await world();
      w.s.mail.state.mode = "unavailable";
      await runDigest(w.deps, TUE_09);
      w.s.mail.state.mode = "ok";
      return w;
    })
    .when("the next hourly run comes", ({ deps }) => runDigest(deps, TUE_10))
    .then(
      "the digest is sent then, with the queued update still in it",
      (run, { s }) => {
        expect(run.sent).toBe(2);
        const uh = s.mail.sent.find(
          (m) => m.to[0] === "u-uh-north@example.test",
        )!;
        expect(uh.html).toContain("Updates (1)");
      },
    );

  story("F-1.2", "Daily digest")
    .given(
      "digest content whose titles were typed with patient detail",
      () => ({
        proposals: [
          {
            actionId: "a1",
            title: "Call SYN000123 on 9876543210",
            unitKey: "syn-north",
            dueDate: "2026-12-21",
            status: "proposed" as const,
          },
        ],
        due: [],
        confirm: [],
        updates: [
          {
            summary: "New note: SYN004567 +91 98765 43210",
            link: "/octa/actions/a1",
          },
        ],
        dataLines: [],
      }),
    )
    .when("the digest email is rendered", (c) =>
      digestMail(c, "u@example.test", "2026-12-08", APP_URL),
    )
    .then("it carries no patient identifier", (m) => {
      expect(findPatientIdentifiers(m)).toEqual([]);
    });
});
