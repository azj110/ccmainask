/** am-detection unit tests: measure catalogue and SQL, rules on fixtures, settings, feed-gate settings move. */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MEASURES,
  countsSql,
  measureById,
  measureValue,
  parseCounts,
  sqlCountSource,
  sumRows,
  type CountRow,
} from "../../src/action/detection/measures.js";
import { admissionGap } from "../../src/action/detection/rules/admission-gap.js";
import { adviceGap } from "../../src/action/detection/rules/advice-gap.js";
import { complianceGap } from "../../src/action/detection/rules/compliance-gap.js";
import type { RuleInput } from "../../src/action/detection/rules/types.js";
import { feedGateSettingsFrom } from "../../src/action/detection/settings-reader.js";
import {
  checkAllowed,
  definitionFor,
  SETTING_DEFINITIONS,
} from "../../src/action/settings/definitions.js";
import {
  DEFAULT_FEED_GATE_SETTINGS,
  judgeUnitDay,
} from "../../src/action/feed-gate.js";
import { readFeedGateSettings } from "../../src/action/feed-alarm.js";
import { runActionJob } from "../../src/action/jobs/run.js";
import { createScheduledEntry } from "../../src/octa/platform/scheduled-entry.js";
import { deps } from "../../src/octa/platform/store.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { SettingsService } from "../../src/action/settings/service.js";
import { principal } from "./detection-fixtures.js";

const row = (over: Partial<CountRow>): CountRow => ({
  unitKey: "u1",
  department: "Orthopaedics",
  doctor: "DR-1",
  opdBilled: 100,
  captured: 95,
  advised: 10,
  converted: 8,
  surgicalAdvised: 10,
  surgicalConverted: 8,
  called: 10,
  followupLeads: 10,
  headlineBilled: 100,
  headlineAdmitted: 10,
  ...over,
});
const input = (
  rows: CountRow[],
  over: Partial<RuleInput["settings"]> = {},
): RuleInput => ({
  unitKey: "u1",
  day: "2026-11-30",
  window: { from: "2026-09-02", to: "2026-11-30" },
  rows,
  settings: {
    minBase: 30,
    top: 3,
    targets: { compliance: 0.95, advisedToIp: 0.8 },
    ...over,
  },
});

