/**
 * Lane am-staff-wa: WhatsApp as a staff channel on the ledger (PRD phase 2: US-2.1–2.3, 2.6–2.8, 2.14–2.18,
 * 2.20), GIVEN/WHEN/THEN on synthetic data with the fake Meta connector. Nothing reaches Meta.
 */
import express from "express";
import request from "supertest";
import { expect } from "vitest";
import { memoryDb } from "../../apps/api/src/action/ledger/memory-db.js";
import { handleStaffInbound } from "../../apps/api/src/action/notify/staff-replies.js";
import { deps as platform } from "../../apps/api/src/octa/platform/store.js";
import { waHooks } from "../../apps/api/src/octa/whatsapp/hooks.js";
import { setWaSecretsLoader } from "../../apps/api/src/octa/whatsapp/secrets.js";
import {
  staffHooks,
  webhook,
} from "../../apps/api/src/octa/whatsapp/webhook.js";
import type {
  Notice,
  NoticeKind,
  StaffMessage,
} from "../../apps/api/src/action/contracts.js";
import { NOTICE_KINDS } from "../../apps/api/src/action/contracts.js";
import {
  confirm,
  previewRaise,
  transitionNow,
} from "../../apps/api/src/action/tools/writes.js";
import {
  noticeMessage,
  TEXT,
} from "../../apps/api/src/action/notify/staff-text.js";
import {
  inQuietHours,
  messageKey,
} from "../../apps/api/src/action/notify/whatsapp.js";
import {
  parseCallbackDay,
  parseWorklistReply,
  replyWords,
} from "../../apps/api/src/action/notify/staff-replies.js";
import { STAFF_WA_KEYS } from "../../apps/api/src/action/notify/staff-settings.js";
import { definitionFor } from "../../apps/api/src/action/settings/definitions.js";
import { feature, story } from "./gwt.js";
import { findPatientIdentifiers } from "./pii.js";
import { PRINCIPALS } from "./principals.js";
import { RAISE } from "./ledger-fixture.js";
import { staffFixture, type StaffFixture } from "./staff-wa-fixture.js";

const HOUR = 3_600_000;
const OWNER = PRINCIPALS.unitHeadNorth;
const RAISER = PRINCIPALS.clusterHead;

/** An action raised by the cluster head for the north unit head (status proposed). */
async function raise(s: StaffFixture, title: string = RAISE.title) {
  const pv = await previewRaise(s.f, RAISER, { ...RAISE, title });
  if (!pv.ok) throw new Error(`raise refused: ${pv.message}`);
  const r = await confirm(
    s.f,
    RAISER,
    {
      token: pv.preview.token,
      idempotencyKey: `raise-${title.length}-${Math.random()}`.replace(
        /[^A-Za-z0-9_.:-]/g,
        "",
      ),
    },
    "website",
  );
  if (!r.ok) throw new Error(`raise failed: ${r.message}`);
  return (r.result as { actionId: string }).actionId;
}

const newActionNotice = (actionId: string, to = OWNER.userId): Notice => ({
  kind: "action_new",
  toUserId: to,
  link: `/octa/actions/${actionId}`,
  summary: "New action for you",
  actionId,
});

const msg = (over: Partial<StaffMessage> = {}): StaffMessage => ({
  toUserId: "SLM-B",
  template: "daily_worklist",
  params: ["12", "2026-12-01"],
  text: "Your list for today: 12 leads.",
  ref: { kind: "worklist", id: "2026-12-01" },
  ...over,
});

const thread = (s: StaffFixture, id: string) => s.f.ledger.store.thread(id);
const logToday = (s: StaffFixture) => s.wa.store.logFor("2026-12-01");

