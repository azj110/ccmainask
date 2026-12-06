/** US-1.23 email notices (lane am-review), on synthetic people and a fake mailer: nothing is really sent. */
import { expect } from "vitest";
import type { Action, Notice } from "../../src/action/contracts.js";
import { NOTICE_KINDS } from "../../src/action/contracts.js";
import {
  appLink,
  combineNotify,
  digestQueuePk,
  noticeMail,
  redact,
} from "../../src/action/notify/email.js";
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

const NOW = "2026-12-07T04:30:00.000Z"; // Monday 10:00 IST
const P = principal;
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`expected ok: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/** A title someone typed with patient detail in it: it must never reach an email. */
const HOSTILE = {
  title: "Call SYN000123 on 98765 43210 about ortho",
  expectedResult: "Patient SYN004567 (+91 9876543210) admitted by 2026-12-20",
};

feature("am-review: email notices (US-1.23)", () => {
  story("US-1.23", "Email notices")
    .given("a new action raised for an owner who prefers email", () => {
      const s = setup(NOW);
      s.hub.notify = s.emailNotify();
      return s;
    })
    .when("it is created", async (s) =>
      ok(await s.ledger.raise(P("u-ceo"), raise())),
    )
    .then(
      "the owner receives one email with the title, dates, what is asked and a link to the action",
      (r, s) => {
        expect(s.mail.sent).toHaveLength(1);
        const m = s.mail.sent[0]!;
        expect(m.to).toEqual(["u-uh-north@example.test"]);
        expect(m.subject).toBe(
          "New action for you: Lift orthopaedics advised to IP",
        );
        expect(m.html).toContain(
          `${APP_URL}/octa/actions/${r.action.actionId}`,
        );
        expect(m.html).toContain("2026-12-31");
        expect(m.html).toContain("2027-01-15");
        expect(m.html).toContain(
          "Ortho advised to IP back above 40% by month end",
        );
        expect(findPatientIdentifiers(m)).toEqual([]);
      },
    );

  story("US-1.23", "Email notices")
    .given("an action claimed done that the raiser must confirm", async () => {
      const s = setup(NOW);
      const a = ok(
        await s.ledger.raise(
          P("u-ceo"),
          raise({
            type: "process",
            verification: "raiser",
            metric: null,
            checkDate: null,
          }),
        ),
      ).action;
      ok(await s.ledger.accept(P("u-uh-north"), a.actionId));
      s.hub.notify = s.emailNotify();
      return { s, a };
    })
    .when("the owner claims it done with evidence", async ({ s, a }) => {
      ok(
        await s.ledger.addEvidence(P("u-uh-north"), a.actionId, {
          attachmentKey: "evidence/huddle-minutes.pdf",
        }),
      );
      return ok(await s.ledger.claimDone(P("u-uh-north"), a.actionId));
    })
    .then(
      "the raiser gets a verification request by email at once",
      (_r, { s }) => {
        const toCeo = s.mail.sent.filter(
          (m) => m.to[0] === "u-ceo@example.test",
        );
        expect(toCeo.map((m) => m.subject)).toContain(
          "Please confirm done: Lift orthopaedics advised to IP",
        );
        expect(
          toCeo.find((m) => m.subject.startsWith("Please confirm"))!.html,
        ).toContain("Please confirm it is done");
      },
    );

  story("US-1.23", "Email notices")
    .given("a reminder for an owner", () => setup(NOW))
    .when(
      "the same reminder is sent twice on the same day (a job re-run)",
      async (s) => {
        const notify = s.emailNotify();
        const a = ok(await s.ledger.raise(P("u-ceo"), raise())).action;
        const n: Notice = {
          kind: "action_reminder",
          toUserId: a.ownerId,
          link: `/octa/actions/${a.actionId}`,
          summary: `Due today: ${a.title}`,
          actionId: a.actionId,
        };
        return [await notify(n), await notify(n)];
      },
    )
    .then(
      "one email goes out, and both calls report email delivered",
      (r, s) => {
        expect(s.mail.sent).toHaveLength(1);
        expect(r).toEqual([
          { delivered: ["email"], failed: [] },
          { delivered: ["email"], failed: [] },
        ]);
      },
    );

  story("US-1.23", "Email notices")
    .given("the mail transport refuses before sending", () => {
      const s = setup(NOW);
      s.mail.state.mode = "unavailable";
      return s;
    })
    .when(
      "a notice is sent, then sent again once the transport is back",
      async (s) => {
        const notify = s.emailNotify();
        const n: Notice = {
          kind: "escalation",
          toUserId: "u-cluster",
          link: "/octa/actions/act-009",
          summary: "Escalated to you: Lift orthopaedics advised to IP",
          actionId: "act-009",
        };
        const first = await notify(n);
        s.mail.state.mode = "ok";
        const second = await notify(n);
        return { first, second };
      },
    )
    .then(
      "the certain failure released the claim, so the retry sends it once",
      (r, s) => {
        expect(r.first.failed).toEqual([
          { channel: "email", reason: "transport_unavailable" },
        ]);
        expect(r.second.delivered).toEqual(["email"]);
        expect(s.mail.sent).toHaveLength(1);
      },
    );

  story("US-1.23", "Email notices")
    .given("the transport may have sent but gave no verdict", () => {
      const s = setup(NOW);
      s.mail.state.mode = "uncertain";
      return s;
    })
    .when("the same notice is sent twice", async (s) => {
      const notify = s.emailNotify();
      const n: Notice = {
        kind: "escalation",
        toUserId: "u-cluster",
        link: "/octa/actions/act-009",
        summary: "Escalated to you: Lift orthopaedics advised to IP",
        actionId: "act-009",
      };
      return [await notify(n), await notify(n)];
    })
    .then(
      "it is tried once only, never resent, and reported uncertain",
      (r, s) => {
        expect(s.mail.state.attempts).toBe(1);
        expect(r[0]!.failed).toEqual([
          { channel: "email", reason: "delivery_uncertain" },
        ]);
        expect(r[1]!.failed).toEqual([
          { channel: "email", reason: "delivery_uncertain" },
        ]);
        const audit = s.db
          .items(TABLE)
          .filter((i) => i.action === "notify.email");
        expect(audit).toHaveLength(1);
        expect(JSON.stringify(audit)).not.toContain("@example.test");
      },
    );

  story("US-1.23", "Email notices")
    .given("a person who chose WhatsApp only, and one who chose both", () =>
      setup(NOW),
    )
    .when("each gets a new-action notice", async (s) => {
      const notify = s.emailNotify(
        people({
          "u-uh-north": { channel: "whatsapp" },
          "u-uh-south": { channel: "both" },
        }),
      );
      const base = {
        kind: "action_new" as const,
        link: "/octa/actions/a1",
        summary: "New action for you: x y z",
      };
      return {
        wa: await notify({ ...base, toUserId: "u-uh-north" }),
        both: await notify({ ...base, toUserId: "u-uh-south" }),
      };
    })
    .then(
      "WhatsApp-only gets no email; WhatsApp is reported not built for both",
      (r, s) => {
        expect(r.wa).toEqual({
          delivered: [],
          failed: [{ channel: "whatsapp", reason: "not_built" }],
        });
        expect(r.both).toEqual({
          delivered: ["email"],
          failed: [{ channel: "whatsapp", reason: "not_built" }],
        });
        expect(s.mail.sent.map((m) => m.to[0])).toEqual([
          "u-uh-south@example.test",
        ]);
      },
    );

  story("US-1.23", "Email notices")
    .given(
      "a minor update notice (action_update) with the best-practice settings",
      () => setup(NOW),
    )
    .when("it is sent", async (s) => {
      const r = await s.emailNotify()({
        kind: "action_update",
        toUserId: "u-uh-north",
        link: "/octa/actions/act-001",
        summary: "New note: Lift orthopaedics advised to IP",
        actionId: "act-001",
      });
      return r;
    })
    .then(
      "no email goes now: it waits in the person's digest queue",
      (r, s) => {
        expect(r).toEqual({ delivered: [], failed: [] });
        expect(s.mail.sent).toHaveLength(0);
        expect(
          s.db.items(TABLE).filter((i) => i.pk === digestQueuePk("u-uh-north")),
        ).toHaveLength(1);
      },
    );

  story("US-1.23", "Email notices")
    .given(
      "a process admin set reminders to the digest and escalation emails off",
      async () => {
        const s = setup(NOW);
        await setSetting(
          s,
          REVIEW_KEYS.timing("action_reminder"),
          "digest",
          "2026-12-07",
        );
        await setSetting(
          s,
          REVIEW_KEYS.email("escalation"),
          "off",
          "2026-12-07",
        );
        return s;
      },
    )
    .when("a reminder and an escalation are notified", async (s) => {
      const notify = s.emailNotify();
      const base = {
        toUserId: "u-uh-north",
        link: "/octa/actions/act-001",
        actionId: "act-001",
      };
      return {
        reminder: await notify({
          ...base,
          kind: "action_reminder",
          summary: "Due today: x",
        }),
        escalation: await notify({
          ...base,
          kind: "escalation",
          summary: "Escalated to you: x",
        }),
      };
    })
    .then(
      "the reminder is queued for the digest and the escalation is not emailed",
      (r, s) => {
        expect(s.mail.sent).toHaveLength(0);
        expect(r.escalation.failed).toEqual([
          { channel: "email", reason: "switched_off" },
        ]);
        expect(
          s.db.items(TABLE).filter((i) => i.pk === digestQueuePk("u-uh-north")),
        ).toHaveLength(1);
      },
    );

  story("US-1.23", "Email notices")
    .given(
      "an action whose title and expected result were typed with a patient ID and phone",
      async () => {
        const s = setup(NOW);
        s.hub.notify = s.emailNotify();
        return s;
      },
    )
    .when("it is raised", async (s) =>
      ok(await s.ledger.raise(P("u-ceo"), raise(HOSTILE))),
    )
    .then("the email holds no patient ID or phone number", (_r, s) => {
      expect(s.mail.sent).toHaveLength(1);
      const m = s.mail.sent[0]!;
      expect(findPatientIdentifiers(m)).toEqual([]);
      expect(m.html).not.toContain("SYN0");
      expect(m.html).not.toMatch(/9876/);
      expect(m.html).toContain("2026-12-20"); // dates survive the redactor
    });

  story("US-1.23", "Email notices")
    .given(
      "every notice kind, an action carrying patient detail in its text, and no app address",
      () => {
        const action = {
          actionId: "act-001",
          title: HOSTILE.title,
          expectedResult: HOSTILE.expectedResult,
          unitKey: "syn-north",
          status: "accepted",
          dueDate: "2026-12-31",
          checkDate: null,
        } as unknown as Action;
        return action;
      },
    )
    .when("each notice email template is rendered", (action) =>
      NOTICE_KINDS.flatMap((kind) => [
        noticeMail(
          {
            kind,
            toUserId: "u",
            link: "/octa/actions/act-001",
            summary: `Update: ${HOSTILE.title}`,
            actionId: "act-001",
          },
          "u@example.test",
          "",
          action,
        ),
        noticeMail(
          {
            kind,
            toUserId: "u",
            link: "/octa/settings",
            summary: `Changed: ${HOSTILE.title}`,
          },
          "u@example.test",
          APP_URL,
          null,
        ),
      ]),
    )
    .then(
      "no template carries a patient identifier, and with no address it says where to look",
      (mails) => {
        for (const m of mails) expect(findPatientIdentifiers(m)).toEqual([]);
        expect(mails[0]!.html).toContain(
          "in Command Center at your usual address",
        );
      },
    );
});

feature("am-review: email helpers", () => {
  story("US-1.23", "Email notices")
    .given("free text with IDs, phones and dates", () => [
      "SYN000123 called 9876543210",
      "UHID CH.1234567 seen",
      "due 2026-12-31, 12 of 40 leads",
    ])
    .when("it is redacted", (texts) => texts.map(redact))
    .then(
      "IDs and phone-shaped runs go, dates and small counts stay",
      (out) => {
        expect(out[0]).toBe("[id removed] called [number removed]");
        expect(out[1]).toBe("UHID [id removed] seen");
        expect(out[2]).toBe("due 2026-12-31, 12 of 40 leads");
      },
    );

  story("US-1.23", "Email notices")
    .given("an app address and paths", () => APP_URL)
    .when("links are built", (url) => [
      appLink(url, "/octa/actions/act-001"),
      appLink(url, "javascript:alert(1)"),
      appLink("", "/octa/actions/act-001"),
      appLink(`${url}/uat/`, "/octa/review/syn-north/2026-11-30"),
    ])
    .then("only workspace paths on the configured site become links", (out) => {
      expect(out).toEqual([
        `${APP_URL}/octa/actions/act-001`,
        null,
        null,
        `${APP_URL}/uat/octa/review/syn-north/2026-11-30`,
      ]);
    });

  story("US-1.23", "Email notices")
    .given("an email channel and a WhatsApp channel that is not built", () => ({
      email: async () => ({ delivered: ["email" as const], failed: [] }),
      wa: async () => ({
        delivered: [],
        failed: [{ channel: "whatsapp" as const, reason: "not_built" }],
      }),
      broken: async () => {
        throw new Error("boom");
      },
    }))
    .when("they are combined", async (c) =>
      combineNotify(
        c.email,
        c.wa,
        c.broken,
      )({
        kind: "action_new",
        toUserId: "u",
        link: "/octa/actions/x",
        summary: "s",
      }),
    )
    .then("results merge and one failing channel never stops the rest", (r) => {
      expect(r.delivered).toEqual(["email"]);
      expect(r.failed).toEqual([{ channel: "whatsapp", reason: "not_built" }]);
    });
});
