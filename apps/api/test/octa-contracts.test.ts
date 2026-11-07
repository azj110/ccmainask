import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSectionLoader } from "../src/octa/data/sections.js";
import { createDrillLoader } from "../src/octa/data/drill.js";
import { buildPayload } from "../src/octa/data/payload.js";
import type { DataFilter, MetricsUnit } from "../src/octa/data/engine.js";
import {
  alertFires,
  ALERTS_PK,
  runAlerts,
} from "../src/octa/platform/alerts.js";
import { deliver } from "../src/octa/platform/scheduler.js";
import { deps, type Item } from "../src/octa/platform/store.js";

const filter: DataFilter = {
  from: "2026-03-10",
  to: "2026-03-31",
  unitKeys: ["hitech"],
  payor: "All",
  casemix: "All",
  base: "advised",
};
const row = (
  doctor: string,
  department: string,
  billed: number,
  captured: number,
  advised: number,
  admitted: number,
  emr = 0,
) => ({
  department,
  doctor,
  billed,
  captured,
  emr,
  advised,
  admitted,
  lost: 0,
});
const matrix = [
  row("A", "Cardiology", 100, 50, 50, 10, 20),
  row("B", "Cardiology", 100, 90, 0, 0, 5),
  row("C", "Dental", 10, 10, 10, 10),
];
const route = (sql: string): Record<string, unknown>[] => {
  if (sql.includes(" surgical,")) return [{ surgical: 7, medical: 3 }];
  if (sql.includes(" coordinator,")) return [];
  if (sql.includes(" challenge,")) return [];
  if (sql.includes(") slm,"))
    return Array.from({ length: 7 }, (_, i) => ({
      slm: "SLM " + i,
      department: "Dept " + i,
      doctor: "Doc " + i,
      leads: 2,
      value_l: i,
      avg_age: 20,
      estimate_yes: 0,
      stale: 1,
      stale_value_l: i,
      stale_avg_age: 20,
    }));
  return matrix;
};
const load = createSectionLoader(async (sql) => route(sql));

describe("pipeline contracts", () => {
  it("keeps every stale pocket with the top 5 separate", async () => {
    const r = await load("pipeline", filter);
    const p = (r.patch.db as { pipeline: Record<string, unknown[]> }).pipeline;
    expect(p.staleBySlm).toHaveLength(7);
    expect(p.staleHot).toHaveLength(5);
    expect(p.staleHot![0]).toEqual(p.staleBySlm![0]);
    expect((p.staleBySlm![0] as unknown[])[0]).toBe("SLM 6");
  });
  it("reports case mix leads, unfiltered by the page's Case Mix", async () => {
    const source = vi.fn(async (sql: string) => route(sql));
    const r = await createSectionLoader(source)("pipeline", {
      ...filter,
      casemix: "Surgical",
    });
    expect(
      (r.patch.db as { pipeline: { caseMix: unknown } }).pipeline.caseMix,
    ).toEqual({ surgical: { leads: 7 }, medical: { leads: 3 } });
    const call = source.mock.calls.find(([sql]) =>
      sql.includes(" surgical,"),
    ) as unknown as [string, unknown[]];
    expect(call[1]).toContain("All");
    expect(call[1]).not.toContain("Surgical");
  });
  it("starts unknown, never zero", () => {
    const p = buildPayload(
      {
        generatedAt: "x",
        units: [
          { key: "hitech", label: "Hitech City", metrics: {}, facts: {} },
        ],
      },
      { ...filter, unitKeys: ["hitech"] },
      { role: "admin", unitKeys: ["hitech"] } as never,
      "off",
      "2026-11-06",
    );
    expect(p.db.pipeline.caseMix.surgical.leads).toBeNull();
    expect(p.db.pipeline.staleBySlm).toEqual([]);
  });
});

describe("compliance EMR", () => {
  it("adds EMR as the fourth department column", async () => {
    const r = await load("compliance", filter);
    const c = (r.patch.db as { compliance: { depts: unknown[][] } }).compliance;
    expect(c.depts[0]).toEqual(["Cardiology", 200, 140, 25]);
  });
});

