// Lane trg-engine, E3–E4: figures by level and the IF / FOR evaluation, on a fake source (no Redshift).
import { describe, expect, it } from "vitest";
import {
  evaluateWith,
  memoryState,
  newContext,
  type EvalContext,
} from "../src/octa/whatsapp/triggers/engine.js";
import {
  FigureReader,
  KPI_LEVELS,
} from "../src/octa/whatsapp/triggers/figures.js";
import type {
  RunResult,
  TriggerVersion,
} from "../src/octa/whatsapp/triggers/schema.js";
import { activeVersion, SAMPLES } from "./trg-fixtures.js";
import {
  fakeSource,
  fakeSystem,
  fixedTargets,
  row,
  type FakeData,
} from "./trg-engine-fakes.js";

const asOf = new Date("2026-12-01T09:00:00+05:30");
const ctxFor = (data: FakeData, over: Partial<EvalContext> = {}) => {
  const fake = fakeSource(data);
  return {
    calls: fake.calls,
    ctx: newContext({
      reader: new FigureReader(fake.source),
      targets: fixedTargets(),
      state: memoryState(),
      system: fakeSystem(),
      dataStamp: null,
      ...over,
    }),
  };
};
const verdictOf = (run: RunResult, key: string) =>
  run.verdicts.find((v) => v.scope.key === key);
const evalNow = (
  t: TriggerVersion,
  ctx: EvalContext,
  at = asOf,
  commit = true,
) => evaluateWith(t, { cause: "test", asOf: at, commit }, ctx);

/** A one-condition trigger on hospitals. */
const simple = (
  cond: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) =>
  activeVersion({
    ...SAMPLES.quarterFall,
    conditions: { join: "and", items: [{ id: "c1", ...cond }] },
    ...extra,
  });

describe("the owner's quarter example", () => {
  const data: FakeData = {
    units: (w) =>
      w.from === "2026-10-01"
        ? {
            hitech: { advised: 100, admitted: 40, captured: 300, billed: 900 },
            banjara: { advised: 100, admitted: 50, captured: 300, billed: 900 },
          }
        : {
            hitech: { advised: 100, admitted: 50, captured: 300, billed: 900 },
            banjara: { advised: 100, admitted: 52, captured: 300, billed: 900 },
          },
  };
  it("fires where Advised → IP fell 5+ points, like for like", async () => {
    const { ctx, calls } = ctxFor(data);
    const run = await evalNow(activeVersion(SAMPLES.quarterFall), ctx);
    expect(run.periodLabel).toBe(
      "this quarter so far (1 Oct – 30 Nov 2026) vs same days last quarter (1 Jul – 30 Aug 2026)",
    );
    const h = verdictOf(run, "unit:hitech")!;
    expect(h.verdict).toBe("fired");
    expect(h.conditions[0]).toMatchObject({
      value: 40,
      compared: 50,
      change: -10,
      passed: true,
    });
    expect(verdictOf(run, "unit:banjara")!.verdict).toBe("clear");
    // No figure is "not checked", never a zero and never "clear".
    expect(verdictOf(run, "unit:nampally")).toMatchObject({
      verdict: "not_checked",
      reason: "no_data",
    });
    expect(calls.units).toBe(2);
  });
  it("shares one read per period and filter across triggers in a run", async () => {
    const { ctx, calls } = ctxFor(data);
    await evalNow(activeVersion(SAMPLES.quarterFall), ctx);
    await evalNow(
      activeVersion(SAMPLES.quarterFall, { triggerId: "g_other" }),
      ctx,
    );
    expect(calls.units).toBe(2);
  });
  it("never fires or clears on stale data", async () => {
    const { ctx } = ctxFor({ ...data, problem: () => "stale_data" });
    const run = await evalNow(activeVersion(SAMPLES.quarterFall), ctx);
    expect(run.verdicts).toHaveLength(1);
    expect(run.verdicts[0]).toMatchObject({
      verdict: "not_checked",
      reason: "stale_data",
    });
    const partner = ctxFor({
      ...data,
      problem: (w) => (w.from === "2026-07-01" ? "read_incomplete" : null),
    });
    const r2 = await evalNow(activeVersion(SAMPLES.quarterFall), partner.ctx);
    expect(verdictOf(r2, "unit:hitech")).toMatchObject({
      verdict: "not_checked",
      reason: "read_incomplete",
    });
  });
  it("skips a scope under the minimum base", async () => {
    const { ctx } = ctxFor({
      units: () => ({ hitech: { advised: 12, admitted: 1 } }),
    });
    const run = await evalNow(activeVersion(SAMPLES.quarterFall), ctx);
    expect(verdictOf(run, "unit:hitech")).toMatchObject({
      verdict: "not_checked",
      reason: "below_min_base",
    });
    const lower = await evalNow(
      activeVersion({ ...SAMPLES.quarterFall, minBase: 5 }),
      ctxFor({ units: () => ({ hitech: { advised: 12, admitted: 1 } }) }).ctx,
    );
    expect(verdictOf(lower, "unit:hitech")!.verdict).toBe("clear");
  });
});

