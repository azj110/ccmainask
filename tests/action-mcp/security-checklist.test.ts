import { describe, expect, it } from "vitest";
import type { RaiseInput } from "../../apps/api/src/action/ledger/types.js";
import { ToolHost, type HostTool } from "./host.js";
import {
  ledgerAudit,
  ledgerFixture,
  ledgerPersisted,
  RAISE,
} from "./ledger-fixture.js";
import {
  fixtureOf,
  ledgerHostTool,
  newLedgerHost,
} from "./ledger-tools-host.js";
import { LEDGER_TOOLS } from "../../apps/api/src/action/tools/defs.js";
import { PRINCIPALS, type PrincipalName } from "./principals.js";
import {
  CHECKS,
  runSecurityChecklist,
  securityChecklist,
  type WriteToolUnderTest,
} from "./security-checklist.js";

/** R-1 (lane status): raise_action has no role limit; the PRD lets leaders only raise. */
const R1 = "R-1";

const common = {
  confirmTool: "confirm_write",
  makeHost: () => newLedgerHost(),
  snapshot: (host: ToolHost) => ledgerPersisted(fixtureOf(host)),
  audit: (host: ToolHost) => ledgerAudit(fixtureOf(host)),
};

/** Raises through the real ledger: the north action is A-2001, the south one A-2002. */
async function seedBoth(host: ToolHost, raiser: PrincipalName = "clusterHead") {
  const ledger = fixtureOf(host).ledger;
  const north = await ledger.raise(PRINCIPALS[raiser], {
    ...RAISE,
  } as unknown as RaiseInput);
  const south = await ledger.raise(PRINCIPALS.clusterHead, {
    ...RAISE,
    unitKey: "syn-south",
    ownerId: "u-uh-south",
    target: { kind: "unit", key: "syn-south", label: "syn-south" },
  } as unknown as RaiseInput);
  if (!north.ok || !south.ok) throw new Error("seed failed");
}
const commentBy = (who: PrincipalName) => async (host: ToolHost) => {
  const r = await fixtureOf(host).ledger.comment(
    PRINCIPALS[who],
    "A-2001",
    "Start with the oldest leads.",
  );
  if (!r.ok) throw new Error(`comment refused: ${r.code}`);
};

const raiseAdapter: WriteToolUnderTest = {
  ...common,
  previewTool: "raise_action",
  inScope: PRINCIPALS.unitHeadNorth,
  outOfScope: PRINCIPALS.unitHeadSouth,
  wrongRole: PRINCIPALS.slmB,
  validArgs: { ...RAISE },
  outOfScopeArgs: {
    ...RAISE,
    unitKey: "syn-south",
    ownerId: "u-uh-south",
    target: { kind: "unit", key: "syn-south", label: "syn-south" },
  },
  knownGaps: { "scope.role": R1 },
};

securityChecklist(raiseAdapter);

securityChecklist({
  ...common,
  previewTool: "update_action",
  prepare: (host) => seedBoth(host),
  inScope: PRINCIPALS.unitHeadNorth,
  outOfScope: PRINCIPALS.unitHeadSouth,
  validArgs: { actionId: "A-2001", op: "accept" },
  outOfScopeArgs: { actionId: "A-2002", op: "accept" },
  stale: commentBy("clusterHead"),
});

securityChecklist({
  ...common,
  previewTool: "edit_action",
  prepare: (host) => seedBoth(host, "unitHeadNorth"),
  inScope: PRINCIPALS.unitHeadNorth,
  outOfScope: PRINCIPALS.unitHeadSouth,
  validArgs: { actionId: "A-2001", dueDate: "2026-12-20" },
  outOfScopeArgs: { actionId: "A-2002", dueDate: "2026-12-20" },
  stale: async (host) => {
    const r = await fixtureOf(host).ledger.accept(
      PRINCIPALS.unitHeadNorth,
      "A-2001",
    );
    if (!r.ok) throw new Error(`accept refused: ${r.code}`);
  },
});