describe("OPP stays unavailable at launch", () => {
  const p = () =>
    buildPayload(
      {
        generatedAt: "x",
        units: [
          { key: "hitech", label: "Hitech City", metrics: {}, facts: {} },
        ],
      },
      { ...filter, unitKeys: ["hitech"] },
      { role: "admin", unitKeys: ["hitech"] } as never,
      "off",
      "2026-11-06",
    );
  it("states it in the payload with no value", () => {
    const { opp, meta } = p();
    expect(opp.procedures).toEqual([]);
    expect(opp.status).toBe("source_unavailable");
    expect(opp.reason).toMatch(/OPP service IDs/);
    for (const key of [
      "advised",
      "converted",
      "lost",
      "notConverted",
      "billed",
    ])
      expect(opp.cards[key as keyof typeof opp.cards]).toBeNull();
    expect(meta.unavailable).toHaveProperty("opp");
  });
  it("answers the opp drill as unavailable without reading the source", async () => {
    const source = vi.fn(async () => []);
    const r = await createDrillLoader(source)(
      { ...filter, procedure: "Synthetic" } as never,
      "opp",
      1,
      10,
      true,
    );
    expect(r.status).toBe("unavailable");
    expect(r.reason).toMatch(/OPP service IDs/);
    expect(source).not.toHaveBeenCalled();
  });
  it("refuses a procedure on any other list", async () => {
    await expect(
      createDrillLoader(async () => [])(
        { ...filter, procedure: "x" } as never,
        "lost",
        1,
        10,
        true,
      ),
    ).rejects.toThrow("Invalid drill request");
  });
});

