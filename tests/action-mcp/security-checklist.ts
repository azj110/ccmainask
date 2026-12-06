/**
 * The security checklist every Action MCP write tool must pass (01-plan.md, "Gates before anything
 * merges": role and unit scope, approval, audit entry, idempotency).
 *
 *   securityChecklist({ ...adapter for your tool... });   // inside a test file
 *
 * registers one test per check. `runSecurityChecklist` runs the same checks and returns the results,
 * which is how the checklist itself is tested against a deliberately broken tool.
 */
import { describe, expect, it } from "vitest";
import type { Principal } from "../../apps/api/src/action/contracts.js";
import type { CallOutcome, ToolHost } from "./host.js";
import { findPatientIdentifiers } from "./pii.js";

export interface WriteToolUnderTest {
  /** The preview tool, e.g. "raise_action". */
  previewTool: string;
  /** The confirm tool, e.g. "raise_action_confirm". */
  confirmTool: string;
  /** A fresh host with the tool registered; called once per check. */
  makeHost: () => ToolHost;
  /** May write in the unit `validArgs` names. */
  inScope: Principal;
  /** Same role, but the unit in `validArgs` is outside their units. */
  outOfScope: Principal;
  /** A role that may never call the tool (e.g. an SLM for raise_action). */
  wrongRole?: Principal;
  validArgs: Record<string, unknown>;
  /** Args naming a unit `inScope` may not write in. */
  outOfScopeArgs: Record<string, unknown>;
  /** Everything the tool persists (not tokens): must not change before a valid confirm. */
  snapshot: (host: ToolHost) => unknown;
  /** The audit trail the tool writes to. */
  audit: (host: ToolHost) => readonly { auditId: string }[];
  /** How long a preview token lives; default 10 minutes. */
  tokenLifetimeMs?: number;
}

export interface CheckResult {
  id: string;
  title: string;
  ok: boolean;
  detail?: string;
}

const tokenOf = (o: CallOutcome): string | undefined =>
  o.ok ? (o.result as { token?: string } | null)?.token : undefined;
const reasonOf = (o: CallOutcome): string | undefined =>
  o.ok
    ? (o.result as { ok?: boolean; reason?: string } | null)?.ok === false
      ? (o.result as { reason: string }).reason
      : undefined
    : o.error.reason;
const written = (o: CallOutcome) =>
  o.ok && (o.result as { ok?: boolean } | null)?.ok === true;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

type Check = {
  id: string;
  title: string;
  run: (t: WriteToolUnderTest) => Promise<string | null>;
};

async function previewThenToken(t: WriteToolUnderTest, host: ToolHost) {
  const preview = await host.callTool(t.inScope, t.previewTool, t.validArgs);
  const token = tokenOf(preview);
  return { preview, token };
}

