// Lane trg-lifecycle: the rules zod can't express, and plain per-field messages from zod issues.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waHooks } from "../src/octa/whatsapp/hooks.js";
import {
  allowedLevels,
  checkRules,
  LIFECYCLE_FLAGS,
  validateTrigger,
} from "../src/octa/whatsapp/triggers/lifecycle-check.js";
import { TriggerBody } from "../src/octa/whatsapp/triggers/schema.js";
import type { TemplateVersion } from "../src/octa/whatsapp/types.js";
import { doctorMonth, quarterFall, specialtyCombined } from "./trg-fixtures.js";

const NOW = new Date("2026-11-30T05:30:00Z");
const saved = waHooks.templates.sendable;
let fields: string[] = [];
beforeEach(() => {
  fields = ["unit", "kpi_name", "kpi_value", "change", "period"];
  waHooks.templates.sendable = async (id) =>
    id === "t_0123456789abcdef"
      ? ({
          templateId: id,
          version: 1,
          metaName: "unit_alert",
          fields,
          buttons: [],
        } as unknown as TemplateVersion)
      : null;
});
afterEach(() => {
  waHooks.templates.sendable = saved;
  LIFECYCLE_FLAGS.serviceConversionsAtDepartment = false;
});

type Raw = Record<string, unknown>;
const body = (over: (b: Raw) => void, base: object = quarterFall) => {
  const b = structuredClone(base) as Raw;
  over(b);
  return TriggerBody.parse(b);
};
const cond = (b: Raw, i = 0) =>
  (b.conditions as { items: Raw[] }).items[i] as Raw;
const rules = (b: TriggerBody) => checkRules(b, NOW);

describe("the samples pass", () => {
  it("quarterFall, doctorMonth (its own template fields) and specialtyCombined", async () => {
    expect(await rules(TriggerBody.parse(quarterFall))).toEqual({});
    fields = ["unit", "kpi_name", "change"];
    expect(await rules(TriggerBody.parse(doctorMonth))).toEqual({});
    expect(await rules(TriggerBody.parse(specialtyCombined))).toEqual({});
  });
});

describe("KPI × level (PRD T4.6)", () => {
  it("service conversions are off at department level behind a flag", async () => {
    expect(allowedLevels("petct")).toEqual([
      "group",
      "cluster",
      "unit",
      "doctor",
    ]);
    expect(allowedLevels("advip")).toEqual([
      "group",
      "cluster",
      "unit",
      "department",
      "doctor",
    ]);
    const b = body((x) => (cond(x).kpi = "mri"), specialtyCombined);
    const f = await rules(b);
    expect(f["conditions.items.0.kpi"]).toMatch(/MRI.*specialty/);
    LIFECYCLE_FLAGS.serviceConversionsAtDepartment = true;
    expect(await rules(b)).toEqual({});
  });
  it("a count-only KPI is a count, and points are for rates", async () => {
    let f = await rules(body((x) => (cond(x).kpi = "stale")));
    expect(f["conditions.items.0.form"]).toMatch(/count/);
    f = await rules(
      body((x) => {
        cond(x).kpi = "stale";
        cond(x).form = "count";
      }),
    );
    expect(f["conditions.items.0.operator"]).toMatch(/points/i);
  });
});

describe("operators and compares", () => {
  it("between needs low under high", async () => {
    const f = await rules(
      body(
        (x) =>
          (cond(x).operator = { op: "between", low: 50, high: 50 }) as never,
      ),
    );
    expect(f["conditions.items.0.operator"]).toMatch(/low.*below.*high/i);
  });
  it("top / bottom N need several scopes", async () => {
    const top = (x: Raw) => {
      cond(x).operator = { op: "top_n", n: 3 };
      cond(x).compare = { kind: "none" };
    };
    expect(await rules(body(top))).toEqual({});
    const group = await rules(
      body((x) => {
        top(x);
        x.scope = { level: "group", ids: "all" };
      }),
    );
    expect(group["conditions.items.0.operator"]).toMatch(/several/);
    const one = await rules(
      body((x) => {
        top(x);
        x.scope = { level: "unit", ids: ["hitech"] };
      }),
    );
    expect(one["conditions.items.0.operator"]).toMatch(/several/);
  });
  it("crossed and band moves need something to compare with; a band needs a rate", async () => {
    let f = await rules(
      body((x) => {
        cond(x).operator = { op: "crossed", direction: "down" };
        cond(x).compare = { kind: "none" };
      }),
    );
    expect(f["conditions.items.0.compare"]).toMatch(/compare/i);
    f = await rules(
      body((x) => {
        cond(x).operator = { op: "entered_band", band: "off" };
        cond(x).compare = { kind: "target" };
      }),
    );
    expect(f["conditions.items.0.compare"]).toMatch(/band/);
    f = await rules(
      body((x) => {
        cond(x).kpi = "admitted";
        cond(x).form = "count";
        cond(x).operator = { op: "entered_band", band: "off" };
        cond(x).compare = { kind: "band" };
      }),
    );
    expect(f["conditions.items.0.compare"]).toMatch(/rate/);
  });
  it("finds conditions inside a group by their path", async () => {
    const b = body((x) => {
      const g = (x.conditions as { items: Raw[] }).items[1] as {
        items: Raw[];
      };
      g.items[0]!.operator = { op: "between", low: 5, high: 1 };
    }, specialtyCombined);
    const f = await rules(b);
    expect(Object.keys(f)).toEqual(["conditions.items.1.items.0.operator"]);
  });
});

