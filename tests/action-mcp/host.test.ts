import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ACTION_TOOL_BUDGET_BYTES,
  PER_TOOL_BUDGET_BYTES,
  ToolHost,
  bindTool,
  referenceScopeCheck,
} from "./host.js";
import { ACTION_ROLES } from "../../apps/api/src/action/contracts.js";
import { PRINCIPALS } from "./principals.js";
import { newEvalHost } from "./evaluator/host-setup.js";
import {
  LEDGER_TOOL_NAMES,
  listing,
  toolsFor,
} from "../../apps/api/src/action/tools/defs.js";

const host = () => newEvalHost();

describe("in-process tool host", () => {
  it("lists the real Action tools, and each role's list as Claude sees it fits the budget", () => {
    const h = newEvalHost();
    const list = h.listTools();
    expect(new Set(list.map((t) => t.name))).toEqual(LEDGER_TOOL_NAMES);
    // Integrator 2026-12-07: the budget is per role (tools/list shows a role's own tools), on the lean listing.
    for (const role of ACTION_ROLES) {
      const tools = toolsFor(role).map(listing);
      expect(JSON.stringify(tools).length, role).toBeLessThan(
        ACTION_TOOL_BUDGET_BYTES,
      );
      for (const t of tools)
        expect(JSON.stringify(t).length, t.name).toBeLessThan(
          PER_TOOL_BUDGET_BYTES,
        );
    }
  });

  it("refuses an unknown tool, bad input and a wrong role, and records each", async () => {
    const h = host();
    const p = PRINCIPALS.unitHeadNorth;
    expect(await h.callTool(p, "nope")).toMatchObject({
      ok: false,
      error: { reason: "unknown_tool" },
    });
    expect(
      await h.callTool(p, "list_actions", { view: "March" }),
    ).toMatchObject({
      ok: false,
      error: { reason: "invalid_input" },
    });
    expect(
      await h.callTool(PRINCIPALS.slmB, "change_setting", {
        op: "simulate",
        key: "actions.due_soon_days",
      }),
    ).toMatchObject({
      ok: false,
      error: { reason: "role_not_allowed" },
    });
    expect(h.records.map((r) => r.outcome)).toEqual([
      "refused",
      "refused",
      "refused",
    ]);
    expect(h.records.map((r) => r.reason)).toEqual([
      "unknown_tool",
      "invalid_input",
      "role_not_allowed",
    ]);
  });

  it("lets the real dispatch apply scope and records the units it used", async () => {
    const h = host();
    const ok = await h.callTool(PRINCIPALS.clusterHead, "list_actions", {
      view: "unit",
      unit: "syn-north",
    });
    expect(ok.ok).toBe(true);
    expect(h.records.at(-1)).toMatchObject({
      tool: "list_actions",
      outcome: "ok",
      scope: ["syn-north"],
    });
    const out = await h.callTool(PRINCIPALS.unitHeadNorth, "list_actions", {
      unit: "syn-south",
    });
    expect(out).toMatchObject({ ok: false, error: { reason: "out_of_scope" } });
    expect(h.records.at(-1)).toMatchObject({
      outcome: "refused",
      reason: "out_of_scope",
    });
  });

  it("fails closed for a user with no units", async () => {
    const out = await host().callTool(PRINCIPALS.noUnits, "list_actions");
    expect(out).toMatchObject({ ok: false, error: { reason: "no_units" } });
    expect(referenceScopeCheck(PRINCIPALS.noUnits, "all").ok).toBe(false);
  });

  it("accepts an injected scope check for host-scoped tools", async () => {
    const h = new ToolHost({
      scopeCheck: () => ({ ok: false, reason: "out_of_scope", allowed: [] }),
    }).register({
      name: "host_scoped",
      kind: "read",
      description: "scoped by the host",
      input: z.object({}),
      handler: () => ({ ok: true }),
    });
    expect((await h.callTool(PRINCIPALS.groupCeo, "host_scoped")).ok).toBe(
      false,
    );
  });

  it("records a handler error by reason code only, never its message", async () => {
    const h = new ToolHost().register({
      name: "boom",
      kind: "read",
      description: "throws",
      input: z.object({}),
      handler: () => {
        throw new Error("patient SYN000001 failed");
      },
    });
    const out = await h.callTool(PRINCIPALS.groupCeo, "boom");
    expect(JSON.stringify(out)).not.toContain("SYN000001");
    expect(JSON.stringify(h.records)).not.toContain("SYN000001");
    expect(h.records[0]).toMatchObject({
      outcome: "error",
      reason: "error",
    });
  });

  it("refuses a second tool with the same name", () => {
    const h = newEvalHost();
    expect(() =>
      h.register({
        name: "list_actions",
        kind: "read",
        description: "x",
        input: z.object({}),
        handler: () => null,
      }),
    ).toThrow(/already registered/);
  });
});

describe("bindTool", () => {
  it("binds a real tool's dependencies to the host and keeps scope in front of it", async () => {
    const seen: string[][] = [];
    const real = {
      name: "real_tool",
      kind: "read" as const,
      description: "a real tool",
      input: z.object({ unit: z.string().optional() }).strict(),
      roles: ["unit-head"] as const,
      handler: (
        deps: { count: (units: readonly string[]) => number },
        ctx: { units: readonly string[] },
      ) => {
        seen.push([...ctx.units]);
        return { rows: deps.count(ctx.units) };
      },
    };
    const h = new ToolHost().register(
      bindTool(real, (ctx) => ({
        count: (units) =>
          ctx.data.opd_visit.filter((v) => units.includes(v.unit_key)).length,
      })),
    );
    const out = await h.callTool(PRINCIPALS.unitHeadNorth, "real_tool");
    expect(out.ok && (out.result as { rows: number }).rows).toBeGreaterThan(
      1000,
    );
    expect(seen).toEqual([["syn-north"]]);
    expect(
      (
        await h.callTool(PRINCIPALS.unitHeadNorth, "real_tool", {
          unit: "syn-south",
        })
      ).ok,
    ).toBe(false);
    expect((await h.callTool(PRINCIPALS.clusterHead, "real_tool")).ok).toBe(
      false,
    );
  });
});
