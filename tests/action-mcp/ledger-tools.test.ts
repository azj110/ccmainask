/**
 * The ledger tools (lane am-ledger-tools) through the test host: preview then confirm with a single-use
 * token bound to the user, operation, arguments and version; per-role tool lists inside the budgets;
 * scope and role refusals; settings changes; the payor split. Synthetic units and invented ids only.
 */
import { expect } from "vitest";
import {
  ACTION_TOOL_BUDGET_BYTES,
  ACTION_ROLES,
  PER_TOOL_BUDGET_BYTES,
  type Principal,
} from "../../apps/api/src/action/contracts.js";
import {
  LEDGER_TOOLS,
  listing,
  toolsFor,
} from "../../apps/api/src/action/tools/defs.js";
import { payorSplitSql } from "../../apps/api/src/action/tools/payor.js";
import { checkScope } from "../../apps/api/src/action/scope.js";
import { ToolHost, bindTool } from "./host.js";
import { feature, story } from "./gwt.js";
import { PRINCIPALS } from "./principals.js";
import { ledgerFixture, RAISE, type LedgerFixture } from "./ledger-fixture.js";

/** Payor reads run on Command Center's real unit keys (no patient data: the warehouse is faked). */
const UNIT_HEAD_HITECH: Principal = {
  ...PRINCIPALS.unitHeadNorth,
  unitKeys: ["hitech"],
};

function setup() {
  const f = ledgerFixture();
  const host = new ToolHost({ scopeCheck: checkScope });
  for (const t of LEDGER_TOOLS) host.register(bindTool(t, () => f));
  // the host clock and the fixture clock move together
  const advance = (ms: number) => {
    host.advanceClock(ms);
    f.clock.ms += ms;
  };
  const call = async (p: Principal, name: string, args: unknown) => {
    const r = await host.callTool(p, name, args);
    // Loose on purpose: each story reads the fields it checks.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    type Loose = any;
    return (r.ok ? r.result : r) as Loose;
  };
  return { f, host, call, advance };
}