feature("am-staff-wa: channel preference and sending", () => {
  story("US-2.1", "Channel preference")
    .given("a staff member who prefers email", () => {
      const s = staffFixture();
      s.channel.set("SLM-B", "email");
      return s;
    })
    .when("the server messages them", (s) => s.wa.messenger(msg()))
    .then("it goes by email only and nothing reaches WhatsApp", (r, s) => {
      expect(r.status).toBe("fell_back_email");
      expect(r.reason).toBe("channel_email");
      expect(s.meta.sent).toHaveLength(0);
      expect(s.emails).toHaveLength(1);
    });

  story("US-2.1", "Channel preference")
    .given("a staff member who prefers both", () => {
      const s = staffFixture();
      s.channel.set("SLM-B", "both");
      return s;
    })
    .when("the server messages them", (s) => s.wa.messenger(msg()))
    .then("it goes on WhatsApp and by email", (r, s) => {
      expect(r).toEqual({ status: "sent", reason: "also_email" });
      expect(s.meta.sent).toHaveLength(1);
      expect(s.emails).toHaveLength(1);
    });

  story("US-2.1", "Channel preference")
    .given("a person on WhatsApp who switches to email", async () => {
      const s = staffFixture();
      await s.wa.messenger(msg({ params: ["1", "2026-12-01"] }));
      s.channel.set("SLM-B", "email");
      return s;
    })
    .when("the next message is sent", (s) =>
      s.wa.messenger(msg({ params: ["2", "2026-12-01"] })),
    )
    .then("it follows the new choice", (r, s) => {
      expect(r.status).toBe("fell_back_email");
      expect(s.meta.sent).toHaveLength(1);
      expect(s.emails).toHaveLength(1);
    });

  story("US-2.1", "Channel preference")
    .given("a person who prefers email and a ledger notice", async () => {
      const s = staffFixture();
      s.channel.set(OWNER.userId, "email");
      return { s, id: await raise(s) };
    })
    .when("the WhatsApp Notify gets it", ({ s, id }) =>
      s.wa.notify(newActionNotice(id)),
    )
    .then("it leaves the person to the email channel", (r, { s }) => {
      expect(r).toEqual({ delivered: [], failed: [] });
      expect(s.meta.sent).toHaveLength(0);
      expect(s.emails).toHaveLength(0);
    });

  story("US-2.2", "Template first")
    .given("a staff member with no open reply window", staffFixture)
    .when("the server messages them", (s) => s.wa.messenger(msg()))
    .then("only the approved template goes, nothing free-form", (r, s) => {
      expect(r.status).toBe("sent");
      expect(s.texts).toHaveLength(0);
      expect(s.meta.sent).toHaveLength(1);
      const sent = s.meta.sent[0]!.input as {
        template: { name: string };
        params: string[];
      };
      expect(sent.template.name).toBe("staff_daily_worklist");
      expect(sent.params).toEqual(["12", "2026-12-01"]);
    });

  story("US-2.2", "Template first")
    .given("no reply window and a message with free text only", staffFixture)
    .when("the server messages them", (s) =>
      s.wa.messenger(msg({ template: undefined, params: undefined })),
    )
    .then("no free text is sent; it goes by email", (r, s) => {
      expect(r).toEqual({
        status: "fell_back_email",
        reason: "outside_window",
      });
      expect(s.texts).toHaveLength(0);
      expect(s.meta.sent).toHaveLength(0);
    });

  story("US-2.3", "Free text inside the window")
    .given("a staff member who replied 2 hours ago", async () => {
      const s = staffFixture();
      await s.inbound("SLM-B", { text: "hi" });
      s.advance(2 * HOUR);
      s.texts.length = 0;
      return s;
    })
    .when("the server sends details", (s) => s.wa.messenger(msg()))
    .then("they go free-form with no template", (r, s) => {
      expect(r.status).toBe("sent");
      expect(s.texts.map((t) => t.body)).toEqual([
        "Your list for today: 12 leads.",
      ]);
      expect(s.meta.sent).toHaveLength(0);
    });

  story("US-2.3", "Free text inside the window")
    .given("a staff member whose last reply was 25 hours ago", async () => {
      const s = staffFixture();
      await s.inbound("SLM-B", { text: "hi" });
      s.advance(25 * HOUR);
      s.texts.length = 0;
      return s;
    })
    .when("the server sends details", (s) => s.wa.messenger(msg()))
    .then("the window is closed, so the template goes", (r, s) => {
      expect(r.status).toBe("sent");
      expect(s.texts).toHaveLength(0);
      expect(s.meta.sent).toHaveLength(1);
    });

  story("US-2.3", "Free text inside the window")
    .given("an open window but no session send path yet", async () => {
      const s = staffFixture();
      await s.inbound("SLM-B", { text: "hi" });
      s.state.sendTextOk = false;
      return s;
    })
    .when("the server sends details", (s) => s.wa.messenger(msg()))
    .then("the template goes instead", (r, s) => {
      expect(r.status).toBe("sent");
      expect(s.meta.sent).toHaveLength(1);
    });
});

