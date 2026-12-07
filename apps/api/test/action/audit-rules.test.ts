/** am-audit-rules: US-4.20, US-4.21 rules CARE writes, on the am-factory synthetic data. */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import { ledgerFixture } from "../../../../tests/action-mcp/ledger-fixture.js";
import {
  ACTION_ROLES,
  ACTION_TOOL_BUDGET_BYTES,
  PER_TOOL_BUDGET_BYTES,
} from "../../src/action/contracts.js";
import { runDetect } from "../../src/action/jobs/detect.js";
import {
  CareRules,
  type RuleDefinitionInput,
} from "../../src/action/audit/care-rules.js";
import { callLedgerTool } from "../../src/action/tools/dispatch.js";
import { listing, toolsFor } from "../../src/action/tools/defs.js";
import { confirm } from "../../src/action/tools/writes.js";
import { checkScope } from "../../src/action/scope.js";
import type { CountSource } from "../../src/action/detection/measures.js";
import {
  principal,
  setDay,
  setup,
  TABLE,
  UNITS,
} from "./detection-fixtures.js";

const RULE: RuleDefinitionInput = {
  name: "Advised patients not admitted",
  measure: "advised_to_ip_pct",
  comparator: "below",
  threshold: 99,
  minBase: 20,
  action: {
    type: "process",
    title: "Review the advised patients not admitted",
    expectedResult:
      "Each advised patient still out has a reason and a next step",
  },
  owner: { roles: ["unit-head"] },
  check: { target: 99 },
};

const admin = principal("u-admin");

function world(day = "2026-12-01", source?: CountSource | null) {
  const s = setup(day);
  const rules = new CareRules({
    db: s.db,
    table: TABLE,
    settings: s.settings,
    now: s.d.now,
    unitKeys: UNITS,
    source: source === undefined ? s.source : source,
    newId: () => "cr-advised",
  });
  return { ...s, rules };
}
type World = ReturnType<typeof world>;

const careActions = async (w: World) =>
  (await Promise.all(UNITS.map((u) => w.ledger.store.unitOpen(u))))
    .flat()
    .filter((a) => a.source?.rule === "care:cr-advised");

async function applied(w: World) {
  const d = await w.rules.define(admin, { definition: RULE });
  if (!d.ok) throw new Error(d.message);
  const a = await w.rules.apply(admin, { ruleId: "cr-advised" });
  if (!a.ok) throw new Error(a.message);
  return w;
}

