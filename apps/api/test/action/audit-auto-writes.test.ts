/** am-audit-rules: US-4.13, 4.14, 4.15 automatic CRM writes, with a fake CRM adapter and a fake journey book. */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import {
  CRM_CHANGE_TYPES,
  type CrmChangeRequest,
} from "../../src/action/contracts.js";
import { createReplySink } from "../../src/action/worklist/reply.js";
import { principal } from "./detection-fixtures.js";
import { auditFixture, type AuditFixture } from "./audit-fixtures.js";

const handOff = async (s: AuditFixture, journeyId = "J-approved") => {
  const item = await s.listItem();
  return {
    item,
    r: await s.auto.handOff({
      journeyId,
      unitKey: item.unitKey,
      crmLeadId: item.crmLeadId,
      slmId: item.slmId,
      worklistItemId: item.id,
      due: "2026-12-02",
    }),
  };
};

/** A call-back reply through am-worklist's own sink, with the follow-up hook. */
const callBack = async (s: AuditFixture, fromUserId: string, on: string) => {
  const item = await s.listItem();
  const sink = createReplySink(s.worklist, s.now, {
    onCallBack: (i) => s.auto.followUpFromReply(i),
  });
  const reply = await sink({
    fromUserId,
    itemId: item.id,
    code: "call_back",
    callbackOn: on,
    rawText: `cb ${on}`,
    at: s.now().toISOString(),
  });
  return { item, reply };
};

