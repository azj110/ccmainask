/**
 * am-worklist-ui: Claude's one `worklist` tool (op get, unit, send, log) through the real dispatch on the
 * synthetic ledger fixture: scope, refusals, the send preview then confirm_write, the staff message log for
 * process admins only, and the per-role tool budget. Synthetic people and invented lead ids only.
 */
import { expect } from "vitest";
import {
  ACTION_ROLES,
  ACTION_TOOL_BUDGET_BYTES,
  type Principal,
  type StaffMessage,
} from "../../apps/api/src/action/contracts.js";
import { checkScope } from "../../apps/api/src/action/scope.js";
import { listing, toolsFor } from "../../apps/api/src/action/tools/defs.js";
import { callLedgerTool } from "../../apps/api/src/action/tools/dispatch.js";
import { confirm } from "../../apps/api/src/action/tools/writes.js";
import { attachPush } from "../../apps/api/src/action/notify/push-tools.js";
import { StaffStore } from "../../apps/api/src/action/notify/staff-store.js";
import { itemId } from "../../apps/api/src/action/worklist/keys.js";
import { attachWorklistHooks } from "../../apps/api/src/action/worklist/ops.js";
import { WorklistStore } from "../../apps/api/src/action/worklist/store.js";
import { feature, story } from "./gwt.js";
import { ledgerFixture } from "./ledger-fixture.js";
import { findPatientIdentifiers } from "./pii.js";
import { PRINCIPALS } from "./principals.js";