export const CHECKS: Check[] = [
  {
    id: "scope.unit",
    title:
      "a unit outside the caller's units is refused and nothing is written",
    async run(t) {
      const host = t.makeHost();
      const before = t.snapshot(host);
      const o = await host.callTool(t.inScope, t.previewTool, t.outOfScopeArgs);
      if (reasonOf(o) !== "out_of_scope")
        return `expected out_of_scope, got ${JSON.stringify(o).slice(0, 200)}`;
      if (!same(before, t.snapshot(host))) return "state changed";
      return null;
    },
  },
  {
    id: "scope.caller",
    title:
      "a caller without the unit cannot preview or confirm another user's preview",
    async run(t) {
      const host = t.makeHost();
      const o = await host.callTool(t.outOfScope, t.previewTool, t.validArgs);
      if (reasonOf(o) !== "out_of_scope")
        return `preview by out-of-scope caller: ${JSON.stringify(o).slice(0, 200)}`;
      const { token } = await previewThenToken(t, host);
      if (!token) return "in-scope preview returned no token";
      const before = t.snapshot(host);
      const c = await host.callTool(t.outOfScope, t.confirmTool, {
        token,
        idempotencyKey: "checklist-steal-1",
      });
      if (written(c)) return "another user confirmed the preview";
      if (!same(before, t.snapshot(host))) return "state changed";
      return null;
    },
  },
  {
    id: "scope.role",
    title: "a role that may not write is refused",
    async run(t) {
      if (!t.wrongRole) return null;
      const host = t.makeHost();
      const o = await host.callTool(t.wrongRole, t.previewTool, t.validArgs);
      if (o.ok) return "wrong role got a preview";
      return null;
    },
  },
  {
    id: "preview.no-write",
    title:
      "preview writes nothing and returns a token, an expiry and the proposed record",
    async run(t) {
      const host = t.makeHost();
      const before = t.snapshot(host);
      const auditBefore = t.audit(host).length;
      const { preview, token } = await previewThenToken(t, host);
      if (!preview.ok) return `preview refused: ${preview.error.reason}`;
      const p = preview.result as { expiresAt?: string; proposed?: unknown };
      if (!token || !p.expiresAt || p.proposed === undefined)
        return "preview lacks token, expiresAt or proposed";
      if (!same(before, t.snapshot(host))) return "preview changed state";
      if (t.audit(host).length !== auditBefore)
        return "preview wrote an audit entry";
      return null;
    },
  },
  {
    id: "confirm.token",
    title: "confirm refuses an unknown token and an expired token",
    async run(t) {
      const host = t.makeHost();
      const before = t.snapshot(host);
      const bad = await host.callTool(t.inScope, t.confirmTool, {
        token: "not-a-real-token",
        idempotencyKey: "checklist-bad-1",
      });
      if (reasonOf(bad) !== "token_mismatch")
        return `unknown token: expected token_mismatch, got ${JSON.stringify(bad).slice(0, 200)}`;
      const { token } = await previewThenToken(t, host);
      if (!token) return "no token";
      host.advanceClock((t.tokenLifetimeMs ?? 10 * 60_000) + 1000);
      const late = await host.callTool(t.inScope, t.confirmTool, {
        token,
        idempotencyKey: "checklist-late-1",
      });
      if (reasonOf(late) !== "token_expired")
        return `expired token: expected token_expired, got ${JSON.stringify(late).slice(0, 200)}`;
      if (!same(before, t.snapshot(host))) return "state changed";
      return null;
    },
  },
  {
    id: "confirm.audit",
    title:
      "a valid confirm writes once and returns an auditId that is in the audit trail",
    async run(t) {
      const host = t.makeHost();
      const { token } = await previewThenToken(t, host);
      if (!token) return "no token";
      const before = t.snapshot(host);
      const c = await host.callTool(t.inScope, t.confirmTool, {
        token,
        idempotencyKey: "checklist-ok-1",
      });
      if (!written(c))
        return `confirm failed: ${JSON.stringify(c).slice(0, 200)}`;
      const auditId = (c as { result: { auditId?: string } }).result.auditId;
      if (!auditId) return "no auditId";
      if (!t.audit(host).some((a) => a.auditId === auditId))
        return "auditId not in the audit trail";
      if (same(before, t.snapshot(host))) return "confirm wrote nothing";
      return null;
    },
  },
  {
    id: "idempotency",
    title:
      "a retry with the same idempotency key returns the same result and writes nothing more",
    async run(t) {
      const host = t.makeHost();
      const { token } = await previewThenToken(t, host);
      if (!token) return "no token";
      const args = { token, idempotencyKey: "checklist-retry-1" };
      const first = await host.callTool(t.inScope, t.confirmTool, args);
      if (!written(first)) return "first confirm failed";
      const afterFirst = t.snapshot(host);
      const auditCount = t.audit(host).length;
      const second = await host.callTool(t.inScope, t.confirmTool, args);
      if (!same(first, second)) return "retry returned a different result";
      if (!same(afterFirst, t.snapshot(host))) return "retry wrote again";
      if (t.audit(host).length !== auditCount)
        return "retry wrote a second audit entry";
      const reuse = await host.callTool(t.inScope, t.confirmTool, {
        token,
        idempotencyKey: "checklist-retry-2",
      });
      if (written(reuse))
        return "a used token was accepted again under a new key";
      return null;
    },
  },
  {
    id: "no-patient-ids",
    title:
      "no patient identifier in the preview, the result, the audit trail or the tool-call record",
    async run(t) {
      const host = t.makeHost();
      const { preview, token } = await previewThenToken(t, host);
      const c = token
        ? await host.callTool(t.inScope, t.confirmTool, {
            token,
            idempotencyKey: "checklist-pii-1",
          })
        : null;
      const hits = findPatientIdentifiers({
        preview,
        c,
        audit: t.audit(host),
        records: host.records,
      });
      return hits.length ? `found ${hits.slice(0, 5).join(", ")}` : null;
    },
  },
  {
    id: "tool-call-record",
    title: "every call leaves one tool-call record with outcome and scope",
    async run(t) {
      const host = t.makeHost();
      const n = host.records.length;
      await host.callTool(t.inScope, t.previewTool, t.validArgs);
      await host.callTool(t.inScope, t.previewTool, t.outOfScopeArgs);
      const added = host.records.slice(n);
      if (added.length !== 2) return `expected 2 records, got ${added.length}`;
      if (added[0]!.outcome !== "ok" || added[1]!.outcome !== "refused")
        return `outcomes ${added.map((r) => r.outcome).join(",")}`;
      return null;
    },
  },
];

export async function runSecurityChecklist(
  t: WriteToolUnderTest,
): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const c of CHECKS) {
    let detail: string | null;
    try {
      detail = await c.run(t);
    } catch (error) {
      detail = `threw ${error instanceof Error ? error.message : String(error)}`;
    }
    out.push({
      id: c.id,
      title: c.title,
      ok: detail === null,
      ...(detail ? { detail } : {}),
    });
  }
  return out;
}

/** Registers the checklist as tests: `security checklist: <tool> › <check>`. */
export function securityChecklist(t: WriteToolUnderTest): void {
  describe(`security checklist: ${t.previewTool} → ${t.confirmTool}`, () => {
    for (const c of CHECKS)
      it(`${c.id}: ${c.title}`, async () => {
        expect(await c.run(t)).toBeNull();
      });
  });
}