describe("levels", () => {
  it("pools a cluster by its counts, never by averaging percentages", async () => {
    const { ctx } = ctxFor({
      units: () => ({
        hitech: { advised: 100, admitted: 40 },
        banjara: { advised: 50, admitted: 5 },
      }),
    });
    const run = await evalNow(
      simple(
        {
          kpi: "advip",
          period: { kind: "last_month" },
          compare: { kind: "none" },
          operator: { op: "below", value: 30 },
        },
        { scope: { level: "cluster", ids: ["hyderabad"] } },
      ),
      ctx,
    );
    const v = verdictOf(run, "cluster:hyderabad")!;
    expect(v.conditions[0]!.value).toBe(30); // 45 / 150, not (40 + 10) / 2 = 25
    expect(v.verdict).toBe("clear");
  });
  it("adds chosen hospitals up when combined", async () => {
    const { ctx } = ctxFor({
      units: () => ({
        hitech: { advised: 100, admitted: 40 },
        nampally: { advised: 100, admitted: 20 },
      }),
    });
    const run = await evalNow(
      simple(
        {
          kpi: "advip",
          period: { kind: "last_month" },
          compare: { kind: "none" },
          operator: { op: "below", value: 31 },
        },
        {
          scope: {
            level: "unit",
            ids: ["hitech", "nampally"],
            mode: "combined",
          },
        },
      ),
      ctx,
    );
    expect(run.verdicts).toHaveLength(1);
    expect(run.verdicts[0]!.scope).toMatchObject({
      key: "combined:unit:hitech+nampally",
      label: "Hitech City + Nampally combined",
    });
    expect(run.verdicts[0]!.conditions[0]!.value).toBe(30);
    expect(run.verdicts[0]!.verdict).toBe("fired");
  });
  it("checks doctors from the department table; unmapped and small ones are not checked", async () => {
    const { ctx, calls } = ctxFor({
      units: () => ({}),
      matrix: (w, _f, head) =>
        head !== "hitech"
          ? []
          : w.from === "2026-12-01"
            ? [
                row("Cardiology", "Dr A", {
                  captured: 60,
                  advised: 30,
                  admitted: 15,
                }),
                row("Cardiology", "Dr B", {
                  captured: 10,
                  advised: 5,
                  admitted: 4,
                }),
                row("(unmapped)", "(unmapped)", {
                  captured: 40,
                  advised: 20,
                  admitted: 2,
                }),
              ]
            : [
                row("Cardiology", "Dr A", {
                  captured: 60,
                  advised: 30,
                  admitted: 9,
                }),
                row("Cardiology", "Dr B", {
                  captured: 10,
                  advised: 5,
                  admitted: 1,
                }),
              ],
    });
    // 16 Dec: month so far 1–15 Dec vs 1–15 Nov.
    const run = await evalNow(
      activeVersion(SAMPLES.doctorMonth),
      ctx,
      new Date("2026-12-16T09:00:00+05:30"),
    );
    expect(run.verdicts.map((v) => [v.scope.key, v.verdict, v.reason])).toEqual(
      [
        ["doctor:hitech:dr a", "fired", undefined],
        ["doctor:hitech:dr b", "not_checked", "below_min_base"],
        ["doctor:hitech:(unmapped)", "not_checked", "unmapped_doctor"],
      ],
    );
    expect(run.verdicts[0]!.conditions[0]).toMatchObject({
      kpi: "advip",
      value: 50,
      compared: 30,
      change: 20,
    });
    expect(run.verdicts[0]!.scope).toMatchObject({
      label: "Dr A (Hitech City)",
      unitKey: "hitech",
      department: "Cardiology",
    });
    // Two periods, one department table each, shared by both conditions.
    expect(calls.matrix).toBe(2);
  });
});