feature("am-audit-rules: rules CARE writes", () => {
  story("US-4.20", "Write a rule")
    .given("a process admin", () => world())
    .when("they define a rule from the catalogue", (w) =>
      w.rules.define(admin, { definition: RULE }),
    )
    .then("it is stored as version 1, not yet running", async (r, w) => {
      expect(r).toMatchObject({
        ok: true,
        rule: { ruleId: "cr-advised", state: "draft", latestVersion: 1 },
      });
      expect((await w.rules.forDetection()).map((x) => x.name)).toEqual([]);
      expect(
        w.db.items(TABLE).filter((i) => i.entity === "care_rule_version"),
      ).toHaveLength(1);
    });

  for (const who of ["u-uh-north", "u-ceo", "u-cluster"])
    story("US-4.20", "Write a rule")
      .given(`a user who is not a process admin (${who})`, () => world())
      .when("they define a rule", (w) =>
        w.rules.define(principal(who), { definition: RULE }),
      )
      .then("it is refused", (r) =>
        expect(r).toMatchObject({ ok: false, code: "not_allowed" }),
      );

  story("US-4.20", "Write a rule")
    .given(
      "a measure outside the catalogue, or switched off for rules",
      async () => {
        const w = world();
        await w.settings.apply(admin, {
          key: "rules.measure.compliance_pct",
          unitKey: null,
          value: "off",
          startsOn: "2026-12-01",
        });
        return w;
      },
    )
    .when("a rule uses it", async (w) => [
      await w.rules.define(admin, {
        definition: { ...RULE, measure: "beds_pct" },
      }),
      await w.rules.define(admin, {
        definition: { ...RULE, measure: "compliance_pct" },
      }),
    ])
    .then("it is refused", (r) =>
      expect(r.map((x) => !x.ok && x.code)).toEqual([
        "not_in_catalogue",
        "measure_not_allowed",
      ]),
    );

  story("US-4.20", "Write a rule")
    .given("rule text with a phone-like number", () => world())
    .when("it is defined", (w) =>
      w.rules.define(admin, {
        definition: {
          ...RULE,
          action: { ...RULE.action, title: `Call ${"9".repeat(10)} first` },
        },
      }),
    )
    .then("it is refused", (r) =>
      expect(r).toMatchObject({ ok: false, code: "invalid_rule" }),
    );

  story("US-4.20", "Write a rule")
    .given("a rule and the last 30 days of counts", () => world())
    .when("it is simulated", (w) => w.rules.simulate(admin, RULE))
    .then("it counts the proposals it would have raised, by unit", (r, w) => {
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.report).toMatchObject({
        days: 30,
        from: "2026-11-01",
        to: "2026-11-30",
      });
      expect(r.report.proposals).toBeGreaterThan(0);
      expect(Object.keys(r.report.byUnit).sort()).toEqual([...UNITS].sort());
      expect(w.source.calls).toBe(1);
    });

  for (const [what, source, code] of [
    ["no counts connected", null, "no_counts"],
    [
      "counts that cannot be read",
      {
        counts: async () => {
          throw new Error("down");
        },
      },
      "counts_unreadable",
    ],
    [
      "a measure the data does not hold",
      {
        counts: async () => [
          {
            unitKey: "syn-north",
            department: "Cardiology",
            doctor: "Doctor A",
            opdBilled: 10,
            captured: 10,
            advised: null,
            converted: null,
            surgicalAdvised: null,
            surgicalConverted: null,
            called: null,
            followupLeads: null,
            headlineBilled: null,
            headlineAdmitted: null,
          },
        ],
      },
      "measure_not_in_data",
    ],
  ] as const)
    story("US-4.20", "Write a rule")
      .given(`a rule and ${what}`, () =>
        world("2026-12-01", source as CountSource | null),
      )
      .when("it is simulated", (w) => w.rules.simulate(admin, RULE))
      .then("the answer is unavailable with the reason, never 0", (r) => {
        expect(r).toMatchObject({ ok: false, reason: "unavailable", code });
        expect(r).not.toHaveProperty("report");
      });

  story("US-4.20", "Write a rule")
    .given("an applied rule", async () => applied(world()))
    .when("the next detection runs", async (w) => {
      await runDetect(w.d);
      return careActions(w);
    })
    .then(
      "it proposes through the ledger, stamped with the rule",
      (actions) => {
        expect(actions.length).toBeGreaterThan(0);
        for (const a of actions)
          expect(a).toMatchObject({
            status: "proposed",
            type: "process",
            raisedBy: "system:detect",
            metric: { measure: "advised_to_ip_pct", target: 99 },
            verification: "data",
          });
        expect(actions[0]!.evidence[0]).toEqual({
          label: "CARE rule",
          value: "Advised patients not admitted (version 1)",
        });
      },
    );

  story("US-4.20", "Write a rule")
    .given("an applied rule and a newer draft of it", async () => {
      const w = await applied(world());
      await w.rules.define(admin, {
        ruleId: "cr-advised",
        definition: { ...RULE, threshold: 1, check: { target: 1 } },
      });
      return w;
    })
    .when("detection reads the rules", async (w) => w.rules.get("cr-advised"))
    .then(
      "the applied version keeps running until the draft is applied",
      (r) => {
        expect(r).toMatchObject({
          state: "applied",
          activeVersion: 1,
          latestVersion: 3,
          active: { threshold: 99 },
          latest: { threshold: 1 },
        });
      },
    );

  story("US-4.21", "Retire a rule")
    .given("an active rule that has proposed actions", async () => {
      const w = await applied(world("2026-11-30"));
      await runDetect(w.d);
      const before = await careActions(w);
      if (!before.length) throw new Error("the rule proposed nothing");
      const r = await w.rules.retire(admin, { ruleId: "cr-advised" });
      if (!r.ok) throw new Error(r.message);
      return { w, before };
    })
    .when("the next detection runs", async ({ w }) => {
      setDay(w, "2026-12-01");
      const report = await runDetect(w.d);
      return { report, after: await careActions(w) };
    })
    .then(
      "it proposes nothing new, and its open actions stay open",
      ({ after }, { w, before }) => {
        expect(after.map((a) => a.actionId).sort()).toEqual(
          before.map((a) => a.actionId).sort(),
        );
        for (const a of after) expect(a.status).toBe("proposed");
        void w;
      },
    )
    .then("a retired rule cannot be applied again", async (_r, { w }) => {
      const again = await w.rules.apply(admin, { ruleId: "cr-advised" });
      expect(again).toMatchObject({ ok: false, code: "retired" });
    });

  story("US-4.20", "Write a rule")
    .given("the most rules already applied", async () => {
      const w = world();
      await w.settings.apply(admin, {
        key: "rules.max_active",
        unitKey: null,
        value: 1,
        startsOn: "2026-12-01",
      });
      await applied(w);
      let n = 0;
      const second = new CareRules({
        db: w.db,
        table: TABLE,
        settings: w.settings,
        now: w.d.now,
        unitKeys: UNITS,
        newId: () => `cr-second-${++n}`,
      });
      await second.define(admin, { definition: RULE });
      return second;
    })
    .when("another rule is applied", (r) =>
      r.apply(admin, { ruleId: "cr-second-1" }),
    )
    .then("it is refused with the setting named", (r) =>
      expect(r).toMatchObject({ ok: false, code: "too_many_rules" }),
    );
});