feature("am-staff-wa: never twice, quiet hours, fallback, staff share", () => {
  story("US-2.2", "A message is never sent twice")
    .given("a message already sent", async () => {
      const s = staffFixture();
      await s.wa.messenger(msg());
      return s;
    })
    .when("the same message is sent again the same day", (s) =>
      s.wa.messenger(msg()),
    )
    .then("Meta sees it once and the first result comes back", (r, s) => {
      expect(r.status).toBe("sent");
      expect(s.meta.sent).toHaveLength(1);
    });

  story("US-2.17", "Quiet hours")
    .given("22:00 IST, inside quiet hours (21:00 to 08:00)", () => {
      const s = staffFixture();
      s.f.clock.ms = Date.parse("2026-12-01T16:30:00Z");
      return s;
    })
    .when("a message is due", (s) => s.wa.messenger(msg()))
    .then("it waits and nothing is sent", async (r, s) => {
      expect(r.status).toBe("queued_quiet_hours");
      expect(s.meta.sent).toHaveLength(0);
      expect(await s.wa.store.queued()).toHaveLength(1);
    });

  story("US-2.17", "Quiet hours")
    .given("a message held at 22:00 IST", async () => {
      const s = staffFixture();
      s.f.clock.ms = Date.parse("2026-12-01T16:30:00Z");
      await s.wa.messenger(msg());
      return s;
    })
    .when(
      "the hourly job runs at 03:00, then at 08:30 and again at 09:30",
      async (s) => {
        s.f.clock.ms = Date.parse("2026-12-01T21:30:00Z");
        const night = await s.wa.flush();
        s.f.clock.ms = Date.parse("2026-12-02T03:00:00Z");
        const morning = await s.wa.flush();
        s.f.clock.ms = Date.parse("2026-12-02T04:00:00Z");
        const again = await s.wa.flush();
        return { night, morning, again };
      },
    )
    .then("it is sent once, when quiet hours end", (r, s) => {
      expect(r.night).toMatchObject({ flushed: 0, waiting: 1 });
      expect(r.morning).toMatchObject({ flushed: 1, results: { sent: 1 } });
      expect(r.again).toMatchObject({ flushed: 0 });
      expect(s.meta.sent).toHaveLength(1);
    });

  story("US-2.17", "Quiet hours")
    .given("quiet hours and the setting switched off", () => {
      const s = staffFixture();
      s.f.clock.ms = Date.parse("2026-12-01T16:30:00Z");
      s.overrides[STAFF_WA_KEYS.quietHours] = "off";
      return s;
    })
    .when("a message is due", (s) => s.wa.messenger(msg()))
    .then("it goes at once", (r) => expect(r.status).toBe("sent"));

  story("US-2.16", "Fallback to email")
    .given("a number that cannot receive WhatsApp", () => {
      const s = staffFixture();
      s.consent.set("SLM-B", "no_number");
      return s;
    })
    .when("the server messages them", (s) => s.wa.messenger(msg()))
    .then(
      "the notice goes by email and the failure is logged",
      async (r, s) => {
        expect(r).toEqual({ status: "fell_back_email", reason: "no_number" });
        expect(s.emails).toHaveLength(1);
        expect(s.emails[0]!.kind).toBe("worklist");
        const log = await logToday(s);
        expect(log.at(-1)).toMatchObject({
          status: "fell_back_email",
          reason: "no_number",
        });
      },
    );

  story("US-2.16", "Fallback to email")
    .given("WhatsApp switched off and email switched off too", () => {
      const s = staffFixture();
      s.state.switchOn = false;
      s.state.emailOn = false;
      return s;
    })
    .when(
      "the server messages them, then both are switched on and it is sent again",
      async (s) => {
        const first = await s.wa.messenger(msg());
        s.state.switchOn = true;
        s.state.emailOn = true;
        const second = await s.wa.messenger(msg());
        return { first, second };
      },
    )
    .then("the first is held (nothing claimed) and the second goes", (r, s) => {
      expect(r.first.status).toBe("held");
      expect(r.second.status).toBe("sent");
      expect(s.meta.sent).toHaveLength(1);
    });

  story("US-2.16", "Fallback to email")
    .given("a template Meta accepted and later reported failed", async () => {
      const s = staffFixture();
      await s.wa.messenger(msg());
      return s;
    })
    .when("the failed status arrives twice", async (s) => {
      const id = s.meta.sent[0]!.messageId;
      await s.wa.onStatus({
        messageId: id,
        status: "failed",
        reasonCode: "meta_131026",
      });
      await s.wa.onStatus({
        messageId: id,
        status: "failed",
        reasonCode: "meta_131026",
      });
    })
    .then("the email goes once", async (_r, s) => {
      expect(s.emails).toHaveLength(1);
      const log = await logToday(s);
      expect(log.some((l) => l.reason === "meta_131026")).toBe(true);
    });

  story("US-2.18", "Staff share of the limit")
    .given("a daily limit of 10 with 30% kept for staff", () => {
      const s = staffFixture();
      s.overrides[STAFF_WA_KEYS.dailyLimit] = 10;
      s.overrides[STAFF_WA_KEYS.staffSharePct] = 30;
      return s;
    })
    .when("other sends try 10 times, then staff send 4 messages", async (s) => {
      let inner = 0;
      const guarded = s.wa.guardOtherSends(async () => {
        inner++;
        return { status: "sent", messageId: `m${inner}`, deliveryId: "d" };
      });
      const other = [];
      for (let i = 0; i < 10; i++)
        other.push(
          (
            await guarded({
              userId: "u-x",
              templateId: "t",
              values: {},
              reason: { kind: "trigger", triggerId: "alert", version: 1 },
              requestKey: `alert-${i}`,
            })
          ).status,
        );
      const staff = [];
      for (let i = 0; i < 4; i++)
        staff.push(
          (await s.wa.messenger(msg({ params: [String(i), "2026-12-01"] })))
            .status,
        );
      return { other, staff };
    })
    .then("other sends stop at 7 and staff still get their 3", (r) => {
      expect(r.other.filter((x) => x === "sent")).toHaveLength(7);
      expect(r.other.filter((x) => x === "refused")).toHaveLength(3);
      expect(r.staff).toEqual(["sent", "sent", "sent", "fell_back_email"]);
    });

  story("US-2.18", "Staff share of the limit")
    .given("a daily limit of 10 and no other sends today", () => {
      const s = staffFixture();
      s.overrides[STAFF_WA_KEYS.dailyLimit] = 10;
      return s;
    })
    .when("staff send 10 messages", async (s) => {
      const out = [];
      for (let i = 0; i < 10; i++)
        out.push(
          (await s.wa.messenger(msg({ params: [String(i), "2026-12-01"] })))
            .status,
        );
      return out;
    })
    .then("staff may use the whole limit", (r) =>
      expect(r.every((x) => x === "sent")).toBe(true),
    );
});