const setting = {
  op: "apply",
  key: "unit.open_performance_cap",
  unit: "syn-north",
  value: 4,
  startsOn: "2026-12-02",
};
securityChecklist({
  ...common,
  previewTool: "change_setting",
  inScope: PRINCIPALS.unitHeadNorth,
  outOfScope: PRINCIPALS.unitHeadSouth,
  wrongRole: PRINCIPALS.slmB,
  validArgs: setting,
  outOfScopeArgs: { ...setting, unit: "syn-south" },
  stale: async (host) => {
    const r = await fixtureOf(host).settings.apply(PRINCIPALS.prodigyAdmin, {
      key: "unit.open_performance_cap",
      unitKey: "syn-north",
      value: 5,
      startsOn: "2026-12-02",
    });
    if (!r.ok) throw new Error(`apply refused: ${r.code}`);
  },
});

/** A host whose real raise_action / confirm_write are deliberately broken in the given ways. */
function brokenHost(broken: {
  writesOnPreview?: boolean;
  forgetsIdempotency?: boolean;
  leaksUhid?: boolean;
}) {
  return () => {
    const host = new ToolHost();
    const f = ledgerFixture(undefined, { clock: host.now, data: host.data });
    host.state.ledgerFixture = f;
    for (const def of LEDGER_TOOLS) {
      const tool = ledgerHostTool(def, () => f);
      const original = tool.handler;
      if (def.name === "raise_action")
        host.register({
          ...tool,
          handler: async (ctx, args) => {
            const out = (await original(ctx, args)) as {
              result: { preview?: { warnings: string[] } };
            };
            if (broken.writesOnPreview)
              await f.db.transact([
                {
                  table: f.table,
                  item: { pk: "LEAK", sk: "A", entity: "action" },
                },
              ]);
            if (broken.leaksUhid)
              out.result.preview?.warnings.push(
                "Patient SYN000042 already has an action.",
              );
            return out;
          },
        } as HostTool<never>);
      else if (def.name === "confirm_write" && broken.forgetsIdempotency)
        host.register({
          ...tool,
          handler: async (ctx, args) => {
            for (const i of f.db.items(f.table))
              if (i.entity === "idempotent_result")
                await f.db.delete(f.table, i.pk, i.sk);
            return original(ctx, args);
          },
        } as HostTool<never>);
      else host.register(tool);
    }
    return host;
  };
}

describe("security checklist catches broken write tools", () => {
  const failed = async (broken: Parameters<typeof brokenHost>[0]) =>
    (
      await runSecurityChecklist({
        ...raiseAdapter,
        wrongRole: undefined,
        makeHost: brokenHost(broken),
      })
    )
      .filter((r) => !r.ok)
      .map((r) => r.id);

  it("has the gate areas: scope, role, preview/confirm, replay, stale, audit, idempotency", () => {
    const ids = CHECKS.map((c) => c.id);
    for (const id of [
      "scope.unit",
      "scope.caller",
      "scope.role",
      "preview.no-write",
      "confirm.token",
      "confirm.replay",
      "confirm.stale",
      "confirm.audit",
      "idempotency",
      "no-patient-ids",
    ])
      expect(ids).toContain(id);
  });

  it("all pass on the real raise_action apart from its known role gap", async () => {
    expect(await failed({})).toEqual([]);
    const role = await runSecurityChecklist(raiseAdapter);
    expect(role.filter((r) => !r.ok).map((r) => r.id)).toEqual(["scope.role"]);
  });

  it("flags a preview that writes", async () => {
    expect(await failed({ writesOnPreview: true })).toContain(
      "preview.no-write",
    );
  });

  it("flags a confirm without idempotency", async () => {
    expect(await failed({ forgetsIdempotency: true })).toEqual(["idempotency"]);
  });

  it("flags a patient identifier in a preview", async () => {
    expect(await failed({ leaksUhid: true })).toEqual(["no-patient-ids"]);
  });
});
