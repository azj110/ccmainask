---
description: Start a lane (WhatsApp wa-* or Action MCP am-*) from its brief — loads the brief and PRD stories, maps the code, writes the plan, waits for approval
argument-hint: <lane-name, e.g. wa-contracts>
---

Lane: $ARGUMENTS

1. Programme: a lane named `am-*` is the Action MCP — read `CLAUDE.md`, `docs/action-mcp/BUILD_PLAN.md`, `docs/action-mcp/lanes/$ARGUMENTS.md`, `apps/api/src/action/contracts.ts` and the stories it lists in `docs/action-mcp/02-prd-*.md`; its base branch is `feature/ask-poc`. Any other lane is WhatsApp — read `CLAUDE.md`, `docs/whatsapp/BUILD_PLAN.md`, `docs/whatsapp/lanes/$ARGUMENTS.md` and the stories it lists in `docs/whatsapp/PRD.md`; its base is `feature/ayush-own-uat`. Check its "Depends on" lanes are merged into the base branch (`git log <base> --oneline | grep`); if not, stop and say which.
2. Write `.factory/status.md` (Lane, State: planning, Stories from the brief with ⬜).
3. Run the `octa-researcher` agent with the brief.
4. Then do exactly what `/plan` does, using the brief as input: write `.factory/plan.md` in plain English, set State: waiting-for-approval, show the plan in under 15 lines and ask "Approve?".
   Do not write app code until the owner approves.
