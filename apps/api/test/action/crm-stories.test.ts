/**
 * am-crm-adapter acceptance tests: PRD Phase 4 US-4.1 - 4.9 (single changes), GIVEN / WHEN / THEN against the
 * fake OCTA, through the real crm_change and confirm_write tools in the test host. Synthetic data only.
 */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import { sendOnce } from "../../src/action/notify/email.js";
import {
  NORTH,
  SOUTH,
  UH_NORTH,
  apiSetup,
  crmSetup,
  seedOcta,
  slmId,
  type CrmSetup,
} from "./crm-fixtures.js";

type Out = { ok: boolean; result?: unknown; error?: { message: string } };
const res = <T = Record<string, unknown>>(o: Out) => o.result as T;

/** A reassign of one of SLM-A's open leads (syn-north) to SLM-B, previewed by the north Unit Head. */
async function reassignArgs(s: CrmSetup) {
  const lead = await s.openLead(NORTH, "SLM-A");
  return {
    lead,
    args: {
      type: "reassign_lead",
      unitKey: NORTH,
      crmLeadId: lead.crmLeadId,
      toSlm: slmId("SLM-B"),
    },
  };
}

feature("am-crm-adapter: one CRM change", () => {
  story("US-4.1", "Preview a change")
    .given("a Unit Head and an open lead in their unit", () => apiSetup())
    .when("they ask to reassign the lead", async (s) => {
      const { lead, args } = await reassignArgs(s);
      return { s, lead, out: await s.call(UH_NORTH, "crm_change", args) };
    })
    .then(
      "the server returns the current and proposed values and a token that expires in 10 minutes",
      ({ s, out }) => {
        const r = res<{
          ok: boolean;
          preview: {
            current: { slm: string };
            proposed: { slm: string };
            token: string;
            expiresAt: string;
            route: string;
          };
        }>(out as Out);
        expect(r.ok).toBe(true);
        expect(r.preview.current).toEqual({ slm: "SLM-A" });
        expect(r.preview.proposed).toEqual({ slm: "SLM-B" });
        expect(r.preview.route).toBe("api");
        expect(r.preview.token.length).toBeGreaterThan(20);
        expect(Date.parse(r.preview.expiresAt) - s.host.now().getTime()).toBe(
          10 * 60_000,
        );
      },
    )
    .then("nothing changes", async ({ s, lead }) => {
      expect(s.octa.calls).toHaveLength(0);
      expect(s.octa.records.get(lead.crmLeadId)!.slm).toBe("SLM-A");
      expect(await s.store.changes(NORTH)).toHaveLength(0);
    });

  story("US-4.1", "Preview a change")
    .given("each of the four lead change types", () => apiSetup())
    .when("each is previewed", async (s) => {
      const lead = await s.openLead(NORTH, "SLM-A");
      const base = { unitKey: NORTH, crmLeadId: lead.crmLeadId };
      return Promise.all([
        s.call(UH_NORTH, "crm_change", {
          ...base,
          type: "set_follow_up",
          followUpOn: "2026-12-05",
        }),
        s.call(UH_NORTH, "crm_change", {
          ...base,
          type: "add_note",
          note: "Asked to call after the weekend",
          outcome: "call_back",
        }),
        s.call(UH_NORTH, "crm_change", {
          ...base,
          type: "create_call_task",
          due: "2026-12-03",
        }),
      ]);
    })
    .then("each returns proposed values and a token", (outs) => {
      for (const o of outs) {
        const r = res<{ ok: boolean; preview: { token: string } }>(o as Out);
        expect(r.ok).toBe(true);
        expect(r.preview.token).toBeTruthy();
      }
      expect(
        res<{ preview: { proposed: unknown } }>(outs[0] as Out).preview
          .proposed,
      ).toEqual({ followUpOn: "2026-12-05" });
    });

  story("US-4.2", "Confirm a change")
    .given("a valid token for a reassign, the API route set", async () => {
      const s = await apiSetup();
      const { lead, args } = await reassignArgs(s);
      return { s, lead, token: await s.previewToken(UH_NORTH, args) };
    })
    .when("the Unit Head confirms", async ({ s, token }) =>
      s.confirm(UH_NORTH, token),
    )
    .then(
      "the change is made through the API and read back",
      (out, { s, lead }) => {
        const r = res<{
          ok: boolean;
          result: { status: string; route: string };
        }>(out as Out);
        expect(r.ok).toBe(true);
        expect(r.result).toMatchObject({ status: "done", route: "api" });
        expect(s.octa.records.get(lead.crmLeadId)!.slm).toBe("SLM-B");
        expect(s.robot.calls).toHaveLength(0);
      },
    )
    .then(
      "the request, the route and the outcome are recorded, in the locked record too",
      async (_o, { s, lead }) => {
        const [c] = await s.store.changes(NORTH);
        expect(c).toMatchObject({
          type: "reassign_lead",
          crmLeadId: lead.crmLeadId,
          proposed: { slm: "SLM-B" },
          status: "done",
          route: "api",
          requester: { kind: "person", userId: UH_NORTH.userId },
        });
        expect(s.locked).toHaveLength(1);
        expect(s.locked[0]).toMatchObject({
          kind: "write",
          actor: UH_NORTH.userId,
          ref: `crm:${c!.changeId}`,
          detail: { route: "api", status: "done", type: "reassign_lead" },
        });
      },
    );

  story("US-4.2", "Confirm a change")
    .given("the default route (manual) and a valid token", async () => {
      const s = await seedOcta(crmSetup());
      s.set("crm.support_emails", "crm-support@example.test");
      const { args } = await reassignArgs(s);
      return { s, token: await s.previewToken(UH_NORTH, args) };
    })
    .when("the Unit Head confirms", ({ s, token }) =>
      s.confirm(UH_NORTH, token),
    )
    .then(
      "nothing reaches OCTA: a ticket goes to Prodigy CRM support to make it by hand",
      (out, { s }) => {
        const r = res<{
          result: { status: string; route: string; ticketId: string };
        }>(out as Out);
        expect(r.result).toMatchObject({
          status: "pending_read_back",
          route: "manual",
        });
        expect(s.octa.calls).toHaveLength(0);
        expect(s.mails).toHaveLength(1);
        expect(s.mails[0]!.subject).toContain(r.result.ticketId);
      },
    );

  story("US-4.3", "No change without a token")
    .given("a preview whose token has expired", async () => {
      const s = await apiSetup();
      const { args } = await reassignArgs(s);
      const token = await s.previewToken(UH_NORTH, args);
      s.host.advanceClock(11 * 60_000);
      return { s, token };
    })
    .when("a confirm is called", ({ s, token }) => s.confirm(UH_NORTH, token))
    .then("nothing changes and a new preview is requested", (out, { s }) => {
      const r = res<{ ok: boolean; reason: string; message: string }>(
        out as Out,
      );
      expect(r).toMatchObject({ ok: false, reason: "token_expired" });
      expect(r.message).toMatch(/Preview again/);
      expect(s.octa.calls).toHaveLength(0);
    });

  story("US-4.3", "No change without a token")
    .given("no preview", () => apiSetup())
    .when("a confirm is called with a made-up token", (s) =>
      s.confirm(UH_NORTH, "x".repeat(43)).then((out) => ({ s, out })),
    )
    .then("nothing changes", ({ s, out }) => {
      expect(res<{ ok: boolean }>(out as Out).ok).toBe(false);
      expect(s.octa.calls).toHaveLength(0);
    });

  story("US-4.3", "No change without a token")
    .given("another Unit Head's token", async () => {
      const s = await apiSetup();
      const { args } = await reassignArgs(s);
      return { s, token: await s.previewToken(UH_NORTH, args) };
    })
    .when("a different leader confirms it", ({ s, token }) =>
      s.confirm(PRINCIPALS.clusterHead, token),
    )
    .then("nothing changes", (out, { s }) => {
      expect(res<{ ok: boolean }>(out as Out).ok).toBe(false);
      expect(s.octa.calls).toHaveLength(0);
    });

  story("US-4.4", "Retry never repeats")
    .given("a confirm whose answer was lost", async () => {
      const s = await apiSetup();
      const { lead, args } = await reassignArgs(s);
      const token = await s.previewToken(UH_NORTH, args);
      await s.confirm(UH_NORTH, token, "retry-1");
      return { s, lead, token };
    })
    .when("it is sent again with the same retry key", ({ s, token }) =>
      s.confirm(UH_NORTH, token, "retry-1"),
    )
    .then(
      "the same answer comes back and the change was made once",
      (out, { s }) => {
        expect(
          res<{ result: { status: string } }>(out as Out).result.status,
        ).toBe("done");
        expect(s.octa.calls).toHaveLength(1);
        expect(s.octa.timesApplied(s.octa.calls[0]!.ref)).toBe(1);
      },
    );

  story("US-4.4", "Retry never repeats")
    .given("an OCTA write that times out after it landed", async () => {
      const s = await apiSetup({});
      s.octa.failNext({ kind: "timeout", landed: true });
      s.set("crm.robot_fallback.reassign_lead", "on");
      const { lead, args } = await reassignArgs(s);
      return { s, lead, token: await s.previewToken(UH_NORTH, args) };
    })
    .when("the Unit Head confirms", ({ s, token }) =>
      s.confirm(UH_NORTH, token),
    )
    .then(
      "the record is read back before anything else, so the change is done once and the robot is not used",
      (out, { s, lead }) => {
        expect(
          res<{ result: { status: string; route: string } }>(out as Out).result,
        ).toMatchObject({ status: "done", route: "api" });
        expect(s.octa.calls).toHaveLength(1);
        expect(s.robot.calls).toHaveLength(0);
        expect(s.octa.records.get(lead.crmLeadId)!.slm).toBe("SLM-B");
      },
    );

  story("US-4.4", "Retry never repeats")
    .given("an automatic follow-up date from an approved journey", async () => {
      const s = await apiSetup({
        deps: { journeyApproved: async (id) => id === "J-1" },
      });
      const lead = await s.openLead(NORTH, "SLM-A");
      return { s, lead };
    })
    .when(
      "am-audit-rules applies it twice with the same retry key",
      async ({ s, lead }) => {
        const r = {
          type: "set_follow_up" as const,
          unitKey: NORTH,
          crmLeadId: lead.crmLeadId,
          fields: { followUpOn: "2026-12-04" },
          requester: {
            kind: "automatic" as const,
            source: "journey" as const,
            ref: "J-1",
          },
          retryKey: "journey:J-1:step-2",
        };
        return [await s.crm.adapter.apply(r), await s.crm.adapter.apply(r)];
      },
    )
    .then("the change is made at most once", ([a, b], { s }) => {
      expect(a!.status).toBe("done");
      expect(b!.status).toBe("done");
      expect(s.octa.calls).toHaveLength(1);
    });

  story("US-4.5", "Read back")
    .given("OCTA accepts a write but shows another value", async () => {
      const s = await apiSetup();
      const { lead, args } = await reassignArgs(s);
      s.octa.wrongReadBack(lead.crmLeadId);
      return { s, lead, token: await s.previewToken(UH_NORTH, args) };
    })
    .when("the change is confirmed", ({ s, token }) =>
      s.confirm(UH_NORTH, token),
    )
    .then("it is not marked done", (out, { s }) => {
      const r = res<{
        ok: boolean;
        code: string;
        change: { status: string; ticketId: string };
      }>(out as Out);
      expect(r.ok).toBe(false);
      expect(r.code).toBe("crm_mismatch");
      expect(r.change.status).toBe("mismatch");
      expect(s.locked[0]!.detail.status).toBe("mismatch");
    })
    .then(
      "a ticket is raised, emailed to support, and the requester told",
      async (out, { s, lead }) => {
        const r = res<{ change: { ticketId: string } }>(out as Out);
        const [t] = await s.store.tickets(NORTH);
        expect(t).toMatchObject({
          ticketId: r.change.ticketId,
          why: "mismatch",
          crmLeadId: lead.crmLeadId,
          mail: "sent",
        });
        expect(s.mails[0]!.to).toEqual(["crm-support@example.test"]);
        expect(s.notices[0]).toMatchObject({
          kind: "alarm",
          toUserId: UH_NORTH.userId,
        });
        expect(s.notices[0]!.summary).toContain("is not made");
      },
    )
    .then(
      "the server does not treat the change as known",
      async (_o, { s }) => {
        expect(await s.store.known(NORTH)).toHaveLength(0);
      },
    );

  story("US-4.6", "Fall back to the robot")
    .given("the API fails and the change type has a robot route", async () => {
      const s = await apiSetup();
      s.octa.down();
      s.set("crm.robot_fallback.reassign_lead", "on");
      const { lead, args } = await reassignArgs(s);
      return { s, lead, token: await s.previewToken(UH_NORTH, args) };
    })
    .when("the change is confirmed", ({ s, token }) =>
      s.confirm(UH_NORTH, token),
    )
    .then(
      "the robot makes the change and the record shows the robot route",
      async (out, { s, lead }) => {
        expect(
          res<{ result: { status: string; route: string } }>(out as Out).result,
        ).toMatchObject({ status: "done", route: "robot" });
        expect(s.robot.records.get(lead.crmLeadId)!.slm).toBe("SLM-B");
        const [c] = await s.store.changes(NORTH);
        expect(c!.attempts.map((a) => `${a.route}:${a.outcome}`)).toEqual([
          "api:failed",
          "robot:ok",
        ]);
      },
    );

  story("US-4.7", "Both routes fail")
    .given("the API and the robot both fail", async () => {
      const s = await apiSetup();
      s.octa.down();
      s.robot.down();
      s.set("crm.robot_fallback.reassign_lead", "on");
      const { args } = await reassignArgs(s);
      return { s, token: await s.previewToken(UH_NORTH, args) };
    })
    .when("the adapter gives up", ({ s, token }) => s.confirm(UH_NORTH, token))
    .then(
      "a ticket goes to Prodigy support with the request details, and the user is told it is not made",
      async (out, { s }) => {
        const r = res<{
          ok: boolean;
          message: string;
          change: { status: string; ticketId: string };
        }>(out as Out);
        expect(r.ok).toBe(false);
        expect(r.change.status).toBe("failed");
        expect(r.message).toMatch(/not made/);
        const [t] = await s.store.tickets(NORTH);
        expect(t!.why).toBe("routes_failed");
        expect(s.mails[0]!.html).toContain("SLM-B");
        expect(s.mails[0]!.html).toContain("api failed, robot failed");
        expect(s.notices).toHaveLength(1);
      },
    );

  story("US-4.7", "Both routes fail")
    .given(
      "email switched off (notify.email_enabled best practice) and the real send-once mail",
      async () => {
        const s = await apiSetup({
          deps: {
            supportMail: async (m) =>
              sendOnce(
                {
                  db: s0.f.db,
                  table: s0.f.table,
                  sendMail: async () => {
                    sent += 1;
                  },
                  now: () => new Date(),
                  settings: s0.f.settings,
                },
                { pk: `CRM#TICKETMAIL#${m.ticketId}`, sk: "MAIL" },
                { to: m.to, subject: m.subject, html: m.html },
                { actor: "system:crm", action: "crm_ticket_mail", detail: {} },
              ),
          },
        });
        const s0 = s;
        let sent = 0;
        s.octa.down();
        const { args } = await reassignArgs(s);
        return {
          s,
          sentCount: () => sent,
          token: await s.previewToken(UH_NORTH, args),
        };
      },
    )
    .when("the API fails", ({ s, token }) => s.confirm(UH_NORTH, token))
    .then(
      "the ticket is stored and its email held, not sent",
      async (_o, { s, sentCount }) => {
        const [t] = await s.store.tickets(NORTH);
        expect(t!.mail).toBe("held");
        expect(sentCount()).toBe(0);
      },
    );

  story("US-4.8", "Scope on changes")
    .given("the north Unit Head", () => apiSetup())
    .when("they ask to change a lead in the south unit", async (s) => {
      const lead = await s.openLead(SOUTH, "SLM-D");
      return {
        s,
        named: await s.call(UH_NORTH, "crm_change", {
          type: "set_follow_up",
          unitKey: SOUTH,
          crmLeadId: lead.crmLeadId,
          followUpOn: "2026-12-04",
        }),
        hidden: await s.call(UH_NORTH, "crm_change", {
          type: "set_follow_up",
          unitKey: NORTH,
          crmLeadId: lead.crmLeadId,
          followUpOn: "2026-12-04",
        }),
      };
    })
    .then("the request is refused", ({ s, named, hidden }) => {
      expect(named.ok).toBe(false);
      expect(res<{ ok: boolean; code: string }>(hidden as Out)).toMatchObject({
        ok: false,
        code: "lead_not_in_unit",
      });
      expect(s.octa.calls).toHaveLength(0);
    });

  story("US-4.8", "Scope on changes")
    .given("the north Unit Head and a north lead", () => apiSetup())
    .when("they ask to reassign it to a south SLM", async (s) => {
      const { args } = await reassignArgs(s);
      return s.call(UH_NORTH, "crm_change", { ...args, toSlm: slmId("SLM-D") });
    })
    .then("the request is refused", (out) => {
      expect(res<{ ok: boolean; code: string }>(out as Out)).toMatchObject({
        ok: false,
        code: "slm_out_of_unit",
      });
    });

  story("US-4.9", "Closed leads")
    .given("a lead that is converted or lost", async () => {
      const s = await apiSetup();
      return { s, lead: await s.closedLead(NORTH) };
    })
    .when("a reassignment or follow-up is requested", async ({ s, lead }) => [
      await s.call(UH_NORTH, "crm_change", {
        type: "reassign_lead",
        unitKey: NORTH,
        crmLeadId: lead.crmLeadId,
        toSlm: slmId(lead.slm === "SLM-A" ? "SLM-B" : "SLM-A"),
      }),
      await s.call(UH_NORTH, "crm_change", {
        type: "set_follow_up",
        unitKey: NORTH,
        crmLeadId: lead.crmLeadId,
        followUpOn: "2026-12-04",
      }),
    ])
    .then("the request is refused with the lead's status", (outs, { lead }) => {
      for (const o of outs) {
        const r = res<{ ok: boolean; code: string; message: string }>(o as Out);
        expect(r).toMatchObject({ ok: false, code: "lead_closed" });
        expect(r.message).toContain(lead.outcome);
      }
    });

  story("US-4.15", "Limits on automatic writes")
    .given("an automatic request", () => apiSetup())
    .when(
      "it asks to reassign a lead, or comes from a journey not approved",
      async (s) => {
        const lead = await s.openLead(NORTH, "SLM-A");
        const base = {
          unitKey: NORTH,
          crmLeadId: lead.crmLeadId,
          requester: {
            kind: "automatic" as const,
            source: "journey" as const,
            ref: "J-9",
          },
          retryKey: "j9",
        };
        return [
          await s.crm.adapter.apply({
            ...base,
            type: "reassign_lead",
            fields: { toSlm: slmId("SLM-B") },
          }),
          await s.crm.adapter.apply({
            ...base,
            type: "create_call_task",
            fields: { due: "2026-12-02" },
          }),
        ];
      },
    )
    .then("both are refused and nothing is written", (rs) => {
      expect(rs.map((r) => r.status)).toEqual(["refused", "refused"]);
    });
});
