/**
 * Lane am-wa-push on the staff channel: C3 quick-reply payloads on staff templates, the worklist sent as free
 * text after a tap on the daily template (or "list"), and a typed button word acting as the tap. Synthetic
 * staff and leads only; nothing reaches Meta.
 */
import { expect } from "vitest";
import type { Notice } from "../../apps/api/src/action/contracts.js";
import {
  isListRequest,
  typedTap,
} from "../../apps/api/src/action/notify/staff-replies.js";
import { worklistMessage } from "../../apps/api/src/action/worklist/messages.js";
import {
  confirm,
  previewRaise,
} from "../../apps/api/src/action/tools/writes.js";
import { feature, story } from "./gwt.js";
import { findPatientIdentifiers } from "./pii.js";
import { PRINCIPALS } from "./principals.js";
import { RAISE } from "./ledger-fixture.js";
import { staffFixture, type StaffFixture } from "./staff-wa-fixture.js";

const OWNER = PRINCIPALS.unitHeadNorth;
const RAISER = PRINCIPALS.clusterHead;

async function raise(s: StaffFixture) {
  const pv = await previewRaise(s.f, RAISER, RAISE);
  if (!pv.ok) throw new Error(pv.message);
  const r = await confirm(
    s.f,
    RAISER,
    {
      token: pv.preview.token,
      idempotencyKey: `raise-${Math.random()}`.replace(".", ""),
    },
    "website",
  );
  if (!r.ok) throw new Error(r.message);
  return (r.result as { actionId: string }).actionId;
}
const notice = (actionId: string): Notice => ({
  kind: "action_new",
  toUserId: OWNER.userId,
  link: `/octa/actions/${actionId}`,
  summary: "New action for you",
  actionId,
});

feature("am-wa-push: quick replies on staff templates (C3)", () => {
  story("US-2.14", "Reply buttons on the template (C3)")
    .given(
      "a new-action template with Accept and Discuss reply buttons",
      async () => {
        const s = staffFixture();
        s.templateButtons.set("new_action", [
          { type: "quick_reply", text: "Accept" },
          { type: "quick_reply", text: "Discuss" },
        ]);
        return { s, id: await raise(s) };
      },
    )
    .when("the new-action notice goes out as the template", ({ s, id }) =>
      s.wa.notify(notice(id)),
    )
    .then(
      "each reply button's payload names the action, in order",
      (r, { s, id }) => {
        expect(r.delivered).toEqual(["whatsapp"]);
        expect(s.payloads).toEqual([
          {
            template: "staff_new_action",
            payloads: [`accept:${id}`, `discuss:${id}`],
          },
        ]);
      },
    );

  story("US-2.14", "Reply buttons on the template (C3)")
    .given("the template has reply buttons and was sent", async () => {
      const s = staffFixture();
      s.templateButtons.set("new_action", [
        { type: "quick_reply", text: "Accept" },
        { type: "quick_reply", text: "Discuss" },
      ]);
      const id = await raise(s);
      await s.wa.notify(notice(id));
      return { s, id };
    })
    .when("the owner taps Accept (Meta returns the payload)", ({ s, id }) =>
      s.inbound(OWNER.userId, { button: `accept:${id}` }),
    )
    .then("the action is accepted", async (_r, { s, id }) => {
      expect((await s.f.ledger.store.get(id))!.status).toBe("accepted");
    });

  story("US-2.14", "Reply buttons on the template (C3)")
    .given("a template with no reply buttons", async () => {
      const s = staffFixture();
      return { s, id: await raise(s) };
    })
    .when("the notice goes out", ({ s, id }) => s.wa.notify(notice(id)))
    .then("no payloads are sent", (_r, { s }) => {
      expect(s.payloads.map((p) => p.payloads)).toEqual([null]);
    });
});

feature("am-wa-push: typed button words act as taps", () => {
  story("US-2.14", "A typed button word")
    .given("the new-action template was sent to the owner", async () => {
      const s = staffFixture();
      const id = await raise(s);
      await s.wa.notify(notice(id));
      return { s, id };
    })
    .when("the owner types 'accept' in reply", ({ s }) =>
      s.inbound(OWNER.userId, {
        text: "accept",
        contextId: s.meta.sent[0]!.messageId,
      }),
    )
    .then("it acts as the Accept tap", async (_r, { s, id }) => {
      expect((await s.f.ledger.store.get(id))!.status).toBe("accepted");
      expect(s.texts.at(-1)!.body).toMatch(/^Accepted: /);
    });

  story("US-2.14", "A typed button word")
    .given("button words in any case", () => null)
    .when("they are read", () => [
      typedTap("Accept"),
      typedTap(" REJECT. "),
      typedTap("confirm!"),
      typedTap("accept the plan"),
      typedTap("accept:A-1"),
    ])
    .then("only a reply that is exactly a word counts", (r) => {
      expect(r).toEqual(["Accept", "REJECT", "confirm", undefined, undefined]);
    });
});

feature("am-wa-push: the worklist after a tap on the daily template", () => {
  story("US-2.5", "Daily list")
    .given("the daily worklist template", () => null)
    .when("it is composed", () =>
      worklistMessage("SLM-B", "2026-12-01", 2, null),
    )
    .then("it carries a Show list button for that list", (m) => {
      expect(m.buttons).toEqual([
        { id: "list:SLM-B~2026-12-01", label: "Show list" },
      ]);
    });

  story("US-2.5", "Daily list")
    .given(
      "an SLM with two leads, whose daily template has a Show list reply button",
      async () => {
        const s = staffFixture();
        s.templateButtons.set("daily_worklist", [
          { type: "quick_reply", text: "Show list" },
        ]);
        s.item({});
        s.item({ doctor: null, daysSinceContact: null });
        await s.wa.messenger(worklistMessage("SLM-B", "2026-12-01", 2, null));
        return s;
      },
    )
    .when("they tap Show list", (s) =>
      s.inbound("SLM-B", { button: "list:SLM-B~2026-12-01" }),
    )
    .then(
      "the template carried the payload, and the list goes back as free text in the window",
      (_r, s) => {
        expect(s.payloads.at(-1)).toEqual({
          template: "staff_daily_worklist",
          payloads: ["list:SLM-B~2026-12-01"],
        });
        const body = s.texts.at(-1)!.body;
        expect(body).toContain("1. CRM L-1001 | Cardiology | Dr Synthetic");
        expect(body).toContain("2. CRM L-1002");
        expect(body).toContain("never contacted");
        expect(body).toMatch(/Reply with the lead number and/);
        expect(findPatientIdentifiers(s.texts)).toEqual([]);
      },
    );

  story("US-2.5", "Daily list")
    .given(
      "an SLM whose template had no payload (Meta returns the text)",
      () => {
        const s = staffFixture();
        s.item({});
        return s;
      },
    )
    .when("they tap Show list, then later type 'List'", async (s) => {
      await s.inbound("SLM-B", { button: "Show list" });
      s.advance(3_600_000);
      await s.inbound("SLM-B", { text: "List" });
    })
    .then("the list is sent each time", (_r, s) => {
      const lists = s.texts.filter((t) => t.body.includes("CRM L-1001"));
      expect(lists).toHaveLength(2);
    });

  story("US-2.5", "Daily list")
    .given("list requests in their forms", () => null)
    .when("they are read", () => [
      isListRequest("list:SLM-B~2026-12-01"),
      isListRequest("Show list"),
      isListRequest(" list. "),
      isListRequest("L-1001 done"),
      isListRequest(undefined),
    ])
    .then("only a list request counts", (r) => {
      expect(r).toEqual([true, true, true, false, false]);
    });
});
