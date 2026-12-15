# Action MCP design docs

Design docs for the CARE Action MCP, the next step for the connector in this repo. These files are Markdown exports of Claude Docs, taken on 7 Dec 2026. The live docs are the source of truth, and these copies are not updated when they change.

## Reading order

| #   | File                                       | What it covers                                                        | Source                                                                  |
| --- | ------------------------------------------ | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | [01-plan.md](01-plan.md)                   | Process, architecture, build and rollout plan                         | [Plan](https://claude.ai/artifact/15BAsPv4AMT3LL7tEha5Pv)               |
| 2   | [02-prd-overview.md](02-prd-overview.md)   | Phases 0 to 4 at a glance, rules for every phase, roles               | [PRDs](https://claude.ai/artifact/W5Lxuuec4uioAMyv1oCQ4E), Overview tab |
| 3   | [02-prd-phase-0.md](02-prd-phase-0.md)     | Phase 0: foundations (unit scope, feed gate, release pipeline, roles) | PRDs, Phase 0 tab                                                       |
| 4   | [02-prd-phase-1.md](02-prd-phase-1.md)     | Phase 1: action ledger and workspace                                  | PRDs, Phase 1 tab                                                       |
| 5   | [02-prd-phase-2.md](02-prd-phase-2.md)     | Phase 2: SLM worklist and staff messaging                             | PRDs, Phase 2 tab                                                       |
| 6   | [02-prd-phase-3.md](02-prd-phase-3.md)     | Phase 3: patient journeys                                             | PRDs, Phase 3 tab                                                       |
| 7   | [02-prd-phase-4.md](02-prd-phase-4.md)     | Phase 4: CRM write-back and the merge into ccmain                     | PRDs, Phase 4 tab                                                       |
| 8   | [03-user-journeys.md](03-user-journeys.md) | Each role's day and week with the system                              | [User journeys](https://claude.ai/artifact/5nEZVB1YyPsKbpMLmM5WjG)      |
| 9   | [04-playbook.md](04-playbook.md)           | The complete playbook of saved routines                               | [Playbook](https://claude.ai/artifact/KKJLMSydJtswmjaMLtwmdR)           |
| 10  | [05-demo-mcp.md](05-demo-mcp.md)           | Demo deployment with masked names and altered numbers                 | [Demo MCP](https://claude.ai/artifact/HeDHNXo1TQWjT59AN65Pdd)           |

Read the plan first, then the PRD overview, then each phase PRD in order. The user journeys and the playbook describe the same system from each user's side. The demo MCP doc is separate from the phase plan.

## Missing from these exports

Diagrams don't come through the Markdown export. Each one is replaced by a one-line placeholder that starts `[embedded content: ...`. To see a diagram, open its live doc:

- `01-plan.md`: action cascade, architecture, roadmap.
- `05-demo-mcp.md`: data flow.

Date and author chips appear as plain text.