feature("am-audit-rules: the care_rules tool", () => {
  story("US-4.20", "Write a rule")
    .given("every role's tool list", () =>
      ACTION_ROLES.map((role) => {
        const tools = toolsFor(role).map(listing);
        return {
          role,
          names: tools.map((t) => t.name),
          bytes: JSON.stringify(tools).length,
          biggest: Math.max(...tools.map((t) => JSON.stringify(t).length)),
        };
      }),
    )
    .when("care_rules is added", (lists) => lists)
    .then(
      "only the process admins see it, and every list stays inside its budget",
      (lists) => {
        for (const l of lists) {
          expect(l.bytes, l.role).toBeLessThanOrEqual(ACTION_TOOL_BUDGET_BYTES);
          expect(l.biggest, l.role).toBeLessThanOrEqual(PER_TOOL_BUDGET_BYTES);
          expect(l.names.includes("care_rules"), l.role).toBe(
            ["review-owner", "prodigy-admin"].includes(l.role),
          );
        }
      },
    );

  story("US-4.20", "Write a rule")
    .given("a process admin talking to Claude", () => ledgerFixture())
    .when(
      "they define a rule, confirm it, then apply and confirm",
      async (f) => {
        const call = (args: unknown) =>
          callLedgerTool(
            "care_rules",
            args,
            PRINCIPALS.prodigyAdmin,
            f,
            checkScope,
          );
        const p1 = (await call({ op: "define", rule: RULE })).result as {
          ok: boolean;
          preview: { token: string; proposed: unknown };
        };
        const before = (await call({ op: "list" })).result;
        const c1 = await confirm(
          f,
          PRINCIPALS.prodigyAdmin,
          { token: p1.preview.token, idempotencyKey: "k-1" },
          "claude",
        );
        const id = (c1 as { result: { id: string } }).result.id;
        const p2 = (await call({ op: "apply", ruleId: id })).result as {
          preview: { token: string };
        };
        const c2 = await confirm(
          f,
          PRINCIPALS.prodigyAdmin,
          { token: p2.preview.token, idempotencyKey: "k-2" },
          "claude",
        );
        const again = await confirm(
          f,
          PRINCIPALS.prodigyAdmin,
          { token: p2.preview.token, idempotencyKey: "k-3" },
          "claude",
        );
        return { p1, before, c1, c2, again };
      },
    )
    .then(
      "nothing changes before the confirm; each confirm stores one version; a token works once",
      ({ p1, before, c1, c2, again }) => {
        expect(p1.ok).toBe(true);
        expect(before).toEqual({ ok: true, rules: [] });
        expect(c1).toMatchObject({
          ok: true,
          result: { state: "draft", version: 1 },
        });
        expect(c2).toMatchObject({
          ok: true,
          result: { state: "applied", version: 2, activeVersion: 1 },
        });
        expect(again).toMatchObject({ ok: false, code: "token_used" });
      },
    );

  story("US-4.20", "Write a rule")
    .given("a Unit Head talking to Claude", () => ledgerFixture())
    .when("they call care_rules", (f) =>
      callLedgerTool(
        "care_rules",
        { op: "list" },
        PRINCIPALS.unitHeadNorth,
        f,
        checkScope,
      ).catch((e: { code?: string }) => e.code),
    )
    .then("the role is refused", (r) => expect(r).toBe("role_not_allowed"));

  story("US-4.20", "Write a rule")
    .given("a process admin with no counts connected", () => ledgerFixture())
    .when(
      "they simulate a rule",
      async (f) =>
        (
          await callLedgerTool(
            "care_rules",
            { op: "simulate", rule: RULE },
            PRINCIPALS.reviewOwner,
            f,
            checkScope,
          )
        ).result,
    )
    .then("the answer says unavailable, not 0", (r) =>
      expect(r).toMatchObject({
        ok: false,
        status: "unavailable",
        code: "no_counts",
      }),
    );
});
