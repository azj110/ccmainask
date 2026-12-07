# Lane am-audit-rules (Wave 5, Phase 4)

**Stories:** US-4.13–4.15 (automatic writes), 4.19 (locked record), 4.20, 4.21 (rules CARE writes) in `02-prd-phase-4.md`. **Depends on:** am-ledger-tools, am-detection, am-worklist, am-staff-wa (merged).

## Real interfaces to build on (read them first)

- **Contract** (`action/contracts.ts`, `Waves 4-5` block): you implement `LockedRecord`. You call `CrmAdapter.apply` with an automatic `CrmRequester`. am-crm-adapter implements it in parallel, so take it as a dep and use a fake in tests.
- **Locked record (US-4.19):**
  - An append-only store whose entries can't be edited or deleted before their retention date (a setting, `audit.retention_days`).
  - In infra, an S3 bucket with Object Lock (compliance mode) in `own-uat-stack.ts`, in a `// --- am-audit-rules ---` block with an infra test. **CDK only; never deploy.**
  - In code, `action/audit/locked-record.ts` writes through an injected sink, with an in-memory append-only fake for tests.
  - Hook it into the ledger's writes, staff sends and approvals without changing their logic: in a marked block where each already writes its audit (`ledger/service.ts` audit, `notify/whatsapp.ts` send log, setting apply).
- **Automatic writes (US-4.13–4.15):**
  - A journey hand-off creates a call task. This is an interface for am-journey-engine, tested with a fake journey.
  - An SLM's own "call back on a date" reply sets the follow-up date and reads it back. This hooks am-worklist's reply sink (`worklist/reply.ts`, code `call_back`) in a marked block.
  - Only these two automatic writes are ever allowed, and only from an approved journey or the lead's own SLM. Every other automatic request is refused, with a test for each.
- **Rules CARE writes (US-4.20, 4.21):**
  - A rule is a condition from the measure catalogue (`action/detection/measures.ts`), a proposed action, an owner and a check. It is stored as a versioned setting-like record.
  - Simulate it on the last 30 days (reuse detection's replay if it exists, or answer "unavailable" with a reason, never 0).
  - Once applied, it runs with the next `detect` (hook `jobs/detect.ts` in a marked block).
  - Retiring a rule stops new proposals, and its open actions stay open.
  - Process admins only. Expose it as an Action tool (role budget test) and a workspace route.
- **Settings:** retention, the allowed automatic sources and the catalogue a rule may use, in your own definitions file.

## Done when

- Every story passes GIVEN/WHEN/THEN on synthetic data.
- A locked entry cannot be edited or deleted in the fake or in the infra test's bucket config.
- `npm run test:action-mcp` is green.
- `ask-gates --base <lane base>` passes 11/11.