feature("am-staff-wa: action notices and taps", () => {
  story("US-2.14", "Action notice with buttons")
    .given("a new action for a person on WhatsApp", async () => {
      const s = staffFixture();
      return { s, id: await raise(s) };
    })
    .when("the ledger's notice reaches the WhatsApp Notify", ({ s, id }) =>
      s.wa.notify(newActionNotice(id)),
    )
    .then("they receive the new-action template", (r, { s }) => {
      expect(r.delivered).toEqual(["whatsapp"]);
      const sent = s.meta.sent[0]!.input as { template: { name: string } };
      expect(sent.template.name).toBe("staff_new_action");
    });

  story("US-2.14", "Action notice with buttons")
    .given("the new-action template was sent", async () => {
      const s = staffFixture();
      const id = await raise(s);
      await s.wa.notify(newActionNotice(id));
      return { s, id };
    })
    .when("the owner taps Accept on it", ({ s }) =>
      s.inbound(OWNER.userId, {
        button: "Accept",
        contextId: s.meta.sent[0]!.messageId,
      }),
    )
    .then(
      "the action is accepted on WhatsApp and a one-line answer goes back",
      async (handled, { s, id }) => {
        expect(handled).toBe(true);
        expect((await s.f.ledger.store.get(id))!.status).toBe("accepted");
        const ev = (await thread(s, id)).find((e) => e.kind === "accepted")!;
        expect(ev).toMatchObject({ actor: OWNER.userId, channel: "whatsapp" });
        expect(s.texts.at(-1)!.body).toMatch(/^Accepted: /);
      },
    );

  story("US-2.14", "Action notice with buttons")
    .given("an open window and a new action", async () => {
      const s = staffFixture();
      await s.inbound(OWNER.userId, { text: "morning" });
      const id = await raise(s);
      await s.wa.notify(newActionNotice(id));
      return { s, id };
    })
    .when("the owner taps Discuss", ({ s, id }) =>
      s.inbound(OWNER.userId, { button: `discuss:${id}`, type: "interactive" }),
    )
    .then(
      "the details came free-form with buttons, and the wish to discuss is in the thread",
      async (_r, { s, id }) => {
        const details = s.texts.find((t) => t.buttons);
        expect(details!.buttons).toEqual([
          { id: `accept:${id}`, label: "Accept" },
          { id: `discuss:${id}`, label: "Discuss" },
        ]);
        const notes = (await thread(s, id)).filter((e) => e.kind === "comment");
        expect(notes.at(-1)).toMatchObject({
          channel: "whatsapp",
          mentions: [RAISER.userId],
        });
        expect((await s.f.ledger.store.get(id))!.status).toBe("proposed");
      },
    );

  const claimed = async () => {
    const s = staffFixture();
    const id = await raise(s);
    await transitionNow(s.f, OWNER, id, "accept", {});
    const c = await transitionNow(s.f, OWNER, id, "claim_done", {
      text: "All calls made",
    });
    if (!c.ok) throw new Error(c.message);
    await s.wa.notify({
      kind: "verify_request",
      toUserId: RAISER.userId,
      link: `/octa/actions/${id}`,
      summary: "Please confirm done",
      actionId: id,
    });
    return { s, id };
  };

  story("US-2.15", "Confirm by tap")
    .given("an action claimed done that only the raiser can verify", claimed)
    .when("the raiser taps Confirm on the verification request", ({ s }) =>
      s.inbound(RAISER.userId, {
        button: "Confirm",
        contextId: s.meta.sent[0]!.messageId,
      }),
    )
    .then("the action closes", async (_r, { s, id }) => {
      expect(
        (s.meta.sent[0]!.input as { template: { name: string } }).template.name,
      ).toBe("staff_verification_request");
      expect((await s.f.ledger.store.get(id))!.status).toBe("closed");
      expect(s.texts.at(-1)!.body).toMatch(/^Confirmed done and closed/);
    });

  story("US-2.15", "Confirm by tap")
    .given("an action claimed done that only the raiser can verify", claimed)
    .when(
      "the raiser taps Reject, then replies with the reason",
      async ({ s }) => {
        await s.inbound(RAISER.userId, {
          button: "Reject",
          contextId: s.meta.sent[0]!.messageId,
        });
        await s.inbound(RAISER.userId, {
          text: "Only half the calls are in the CRM",
        });
      },
    )
    .then(
      "the action reopens with a request for the reason, and the reason lands in the thread",
      async (_r, { s, id }) => {
        expect((await s.f.ledger.store.get(id))!.status).toBe("in_progress");
        expect(s.texts.map((t) => t.body).join("\n")).toMatch(
          /Reply with the reason/,
        );
        const notes = (await thread(s, id)).filter((e) => e.kind === "comment");
        expect(notes.at(-1)!.text).toMatch(/Only half the calls/);
        expect(notes.at(-1)!.channel).toBe("whatsapp");
      },
    );

  story("US-2.20", "One thread")
    .given("an action the owner was messaged about", async () => {
      const s = staffFixture();
      const id = await raise(s);
      await s.wa.notify(newActionNotice(id));
      return { s, id };
    })
    .when("the owner replies with an update", ({ s }) =>
      s.inbound(OWNER.userId, { text: "Spoke to the team, starting Monday" }),
    )
    .then(
      "the same message is in the action's thread with author and channel",
      async (_r, { s, id }) => {
        const ev = (await thread(s, id)).find((e) => e.kind === "comment")!;
        expect(ev).toMatchObject({
          actor: OWNER.userId,
          channel: "whatsapp",
          text: "Spoke to the team, starting Monday",
        });
      },
    );

  story("US-2.20", "One thread")
    .given("an owner's reply already applied", async () => {
      const s = staffFixture();
      const id = await raise(s);
      await s.wa.notify(newActionNotice(id));
      await s.inbound(OWNER.userId, {
        text: "Update one",
        messageId: "wamid.in.same",
      });
      return { s, id };
    })
    .when("Meta delivers the same message again", ({ s }) =>
      s.inbound(OWNER.userId, {
        text: "Update one",
        messageId: "wamid.in.same",
      }),
    )
    .then("the thread has it once", async (_r, { s, id }) => {
      const notes = (await thread(s, id)).filter((e) => e.kind === "comment");
      expect(notes).toHaveLength(1);
    });

  story("US-2.8", "A reply that could belong to two actions")
    .given("two open actions the owner was messaged about", async () => {
      const s = staffFixture();
      const a = await raise(s, "Call back the advised patients still out");
      const b = await raise(s, "Review the cardiology counselling slots");
      await s.wa.notify(newActionNotice(a));
      await s.wa.notify(newActionNotice(b));
      return { s, a, b };
    })
    .when(
      "the owner replies without saying which, then answers 2",
      async ({ s }) => {
        await s.inbound(OWNER.userId, { text: "Will finish this by Friday" });
        const asked = s.texts.at(-1)!.body;
        await s.inbound(OWNER.userId, { text: "2" });
        return asked;
      },
    )
    .then(
      "the server asks which, then files it on the one picked",
      async (asked, { s, a, b }) => {
        expect(asked).toMatch(/Which action is this about\?/);
        const first = (await thread(s, a)).filter((e) => e.kind === "comment");
        const second = (await thread(s, b)).filter((e) => e.kind === "comment");
        // newest first: option 1 is the action messaged last
        expect(first.length + second.length).toBe(1);
        expect([...first, ...second][0]!.text).toBe(
          "Will finish this by Friday",
        );
      },
    );
});