describe("operators that need the last run", () => {
  /** advip last closed month; value set per run through `pct`. */
  /** Each run gets a fresh reader (as each tick does) and the same stored state. */
  const series = () => {
    let pct = 55;
    const state = memoryState();
    const fresh = () =>
      ctxFor(
        { units: () => ({ hitech: { advised: 100, admitted: pct } }) },
        { state },
      ).ctx;
    const ctx = fresh();
    return {
      get ctx() {
        const next = fresh();
        next.targets = ctx.targets;
        return next;
      },
      set targets(t: EvalContext["targets"]) {
        ctx.targets = t;
      },
      set: (v: number) => void (pct = v),
    };
  };
  const onHitech = { scope: { level: "unit", ids: ["hitech"] } };
  it("crossed fires only on the run that crosses the target", async () => {
    const s = series();
    s.targets = fixedTargets({ targets: { advip: 50 } });
    const t = simple(
      {
        kpi: "advip",
        period: { kind: "last_month" },
        compare: { kind: "target" },
        operator: { op: "crossed", direction: "down" },
      },
      onHitech,
    );
    const first = await evalNow(t, s.ctx);
    expect(first.verdicts[0]!.conditions[0]).toMatchObject({
      passed: false,
      reason: "no_previous_run",
      compared: 50,
    });
    s.set(45);
    expect((await evalNow(t, s.ctx)).verdicts[0]!.verdict).toBe("fired");
    expect((await evalNow(t, s.ctx)).verdicts[0]!.verdict).toBe("clear");
  });
  it("entered a band fires on entry only; no target is not checked", async () => {
    const s = series();
    s.set(47);
    s.targets = fixedTargets({ targets: { advip: 50 } });
    const t = simple(
      {
        kpi: "advip",
        period: { kind: "last_month" },
        compare: { kind: "band" },
        operator: { op: "entered_band", band: "off" },
      },
      onHitech,
    );
    expect((await evalNow(t, s.ctx)).verdicts[0]!.verdict).toBe("clear");
    s.set(40);
    expect((await evalNow(t, s.ctx)).verdicts[0]!.verdict).toBe("fired");
    expect((await evalNow(t, s.ctx)).verdicts[0]!.verdict).toBe("clear");
    s.targets = fixedTargets({ targets: {} });
    expect((await evalNow(t, s.ctx)).verdicts[0]).toMatchObject({
      verdict: "not_checked",
      reason: "no_target",
    });
  });
  it("a run that does not commit leaves the state alone", async () => {
    const s = series();
    const t = simple(
      {
        kpi: "advip",
        period: { kind: "last_month" },
        compare: { kind: "none" },
        operator: { op: "above", value: 50 },
      },
      { ...onHitech, persistence: { kind: "runs", n: 2 } },
    );
    expect((await evalNow(t, s.ctx, asOf, false)).verdicts[0]!.verdict).toBe(
      "clear",
    );
    expect((await evalNow(t, s.ctx, asOf, false)).verdicts[0]!.verdict).toBe(
      "clear",
    );
    expect((await evalNow(t, s.ctx)).verdicts[0]!.verdict).toBe("clear");
    expect((await evalNow(t, s.ctx)).verdicts[0]!.verdict).toBe("fired");
    s.set(45);
    expect((await evalNow(t, s.ctx)).verdicts[0]!.verdict).toBe("clear");
  });
  it("N of the last M days counts each IST day once", async () => {
    const s = series();
    const t = simple(
      {
        kpi: "advip",
        period: { kind: "last_month" },
        compare: { kind: "none" },
        operator: { op: "above", value: 50 },
      },
      { ...onHitech, persistence: { kind: "n_of_m", n: 2, m: 3 } },
    );
    const day = (d: string) => new Date(`${d}T09:00:00+05:30`);
    expect(
      (await evalNow(t, s.ctx, day("2026-12-02"))).verdicts[0]!.verdict,
    ).toBe("clear");
    expect(
      (await evalNow(t, s.ctx, day("2026-12-02"))).verdicts[0]!.verdict,
    ).toBe("clear");
    s.set(40);
    expect(
      (await evalNow(t, s.ctx, day("2026-12-03"))).verdicts[0]!.verdict,
    ).toBe("clear");
    s.set(60);
    expect(
      (await evalNow(t, s.ctx, day("2026-12-04"))).verdicts[0]!.verdict,
    ).toBe("fired");
    // 6 Dec: 4 and 6 Dec are two of the last three days.
    expect(
      (await evalNow(t, s.ctx, day("2026-12-06"))).verdicts[0]!.verdict,
    ).toBe("fired");
    s.set(40);
    expect(
      (await evalNow(t, s.ctx, day("2026-12-07"))).verdicts[0]!.verdict,
    ).toBe("clear");
  });
});

