# Templates for am-add-tool

Paths assume a test in `apps/api/test/action/` and a tool in `apps/api/src/action/tools/`. Adjust the
relative imports for other folders.

## Tool module (read tool)

```ts
// apps/api/src/action/tools/<name>.ts
import { z } from "zod";
import type { ActionRole, Principal } from "../contracts.js";

export interface <Name>Deps {
  /** Rows the tool reads, already limited to the units passed in. */
  rows: (units: readonly string[]) => Promise<readonly { unitKey: string; value: number | null }[]>;
}
const input = z.object({ unit: z.string().min(1).max(40).optional() }).strict();

export const <name>Tool = {
  name: "<name>",
  kind: "read" as const,
  description: "<one line: what it returns; when to use it>",
  input,
  roles: ["unit-head", "cluster-head", "group-ceo"] as readonly ActionRole[],
  async handler(
    deps: <Name>Deps,
    ctx: { principal: Principal; units: readonly string[] },
    _args: z.infer<typeof input>,
  ) {
    const rows = await deps.rows(ctx.units);
    return {
      units: rows.map((r) =>
        r.value === null
          ? { unitKey: r.unitKey, value: null, reason: "<why it is unknown>" }
          : { unitKey: r.unitKey, value: r.value },
      ),
    };
  },
};
```

## Test file

```ts
// apps/api/test/action/<name>.test.ts
import { expect } from "vitest";
import { PLANTED, type SyntheticData } from "../../../../scripts/action-mcp/synthetic.js";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { ToolHost, bindTool, type CallOutcome } from "../../../../tests/action-mcp/host.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import { newLedgerHost } from "../../../../tests/action-mcp/ledger-tools-host.js";
import { <name>Tool } from "../../src/action/tools/<name>.js";

/** Bind the tool's real dependencies to the synthetic data. */
const deps = (data: SyntheticData) => ({ rows: async (units: readonly string[]) => /* from data */ [] });

function newHost(): ToolHost {
  const host = newLedgerHost(); // the ten real Action tools on a fresh synthetic ledger
  host.register(bindTool(<name>Tool, (ctx) => deps(ctx.data)));
  return host;
}
const ok = (o: CallOutcome) => {
  if (!o.ok) throw new Error(o.error.reason);
  return o.result as Record<string, unknown>;
};

feature("<name>", () => {
  story("US-x.y", "<story title>")
    .given("<GIVEN line>", newHost)
    .when("<WHEN line>", (host) => host.callTool(PRINCIPALS.unitHeadNorth, "<name>", {}))
    .then("<THEN line>", (outcome) => {
      expect(ok(outcome)).toMatchObject({ /* … */ });
    });

  story("US-0.1", "Unit scope on every tool")
    .given("a Unit Head of one unit", newHost)
    .when("they ask for another unit", (host) =>
      host.callTool(PRINCIPALS.unitHeadNorth, "<name>", { unit: "syn-south" }))
    .then("the call is refused as out of scope", (outcome) => {
      expect(outcome).toMatchObject({ ok: false, error: { reason: "out_of_scope" } });
    });

  story("US-0.1", "Fails closed")
    .given("a user with no units", newHost)
    .when("they call the tool", (host) => host.callTool(PRINCIPALS.noUnits, "<name>", {}))
    .then("the call is refused", (outcome) => {
      expect(outcome.ok).toBe(false);
    });

  story("US-0.6", "Unknown is not zero")
    .given("the planted missing feed day", newHost)
    .when("the tool reads that unit and day", (host) =>
      host.callTool(PRINCIPALS.prodigyAdmin, "<name>", { unit: PLANTED.missingFeedDay.unitKey }))
    .then("the figure is null with a reason", (outcome) => {
      /* expect(...value).toBeNull(); expect(...reason).toBeTruthy(); */
      expect(outcome.ok).toBe(true);
    });

  story("US-0.2", "No patient identifiers for staff roles")
    .given("every non-analyst role", newHost)
    .when("each calls the tool", (host) =>
      Promise.all(
        [PRINCIPALS.groupCeo, PRINCIPALS.unitHeadNorth, PRINCIPALS.slmB].map((p) =>
          host.callTool(p, "<name>", {}),
        ),
      ))
    .then("no result holds a patient identifier", (outcomes) => {
      expect(findPatientIdentifiers(outcomes)).toEqual([]);
    });
});
```

Story IDs must look like `US-1.5`, `F-1` or `W-2`. Pick the US-0.2 principals that may call the tool;
a role the tool refuses returns no result, which is also fine.

## Evaluator case

```ts
{ id: "uhn-12-<name>", as: "unitHeadNorth", prompt: "<what a Unit Head would type>", playbook: "<C1>",
  expect: { calls: [{ tool: "<name>" }] },
  checks: [(turns) => /* null when right, else a message */ null] },
{ id: "uhn-13-<name>-refused", as: "unitHeadNorth", prompt: "<same, for South>",
  expect: { calls: [{ tool: "<name>" }], refused: "out_of_scope" },
  script: [{ tool: "<name>", args: { unit: "syn-south" } }] },
```
