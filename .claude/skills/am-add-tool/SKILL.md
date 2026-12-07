---
name: am-add-tool
description: The factory step for adding one CARE Action MCP tool (read or write) in ccmainask, tests first. Scaffold the tool, write GIVEN/WHEN/THEN tests from the PRD stories, add the scope test, run the security checklist for writes, register it with the evaluator, add the rulebook entry and docs note, and check the tool-size budget. Use it whenever an am-* lane adds, renames or splits an MCP tool (data_status, raise_action, my_actions, review_pack, get_worklist, preview_change and the like), or turns a "pending" evaluator case on, even if the request just says "build the X tool" or "add the endpoint for US-1.x".
---

# Add an Action MCP tool

Every Action MCP tool goes through the same steps, so every tool ends up with the same guarantees:
scope before any read or write, aggregates only, unknown is `null` plus a reason, writes are preview →
confirm with an audit entry and idempotency, and the tool list stays small enough to ride on every
request. The factory pieces this skill uses live in `tests/action-mcp/` (see its files' header comments)
and `scripts/action-mcp/synthetic.ts`.

Before you start, read: the story lines (US-x.y) in `docs/action-mcp/02-prd-phase-*.md`, your lane brief
(which files you own), and `apps/api/src/action/contracts.ts` (shared types; never edit it, request
changes in `.factory/decisions.md`).

## 1. Decide the shape

- **Name**: the name in the PRD's tool table (`01-plan.md` "MCP tool surface", `02-prd-phase-1.md`
  "Information architecture"). Snake case. If the evaluator already has a pending case for it
  (`tests/action-mcp/evaluator/cases.ts`), use exactly that name.
- **Read or write.** A write is always a pair: `<name>` returns a `Preview<T>` and writes nothing;
  `<name>_confirm` takes a `ConfirmRequest` and returns a `WriteResult<T>`. One pair per write family
  keeps the tool list short.
- **Roles**: from the PRD's permissions table. Leave a role out rather than guess it in.
- **Units asked for**: usually the `unit` argument; "all" means the caller's own units. The host's scope
  check (`ScopeCheck` in the contracts; am-scope's real one once merged) runs before your handler.

## 2. Tests first

Write the test file before the tool, in your lane's test folder (`apps/api/test/action/` or next to the
source as `*.test.ts` under `apps/api/src/action/`); `npm run test:action-mcp` picks up both. Copy each
story line into `story()` (see `references/templates.md` for a full file):

```ts
story("US-1.5", "Proposal from data")
  .given("a complete data day with a leaking specialty", newHost)
  .when("detection runs", (host) => host.callTool(PRINCIPALS.unitHeadNorth, "run_detection", {}))
  .then("one proposal names the specialty, with its numbers", (outcome) => { ... });
```

Every tool, whatever its stories, also gets these tests (they are the ones reviews catch missing):

1. **Scope**: a caller asking for a unit outside their units is refused `out_of_scope`;
   `PRINCIPALS.noUnits` is refused (fails closed); an SLM sees only their own rows if the tool returns
   per-SLM rows.
2. **Unknown is not zero**: on the planted missing feed day (`PLANTED.missingFeedDay`) the affected
   figure is `null` with a reason, or the day produces nothing if it is an action-producing job.
3. **No patient identifiers**: `findPatientIdentifiers(result)` from `tests/action-mcp/pii.ts` is empty
   for every non-analyst role.
4. **Writes only**: the security checklist (step 4).

Run them and watch them fail for the right reason (tool missing), not an import error.

## 3. Build the tool

Real tools live in your lane's source folder (for example `apps/api/src/action/tools/<name>.ts`) and
must not import from `tests/`. Export a plain definition with the shape of `ToolDefinition<A, D>`
(`tests/action-mcp/host.ts`): the host's fields, with a handler that takes its real dependencies
(reader, store, clock) first, so tests can bind them to synthetic data:

