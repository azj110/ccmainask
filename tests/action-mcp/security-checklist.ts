/**
 * The security checklist every Action MCP write tool must pass (01-plan.md, "Gates before anything
 * merges": role and unit scope, approval, audit entry, idempotency). It runs on the real tools: a preview
 * tool (raise_action, update_action, edit_action, change_setting) and confirm_write.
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
  /** The confirm tool: "confirm_write" for every real Action tool. */
  confirmTool: string;
  /** A fresh host with the tool registered; called once per check. */
  makeHost: () => ToolHost;
  /** What exists before the check (e.g. the action an update is about), written through the real services. */
  prepare?: (host: ToolHost) => Promise<void>;
  /** May write with `validArgs`. */
  inScope: Principal;
  /** Has none of the units `validArgs` is about. */
  outOfScope: Principal;
  /** A role that may never call the tool (e.g. an SLM for change_setting). */
  wrongRole?: Principal;
  validArgs: Record<string, unknown>;
  /** Args about a unit (or an action in a unit) `inScope` may not write in. */
  outOfScopeArgs: Record<string, unknown>;
  /** Another person's change to the same record after the preview: the confirm must answer conflict. */
  stale?: (host: ToolHost) => Promise<void>;
  /** Everything the tool persists (not tokens): must not change before a valid confirm. */
  snapshot: (host: ToolHost) => unknown;
  /** The audit trail the tool writes to. */
  audit: (host: ToolHost) => readonly { auditId: string }[];
  /** How long a preview token lives; default 10 minutes (setting actions.confirm_token_minutes). */
  tokenLifetimeMs?: number;
  /** Checks a real tool fails today, with the request that fixes it: registered as expected failures. */
  knownGaps?: Partial<Record<string, string>>;
}

export interface CheckResult {
  id: string;
  title: string;
  ok: boolean;
  detail?: string;
}

/** The real tools answer a preview as `{ ok, preview: { token, expiresAt, proposed } }`. */
const previewOf = (o: CallOutcome) => {
  if (!o.ok) return undefined;
  const r = o.result as {
    preview?: { token?: string; expiresAt?: string; proposed?: unknown };
  } | null;
  return r?.preview;
};
const tokenOf = (o: CallOutcome): string | undefined => previewOf(o)?.token;
/** A host refusal's reason, or a tool refusal's reason and code. */
const reasonsOf = (o: CallOutcome): string[] => {
  if (!o.ok) return [o.error.reason];
  const r = o.result as { ok?: boolean; reason?: string; code?: string };
  return r?.ok === false
    ? [r.reason, r.code].filter((x): x is string => typeof x === "string")
    : [];
};
/** Refusals that keep another unit's data out (an unseen action is "not found or out of scope"). */
const OUTSIDE = ["out_of_scope", "no_units", "not_found_or_out_of_scope"];
const outside = (o: CallOutcome) =>
  reasonsOf(o).some((r) => OUTSIDE.includes(r));
const written = (o: CallOutcome) =>
  o.ok && (o.result as { ok?: boolean } | null)?.ok === true;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const brief = (o: unknown) => JSON.stringify(o).slice(0, 200);

type Check = {
  id: string;
  title: string;
  run: (t: WriteToolUnderTest) => Promise<string | null>;
};

async function fresh(t: WriteToolUnderTest): Promise<ToolHost> {
  const host = t.makeHost();
  if (t.prepare) await t.prepare(host);
  return host;
}
async function previewThenToken(t: WriteToolUnderTest, host: ToolHost) {
  const preview = await host.callTool(t.inScope, t.previewTool, t.validArgs);
  return { preview, token: tokenOf(preview) };
}
const confirmAs = (
  host: ToolHost,
  t: WriteToolUnderTest,
  who: Principal,
  token: string,
  idempotencyKey: string,
) => host.callTool(who, t.confirmTool, { token, idempotencyKey });