describe("compare kinds and operators", () => {
  const units = {
    hitech: {
      advised: 100,
      admitted: 60,
      billed: 1000,
      captured: 400,
      stale: 30,
    },
    banjara: {
      advised: 100,
      admitted: 40,
      billed: 1000,
      captured: 300,
      stale: 5,
    },
    nampally: {
      advised: 100,
      admitted: 20,
      billed: 1000,
      captured: 200,
      stale: 9,
    },
  };
  const run = (cond: Record<string, unknown>, extra = {}) =>
    evalNow(simple(cond, extra), ctxFor({ units: () => units }).ctx);
  const fired = (r: RunResult) =>
    r.verdicts.filter((v) => v.verdict === "fired").map((v) => v.scope.key);
  it("top and bottom N rank every hospital", async () => {
    const lm = {
      kpi: "advip",
      period: { kind: "last_month" },
      compare: { kind: "none" },
    };
    expect(
      fired(await run({ ...lm, operator: { op: "top_n", n: 1 } })),
    ).toEqual(["unit:hitech"]);
    expect(
      fired(
        await run(
          { ...lm, operator: { op: "bottom_n", n: 1 } },
          { scope: { level: "unit", ids: ["hitech", "nampally"] } },
        ),
      ),
    ).toEqual(["unit:nampally"]);
  });
  it("compares with the group's pooled figure", async () => {
    const r = await run({
      kpi: "advip",
      period: { kind: "last_month" },
      compare: { kind: "group_average" },
      operator: { op: "below" },
    });
    expect(verdictOf(r, "unit:nampally")!.conditions[0]).toMatchObject({
      value: 20,
      compared: 40,
      change: -20,
      passed: true,
    });
    expect(fired(r)).toEqual(["unit:nampally"]);
  });
  it("between, counts and percent change", async () => {
    expect(
      fired(
        await run({
          kpi: "compliance",
          period: { kind: "last_month" },
          compare: { kind: "none" },
          operator: { op: "between", low: 25, high: 35 },
        }),
      ),
    ).toEqual(["unit:banjara"]);
    expect(
      fired(
        await run({
          kpi: "stale",
          form: "count",
          period: { kind: "last_month" },
          compare: { kind: "none" },
          operator: { op: "above", value: 10 },
        }),
      ),
    ).toEqual(["unit:hitech"]);
    const pct = await evalNow(
      simple({
        kpi: "admitted",
        form: "count",
        period: { kind: "last_month" },
        compare: { kind: "period", which: "same_last_year" },
        operator: { op: "fell_by", amount: 10, unit: "percent" },
      }),
      ctxFor({
        units: (w) =>
          w.from === "2026-11-01"
            ? { hitech: { admitted: 45, billed: 500 } }
            : { hitech: { admitted: 50, billed: 500 } },
      }).ctx,
    );
    expect(verdictOf(pct, "unit:hitech")!.conditions[0]).toMatchObject({
      value: 45,
      compared: 50,
      change: -10,
      passed: true,
    });
  });
  it("no data fires on a real gap, not on a failed read", async () => {
    const t = simple({
      kpi: "ct",
      period: { kind: "last_month" },
      compare: { kind: "none" },
      operator: { op: "no_data" },
    });
    const r = await evalNow(t, ctxFor({ units: () => units }).ctx);
    expect(verdictOf(r, "unit:hitech")).toMatchObject({ verdict: "fired" });
    const failed = await evalNow(
      t,
      ctxFor({ units: () => units, problem: () => "read_failed" }).ctx,
    );
    expect(failed.verdicts[0]!.verdict).toBe("not_checked");
  });
  it("AND with an unchecked condition is not checked; OR with a true one fires", async () => {
    const items = [
      {
        id: "c1",
        kpi: "advip",
        period: { kind: "last_month" },
        compare: { kind: "none" },
        operator: { op: "above", value: 50 },
      },
      {
        id: "c2",
        kpi: "advip",
        period: { kind: "last_month" },
        compare: { kind: "target" },
        operator: { op: "below" },
      },
    ];
    const t = (join: "and" | "or") =>
      activeVersion({
        ...SAMPLES.quarterFall,
        conditions: { join, items },
        scope: { level: "unit", ids: ["hitech"] },
      });
    const and = await evalNow(t("and"), ctxFor({ units: () => units }).ctx);
    expect(and.verdicts[0]).toMatchObject({
      verdict: "not_checked",
      reason: "no_target",
    });
    const or = await evalNow(t("or"), ctxFor({ units: () => units }).ctx);
    expect(or.verdicts[0]!.verdict).toBe("fired");
    // One level of nesting: c1 AND (c2 OR c3).
    const nested = activeVersion({
      ...SAMPLES.quarterFall,
      scope: { level: "unit", ids: ["hitech"] },
      conditions: {
        join: "and",
        items: [
          items[0],
          {
            join: "or",
            items: [
              items[1],
              { ...items[0], id: "c3", operator: { op: "below", value: 70 } },
            ],
          },
        ],
      },
    });
    expect(
      (await evalNow(nested, ctxFor({ units: () => units }).ctx)).verdicts[0]!
        .verdict,
    ).toBe("fired");
  });
  it("a KPI the level cannot compute is not checked", async () => {
    const r = await evalNow(
      simple(
        {
          kpi: "petct",
          period: { kind: "last_month" },
          compare: { kind: "none" },
          operator: { op: "above", value: 1 },
        },
        { scope: { level: "department", ids: "all", units: ["hitech"] } },
      ),
      ctxFor({ units: () => units }).ctx,
    );
    expect(r.verdicts[0]).toMatchObject({
      verdict: "not_checked",
      reason: "not_at_level",
    });
    expect(KPI_LEVELS.petct.department.ok).toBe(false);
    expect(KPI_LEVELS.advip.doctor.ok).toBe(true);
    expect(KPI_LEVELS.petct.unit.ok).toBe(true);
  });
  it("a running period with no complete day is not checked", async () => {
    const r = await evalNow(
      simple({
        kpi: "advip",
        period: { kind: "month_to_date" },
        compare: { kind: "period", which: "previous" },
        operator: { op: "fell_by", amount: 5, unit: "points" },
      }),
      ctxFor({ units: () => units }).ctx,
    );
    expect(r.verdicts[0]).toMatchObject({
      verdict: "not_checked",
      reason: "period_not_started",
    });
  });
});