feature("am-staff-wa: worklist replies", () => {
  story("US-2.7", "Parse a reply")
    .given("an SLM with two leads on today's list", () => {
      const s = staffFixture();
      s.item({});
      s.item({});
      return s;
    })
    .when("they reply 'L-1002 done'", (s) =>
      s.inbound("SLM-B", { text: "L-1002 done" }),
    )
    .then(
      "the item is updated with the code and a one-line confirmation is sent",
      (_r, s) => {
        expect(s.replies).toEqual([
          expect.objectContaining({
            fromUserId: "SLM-B",
            itemId: "W-2",
            code: "done",
            rawText: "L-1002 done",
          }),
        ]);
        expect(s.texts.at(-1)!.body).toBe("Lead L-1002: done. Noted.");
      },
    );

  story("US-2.7", "Parse a reply")
    .given("an SLM with leads on today's list", () => {
      const s = staffFixture();
      s.item({});
      s.item({});
      return s;
    })
    .when(
      "they reply by list number with a call-back date and a lost reason",
      async (s) => {
        await s.inbound("SLM-B", { text: "1 cb 15/12" });
        await s.inbound("SLM-B", { text: "#2 lost went to another hospital" });
      },
    )
    .then("the callback date and the reason are recorded", (_r, s) => {
      expect(s.replies[0]).toMatchObject({
        itemId: "W-1",
        code: "call_back",
        callbackOn: "2026-12-15",
      });
      expect(s.replies[1]).toMatchObject({
        itemId: "W-2",
        code: "lost",
        reason: "went to another hospital",
      });
    });

  story("US-2.7", "Parse a reply")
    .given("reply words changed in settings", () => {
      const s = staffFixture();
      s.overrides[STAFF_WA_KEYS.replyWords("done")] = "ho gaya,done";
      s.item({});
      return s;
    })
    .when("the SLM replies with the new word", (s) =>
      s.inbound("SLM-B", { text: "L-1001 ho gaya" }),
    )
    .then("it is read as done", (_r, s) =>
      expect(s.replies[0]).toMatchObject({ code: "done" }),
    );

  story("US-2.7", "Parse a reply")
    .given("an SLM", () => {
      const s = staffFixture();
      s.item({});
      return s;
    })
    .when("they name a lead that is not on their list", (s) =>
      s.inbound("SLM-B", { text: "L-9999 done" }),
    )
    .then("it is refused with the reason and nothing changes", (_r, s) => {
      expect(s.replies).toHaveLength(0);
      expect(s.texts.at(-1)!.body).toMatch(/not on your open list/);
    });

  story("US-2.8", "Unclear reply")
    .given("an SLM with a list", () => {
      const s = staffFixture();
      s.item({});
      s.item({});
      return s;
    })
    .when("they send two replies the server cannot map", async (s) => {
      await s.inbound("SLM-B", { text: "will do it after lunch" });
      await s.inbound("SLM-B", { text: "ok sir" });
    })
    .then("it asks once, and both texts are kept", async (_r, s) => {
      expect(s.texts.filter((t) => t.body === TEXT.unclear)).toHaveLength(1);
      const kept = (await logToday(s)).filter((l) => l.direction === "in");
      expect(kept.map((k) => k.text)).toEqual([
        "will do it after lunch",
        "ok sir",
      ]);
      expect(kept.map((k) => k.status)).toEqual([
        "unclear_asked",
        "unclear_kept",
      ]);
      expect(s.replies).toHaveLength(0);
    });

  story("US-2.8", "Unclear reply")
    .given("an SLM with two leads", () => {
      const s = staffFixture();
      s.item({});
      s.item({});
      return s;
    })
    .when("they reply 'lost' with no lead and no reason", (s) =>
      s.inbound("SLM-B", { text: "lost" }),
    )
    .then("the server asks which lead and nothing changes", (_r, s) => {
      expect(s.replies).toHaveLength(0);
      expect(s.texts.at(-1)!.body).toMatch(
        /Which lead\?[\s\S]*L-1001[\s\S]*L-1002/,
      );
    });

  story("US-2.8", "Unclear reply")
    .given("an SLM", () => {
      const s = staffFixture();
      s.item({});
      return s;
    })
    .when("they reply 'L-1001 lost', then give the reason", async (s) => {
      await s.inbound("SLM-B", { text: "L-1001 lost" });
      await s.inbound("SLM-B", { text: "chose surgery elsewhere" });
    })
    .then("the reason is asked once and recorded", (_r, s) => {
      expect(s.replies).toEqual([
        expect.objectContaining({
          code: "lost",
          reason: "chose surgery elsewhere",
        }),
      ]);
    });

  story("US-2.8", "Unclear reply")
    .given("a message from a number that is not staff", staffFixture)
    .when("it arrives", (s) => handleNotStaff(s))
    .then("it is left to the webhook's own counting", (handled) =>
      expect(handled).toBe(false),
    );
});