describe("measure catalogue", () => {
  it("every measure is a Command Center rule with a known direction", () => {
    expect(MEASURES.map((m) => m.id)).toEqual([
      "compliance_pct",
      "advice_pct",
      "advised_to_ip_pct",
      "surgical_advised_to_ip_pct",
      "op_to_ip_pct",
      "lead_contact_rate",
    ]);
    for (const m of MEASURES) expect(m.rule.length).toBeGreaterThan(10);
    expect(MEASURES.filter((m) => m.matures).map((m) => m.id)).toEqual([
      "advised_to_ip_pct",
      "surgical_advised_to_ip_pct",
    ]);
  });

  it("unknown is null with a reason, never 0", () => {
    const m = measureById("op_to_ip_pct")!;
    expect(measureValue(m, sumRows([row({ headlineBilled: null })]))).toEqual({
      value: null,
      reason: expect.stringContaining("not in the data"),
    });
    expect(
      measureValue(
        measureById("advice_pct")!,
        sumRows([row({ captured: 0, advised: 0 })]),
      ),
    ).toMatchObject({ value: null });
    expect(
      measureValue(
        measureById("advised_to_ip_pct")!,
        sumRows([row({}), row({ advised: 30, converted: 2 })]),
      ),
    ).toEqual({ value: 25, numerator: 10, denominator: 40 });
  });

  it("the SQL reads aggregates only, with the compliance cut-over and duplicates out", () => {
    const sql = countsSql({
      unitKeys: ["hitech", "banjara"],
      from: "2026-09-01",
      to: "2026-11-30",
    });
    expect(sql).not.toMatch(/uhid|patient|phone|mobile/i);
    expect(sql).toContain("is_duplicate=0");
    expect(sql).toContain("visit_date >= '2026-12-01' THEN is_captured");
    expect(sql).toContain("consult_date < '2026-12-01' THEN counts_as_capture");
    expect(sql).toContain("octa_converted=1");
    expect(sql).toContain("case_mix='Surgical'");
    expect(sql).toContain("unit_key IN ('hitech','banjara')");
    expect(() =>
      countsSql({
        unitKeys: ["x'; drop"],
        from: "2026-09-01",
        to: "2026-11-30",
      }),
    ).toThrow();
    expect(() =>
      countsSql({ unitKeys: ["hitech"], from: "2026-12-01", to: "2026-11-30" }),
    ).toThrow();
  });

  it("parses the runner's table; a missing column is null", async () => {
    const run = vi.fn(async () => ({
      columns: [
        "unit_key",
        "department",
        "doctor",
        "opd_billed",
        "captured",
        "advised",
      ],
      rows: [["hitech", "Cardiology", "DR X", "12", 10, null]],
    }));
    const rows = await sqlCountSource(run).counts({
      unitKeys: ["hitech"],
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(run).toHaveBeenCalledOnce();
    expect(rows[0]).toMatchObject({
      unitKey: "hitech",
      opdBilled: 12,
      captured: 10,
      advised: null,
      converted: null,
    });
    expect(parseCounts({ columns: [], rows: [] })).toEqual([]);
  });
});

describe("detection rules (Command Center's Insights, on fixtures)", () => {
  const peers = [
    row({ unitKey: "u2", surgicalAdvised: 100, surgicalConverted: 60 }),
  ];
  it("admission gap: a specialty under target, with the peer value and admissions short", () => {
    const f = admissionGap(
      input([row({ surgicalAdvised: 100, surgicalConverted: 20 }), ...peers]),
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      rule: "admission-gap",
      type: "performance",
      department: "Orthopaedics",
      current: 20,
      targetValue: 80,
      peer: 60,
      base: 100,
      gapN: 60,
      admissions: 60,
    });
  });
  it("admission gap: a small base or a medical specialty is never singled out", () => {
    expect(
      admissionGap(input([row({ surgicalAdvised: 20, surgicalConverted: 2 })])),
    ).toEqual([]);
    expect(
      admissionGap(
        input([
          row({
            department: "Neurology",
            surgicalAdvised: 100,
            surgicalConverted: 2,
          }),
        ]),
      ),
    ).toEqual([]);
  });
  it("advice gap: under the organisation's average for the specialty, worth at the unit's conversion", () => {
    const f = adviceGap(
      input([
        row({ captured: 200, advised: 10, converted: 5 }),
        row({ unitKey: "u2", captured: 200, advised: 30 }),
      ]),
    );
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({
      rule: "advice-gap",
      measure: "advice_pct",
      current: 5,
      targetValue: 10,
      peer: 15,
      gapN: 10,
      admissions: 5,
    });
  });
  it("compliance gap: a process action for the Medical Director first", () => {
    const f = complianceGap(
      input([
        row({ opdBilled: 200, captured: 150, advised: 15, converted: 6 }),
      ]),
    );
    expect(f[0]).toMatchObject({
      type: "process",
      ownerRoles: ["medical-director", "unit-head"],
      current: 75,
      targetValue: 95,
      gapN: 40,
      admissions: 1.6,
    });
  });
  it("top N comes from the setting", () => {
    const depts = ["Orthopaedics", "Cardiology", "Urology", "General Surgery"];
    const rows = depts.map((department) =>
      row({ department, opdBilled: 200, captured: 100 }),
    );
    expect(complianceGap(input(rows, { top: 2 }))).toHaveLength(2);
  });
});

describe("settings (owner decision 2026-12-07: every number is a setting)", () => {
  it("detection, feed-gate and job settings are defined with a best practice inside their range", () => {
    for (const key of [
      "feed.floor_pct.opd",
      "feed.min_rows",
      "feed.alarm_recipients",
      "detection.rule.admission_gap",
      "detection.window_days",
      "detection.min_base",
      "detection.top_per_rule",
      "detection.target.compliance_pct",
      "detection.target.advised_to_ip_pct",
      "detection.due_days",
      "detection.reject_quiet_days",
      "jobs.catchup_days",
    ]) {
      const def = definitionFor(key);
      expect(def, key).toBeDefined();
      expect(checkAllowed(def!, def!.bestPractice), key).toBeNull();
    }
    expect(new Set(SETTING_DEFINITIONS.map((d) => d.key)).size).toBe(
      SETTING_DEFINITIONS.length,
    );
  });
  it("recipients are e-mail addresses, at most 20", () => {
    const def = definitionFor("feed.alarm_recipients")!;
    expect(checkAllowed(def, "a@example.test, b@example.test")).toBeNull();
    expect(checkAllowed(def, "not an address")).toMatch(/e-mail/);
    expect(
      checkAllowed(
        def,
        Array.from({ length: 21 }, (_, i) => `a${i}@x.test`).join(","),
      ),
    ).toMatch(/at most 20/);
  });
});

describe("feed gate settings on SettingsService (brief item 4)", () => {
  const saved = { ...deps };
  afterEach(() => Object.assign(deps, saved));

  it("a stored version wins; values without one keep the older item's value", async () => {
    const db = memoryDb();
    const settings = new SettingsService({
      db,
      table: "t",
      scopeCheck: (p) => ({ ok: true, unitKeys: p.unitKeys }),
      notify: async () => ({ delivered: [], failed: [] }),
      processAdmins: async () => [],
      now: () => new Date("2026-12-07T04:30:00Z"),
    });
    await settings.apply(principal("u-admin"), {
      key: "feed.floor_pct.opd",
      unitKey: null,
      value: 70,
      startsOn: "2026-12-07",
    });
    await settings.apply(principal("u-admin"), {
      key: "feed.alarm_recipients",
      unitKey: null,
      value: "lead@example.test",
      startsOn: "2026-12-07",
    });
    await settings.apply(principal("u-admin"), {
      key: "feed.min_rows",
      unitKey: null,
      value: 5,
      startsOn: "2026-12-07",
    });
    const legacy = {
      ...DEFAULT_FEED_GATE_SETTINGS,
      floorPct: { ...DEFAULT_FEED_GATE_SETTINGS.floorPct, crm: 40 },
    };
    expect(await feedGateSettingsFrom(settings, legacy)).toEqual({
      floorPct: { opd: 70, admission: 50, advice: 50, crm: 40 },
      alarmRecipients: ["lead@example.test"],
      minRows: 5,
    });
  });

  it("readFeedGateSettings keeps its signature and reads the versioned settings", async () => {
    const db = memoryDb();
    deps.db = db;
    deps.tables = { config: "cfg", auth: "auth" };
    deps.now = () => new Date("2026-12-07T04:30:00Z");
    expect(await readFeedGateSettings()).toEqual(DEFAULT_FEED_GATE_SETTINGS);
    const settings = new SettingsService({
      db,
      table: "cfg",
      scopeCheck: (p) => ({ ok: true, unitKeys: p.unitKeys }),
      notify: async () => ({ delivered: [], failed: [] }),
      processAdmins: async () => [],
      now: deps.now,
    });
    await settings.apply(principal("u-admin"), {
      key: "feed.floor_pct.admission",
      unitKey: null,
      value: 30,
      startsOn: "2026-12-07",
    });
    expect((await readFeedGateSettings()).floorPct.admission).toBe(30);
  });

  it("the minimum rows setting marks a thin feed incomplete", () => {
    const rows = (["opd", "admission", "advice", "crm"] as const).map(
      (feed) => ({
        unitKey: "hitech",
        day: "2026-12-06",
        feed,
        rows: 3,
        baselineAvg: null,
      }),
    );
    expect(
      judgeUnitDay(
        "hitech",
        "2026-12-06",
        rows,
        DEFAULT_FEED_GATE_SETTINGS,
        "x",
      ).complete,
    ).toBe(true);
    const thin = judgeUnitDay(
      "hitech",
      "2026-12-06",
      rows,
      { ...DEFAULT_FEED_GATE_SETTINGS, minRows: 5 },
      "x",
    );
    expect(thin.complete).toBe(false);
    expect(thin.reason).toContain(
      "OPD feed below its minimum (3 rows, minimum 5)",
    );
  });
});

describe("scheduled entry", () => {
  it("a job with cc_ai not configured writes nothing and says so", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect(await runActionJob("detect", {})).toEqual({
      job: "detect",
      outcome: "not_configured",
    });
  });
  it("routes the three EventBridge jobs to the Action MCP jobs", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const entry = createScheduledEntry({
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "cfg",
    });
    for (const job of ["detect", "escalate", "verify"])
      expect(
        await entry({ octaScheduled: true, job: `action-${job}` }),
      ).toEqual({ job, outcome: "not_configured" });
  });
});
