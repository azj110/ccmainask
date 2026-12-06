import { describe, expect, it } from "vitest";
import { ToolHost, type HostTool } from "./host.js";
import { PRINCIPALS } from "./principals.js";
import {
  raiseState,
  referenceTools,
  registerReferenceTools,
} from "./reference-tools.js";
import {
  CHECKS,
  runSecurityChecklist,
  securityChecklist,
  type WriteToolUnderTest,
} from "./security-checklist.js";

const validArgs = {
  unit: "syn-north",
  title: "Lift Orthopaedics conversion",
  expectedResult: "Ortho at the group rate",
  ownerId: "u-uh-north",
  dueDate: "2026-12-31",
  target: { kind: "specialty", key: "orthopaedics", label: "Orthopaedics" },
  verification: "data",
};

function adapter(makeHost: () => ToolHost): WriteToolUnderTest {
  return {
    previewTool: "raise_action",
    confirmTool: "raise_action_confirm",
    makeHost,
    inScope: PRINCIPALS.unitHeadNorth,
    outOfScope: PRINCIPALS.unitHeadSouth,
    wrongRole: PRINCIPALS.slmB,
    validArgs,
    outOfScopeArgs: { ...validArgs, unit: "syn-south" },
    snapshot: (host) => {
      const s = raiseState(host.state);
      return {
        actions: [...s.actions.values()],
        audit: s.audit,
        idem: [...s.idempotency.keys()],
      };
    },
    audit: (host) => raiseState(host.state).audit,
  };
}

// The reference write tool passes every check.
securityChecklist(adapter(() => registerReferenceTools(new ToolHost())));

/** A host whose raise tools are deliberately broken in the given ways. */
function brokenHost(broken: {
  writesOnPreview?: boolean;
  forgetsIdempotency?: boolean;
  leaksUhid?: boolean;
}) {
  return () => {
    const host = new ToolHost();
    for (const tool of referenceTools()) {
      if (
        tool.name === "raise_action" &&
        (broken.writesOnPreview || broken.leaksUhid)
      ) {
        const original = tool.handler;
        host.register({
          ...tool,
          handler: (ctx, args) => {
            const preview = original(ctx, args) as {
              proposed: unknown;
              warnings: string[];
            };
            if (broken.writesOnPreview)
              raiseState(ctx.state).actions.set(
                "leak",
                preview.proposed as never,
              );
            if (broken.leaksUhid)
              preview.warnings.push("Patient SYN000042 already has an action.");
            return preview;
          },
        } as HostTool<never>);
      } else if (
        tool.name === "raise_action_confirm" &&
        broken.forgetsIdempotency
      ) {
        const original = tool.handler;
        host.register({
          ...tool,
          handler: (ctx, args) => {
            raiseState(ctx.state).idempotency.clear();
            return original(ctx, args);
          },
        } as HostTool<never>);
      } else host.register(tool);
    }
    return host;
  };
}

describe("security checklist catches broken write tools", () => {
  const failed = async (broken: Parameters<typeof brokenHost>[0]) =>
    (await runSecurityChecklist(adapter(brokenHost(broken))))
      .filter((r) => !r.ok)
      .map((r) => r.id);

  it("has the four gate areas: scope, preview/confirm, audit, idempotency", () => {
    const ids = CHECKS.map((c) => c.id);
    for (const area of ["scope.", "preview.", "confirm.", "idempotency"])
      expect(ids.some((id) => id.startsWith(area))).toBe(true);
  });

  it("all pass on the reference tool", async () => {
    expect(await failed({})).toEqual([]);
  });

  it("flags a preview that writes", async () => {
    expect(await failed({ writesOnPreview: true })).toContain(
      "preview.no-write",
    );
  });

  it("flags a confirm without idempotency", async () => {
    expect(await failed({ forgetsIdempotency: true })).toEqual(["idempotency"]);
  });

  it("flags a patient identifier in a preview", async () => {
    expect(await failed({ leaksUhid: true })).toEqual(["no-patient-ids"]);
  });
});