```ts
export const myTool = {
  name: "my_tool",
  kind: "read" as const,
  description: "One line: what it returns and when to use it.", // short: it rides on every request
  input: z.object({ unit: z.string().max(40).optional() }).strict(),
  roles: ["unit-head", "cluster-head"] as readonly ActionRole[],
  async handler(deps: MyDeps, ctx: { principal: Principal; units: readonly string[] }, args: MyArgs) { ... },
};
```

Rules the handler keeps: filter by `ctx.units` before reading; return aggregates (cells under 5 show as
"<5"); never return name, phone, age, address or (unless `principal.seesRealPatientIds`) UHID; put a
`reason` beside every `null`; throw only for real faults (the host records a reason code, never the
message).

In the test, register it with `bindTool`, which supplies the dependencies from the host's synthetic data:
`host.register(bindTool(myTool, (ctx) => syntheticDeps(ctx.data)))`. Do not cast to `HostTool<never>`:
if `bindTool` does not type-check, the definition's shape is wrong.
Start from `newLedgerHost()` (`tests/action-mcp/ledger-tools-host.ts`): a host with the ten real Action
tools on a fresh synthetic ledger, so your tests can call them beside yours.

## 4. Writes: the security checklist

Add one call per write family in your test file:

```ts
securityChecklist({
  previewTool: "raise_action", confirmTool: "confirm_write",
  makeHost: () => newHostWithMyTools(),
  inScope: PRINCIPALS.unitHeadNorth, outOfScope: PRINCIPALS.unitHeadSouth, wrongRole: PRINCIPALS.slmB,
  validArgs, outOfScopeArgs: { ...validArgs, unit: "syn-south" },
  snapshot: (host) => /* everything the tool persists, not tokens */,
  audit: (host) => /* the audit trail it writes */,
});
```

It checks: unit and caller scope, wrong role, preview writes nothing, unknown and expired tokens refused,
confirm writes once with an `auditId` that is in the audit trail, a retry with the same idempotency key
returns the same result and writes nothing, a used token cannot be replayed, no patient identifiers
anywhere, and one tool-call record per call. Do not weaken a check to pass it: if one does not fit your
tool, write the reason in `.factory/decisions.md` and tell the integrator.

## 5. Register with the evaluator

- In `tests/action-mcp/evaluator/host-setup.ts`, inside the marked block, register the real tool with
  `bindTool` (one line). Its stand-in, if any, is then replaced, and the tool-size budget test now
  counts it.
- In `tests/action-mcp/evaluator/cases.ts`: if a pending case needs your tool, it now runs; give it
  checks. Add at least one case per role that uses the tool, and one refusal case (out of scope or wrong
  role). Use the planted patterns as the expected answers.
- Run `npx tsx tests/action-mcp/evaluator/cli.ts`. The pass rate must not drop below
  `evaluator/baseline.json`. Raise the baseline only when the integrator agrees.

## 6. Rulebook entry and docs

- If the tool is exposed through the live connector, add it inside your lane's marked block
  (`// --- am-<lane> ---`) in `apps/api/src/talk/tools.ts`, and any new measure's meaning to the
  connector's standing context (`apps/api/src/talk/rulebook.ts` / `definitions.ts`) in the same kind of
  block. Definitions come from Command Center's own rules only; never invent one.
- Docs under `docs/action-mcp/` belong to the integrator: write the docs note (name, who can call it,
  arguments, what it returns, which stories) in `.factory/proof.md` for them to copy.

## 7. Budget and gates

- Tool-size budget: `tests/action-mcp/host.test.ts` checks the whole Action tool list
  (`ACTION_TOOL_BUDGET_BYTES`) and each tool (`PER_TOOL_BUDGET_BYTES`). Over budget → shorten the
  description first, then fold arguments, never drop the role or scope rules.
- Run, read and keep the output of: `npm run test:action-mcp`, `npx eslint .`, `npx tsc -b`,
  `npx vitest run` (compare failures with `docs/whatsapp/baseline.md`), `npx prettier --check` on the
  files you touched. Files are LF.
- In `.factory/proof.md`, list the tool, its stories with PASS / NOT TESTED, the checklist result, the
  evaluator pass rate before and after, and every shared-file line you changed.

Never claim a check passed unless you ran it and saw it pass.