feature("am-audit-rules: automatic writes", () => {
  story("US-4.13", "Automatic call task")
    .given("an approved journey that hands a patient's lead to an SLM", () =>
      auditFixture(),
    )
    .when("the hand-off runs", (s) => handOff(s))
    .then(
      "a call task is created in the CRM for that SLM, linked to the worklist item",
      ({ item, r }, s) => {
        expect(r).toEqual({ status: "done", route: "api" });
        expect(s.crm.tasks).toEqual([
          {
            crmLeadId: "LD-00042",
            toSlm: "u-slm-b",
            worklistItemId: item.id,
            due: "2026-12-02",
          },
        ]);
        expect(s.crm.calls[0]!.requester).toEqual({
          kind: "automatic",
          source: "journey",
          ref: "J-approved",
        });
      },
    )
    .then("the write is in the locked record", (_r, s) => {
      expect(s.sink.entries()).toEqual([
        expect.objectContaining({
          kind: "write",
          actor: "system:journey",
          ref: "crm:create_call_task:LD-00042",
          detail: expect.objectContaining({
            status: "done",
            sourceRef: "J-approved",
          }),
        }),
      ]);
    });

  story("US-4.14", "Automatic follow-up date")
    .given("an SLM's lead on their list", () => auditFixture())
    .when("the SLM replies call back on a date", (s) =>
      callBack(s, "u-slm-b", "2026-12-04"),
    )
    .then(
      "the follow-up date is set in the CRM and read back",
      ({ reply }, s) => {
        expect(reply.ok).toBe(true);
        expect(s.crm.followUps.get("LD-00042")).toBe("2026-12-04");
        expect(s.crm.readBacks).toBe(1);
        expect(s.crm.calls[0]).toMatchObject({
          type: "set_follow_up",
          fields: { followUpOn: "2026-12-04" },
          requester: { kind: "automatic", source: "slm_reply" },
        });
        expect(
          s.sink.entries().find((e) => e.ref === "crm:set_follow_up:LD-00042")
            ?.detail.status,
        ).toBe("done");
      },
    );

  story("US-4.14", "Automatic follow-up date")
    .given("a CRM that does not show the new date on read back", () => {
      const s = auditFixture();
      s.crm.breakReadBack = true;
      return s;
    })
    .when("the SLM replies call back on a date", (s) =>
      callBack(s, "u-slm-b", "2026-12-04"),
    )
    .then(
      "the reply still stands and the mismatch is recorded, not marked done",
      ({ reply }, s) => {
        expect(reply.ok).toBe(true);
        expect(
          s.sink.entries().find((e) => e.ref === "crm:set_follow_up:LD-00042")
            ?.detail.status,
        ).toBe("mismatch");
      },
    );

  story("US-4.15", "Limits on automatic writes")
    .given("another SLM's lead", () => auditFixture())
    .when("a different SLM replies call back on it", (s) =>
      callBack(s, "u-slm-c", "2026-12-04"),
    )
    .then("nothing reaches the CRM", ({ reply }, s) => {
      expect(reply.ok).toBe(false);
      expect(s.crm.calls).toEqual([]);
    });

  story("US-4.15", "Limits on automatic writes")
    .given("a journey that is not approved", () => auditFixture())
    .when("it tries to hand off", (s) => handOff(s, "J-draft"))
    .then("the call task is refused", ({ r }, s) => {
      expect(r).toEqual({
        status: "refused",
        route: null,
        reason: "journey_not_approved",
      });
      expect(s.crm.calls).toEqual([]);
      expect(s.sink.entries()[0]!.detail.status).toBe("refused");
    });

  // Every pairing other than journey → call task and slm_reply → follow-up is refused.
  for (const source of ["journey", "slm_reply"] as const)
    for (const type of CRM_CHANGE_TYPES.filter(
      (t) =>
        t !== (source === "journey" ? "create_call_task" : "set_follow_up"),
    ))
      story("US-4.15", "Limits on automatic writes")
        .given(`an automatic request from ${source}`, async () => {
          const s = auditFixture();
          return { s, item: await s.listItem() };
        })
        .when(`it asks for ${type}`, ({ s, item }) =>
          s.auto.apply({
            type,
            unitKey: item.unitKey,
            crmLeadId: item.crmLeadId,
            fields: { toSlm: "u-slm-c" },
            requester: {
              kind: "automatic",
              source,
              ref: source === "journey" ? "J-approved" : item.id,
            },
            retryKey: `t:${source}:${type}`,
          }),
        )
        .then("it is refused before the CRM", (r, { s }) => {
          expect(r).toMatchObject({
            status: "refused",
            reason: "type_not_allowed_for_source",
          });
          expect(s.crm.calls).toEqual([]);
        });

  const allowedCase = async (s: AuditFixture) => {
    const item = await s.listItem();
    const req: CrmChangeRequest = {
      type: "create_call_task",
      unitKey: item.unitKey,
      crmLeadId: item.crmLeadId,
      fields: { toSlm: item.slmId, due: "2026-12-02", worklistItemId: item.id },
      requester: { kind: "automatic", source: "journey", ref: "J-approved" },
      retryKey: "k1",
    };
    return { s, item, req };
  };
  const refusals: [
    string,
    (c: Awaited<ReturnType<typeof allowedCase>>) => Promise<void> | void,
    string,
  ][] = [
    [
      "a person's request without preview and confirm",
      (c) => {
        c.req.requester = { kind: "person", userId: "u-uh-north" };
      },
      "not_automatic",
    ],
    [
      "a call task carrying a note",
      (c) => {
        c.req.fields.note = "free text";
      },
      "fields_not_allowed",
    ],
    [
      "a call task for an SLM who does not hold the item",
      (c) => {
        c.req.fields.toSlm = "u-slm-c";
      },
      "not_the_items_slm",
    ],
    [
      "a call task for another lead than the item's",
      (c) => {
        c.req.crmLeadId = "LD-09999";
      },
      "not_the_items_slm",
    ],
    [
      "journey call tasks switched off",
      async (c) => {
        await c.s.settings.apply(principal("u-admin"), {
          key: "audit.auto_write.journey_call_task",
          unitKey: null,
          value: "off",
          startsOn: "2026-12-01",
        });
      },
      "source_switched_off",
    ],
    [
      "a follow-up that is not the item's own call-back reply",
      (c) => {
        c.req = {
          ...c.req,
          type: "set_follow_up",
          fields: { followUpOn: "2026-12-04" },
          requester: { kind: "automatic", source: "slm_reply", ref: c.item.id },
        };
      },
      "not_own_slm_reply",
    ],
  ];
  for (const [what, change, code] of refusals)
    story("US-4.15", "Limits on automatic writes")
      .given(what, async () => {
        const c = await allowedCase(auditFixture());
        await change(c);
        return c;
      })
      .when("it is attempted", (c) => c.s.auto.apply(c.req))
      .then(`it is refused (${code}) and the CRM is not called`, (r, c) => {
        expect(r).toEqual({ status: "refused", route: null, reason: code });
        expect(c.s.crm.calls).toEqual([]);
      });

  story("US-4.15", "Limits on automatic writes")
    .given("the same allowed request with nothing changed", async () =>
      allowedCase(auditFixture()),
    )
    .when("it is attempted", (c) => c.s.auto.apply(c.req))
    .then(
      "it goes through (the refusals above are the limits, not a broken path)",
      (r) => {
        expect(r.status).toBe("done");
      },
    );
});
