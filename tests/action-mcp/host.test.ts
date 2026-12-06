import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ACTION_TOOL_BUDGET_BYTES,
  PER_TOOL_BUDGET_BYTES,
  ToolHost,
  bindTool,
  referenceScopeCheck,
} from "./host.js";
import { PRINCIPALS } from "./principals.js";
import { registerReferenceTools } from "./reference-tools.js";
import { newEvalHost } from "./evaluator/host-setup.js";

const host = () => registerReferenceTools(new ToolHost());

describe("in-process tool host", () => {
  it("lists tools with JSON schemas inside the size budget (real tools included)", () => {
    const h = newEvalHost();
    const list = h.listTools();
    expect(list.map((t) => t.name)).toContain("data_status");
    expect(h.toolListBytes()).toBeLessThan(ACTION_TOOL_BUDGET_BYTES);
    for (const t of list)
      expect(JSON.stringify(t).length, t.name).toBeLessThan(
        PER_TOOL_BUDGET_BYTES,
      );
  });

  it("refuses an unknown tool, bad input and a wrong role, and records each", async () => {
    const h = host();
    const p = PRINCIPALS.unitHeadNorth;
    expect(await h.callTool(p, "nope")).toMatchObject({
      ok: false,
      error: { reason: "unknown_tool" },
    });
    expect(await h.callTool(p, "kpi_summary", { from: "March" })).toMatchObject(
      {
        ok: false,
        error: { reason: "invalid_input" },
      },
    );
    expect(await h.callTool(PRINCIPALS.slmB, "raise_action", {})).toMatchObject(
      {
        ok: false,
        error: { reason: "role_not_allowed" },
      },
    );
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

  it("applies scope before the handler and records the units used", async () => {
    const h = host();
    const ok = await h.callTool(PRINCIPALS.unitHeadNorth, "my_units");
    expect(ok.ok).toBe(true);
    expect(h.records.at(-1)).toMatchObject({
      tool: "my_units",
      outcome: "ok",
      scope: ["syn-north"],
    });
    const out = await h.callTool(PRINCIPALS.unitHeadNorth, "kpi_summary", {
      unit: "syn-south",
    });
    expect(out).toMatchObject({ ok: false, error: { reason: "out_of_scope" } });
  });

  it("fails closed for a user with no units", async () => {
    const out = await host().callTool(PRINCIPALS.noUnits, "my_units");
    expect(out).toMatchObject({ ok: false, error: { reason: "out_of_scope" } });
    expect(referenceScopeCheck(PRINCIPALS.noUnits, "all").ok).toBe(false);
  });

  it("accepts an injected scope check (am-scope's real one)", async () => {
    const h = new ToolHost({
      scopeCheck: () => ({ ok: false, reason: "out_of_scope", allowed: [] }),
    });
    registerReferenceTools(h);
    expect((await h.callTool(PRINCIPALS.groupCeo, "my_units")).ok).toBe(false);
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
      reason: "handler_error",
    });
  });

  it("refuses a second tool with the same name; a real tool replaces a stand-in", () => {
    const h = new ToolHost().register({
      name: "my_units",
      kind: "read",
      description: "real",
      input: z.object({}),
      handler: () => ({ real: true }),
    });
    registerReferenceTools(h);
    expect(h.tool("my_units")?.description).toBe("real");
    expect(() =>
      h.register({
        name: "my_units",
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