describe("dates and WHEN", () => {
  it("custom dates run forwards, are real days, and span at most 400 days", async () => {
    const custom = (from: string, to: string) =>
      rules(
        body((x) => {
          cond(x).period = { kind: "custom", from, to };
          cond(x).compare = { kind: "custom_period", from, to };
        }),
      );
    expect(await custom("2026-01-01", "2026-03-31")).toEqual({});
    const back = await custom("2026-03-01", "2026-01-01");
    expect(back["conditions.items.0.period"]).toMatch(/on or after/);
    expect(back["conditions.items.0.compare"]).toMatch(/on or after/);
    expect(
      (await custom("2025-01-01", "2026-03-01"))["conditions.items.0.period"],
    ).toMatch(/400/);
    expect(
      (await custom("2026-02-30", "2026-03-01"))["conditions.items.0.period"],
    ).toMatch(/real date/);
  });
  it("once must be in the future", async () => {
    const at = (iso: string) =>
      rules(body((x) => (x.when = { kind: "once", at: iso })));
    expect((await at("2026-11-30T05:00:00Z"))["when.at"]).toMatch(/future/);
    expect(await at("2026-12-01T03:30:00Z")).toEqual({});
  });
  it("active window runs forwards", async () => {
    const f = await rules(
      body(
        (x) =>
          (x.limits = { activeFrom: "2026-12-10", activeTo: "2026-12-01" }),
      ),
    );
    expect(f["limits.activeTo"]).toMatch(/on or after/);
  });
});

describe("FOR and THEN", () => {
  it("one_list needs each; combined needs several", async () => {
    let f = await rules(
      body(
        (x) =>
          (x.scope = {
            level: "unit",
            ids: ["hitech", "banjara"],
            mode: "combined",
            message: "one_list",
          }),
      ),
    );
    expect(f["scope.message"]).toMatch(/each/);
    f = await rules(
      body(
        (x) => (x.scope = { level: "unit", ids: ["hitech"], mode: "combined" }),
      ),
    );
    expect(f["scope.ids"]).toMatch(/two or more/);
  });
  it("every template field is mapped and no extra ones", async () => {
    fields = ["unit", "kpi_name", "kpi_value", "change", "period", "date"];
    let f = await rules(TriggerBody.parse(quarterFall));
    expect(f["actions.0.fields"]).toMatch(/date/);
    fields = ["unit"];
    f = await rules(TriggerBody.parse(quarterFall));
    expect(f["actions.0.fields"]).toMatch(/not in the template/);
  });
  it("a match list only fits one message listing all matches", async () => {
    fields = ["unit", "kpi_name", "change"];
    const f = await rules(
      body((x) => void ((x.scope as Raw).message = "per_scope"), doctorMonth),
    );
    expect(f["actions.0.fields"]).toMatch(/one message/);
  });
  it("someone must receive it, at every escalation step too", async () => {
    let f = await rules(body((x) => (x.recipients = {})));
    expect(f.recipients).toMatch(/at least one/);
    f = await rules(
      body(
        (x) =>
          (x.escalation = {
            steps: [
              { afterHours: 4, recipients: { roles: ["cluster_head"] } },
              { afterHours: 2, recipients: {} },
            ],
          }),
      ),
    );
    expect(f["escalation.steps.1.recipients"]).toMatch(/at least one/);
    expect(f["escalation.steps.1.afterHours"]).toMatch(/later than/);
  });
});

describe("validateTrigger: zod issues become plain messages", () => {
  it("labels paths and leaves no zod wording", async () => {
    const bad = structuredClone(quarterFall) as Raw;
    bad.extra = 1;
    bad.when = { kind: "hourly" };
    cond(bad).kpi = "revenue";
    cond(bad).period = { kind: "custom", from: "2026-1-1", to: "2026-01-02" };
    delete bad.scope;
    bad.actions = [];
    bad.limits = { cooldownHours: 1.5 };
    bad.recipients = { roles: ["boss"] };
    const r = await validateTrigger(bad, NOW);
    expect(r.ok).toBe(false);
    expect(r.fields).toEqual({
      extra: "extra is not part of a trigger.",
      "when.kind":
        "When: pick one of data_refreshed, once, daily, weekly, monthly, every_hours, system.",
      "conditions.items.0.kpi": expect.stringMatching(
        /^Condition c1 › KPI: pick one of compliance, /,
      ),
      "conditions.items.0.period.from":
        "Condition c1 › period › from: use a date like 2026-12-01.",
      scope: "For (scope) is required.",
      actions: "Actions: choose at least one (WhatsApp, email or a report).",
      "limits.cooldownHours": "Limits › cooldown hours must be a whole number.",
      "recipients.roles.0": expect.stringMatching(
        /^Recipients › roles › 1: pick one of unit_head/,
      ),
    });
  });
  it("returns the parsed body and no fields when all is well", async () => {
    const r = await validateTrigger(quarterFall, NOW);
    expect(r.ok).toBe(true);
    expect(r.fields).toEqual({});
    expect(r.body?.minBase).toBeNull();
  });
});