async function handleNotStaff(s: StaffFixture) {
  return handleStaffInbound(
    {
      wa: s.wa,
      settings: s.deps.settings,
      now: s.f.now,
      userByPhone: async () => null,
      principal: async () => null,
      tools: async () => s.f,
      openItems: async () => [],
      worklistSink: async () => ({
        ok: false,
        reason: "refused",
        message: "no",
      }),
    },
    {
      from: "+919700000001",
      messageId: "x",
      at: s.f.now().toISOString(),
      type: "text",
      text: "hi",
    },
  );
}

feature("am-staff-wa: no patient identity, settings", () => {
  // A probe built at run time (synthetic id shape and a digit run), so no identifier sits in the source.
  const leaky = `Patient ${"SYN"}${"0".repeat(5)}1 on ${"9".repeat(10)} asked for a call back`;
  story("US-2.6", "No patient identity in staff messages")
    .given(
      "every builder, fed a summary that carries a patient id and a phone",
      () => null,
    )
    .when("each staff message is composed", () => {
      const out: unknown[] = [];
      for (const kind of NOTICE_KINDS as readonly NoticeKind[])
        out.push(
          noticeMessage(
            {
              kind,
              toUserId: "u-x",
              link: "/octa/actions/A-1",
              summary: leaky,
              actionId: "A-1",
            },
            { unit: "syn-north", due: "2026-12-10" },
          ),
        );
      out.push(
        TEXT.accepted(leaky),
        TEXT.discuss(leaky, "Person u-cluster"),
        TEXT.confirmed(leaky),
        TEXT.rejectedAskReason(leaky),
        TEXT.reasonNoted(leaky),
        TEXT.noted(leaky),
        TEXT.claimed(leaky),
        TEXT.refused(leaky),
        TEXT.whichAction([leaky, leaky]),
        TEXT.whichItem(["L-1001"]),
        TEXT.unclear,
        TEXT.lostReason("L-1001"),
        TEXT.callbackDate("L-1001"),
        TEXT.notOnList("L-1001"),
        TEXT.itemDone({ crmLeadId: "L-1001" }, "lost", leaky),
      );
      return out;
    })
    .then("none has a patient name, phone or UHID", (out) =>
      expect(findPatientIdentifiers(out)).toEqual([]),
    );

  story("US-2.6", "No patient identity in staff messages")
    .given("an open window", async () => {
      const s = staffFixture();
      await s.inbound("SLM-B", { text: "hi" });
      return s;
    })
    .when(
      "a caller passes text and values with a patient id and a phone",
      (s) =>
        s.wa.messenger(msg({ text: leaky, params: [leaky, "2026-12-01"] })),
    )
    .then("what reaches WhatsApp is redacted", (_r, s) => {
      expect(findPatientIdentifiers(s.texts)).toEqual([]);
      expect(
        findPatientIdentifiers(
          s.meta.sent.map((x) => (x.input as { params: unknown }).params),
        ),
      ).toEqual([]);
    });

  story("US-2.6", "No patient identity in staff messages")
    .given("an action owner's reply carrying a phone", async () => {
      const s = staffFixture();
      const id = await raise(s);
      await s.wa.notify(newActionNotice(id));
      return { s, id };
    })
    .when("it is filed", ({ s }) => s.inbound(OWNER.userId, { text: leaky }))
    .then("the thread and the log keep it redacted", async (_r, { s, id }) => {
      expect(findPatientIdentifiers(await thread(s, id))).toEqual([]);
      expect(findPatientIdentifiers(await logToday(s))).toEqual([]);
    });

  story("US-2.18", "Every number is a setting")
    .given("the staff WhatsApp settings", () => null)
    .when("they are looked up in the settings catalogue", () =>
      [
        "enabled",
        "windowHours",
        "quietHours",
        "repliesInQuiet",
        "dailyLimit",
        "staffSharePct",
        "emailFallback",
        "askExpiryHours",
        "recentActionDays",
      ].map((k) => definitionFor(STAFF_WA_KEYS[k as "enabled"])),
    )
    .then(
      "each is registered with a best practice inside its allowed range",
      (defs) => {
        for (const d of defs) {
          expect(d).toBeDefined();
          if (d!.allowed.kind === "int") {
            expect(Number(d!.bestPractice)).toBeGreaterThanOrEqual(
              d!.allowed.min,
            );
            expect(Number(d!.bestPractice)).toBeLessThanOrEqual(d!.allowed.max);
          }
        }
      },
    );

  story("US-2.7", "Reply parsing helpers")
    .given("the default reply words", async () => {
      const s = staffFixture();
      return replyWords(s.deps.settings, "2026-12-01");
    })
    .when("replies are parsed", (words) => ({
      a: parseWorklistReply("L-1001 not reachable", words),
      b: parseWorklistReply("3 CB tomorrow", words),
      c: parseWorklistReply("thanks", words),
      d: parseCallbackDay("tomorrow", "2026-12-01"),
      e: parseCallbackDay("05/01", "2026-12-01"),
      f: parseCallbackDay("30/11/2026", "2026-12-01"),
      quiet: [
        inQuietHours(new Date("2026-12-01T16:30:00Z"), 21, 8),
        inQuietHours(new Date("2026-12-01T04:30:00Z"), 21, 8),
      ],
      key: messageKey(msg(), "2026-12-01") === messageKey(msg(), "2026-12-01"),
    }))
    .then("codes, leads and dates come out right", (r) => {
      expect(r.a).toEqual({ lead: "L-1001", code: "not_reachable", rest: "" });
      expect(r.b).toEqual({ lead: "3", code: "call_back", rest: "tomorrow" });
      expect(r.c).toBeNull();
      expect(r.d).toBe("2026-12-02");
      expect(r.e).toBe("2027-01-05");
      expect(r.f).toBeNull();
      expect(r.quiet).toEqual([true, false]);
      expect(r.key).toBe(true);
    });
});