describe("the owner's specialty example", () => {
  it("adds Cardiology at Hitech and Banjara into one figure", async () => {
    const { ctx, calls } = ctxFor({
      units: () => ({}),
      matrix: (_w, _f, head) =>
        head === "hitech"
          ? [
              // Compliance is matched ÷ billed (owner decision 2026-12-01).
              row("Cardiology", "Dr A", {
                billed: 100,
                captured: 70,
                matched: 66,
                advised: 30,
                admitted: 10,
              }),
              row("Neurology", "Dr C", {
                billed: 100,
                captured: 90,
                advised: 30,
                admitted: 10,
              }),
            ]
          : head === "banjara"
            ? [
                row("Cardiology", "Dr D", {
                  billed: 100,
                  captured: 60,
                  matched: 54,
                  advised: 30,
                  admitted: 5,
                }),
              ]
            : [],
    });
    ctx.targets = fixedTargets({ targets: { compliance: 80, advip: 50 } });
    const t = activeVersion(SAMPLES.specialtyCombined);
    const r = await evalNow(t, ctx);
    expect(r.verdicts).toHaveLength(1);
    const v = r.verdicts[0]!;
    expect(v.scope.key).toBe(
      "combined:department:hitech:cardiology+banjara:cardiology",
    );
    // Matched and billed add up across the two hospitals: (66 + 54) / (100 + 100) = 60%.
    expect(v.conditions[0]).toMatchObject({
      kpi: "compliance",
      value: 60,
      compared: 80,
      passed: true,
    });
    // Banjara's table is read with COPC (one read per hospital family and period).
    expect(calls.matrix).toBe(4);
  });
});