describe("challenge drill filter", () => {
  it("binds the exact challenge on open lists", async () => {
    const source = vi.fn<
      (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>
    >(async () => []);
    await createDrillLoader(source)(
      { ...filter, challenge: "x'; DROP TABLE care.doc; --" } as never,
      "pipeline",
      1,
      10,
      true,
    );
    const [sql, params] = source.mock.calls[0]!;
    expect(sql).toContain("COALESCE(NULLIF(TRIM(c.challenge),''),'(blank)')=$");
    expect(sql).not.toContain("DROP TABLE");
    expect(params).toContain("x'; DROP TABLE care.doc; --");
  });
  it("is refused on a lost list", async () => {
    await expect(
      createDrillLoader(async () => [])(
        { ...filter, challenge: "x" } as never,
        "lost",
        1,
        10,
        true,
      ),
    ).rejects.toThrow("Invalid drill request");
  });
});

describe("Command Center focus and compliance diagnostics", () => {
  const targets = { compliance: 0.95, advised: 0.09, advisedToIp: 0.8 };
  it("ranks departments below an approved target with their top doctors", async () => {
    const r = await load("command", filter, { targets });
    expect(r.available).toEqual(
      expect.arrayContaining(["focus", "diagCompliance"]),
    );
    const focus = r.patch.focus as Record<
      string,
      { bench: number; rows: Record<string, unknown>[] }
    >;
    expect(focus.compliance!.bench).toBe(95);
    expect(focus.compliance!.rows[0]).toMatchObject({
      dept: "Cardiology",
      val: 70,
      base: 200,
      gapN: 50,
    });
    expect(
      (focus.compliance!.rows[0]!.docs as { name: string }[])[0]!.name,
    ).toBe("A");
    // Dental meets its target, so it does not appear.
    expect(focus.compliance!.rows.map((x) => x.dept)).toEqual(["Cardiology"]);
    expect(focus.admission!.rows[0]).toMatchObject({
      dept: "Cardiology",
      gapN: 30,
    });
  });
  it("omits a tab with no approved target and invents no benchmark", async () => {
    const r = await load("command", filter, {
      targets: { compliance: null, advised: null, advisedToIp: 0.8 },
    });
    const focus = r.patch.focus as Record<string, unknown>;
    expect(Object.keys(focus)).toEqual(["admission"]);
    expect(r.unavailable.diagCompliance).toBe("No approved target");
    const none = await load("command", filter);
    expect(none.unavailable.focus).toBe("No approved target");
    expect(none.patch.focus).toEqual({});
    expect(none.patch.diag).toEqual({});
  });
  it("builds compliance diagnostics from real current and prior windows", async () => {
    const r = await load("compliance", filter, { targets });
    const d = (r.patch.diag as { compliance: Record<string, unknown> })
      .compliance;
    expect(d).toMatchObject({
      benchmark: 95,
      billedTotal: 210,
      capturedTotal: 150,
    });
    expect((d.capGaps as unknown[][])[0]).toEqual([
      "Cardiology",
      95.2,
      70,
      200,
      140,
    ]);
  });
  it("hides billed-based focus from a user holding COPC for conversion only", async () => {
    const r = await load(
      "command",
      { ...filter, unitKeys: ["banjara", "copc"] },
      { targets, maskOpdVolume: true },
    );
    const focus = r.patch.focus as Record<string, unknown>;
    expect(focus).not.toHaveProperty("compliance");
    expect(focus).toHaveProperty("admission");
    expect(r.patch.diag).toEqual({});
  });
});

describe("scheduled alerts", () => {
  const now = new Date("2026-03-20T04:00:00.000Z");
  let rows: Map<string, Item>;
  let mail: { to: string[]; subject: string; html: string }[];
  const original = { ...deps };
  const unit = (key: string, value: number | null): MetricsUnit => ({
    key,
    label: key,
    facts: {},
    metrics: {
      U4: { value, status: "available" },
      U5: { value: 9, status: "available" },
      U1: { value: null, status: "unavailable" },
    },
  });
  const put = (item: Item) => rows.set(item.pk + "|" + item.sk, item);
  const rules = (over: Record<string, unknown> = {}) => ({
    compliance: {
      dir: "below",
      thr: 90,
      userId: "owner",
      on: true,
      ...over,
    },
    stale: { dir: "above", thr: 1, userId: "owner", on: true },
  });
  const seed = (value: unknown, approved = true) => {
    put({
      pk: "OCTA#SETTING#octaExceptions",
      sk: "CURRENT",
      value,
      version: 1,
    } as Item);
    const at = "2026-03-01T00:00:00.000Z";
    put({
      pk: "OCTA#SETTING#targets",
      sk: "CURRENT",
      value: { COMPLIANCE_TARGET: 0.95 },
      version: 1,
      updatedBy: "admin",
      updatedAt: at,
      ...(approved
        ? { approval: { state: "approved", version: 1, actor: "admin", at } }
        : {}),
    } as Item);
  };
  beforeEach(() => {
    rows = new Map();
    mail = [];
    deps.now = () => now;
    deps.sendMail = (async (m: (typeof mail)[number]) => {
      mail.push(m);
    }) as never;
    deps.db = {
      ...original.db,
      get: async (_t: string, pk: string, sk: string) =>
        structuredClone(rows.get(pk + "|" + sk)),
      query: async (
        _t: string,
        pk: string,
        opts: { prefix?: string } = {},
      ) => ({
        items: [...rows.values()].filter(
          (r) => r.pk === pk && (!opts.prefix || r.sk.startsWith(opts.prefix)),
        ),
      }),
      transact: async (
        puts: { item: Item; ifNew?: boolean; ifVersion?: number }[],
      ) => {
        for (const p of puts) {
          const prior = rows.get(p.item.pk + "|" + p.item.sk);
          if (p.ifNew && prior) return false;
          if (
            p.ifVersion !== undefined &&
            (prior?.version ?? 0) !== p.ifVersion
          )
            return false;
        }
        for (const p of puts) put(p.item);
        return true;
      },
    } as never;
    put({
      pk: "OCTA#USERS",
      sk: "USER#owner",
      user: {
        role: "cxo",
        displayName: "Synthetic Owner",
        email: "owner@example.test",
      },
      version: 1,
    } as Item);
  });
  const reader = (value: number | null) =>
    vi.fn(async (f: DataFilter) => ({
      units: f.unitKeys.map((k) => unit(k, value)),
    }));
  it("compares as the Settings Test button does", () => {
    expect(alertFires({ dir: "below", thr: 90 }, 80)).toBe(true);
    expect(alertFires({ dir: "above", thr: 90 }, 80)).toBe(false);
    expect(alertFires({ dir: "below", thr: 90 }, null)).toBeNull();
    expect(alertFires({ dir: "below", thr: null }, 80)).toBeNull();
  });
  it("emails aggregates only, once per unit, metric and day", async () => {
    seed(rules());
    const read = reader(80);
    const first = await runAlerts(now, () => true, deliver, read);
    expect(first.sent).toBe(10);
    expect(mail[0]).toMatchObject({ to: ["owner@example.test"] });
    expect(mail[0]!.html).toContain("Compliance %");
    expect(mail[0]!.html).toContain("80.0%");
    const again = await runAlerts(now, () => true, deliver, read);
    expect(again.sent).toBe(0);
    expect(mail).toHaveLength(10);
    expect([...rows.keys()].some((k) => k.startsWith(ALERTS_PK))).toBe(true);
  });
  it("skips the alerts of the switch-on's own day, audited, and fires the next day", async () => {
    seed(rules());
    put({
      pk: "OCTA#SETTING#automaticEmails",
      sk: "CURRENT",
      version: 1,
      value: { enabled: true, since: now.toISOString() },
    } as Item);
    const read = reader(80);
    const first = await runAlerts(now, () => true, deliver, read);
    expect(first).toMatchObject({ sent: 0, skipped: 10 });
    expect(mail).toHaveLength(0);
    const audited = () =>
      [...rows.values()].filter((r) => r.action === "scheduler.skipped");
    expect(audited()).toHaveLength(10);
    expect((await runAlerts(now, () => true, deliver, read)).skipped).toBe(0);
    expect(audited()).toHaveLength(10);
    const next = new Date(now.getTime() + 86_400_000);
    const second = await runAlerts(next, () => true, deliver, read);
    expect(second).toMatchObject({ sent: 10, skipped: 0 });
  });
  it("loads Banjara with COPC and sends no separate COPC alert", async () => {
    seed(rules());
    const read = reader(80);
    await runAlerts(now, () => true, deliver, read);
    const keys = read.mock.calls.map(([f]) => f.unitKeys);
    expect(keys).toContainEqual(["banjara", "copc"]);
    expect(keys).not.toContainEqual(["copc"]);
  });
  it("stays silent on a metric without an approved target", async () => {
    seed({ stale: rules().stale });
    const read = reader(80);
    expect((await runAlerts(now, () => true, deliver, read)).sent).toBe(0);
    expect(read).not.toHaveBeenCalled();
    rows.clear();
    seed(rules(), false);
    expect((await runAlerts(now, () => true, deliver, read)).sent).toBe(0);
    expect(mail).toEqual([]);
  });
  it("does nothing when unconfigured, off, or the threshold is not breached", async () => {
    const read = reader(80);
    expect((await runAlerts(now, () => true, deliver, read)).sent).toBe(0);
    seed(rules({ on: false }));
    expect((await runAlerts(now, () => true, deliver, read)).sent).toBe(0);
    expect(read).not.toHaveBeenCalled();
    seed(rules());
    expect((await runAlerts(now, () => true, deliver, reader(95))).sent).toBe(
      0,
    );
    expect(mail).toEqual([]);
  });
  it("never fires on a missing value", async () => {
    seed(rules());
    expect((await runAlerts(now, () => true, deliver, reader(null))).sent).toBe(
      0,
    );
    expect(mail).toEqual([]);
  });
  it("fails closed and names a recipient it cannot resolve, never matching a name", async () => {
    seed(rules({ userId: "gone" }));
    const r = await runAlerts(now, () => true, deliver, reader(80));
    expect(r.failures).toBe(10);
    expect(mail).toEqual([]);
    const missing = [...rows.values()].flatMap(
      (row) =>
        (row.detail as { missing?: unknown[] } | undefined)?.missing ?? [],
    );
    expect(missing).toContainEqual({
      name: "gone",
      reason: "alert_recipient_not_found",
    });
  });
  it("does not resolve a rule saved with only a display name", async () => {
    seed(rules({ userId: undefined, user: "Synthetic Owner" }));
    const r = await runAlerts(now, () => true, deliver, reader(80));
    expect(r.sent).toBe(0);
    expect(r.failures).toBe(10);
    expect(mail).toEqual([]);
  });
  it("defers when out of time and survives one unit's source failure", async () => {
    seed(rules());
    expect(
      (await runAlerts(now, () => false, deliver, reader(80))).deferred,
    ).toBeGreaterThan(0);
    const failing = vi.fn(async (f: DataFilter) => {
      if (f.unitKeys[0] === "hitech") throw new Error("source");
      return { units: f.unitKeys.map((k) => unit(k, 80)) };
    });
    const r = await runAlerts(now, () => true, deliver, failing);
    expect(r.failures).toBe(1);
    expect(r.sent).toBe(9);
  });
});
