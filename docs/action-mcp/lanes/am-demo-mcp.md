# Lane am-demo-mcp (last, after every phase lane)

**Spec:** `docs/action-mcp/05-demo-mcp.md`. **Depends on:** every phase lane, merged on `feature/ask-poc`.

The demo MCP is the same ccmainask code with a demo-mode switch, reading only a masked and altered snapshot (`cc_demo`). This lane builds everything that can be built and proven **without real data and without deploying**:

- the masking SQL as files;
- the demo-mode switch;
- the rulebook alias pass;
- the leak test, run on synthetic data;
- the demo stack, synthesised and never deployed.

Running the masking on real data, applying any DDL, creating users and deploying all wait for the owner. Two open items in the spec block that step: whether the client's terms allow a masked copy, and who the audience is.

## Real interfaces to build on (read them first)

- **SQL layout.**
  - `data/cc_ai/*.sql` and `data/ttd/*.sql`: numbered files plus an undo file. The migration-undo gate checks that every new SQL file has its undo.
  - `infra/redshift/ask-prod/*.sql` with `.undo.sql`: users and grants.
  - Write `data/cc_demo/` the same way: the locked key schema (alias tables, share and factor per unit, date offset, seed), the `build_demo_snapshot()` procedure, the rebuilt monthly summaries, synthetic notes from dispositions, and a read-only demo user. The key schema has no grant to that user.
- **The connector.**
  - `talk/` holds the tools, rulebook (`rulebook.ts`), memory (`memory.ts`), cc_ai reads (`cc-ai.ts`, `connector-data.ts`) and the scope guard.
  - `octa/platform` holds the dashboard tools.
  - Demo mode is one setting read at start-up (an environment flag in the stack, never a code fork). It does the following:
    - routes every read to the demo user and `cc_demo`;
    - switches the dashboard tools off;
    - points memory at its own store;
    - swaps the connector name and instructions for neutral ones;
    - runs the rulebook through the alias pass, with unit quirks removed;
    - hides Action MCP write tools. Whether journeys and actions are shown is an open decision, so they default to off.
- **Leak test.** Build the seven checks in the spec as a script and a vitest suite, driven by a list of real names that is supplied at run time from a file outside git. Never commit real names.
  - In this lane, prove it on a synthetic "real" list and a synthetic snapshot.
  - Include a case where a planted real name in a demo column, a tool answer or the rulebook makes it fail.
  - Add it as a release gate that blocks a demo deploy, without changing the live gates' results.
- **Stack.** Model the demo stack on `infra/cdk/src/stacks/ask-prod-stack.ts`. It needs its own name, its own connector address and user list, and no scheduled jobs. Add infra tests and check it with `npm run test:infra`. Never run `cdk deploy` or bootstrap.

## Never

- Read real data, apply DDL, create users or run the masking.
- Push, deploy, run aws or cdk deploy/bootstrap.
- Send real WhatsApp or email.
- Read `.env`.
- Commit a real unit, doctor, SLM, city or brand name.
- Put a patient name, phone or UHID anywhere.
- Add npm dependencies.

## Done when

- The masking SQL and its undo files pass the migration gate.
- Demo mode passes tests that prove:
  - every read goes to `cc_demo`;
  - dashboard tools are off;
  - the rulebook and instructions carry no name from the synthetic real list.
- The leak test passes on the synthetic snapshot and fails on each planted leak.
- `npm run test:action-mcp` and `npm run test:infra` are green.
- `node scripts/deployment/ask-gates.mjs --base <lane base>` passes 11/11.
- The final report lists the owner steps in order: the decisions, running the masking, the leak test on real names, then the deploy.