describe("system events", () => {
  const sys = (event: string) =>
    activeVersion({
      ...SAMPLES.quarterFall,
      when: { kind: "system", event },
      conditions: { join: "and", items: [] },
    });
  it("data late fires per late feed", async () => {
    const { ctx } = ctxFor(
      { units: () => ({}) },
      {
        system: fakeSystem({
          feeds: async () => [
            {
              feed: "op",
              label: "OP visits",
              lastDay: "2026-11-28",
              late: true,
            },
            {
              feed: "billing",
              label: "Billing",
              lastDay: "2026-11-30",
              late: false,
            },
          ],
        }),
      },
    );
    const r = await evalNow(sys("data_late"), ctx);
    expect(r.verdicts.map((v) => [v.scope.key, v.verdict])).toEqual([
      ["feed:op", "fired"],
      ["feed:billing", "clear"],
    ]);
    expect(r.verdicts[0]!.scope.label).toBe("OP visits (last day 2026-11-28)");
  });
  it("message failed counts since the last check", async () => {
    const seen: [string, string][] = [];
    const { ctx } = ctxFor(
      { units: () => ({}) },
      {
        system: fakeSystem({
          failedMessages: async (since, until) => {
            seen.push([since.toISOString(), until.toISOString()]);
            return seen.length === 1 ? 2 : 0;
          },
        }),
      },
    );
    const first = await evalNow(sys("message_failed"), ctx);
    expect(first.verdicts[0]!.verdict).toBe("fired");
    const later = new Date(asOf.getTime() + 15 * 60_000);
    const second = await evalNow(sys("message_failed"), ctx, later);
    expect(second.verdicts[0]!.verdict).toBe("clear");
    expect(seen[1]![0]).toBe(asOf.toISOString());
  });
  it("template problems fire, and clear when fixed", async () => {
    let problems = [{ id: "t1", name: "unit_alert", status: "paused" }];
    const { ctx } = ctxFor(
      { units: () => ({}) },
      { system: fakeSystem({ templateProblems: async () => problems }) },
    );
    const r = await evalNow(sys("template_problem"), ctx);
    expect(r.verdicts[0]).toMatchObject({ verdict: "fired" });
    expect(r.verdicts[0]!.scope.label).toBe("unit_alert (paused)");
    problems = [];
    const again = await evalNow(sys("template_problem"), ctx);
    expect(again.verdicts.map((v) => [v.scope.key, v.verdict])).toEqual([
      ["template:t1", "clear"],
    ]);
  });
});

describe("figures equal the Command Center's own pooling", () => {
  it("a cluster's figure is poolMetrics' figure for the same units", async () => {
    const { poolMetrics } = await import("../src/octa/data/payload.js");
    const { metricsUnit } = await import("./trg-engine-fakes.js");
    const counts = {
      hitech: { advised: 120, admitted: 41, captured: 400, billed: 1000 },
      banjara: { advised: 80, admitted: 30, captured: 350, billed: 900 },
      copc: { advised: 10, admitted: 2, captured: 40, billed: 300 },
      nampally: { advised: 60, admitted: 9, captured: 100, billed: 700 },
    };
    const fake = fakeSource({ units: () => counts });
    const reader = new FigureReader(fake.source);
    const w = {
      from: "2026-11-01",
      to: "2026-11-30",
      label: "last month",
      range: "",
      days: 30,
      running: false,
      empty: false,
    };
    const { figureOf } = await import(
      "../src/octa/whatsapp/triggers/figures.js"
    );
    for (const [kpi, id, base] of [
      ["advip", "U1", "advised"],
      ["opip", "U1", "op"],
      ["compliance", "U4", "op"],
      ["advice", "U5", "advised"],
    ] as const) {
      const filters = {
        specialty: "All" as const,
        payor: "All" as const,
        base,
      };
      const read = await reader.read("cluster", w, filters, {
        ids: ["hyderabad"],
        units: "all",
        mode: "each",
      });
      const app = poolMetrics(
        Object.entries(counts).map(([k, c]) =>
          metricsUnit(k, c, base),
        ) as never,
      ).metrics[id]!;
      const ours = figureOf(read.entries[0]!, kpi, "pct", filters);
      expect([ours.numerator, ours.denominator], kpi).toEqual([
        app.numerator,
        app.denominator,
      ]);
      expect(ours.value).toBeCloseTo(app.value as number, 2);
    }
  });
});
