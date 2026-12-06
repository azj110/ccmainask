# Lane am-factory (Wave 1, Phase 0)

**Stories:** US-0.13 in `02-prd-phase-0.md`, plus the factory practices in `01-plan.md` ("Build plan with the software factory"). **Depends on:** contracts (on base).

## Build

- `scripts/action-mcp/synthetic.ts`: a deterministic synthetic dataset of 2 units, about 40 doctors, 6 SLMs and 90 days of visits, advice, leads, calls and admissions, with the patterns detection needs to find (a leaking specialty, a lagging SLM, untouched leads, a missing feed day). No real names. Use one seed.
- `tests/action-mcp/`: a GIVEN/WHEN/THEN helper so each lane writes acceptance tests straight from the PRD lines, and one command (`npm run test:action-mcp`) that runs every Action MCP test on synthetic data.
- An evaluator: a fixed set of about 40 questions and commands per role, with expected tool calls and checks. It runs against the MCP in-process with a scripted client, and has an optional mode for real Claude once the Team plan exists (off by default). It reports a pass rate per release.
- A skill, `.claude/skills/am-add-tool/SKILL.md` (use the skill-creator skill): the repeated factory step of adding a tool. Scaffold the tool, write tests from stories, add the rulebook entry and docs, check the tool-size budget and the scope test.
- A security checklist test, which every write tool must pass: scope, preview/confirm, audit entry, idempotency.

## Not in this lane

Product features.

## Done when

`npm run test:action-mcp` runs green on synthetic data with sample tests. The evaluator runs and prints a pass rate. The skill works end to end on one dummy tool, which is then removed.
