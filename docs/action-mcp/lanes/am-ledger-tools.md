# Lane am-ledger-tools (Wave 2, Phase 1)

**Stories:** US-1.1–1.4, 1.8, 1.10, 1.11, 1.14, 1.15, 1.17–1.19, 1.21, 1.22 in `02-prd-phase-1.md`: every ledger and settings operation a person does through Claude or the website. **Depends on:** am-ledger, am-scope, am-feedgate, am-detection, am-review, am-workspace (all merged on `feature/ask-poc`).

The lane puts the merged ledger in front of people. Its two front doors share one handler per operation:

- MCP tools on the connector;
- REST routes for the workspace.

## Real interfaces to build on (merged code, read them first)

- **Ledger** (`action/ledger/service.ts`, class `Ledger`):
  - Raising and proposing: `previewRaise`, `raise`, `propose`, `addChild`, `nearDuplicates`.
  - The owner's lifecycle: `accept`, `reject`, `edit`, `start`, `comment`, `addEvidence`, `claimDone`.
  - The raiser's lifecycle: `confirmDone`, `rejectDone`, `reopen`.
  - Escalation and closing: `escalate`, `resumeEscalated`, `close`.
  - Reading: `get` and `tree`.
  - Results are a `WriteResult` (with `code`) and `LedgerResult.notices`.
- **Settings** (`action/settings/service.ts` `SettingsService`): `definitions`, `history`, `get`, `compareToBestPractice`, `simulate`, `apply`, `rollback`. Every lane's definitions are in `settings/definitions.ts` (one set, checked by `test/action/integration-wave1.test.ts`).
- **Scope:**
  - `action/scope.ts` has `loadPrincipal(userId, opts, policy?)`, `scopePolicyFrom(get)`, `checkScope` and `escalationTarget`.
  - `talk/scope-guard.ts` has `scopeToolCall`, and `talk/scope-sql.ts` scopes SQL.
  - `talk/index.ts` already runs the scope check and the tool-call record before every tool. Add your tools there, not around it.
- **Notify:** `review/runtime.ts` `productionEmailNotify()`.
  - The master switch `notify.email_enabled` is off by default, which holds all mail; keep it that way.
  - Jobs already use this Notify (`jobs/run.ts`). The ledger behind your routes must use it too.
- **Review pack:** `review/pack.ts` (`buildReviewPack`, `readReviewPack`, `storeReviewPack`).
- **Table:** ledger and settings both live in `deps.tables.config` (the jobs use it). Use the same table: no new production table.
- **The workspace contract:** `apps/web/public/octa/ws-api.js` (`window.OCTA_WS_API`).
  - Its methods are: `me`, `myDay`, `listActions`, `getAction`, `units`, `targets`, `people`, `baselineFor`, `transition`, `comment`, `previewRaise`, `previewEdit`, `confirm`, `settings`, `simulate`, `previewSetting`, `rollback`, `reviewPack`, `preferences`, `savedViews`, `saveView`, `deleteView` and `changes`.
  - Your REST routes give exactly the shapes its mock returns. `apps/api/test/ws-api.test.ts` pins them; extend it to run against the real routes.
  - Then swap `ws-api.js` internals to `window.OCTA.request`, keeping every method's name, arguments and answer. Delete the mock store, `?ws-as` and `simulateExternalEdit`.
- **Routes:** follow `octa/platform-routes.ts` (session, role checks, error shape).
- **Tests:** am-factory's synthetic data, the GIVEN/WHEN/THEN helper and the tool host (`tests/action-mcp/host.ts`); `memoryDb()`.

## Build

1. **One handler per operation** (`action/tools/*.ts`, each a `ToolDefinition` from `contracts.ts`). The handler is called by the MCP tool and by its REST route (`action/routes.ts`).
   - Every write is **preview, then confirm**. The preview returns a single-use, signed confirm token, bound to the user, the operation, its arguments and the action's version.
   - The token expires after a time that is a setting (default 10 minutes).
   - Confirm re-checks scope and version. A stale version answers `version_conflict` naming who changed it.
2. **Tools listed by role.**
   - Each role sees only the Action tools it may use.
   - Each role's list must fit `ACTION_TOOL_BUDGET_BYTES` (8,000), and each tool `PER_TOOL_BUDGET_BYTES` (1,500). The connector's 12,000 test stays as it is. Write tests per role.
3. **US-1.21 payor split.** Give OP to IP by payor group for a date range. Use Command Center's own payor rules: `care.master` payor via the stored table and the CTI mapping (11 CTI company types; scheme names filed under Corporate are Non-CTI). Reuse the connector's reads; don't write a new rule.
4. **Settings everywhere.**
   - `loadPrincipal` gets its policy from `scopePolicyFrom(settings.get)` in the connector and the routes, so `scope.combined_access.*` takes effect. It reads the defaults until something is stored.
   - Settings page routes: current, best practice, proposed, simulate, history, apply (process admin) and roll back.
5. **Workspace switch.** The integrator gate in `runtime.js` (the `// --- am-workspace ---` block) loads the workspace only on a local host or after `?ws=on`. Replace it with a setting `workspace.enabled` (enum on/off, default off), read from `me`, while keeping local hosts on. Then the owner turns it on from Settings, not by a code change.
6. **Contract additions** asked for by am-workspace, am-detection and am-review. Add them in a `// --- am-ledger-tools ---` block in `contracts.ts`, and list each one in proof.md; the integrator reviews them:
   - the allowed and blocked actions on each read (with the reason);
   - a people directory entry (id, name, role, units; no phone);
   - `updatedBy` on Action;
   - the `MyDay` and `ReviewPack` types;
   - fixed reject reasons;
   - the measure-to-screen catalogue;
   - quiet hours in preferences;
   - a changes-since cursor;
   - saved views;
   - `Ledger.recordReminder(job, actionId, { to, rung, text })`, then switch `jobs/escalate.ts` to it.

## Shared files (marked blocks only, listed in proof.md)

- `talk/tools.ts`, `talk/index.ts`, `talk/scope-guard.ts`: register the tools and their scope, in `// --- am-ledger-tools ---`.
- `octa/platform-routes.ts`: mount `action/routes.ts`.
- `apps/web/public/octa/runtime.js`: only the `am-workspace` block, for item 5.
- `action/contracts.ts`: item 6, in its own block.
- `jobs/escalate.ts`: the switch to `recordReminder`.

## Never

- Push, deploy, run aws or cdk, or apply Redshift DDL.
- Send real email or WhatsApp.
- Read `.env`.
- Put a patient name, phone or UHID anywhere.

## Done when

- Every story above passes GIVEN/WHEN/THEN tests on synthetic data, through both the tool host and the REST routes.
- `ws-api.test.ts` passes against the real routes. Screens pass `node scripts/octa-mock/ws-check.cjs` (set `WS_SCREENS_DIR` to your `.factory/screens`) with axe at 0.
- Per-role tool budgets are tested. A confirm token cannot be replayed, used by another user, or used after a version change.
- `npm run test:action-mcp` stays green, with the evaluator not below baseline.
- `node scripts/deployment/ask-gates.mjs --base <lane base>` passes 11/11.