feature("am-staff-wa: through Meta's signed webhook", () => {
  story("US-2.7", "Parse a reply")
    .given(
      "the staff hooks installed on the real webhook, and an SLM with a lead",
      () => {
        const s = staffFixture();
        s.item({});
        return s;
      },
    )
    .when(
      "fake Meta posts a signed reply 'L-1001 done' and a STOP from the same number",
      async (s) => {
        const saved = { db: platform.db, now: platform.now };
        const keywords: string[] = [];
        const savedKeyword = waHooks.recipients.onKeyword;
        platform.db = memoryDb();
        platform.now = s.f.now;
        setWaSecretsLoader(async () => ({ appSecret: s.meta.appSecret }));
        staffHooks.inbound = (m) => handleStaffInbound(s.replyDeps, m);
        waHooks.recipients.onKeyword = async (_p, k) => void keywords.push(k);
        try {
          const app = express();
          app.post(
            "/hook",
            express.raw({ type: () => true }),
            (req, res, next) => void webhook.receive(req, res, next),
          );
          const post = (h: { body: string; signature: string }) =>
            request(app)
              .post("/hook")
              .set("content-type", "application/json")
              .set("x-hub-signature-256", h.signature)
              .send(h.body);
          const reply = s.meta.inboundText(
            s.phoneOf("SLM-B"),
            "L-1001 done",
            s.f.now(),
          );
          const a = (await post(reply)).status;
          const b = (await post(reply)).status; // Meta retries
          const stop = (
            await post(
              s.meta.inboundText(s.phoneOf("SLM-B"), "STOP", s.f.now()),
            )
          ).status;
          return { a, b, stop, keywords };
        } finally {
          staffHooks.inbound = null;
          waHooks.recipients.onKeyword = savedKeyword;
          setWaSecretsLoader();
          platform.db = saved.db;
          platform.now = saved.now;
        }
      },
    )
    .then("the item is updated once and STOP still reaches consent", (r, s) => {
      expect([r.a, r.b, r.stop]).toEqual([200, 200, 200]);
      expect(s.replies).toHaveLength(1);
      expect(s.replies[0]).toMatchObject({ itemId: "W-1", code: "done" });
      expect(r.keywords).toEqual(["STOP"]);
    });
});