export const CHECKS: Check[] = [
  {
    id: "scope.unit",
    title:
      "a unit outside the caller's units is refused and nothing is written",
    async run(t) {
      const host = await fresh(t);
      const before = t.snapshot(host);
      const o = await host.callTool(t.inScope, t.previewTool, t.outOfScopeArgs);
      if (!outside(o)) return `expected out of scope, got ${brief(o)}`;
      if (!same(before, t.snapshot(host))) return "state changed";
      return null;
    },
  },
  {
    id: "scope.caller",
    title:
      "a caller without the unit cannot preview, nor confirm another user's token",
    async run(t) {
      const host = await fresh(t);
      const o = await host.callTool(t.outOfScope, t.previewTool, t.validArgs);
      if (!outside(o)) return `preview by out-of-scope caller: ${brief(o)}`;
      const { token } = await previewThenToken(t, host);
      if (!token) return "in-scope preview returned no token";
      const before = t.snapshot(host);
      const c = await confirmAs(host, t, t.outOfScope, token, "steal-1");
      if (written(c)) return "another user confirmed the preview";
      if (!reasonsOf(c).includes("token_mismatch"))
        return `another user's token: expected token_mismatch, got ${brief(c)}`;
      if (!same(before, t.snapshot(host))) return "state changed";
      // The token is still good for its owner: a stranger's attempt does not spend it.
      if (!written(await confirmAs(host, t, t.inScope, token, "own-1")))
        return "the owner could not confirm after a stranger tried the token";
      return null;
    },
  },
  {
    id: "scope.role",
    title: "a role that may not write is refused with role_not_allowed",
    async run(t) {
      if (!t.wrongRole) return null;
      const host = await fresh(t);
      const before = t.snapshot(host);
      const o = await host.callTool(t.wrongRole, t.previewTool, t.validArgs);
      if (!reasonsOf(o).includes("role_not_allowed"))
        return `expected role_not_allowed, got ${brief(o)}`;
      if (!same(before, t.snapshot(host))) return "state changed";
      return null;
    },
  },
  {
    id: "preview.no-write",
    title:
      "preview writes nothing and returns a token, an expiry and the proposed record",
    async run(t) {
      const host = await fresh(t);
      const before = t.snapshot(host);
      const auditBefore = t.audit(host).length;
      const { preview } = await previewThenToken(t, host);
      const p = previewOf(preview);
      if (!p?.token || !p.expiresAt || p.proposed === undefined)
        return `preview lacks token, expiresAt or proposed: ${brief(preview)}`;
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
      const host = await fresh(t);
      const before = t.snapshot(host);
      const bad = await confirmAs(
        host,
        t,
        t.inScope,
        "not-a-real-token-0123456789",
        "bad-1",
      );
      if (!reasonsOf(bad).includes("token_mismatch"))
        return `unknown token: expected token_mismatch, got ${brief(bad)}`;
      const { token } = await previewThenToken(t, host);
      if (!token) return "no token";
      host.advanceClock((t.tokenLifetimeMs ?? 10 * 60_000) + 1000);
      const late = await confirmAs(host, t, t.inScope, token, "late-1");
      if (!reasonsOf(late).includes("token_expired"))
        return `expired token: expected token_expired, got ${brief(late)}`;
      if (!same(before, t.snapshot(host))) return "state changed";
      return null;
    },
  },
  {
    id: "confirm.audit",
    title:
      "a valid confirm writes once and returns an auditId that is in the audit trail",
    async run(t) {
      const host = await fresh(t);
      const { token } = await previewThenToken(t, host);
      if (!token) return "no token";
      const before = t.snapshot(host);
      const c = await confirmAs(host, t, t.inScope, token, "ok-1");
      if (!written(c)) return `confirm failed: ${brief(c)}`;
      const auditId = (c as { result: { auditId?: string } }).result.auditId;
      if (!auditId) return "no auditId";
      if (!t.audit(host).some((a) => a.auditId === auditId))
        return `auditId ${auditId} not in the audit trail`;
      if (same(before, t.snapshot(host))) return "confirm wrote nothing";
      return null;
    },
  },
  {
    id: "confirm.replay",
    title: "a spent token is refused under a new idempotency key",
    async run(t) {
      const host = await fresh(t);
      const { token } = await previewThenToken(t, host);
      if (!token) return "no token";
      if (!written(await confirmAs(host, t, t.inScope, token, "replay-1")))
        return "first confirm failed";
      const after = t.snapshot(host);
      const again = await confirmAs(host, t, t.inScope, token, "replay-2");
      if (written(again)) return "a used token was accepted again";
      if (!reasonsOf(again).includes("token_mismatch"))
        return `replay: expected token_mismatch, got ${brief(again)}`;
      if (!same(after, t.snapshot(host))) return "replay wrote";
      return null;
    },
  },
  {
    id: "idempotency",
    title:
      "a retry with the same idempotency key returns the same result and writes nothing more",
    async run(t) {
      const host = await fresh(t);
      const { token } = await previewThenToken(t, host);
      if (!token) return "no token";
      const first = await confirmAs(host, t, t.inScope, token, "retry-1");
      if (!written(first)) return "first confirm failed";
      const afterFirst = t.snapshot(host);
      const auditCount = t.audit(host).length;
      const second = await confirmAs(host, t, t.inScope, token, "retry-1");
      if (!same(first, second)) return "retry returned a different result";
      if (!same(afterFirst, t.snapshot(host))) return "retry wrote again";
      if (t.audit(host).length !== auditCount)
        return "retry wrote a second audit entry";
      return null;
    },
  },
  {
    id: "confirm.stale",
    title:
      "a confirm after someone else changed the record answers conflict and writes nothing",
    async run(t) {
      if (!t.stale) return null;
      const host = await fresh(t);
      const { token } = await previewThenToken(t, host);
      if (!token) return "no token";
      await t.stale(host);
      const before = t.snapshot(host);
      const c = await confirmAs(host, t, t.inScope, token, "stale-1");
      if (written(c)) return "a stale preview was written";
      if (!reasonsOf(c).includes("conflict"))
        return `expected conflict, got ${brief(c)}`;
      if (!same(before, t.snapshot(host))) return "state changed";
      return null;
    },
  },
  {
    id: "no-patient-ids",
    title:
      "no patient identifier in the preview, the result, the audit trail or the tool-call record",
    async run(t) {
      const host = await fresh(t);
      const { preview, token } = await previewThenToken(t, host);
      const c = token
        ? await confirmAs(host, t, t.inScope, token, "pii-1")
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
      const host = await fresh(t);
      const n = host.records.length;
      await host.callTool(t.inScope, t.previewTool, t.validArgs);
      await host.callTool(t.outOfScope, t.previewTool, t.validArgs);
      const added = host.records.slice(n);
      if (added.length !== 2) return `expected 2 records, got ${added.length}`;
      if (added[0]!.outcome !== "ok" || added[0]!.scope.length === 0)
        return `first record ${brief(added[0])}`;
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

/**
 * Registers the checklist as tests: `security checklist: <tool> › <check>`. A check named in `knownGaps`
 * is registered as an expected failure, so it turns red the day the real tool is fixed.
 */
export function securityChecklist(t: WriteToolUnderTest): void {
  describe(`security checklist: ${t.previewTool} → ${t.confirmTool}`, () => {
    for (const c of CHECKS) {
      const gap = t.knownGaps?.[c.id];
      if (gap)
        it.fails(`${c.id}: ${c.title} [known gap ${gap}]`, async () => {
          expect(await c.run(t)).toBeNull();
        });
      else
        it(`${c.id}: ${c.title}`, async () => {
          expect(await c.run(t)).toBeNull();
        });
    }
  });
}