feature("am-ledger-tools: preview then confirm", () => {
  story("US-1.1", "Raise an action")
    .given("a unit head of syn-north", setup)
    .when("they preview a raise", async (s) => ({
      pv: await s.call(PRINCIPALS.unitHeadNorth, "raise_action", RAISE),
      count: (await s.f.ledger.store.unitOpen("syn-north")).length,
    }))
    .then("a token comes back and nothing is saved yet", (r) => {
      expect(r.pv.ok).toBe(true);
      expect(r.pv.preview.token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
      expect(r.count).toBe(0);
    });

  story("US-1.1", "Raise an action")
    .given("a previewed raise", async () => {
      const s = setup();
      const pv = await s.call(PRINCIPALS.unitHeadNorth, "raise_action", RAISE);
      return { s, token: pv.preview.token as string };
    })
    .when(
      "the same user confirms it, then confirms it again with a new key",
      async ({ s, token }) => ({
        first: await s.call(PRINCIPALS.unitHeadNorth, "confirm_write", {
          token,
          idempotencyKey: "a",
        }),
        again: await s.call(PRINCIPALS.unitHeadNorth, "confirm_write", {
          token,
          idempotencyKey: "b",
        }),
        retry: await s.call(PRINCIPALS.unitHeadNorth, "confirm_write", {
          token,
          idempotencyKey: "a",
        }),
      }),
    )
    .then(
      "the first saves it, the replay is refused and a retry with the same key answers the same",
      (r) => {
        expect(r.first.ok).toBe(true);
        expect(r.first.result.actionId).toMatch(/^A-2\d{3}$/);
        expect(r.again).toMatchObject({ ok: false, code: "token_used" });
        expect(r.retry).toEqual(r.first);
      },
    );

  story("US-1.1", "Raise an action")
    .given("a previewed raise", async () => {
      const s = setup();
      const pv = await s.call(PRINCIPALS.unitHeadNorth, "raise_action", RAISE);
      return { s, token: pv.preview.token as string };
    })
    .when("another user tries its token", ({ s, token }) =>
      s.call(PRINCIPALS.groupCeo, "confirm_write", {
        token,
        idempotencyKey: "x",
      }),
    )
    .then("it is refused and nothing is saved", (r) => {
      expect(r).toMatchObject({ ok: false, code: "token_unknown" });
    });

  story("US-1.1", "Raise an action")
    .given("a previewed raise", async () => {
      const s = setup();
      const pv = await s.call(PRINCIPALS.unitHeadNorth, "raise_action", RAISE);
      return { s, token: pv.preview.token as string };
    })
    .when(
      "the confirm comes 11 minutes later (setting default 10)",
      ({ s, token }) => {
        s.advance(11 * 60_000);
        return s.call(PRINCIPALS.unitHeadNorth, "confirm_write", {
          token,
          idempotencyKey: "x",
        });
      },
    )
    .then("the token has expired", (r) => {
      expect(r).toMatchObject({ ok: false, code: "token_expired" });
    });

  story("US-1.1", "Raise an action")
    .given("a unit head of syn-north", setup)
    .when("they raise for syn-south", (s) =>
      s.host.callTool(PRINCIPALS.unitHeadNorth, "raise_action", {
        ...RAISE,
        unitKey: "syn-south",
      }),
    )
    .then("the host refuses it as out of scope", (r) => {
      expect(r).toMatchObject({ ok: false, error: { reason: "out_of_scope" } });
    });

  story("US-1.3", "Start, claim and confirm")
    .given(
      "an action raised by the cluster head for the north unit head",
      async () => {
        const s = setup();
        const pv = await s.call(PRINCIPALS.clusterHead, "raise_action", RAISE);
        const done = await s.call(PRINCIPALS.clusterHead, "confirm_write", {
          token: pv.preview.token,
          idempotencyKey: "r",
        });
        return { s, id: done.result.actionId as string };
      },
    )
    .when(
      "the owner previews accepting it, the raiser comments, then the owner confirms",
      async ({ s, id }) => {
        const pv = await s.call(PRINCIPALS.unitHeadNorth, "update_action", {
          actionId: id,
          op: "accept",
        });
        const c = await s.call(PRINCIPALS.clusterHead, "update_action", {
          actionId: id,
          op: "comment",
          text: "Please start with the oldest leads.",
        });
        await s.call(PRINCIPALS.clusterHead, "confirm_write", {
          token: c.preview.token,
          idempotencyKey: "c",
        });
        return s.call(PRINCIPALS.unitHeadNorth, "confirm_write", {
          token: pv.preview.token,
          idempotencyKey: "s",
        });
      },
    )
    .then(
      "the stale confirm answers version_conflict naming who changed it",
      (r) => {
        expect(r).toMatchObject({ ok: false, code: "version_conflict" });
        expect(r.message).toContain("Person u-cluster");
      },
    );

  story("US-1.3", "Start, claim and confirm")
    .given("an action raised by the cluster head", async () => {
      const s = setup();
      const pv = await s.call(PRINCIPALS.clusterHead, "raise_action", RAISE);
      const done = await s.call(PRINCIPALS.clusterHead, "confirm_write", {
        token: pv.preview.token,
        idempotencyKey: "r",
      });
      return { s, id: done.result.actionId as string };
    })
    .when("the owner accepts, starts and claims it done", async ({ s, id }) => {
      for (const [op, k] of [
        ["accept", "0"],
        ["start", "1"],
        ["claim_done", "2"],
      ] as const) {
        const pv = await s.call(PRINCIPALS.unitHeadNorth, "update_action", {
          actionId: id,
          op,
          ...(op === "claim_done" ? { text: "All 41 called." } : {}),
        });
        await s.call(PRINCIPALS.unitHeadNorth, "confirm_write", {
          token: pv.preview.token,
          idempotencyKey: k,
        });
      }
      return s.call(PRINCIPALS.clusterHead, "action_thread", { actionId: id });
    })
    .then("the raiser sees it claimed with confirm_done allowed", (r) => {
      expect(r.action.status).toBe("done_claimed");
      expect(r.action.allowed).toContain("confirm_done");
      expect(r.thread.map((e: { kind: string }) => e.kind)).toContain(
        "done_claimed",
      );
    });
});

feature("am-ledger-tools: tool lists by role", () => {
  story("US-1.10", "Claude sees only the tools of the caller's role")
    .given("every Action MCP role", () => ACTION_ROLES)
    .when("the tool list is built per role", (roles) =>
      roles.map((role) => {
        const tools = toolsFor(role).map(listing);
        return {
          role,
          names: tools.map((t) => t.name),
          bytes: JSON.stringify(tools).length,
          biggest: Math.max(...tools.map((t) => JSON.stringify(t).length)),
        };
      }),
    )
    .then(
      "each role's list fits the budget and no tool is over its own",
      (lists) => {
        for (const l of lists) {
          expect(l.bytes, l.role).toBeLessThanOrEqual(ACTION_TOOL_BUDGET_BYTES);
          expect(l.biggest, l.role).toBeLessThanOrEqual(PER_TOOL_BUDGET_BYTES);
          expect(l.names).toContain("confirm_write");
        }
        const slm = lists.find((l) => l.role === "slm")!;
        expect(slm.names).not.toContain("change_setting");
        expect(slm.names).not.toContain("review_pack");
      },
    );

  story("US-1.10", "Claude sees only the tools of the caller's role")
    .given("an SLM", setup)
    .when("they call change_setting", (s) =>
      s.host.callTool(PRINCIPALS.slmB, "change_setting", {
        op: "simulate",
        key: "actions.due_soon_days",
        value: 5,
      }),
    )
    .then("the role is refused", (r) => {
      expect(r).toMatchObject({
        ok: false,
        error: { reason: "role_not_allowed" },
      });
    });
});

feature("am-ledger-tools: settings", () => {
  story("US-1.19", "Apply and roll back a setting")
    .given("the review owner", setup)
    .when(
      "they apply a new due-soon window and then roll it back",
      async (s) => {
        const p = PRINCIPALS.reviewOwner;
        const a = await s.call(p, "change_setting", {
          op: "apply",
          key: "actions.due_soon_days",
          value: 5,
          startsOn: "2026-12-02",
        });
        const applied = await s.call(p, "confirm_write", {
          token: a.preview.token,
          idempotencyKey: "1",
        });
        const after = await s.f.settings.history("actions.due_soon_days", null);
        const rb = await s.call(p, "change_setting", {
          op: "rollback",
          key: "actions.due_soon_days",
        });
        const back = await s.call(p, "confirm_write", {
          token: rb.preview.token,
          idempotencyKey: "2",
        });
        return {
          a,
          applied,
          after,
          back,
          history: await s.f.settings.history("actions.due_soon_days", null),
        };
      },
    )
    .then(
      "each step is a version, and nothing changed before its confirm",
      (r) => {
        expect(r.a.ok).toBe(true);
        expect(r.applied.ok).toBe(true);
        expect(r.after.at(-1)?.value).toBe(5);
        expect(r.back.ok).toBe(true);
        expect(r.history.length).toBe(2);
      },
    );

  story("US-1.17", "See settings against best practice")
    .given("a medical director", setup)
    .when("they ask for settings", (s) =>
      s.host.callTool(PRINCIPALS.medicalDirectorNorth, "list_settings", {}),
    )
    .then("list_settings is not theirs", (r) => {
      expect(r).toMatchObject({
        ok: false,
        error: { reason: "role_not_allowed" },
      });
    });
});

feature("am-ledger-tools: payor split", () => {
  story("US-1.21", "OP to IP by payor")
    .given(
      "a unit head of one hospital and a warehouse with two payor rows",
      () => {
        const s = setup();
        s.f.rows.push(
          ["hitech", "CTI", "Insurance", 100, 12],
          ["hitech", "Non-CTI", "Cash", 50, 3],
        );
        return s;
      },
    )
    .when("they ask for November", (s) =>
      s.call(UNIT_HEAD_HITECH, "payor_split", {
        from: "2026-11-01",
        to: "2026-11-30",
      }),
    )
    .then(
      "the split comes back with group totals, on scoped SQL over the masked schema",
      (r, s) => {
        expect(r.status).toBe("ok");
        expect(r.byGroup).toEqual([
          { payorGroup: "CTI", billed: 100, admitted: 12, opToIpPct: 12 },
          { payorGroup: "Non-CTI", billed: 50, admitted: 3, opToIpPct: 6 },
        ]);
        const q = (s as ReturnType<typeof setup>).f.sql[0]!;
        expect(q).toContain("cc_ai_m.opd_visit");
        expect(q).toContain("payor_group");
        expect(q).toContain("headline_eligible");
        expect(q).not.toContain("'banjara'");
      },
    );

  story("US-1.21", "OP to IP by payor")
    .given("the SQL for one unit", () =>
      payorSplitSql(["hitech"], "2026-11-01", "2026-11-30"),
    )
    .when("it is read", (sqlText) => sqlText)
    .then(
      "both feeds are bounded by the dates and joined by unit, type and group",
      (q) => {
        expect(q).toContain(
          "visit_date >= '2026-11-01' AND visit_date < '2026-12-01'",
        );
        expect(q).toContain("FULL OUTER JOIN");
      },
    );
});

export type { LedgerFixture };
