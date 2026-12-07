# Lane am-eval-port (Wave 3, factory)

**Goal:** the Action MCP evaluator (`tests/action-mcp/evaluator/`) and the security checklist (`tests/action-mcp/security-checklist*.ts`) test the **real** Action tools merged by am-ledger-tools (`apps/api/src/action/tools/defs.ts`: `list_actions`, `action_thread`, `raise_action`, `update_action`, `edit_action`, `confirm_write`, `review_pack`, `payor_split`, `list_settings`, `change_setting`), not am-factory's stand-ins in `tests/action-mcp/reference-tools.ts` (`raise_action_confirm`, `my_actions`, `list_proposals`, ...).

## Build

- **Host:** register the real tools in the tool host (`tests/action-mcp/host.ts`, `host-setup.ts`) through `action/tools/dispatch.ts` `callLedgerTool`, with `tests/action-mcp/ledger-fixture.ts` for deps.
- **Cases:** map every evaluator case to the real tools and their preview → `confirm_write` flow.
  - Keep each case's intent; record the old-to-new mapping in `.factory/decisions.md`.
  - A case with no real tool yet stays pending with a reason, and is never silently dropped.
  - The 3 pending cases: resolve them if a real tool now covers them.
- **Security checklist:** every item runs against the real tools: role refusal (`role_not_allowed`), out of scope, token replay, another user's token, stale version, no patient detail in answers.
- **Reference tools:** delete them once nothing uses them.
- **Baseline:** keep the evaluator baseline at 100%, or explain each change in `decisions.md`.

## Owned files

`tests/action-mcp/**`, and `scripts/action-mcp/**` if needed.

**No changes to `apps/api/src/**`.** If a real tool needs a change, write it in `status.md` as a request.

## Done when

- `npm run test:action-mcp` is green on the real tools, with no reference tools left.
- `ask-gates --base <lane base>` passes 11/11.