/** A tool's JSON answer, read field by field in the checks. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const NOW = "2026-12-07T05:30:00.000Z"; // Monday 11:00 IST
const TODAY = "2026-12-07";

async function setup(o: { sent?: boolean } = {}) {
  const f = ledgerFixture(NOW);
  const sent: StaffMessage[] = [];
  attachPush(f, {
    staff: {
      send: async (m) => {
        sent.push(m);
        return { status: "sent" };
      },
      windowOpen: async () => false,
      template: async () => null,
    },
    patients: {
      send: async () => "failed",
      isOptedOut: async () => true,
      windowOpen: async () => false,
      template: async () => null,
      route: async () => ({ channel: "octa" }),
    },
  });
  attachWorklistHooks(f, {});
  const store = new WorklistStore(f.db, f.table);
  for (const [slm, unitKey] of [
    ["SLM-B", "syn-north"],
    ["SLM-E", "syn-south"],
  ] as const) {
    const records = [1, 2, 3].map((i) => ({
      slmName: `Person ${slm}`,
      carried: false,
      item: {
        id: itemId(slm, TODAY, i),
        slmId: slm,
        unitKey,
        day: TODAY,
        crmLeadId: `LD-${slm.slice(-1)}${i}000`,
        department: "Cardiology",
        doctor: "Doctor A-11",
        advisedService: "Surgery",
        daysSinceContact: i,
        rank: i,
        status: o.sent ? "sent" : "queued",
        firstListedOn: TODAY,
        version: 1,
      },
    }));
    await store.putList(
      {
        unitKey,
        slmId: slm,
        slmName: `Person ${slm}`,
        day: TODAY,
        count: 3,
        qualifying: 9,
        carried: false,
        notice: null,
        sentAt: o.sent ? "2026-12-07T05:00:00.000Z" : null,
        sendStatus: o.sent ? "sent" : null,
      },
      records as never,
    );
  }
  // A unit outside the caller's scope is refused by the dispatch itself (it throws): kept as a refusal here.
  const call = (p: Principal, args: unknown) =>
    callLedgerTool("worklist", args, p, f, checkScope).then(
      (r) => r.result as Json,
      (e: Error) => ({ ok: false, code: "out_of_scope", thrown: e.message }),
    );
  let n = 0;
  const go = (p: Principal, token: string) =>
    confirm(
      f,
      p,
      { token, idempotencyKey: `k-${++n}` },
      "claude",
    ) as Promise<Json>;
  return { f, sent, store, call, go };
}

feature("am-worklist-ui: Claude reads worklists", () => {
  story("US-2.5", "Send the worklist")
    .given("SLM-B's list today", () => setup({ sent: true }))
    .when("SLM-B asks for their list, then for SLM-E's", async (s) => ({
      mine: await s.call(PRINCIPALS.slmB, { op: "get" }),
      other: await s.call(PRINCIPALS.slmB, { op: "get", slm: "SLM-E" }),
      s,
    }))
    .then(
      "they get their own three leads, and the list counts as opened",
      async ({ mine, s }) => {
        expect(mine.ok).toBe(true);
        expect(mine.items.map((i: Json) => i.crmLeadId)).toEqual([
          "LD-B1000",
          "LD-B2000",
          "LD-B3000",
        ]);
        expect(await s.store.opened("SLM-B", TODAY)).toMatchObject({
          via: "claude",
        });
        expect(findPatientIdentifiers(JSON.stringify(mine))).toEqual([]);
      },
    )
    .then("another SLM's list is refused", ({ other }) => {
      expect(other.ok).toBe(false);
      expect(other.code).toBe("role_not_allowed");
    });

  story("US-2.5", "Send the worklist")
    .given("lists in both synthetic units", () => setup({ sent: true }))
    .when(
      "the North Unit Head reads North, South, and SLM-E's list",
      async (s) => ({
        north: await s.call(PRINCIPALS.unitHeadNorth, {
          op: "unit",
          unit: "syn-north",
        }),
        south: await s.call(PRINCIPALS.unitHeadNorth, {
          op: "unit",
          unit: "syn-south",
        }),
        slmE: await s.call(PRINCIPALS.unitHeadNorth, {
          op: "get",
          slm: "SLM-E",
        }),
        slmB: await s.call(PRINCIPALS.unitHeadNorth, {
          op: "get",
          slm: "SLM-B",
        }),
      }),
    )
    .then(
      "North shows SLM-B with counts and the leads not worked",
      ({ north }) => {
        expect(north.ok).toBe(true);
        const b = north.lists.find((l: Json) => l.slmId === "SLM-B");
        expect(b).toMatchObject({ notWorked: 3, answered: 0 });
        expect(b.notWorkedLeads).toHaveLength(3);
        expect(b.items).toBeUndefined();
      },
    )
    .then("South and SLM-E are out of scope", ({ south, slmE, slmB }) => {
      expect(south.ok).toBe(false);
      expect(slmE.ok).toBe(false);
      expect(slmE.code).toBe("out_of_scope");
      expect(slmB.ok).toBe(true);
      expect(slmB.items).toHaveLength(3);
    });
});

feature(
  "am-worklist-ui: Claude sends a list (preview, then confirm_write)",
  () => {
    story("US-2.5", "Send the worklist")
      .given("SLM-B's list built but not sent", () => setup())
      .when(
        "the Unit Head previews a send, confirms, then sends it again",
        async (s) => {
          const p1 = await s.call(PRINCIPALS.unitHeadNorth, {
            op: "send",
            slm: "SLM-B",
          });
          const before = s.sent.length;
          const c1 = await s.go(PRINCIPALS.unitHeadNorth, p1.preview.token);
          const p2 = await s.call(PRINCIPALS.unitHeadNorth, {
            op: "send",
            slm: "Person SLM-B",
          });
          const c2 = await s.go(PRINCIPALS.unitHeadNorth, p2.preview.token);
          return { p1, before, c1, p2, c2, s };
        },
      )
      .then(
        "the preview names the SLM, unit and lead count and sends nothing",
        ({ p1, before }) => {
          expect(p1.ok).toBe(true);
          expect(p1.preview.proposed).toMatchObject({
            to: { userId: "SLM-B" },
            unit: "syn-north",
            day: TODAY,
            leads: 3,
            mode: "send_now",
          });
          expect(before).toBe(0);
        },
      )
      .then(
        "confirm sends it; the second is a send again with its own ref",
        ({ c1, p2, c2, s }) => {
          expect(c1).toMatchObject({
            ok: true,
            result: { mode: "send_now", leads: 3 },
          });
          expect(p2.preview.proposed.mode).toBe("send_again");
          expect(c2).toMatchObject({
            ok: true,
            result: { mode: "send_again" },
          });
          expect(s.sent.map((m) => m.toUserId)).toEqual(["SLM-B", "SLM-B"]);
          expect(s.sent[1]!.ref.id.endsWith("~resend1")).toBe(true);
          expect(findPatientIdentifiers(JSON.stringify(s.sent))).toEqual([]);
        },
      )
      .then("each send leaves an audit row", (_r, s) => {
        const rows = s.f.db
          .items(s.f.table)
          .filter((i: Json) => i.action === "worklist.send");
        expect(rows.length).toBe(2);
      });

    story("US-2.5", "Send the worklist")
      .given("SLM-B's list built but not sent", () => setup())
      .when(
        "an analyst, an SLM and the South Unit Head try to send it",
        async (s) => ({
          analyst: await s.call(PRINCIPALS.analyst, {
            op: "send",
            slm: "SLM-B",
          }),
          slm: await s.call(PRINCIPALS.slmB, { op: "send", slm: "SLM-B" }),
          south: await s.call(PRINCIPALS.unitHeadSouth, {
            op: "send",
            slm: "SLM-B",
          }),
          noName: await s.call(PRINCIPALS.unitHeadNorth, { op: "send" }),
          s,
        }),
      )
      .then(
        "each is refused and nothing is sent",
        ({ analyst, slm, south, noName, s }) => {
          expect(analyst).toMatchObject({
            ok: false,
            code: "role_not_allowed",
          });
          expect(slm.ok).toBe(false);
          expect(south).toMatchObject({ ok: false, code: "out_of_scope" });
          expect(noName.ok).toBe(false);
          expect(s.sent).toEqual([]);
        },
      );
  },
);

feature("am-worklist-ui: the staff message log", () => {
  story("US-2.8", "Staff replies kept")
    .given("a logged staff reply that carries a phone number", async () => {
      const s = await setup();
      await new StaffStore(s.f.db, s.f.table, s.f.now).log({
        userId: "SLM-B",
        direction: "in",
        kind: "reply",
        status: "ok",
        text: "1 done, call me on +91 98480 22338",
      });
      return s;
    })
    .when("a process admin and a Unit Head ask for the log", async (s) => ({
      admin: await s.call(PRINCIPALS.prodigyAdmin, { op: "log", day: TODAY }),
      uh: await s.call(PRINCIPALS.unitHeadNorth, { op: "log", day: TODAY }),
    }))
    .then("the admin sees the row with the number removed", ({ admin }) => {
      expect(admin.ok).toBe(true);
      expect(admin.total).toBe(1);
      const t = JSON.stringify(admin);
      expect(t).not.toMatch(/98480|22338/);
      expect(findPatientIdentifiers(t)).toEqual([]);
    })
    .then("the Unit Head is refused", ({ uh }) => {
      expect(uh).toMatchObject({ ok: false, code: "role_not_allowed" });
    });
});

feature("am-worklist-ui: the tool list stays inside the budget", () => {
  story("US-2.5", "Send the worklist")
    .given("every role", () => ACTION_ROLES)
    .when("its Action tool list is built", (roles) =>
      Object.fromEntries(
        roles.map((r) => {
          const tools = toolsFor(r).map(listing);
          return [
            r,
            {
              bytes: JSON.stringify(tools).length,
              names: tools.map((t) => t.name),
            },
          ];
        }),
      ),
    )
    .then("every role is under 8,000 bytes", (sizes) => {
      for (const s of Object.values(sizes))
        expect(s.bytes).toBeLessThan(ACTION_TOOL_BUDGET_BYTES);
    })
    .then("SLMs and leaders have worklist; marketing does not", (sizes) => {
      expect(sizes["slm"]!.names).toContain("worklist");
      expect(sizes["unit-head"]!.names).toContain("worklist");
      expect(sizes["prodigy-admin"]!.names).toContain("worklist");
      expect(sizes["marketing"]!.names).not.toContain("worklist");
    });
});
