---
description: Research the code and propose a plain-English build plan for this lane; waits for approval
argument-hint: [lane brief path or PRD stories]
---

Input: $ARGUMENTS (default: this lane's brief in docs/whatsapp/lanes/)

1. Use the `octa-researcher` agent to map the relevant code.
2. Write `.factory/plan.md` in plain English (no code):
   - What I'll build, story by story (W IDs)
   - What existing parts change and what they affect
   - New endpoints / storage keys / screens / files
   - Risks and how I'll avoid them (apply CLAUDE.md hard rules and the healthcare checklist)
   - What I will NOT do
   - Estimate: small / medium / large
3. Set `.factory/status.md` State: waiting-for-approval.
4. Show the plan in under 15 lines and ask: "Approve?"
   Do not write any app code until the owner replies "approved" (or similar).
