// Lane trg-engine, E2: the server's status band is the screen's rule, run side by side on the same inputs.
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import {
  kpiStatusOf,
  settingsTargets,
  shared,
} from "../src/octa/whatsapp/triggers/bands.js";
import { deps } from "../src/octa/platform/store.js";
import { freshStore } from "./wa-harness.js";

const app = readFileSync(
  new URL("../../web/public/octa/octa-app.js", import.meta.url),
  "utf8",
);
/** The screen's two functions, cut from the shipped file, nothing else. */
const start = app.indexOf("function statusAttainment(");
const end = app.indexOf("\n}\n", app.indexOf("function kpiStatusOf(")) + 3;
const source = app.slice(start, end);
const screen = (
  curr: unknown,
  target: unknown,
  goodDir: string,
  bands: unknown,
  approved: unknown,
) => {
  const ctx = createContext({
    P: { config: { targetApproved: approved, statusBands: bands } },
  });
  runInContext(`let STATUS_BANDS = P.config.statusBands;\n${source}`, ctx);
  ctx.args = [curr, target, goodDir, bands];
  return runInContext("JSON.stringify(kpiStatusOf(...args))", ctx) as string;
};

describe("status band classifier", () => {
  it("cuts exactly the screen's two functions", () => {
    expect(source.startsWith("function statusAttainment(")).toBe(true);
    expect(source).toContain("function kpiStatusOf(");
    expect(source.trim().endsWith("}")).toBe(true);
  });
  it("agrees with the screen on every input", () => {
    const values = [
      null,
      undefined,
      NaN,
      -5,
      0,
      0.5,
      40,
      47.9,
      48,
      50,
      60,
      95,
      100,
      120,
    ];
    const targets = [null, 0, -1, 48, 50, 80];
    const bandSets = [
      null,
      { on: null, watch: 0.9 },
      { on: 1, watch: null },
      { on: 1, watch: 0.9 },
      { on: 0.95, watch: 0.8 },
      { on: 0.9, watch: 0.9 },
    ];
    let compared = 0;
    for (const v of values)
      for (const t of targets)
        for (const dir of ["up", "down"] as const)
          for (const b of bandSets)
            for (const approved of [true, false]) {
              const server = kpiStatusOf(
                v as number,
                t as number,
                dir,
                b as never,
                approved,
              );
              expect(
                JSON.stringify(server),
                JSON.stringify([v, t, dir, b, approved]),
              ).toBe(screen(v, t, dir, b, approved));
              compared++;
            }
    expect(compared).toBeGreaterThan(1000);
  });
  it("reads On / Watch / Off from attainment", () => {
    const bands = { on: 1, watch: 0.9 };
    expect(kpiStatusOf(50, 50, "up", bands, true).key).toBe("on");
    expect(kpiStatusOf(46, 50, "up", bands, true).key).toBe("watch");
    expect(kpiStatusOf(44, 50, "up", bands, true).key).toBe("off");
    expect(kpiStatusOf(44, 50, "up", bands, false).key).toBe("neutral");
  });
});

describe("approved targets for a scope", () => {
  const saved = { db: deps.db, tables: deps.tables };
  afterEach(() => Object.assign(deps, saved));
  const seedSettings = async (
    targets: Record<string, unknown>,
    approved: boolean,
  ) => {
    const mem = freshStore();
    deps.tables = { config: "cfg", auth: "auth" };
    const at = "2026-11-01T00:00:00.000Z";
    await mem.db.transact([
      {
        table: "cfg",
        item: {
          pk: "OCTA#SETTING#targets",
          sk: "CURRENT",
          version: 1,
          value: targets,
          updatedBy: "boss",
          updatedAt: at,
          ...(approved
            ? {
                approval: {
                  state: "approved",
                  version: 1,
                  actor: "boss",
                  at,
                },
              }
            : {}),
        },
      },
      {
        table: "cfg",
        item: {
          pk: "OCTA#SETTING#octaStatusBands",
          sk: "CURRENT",
          version: 1,
          value: { on: 100, watch: 90 },
          updatedBy: "boss",
          updatedAt: at,
        },
      },
    ]);
  };
  it("gives a unit its approved targets in percent and its bands", async () => {
    await seedSettings(
      { ADVISED_TO_IP_TARGET: 0.5, COMPLIANCE_TARGET: 0.8 },
      true,
    );
    const t = await settingsTargets().forUnits(["hitech"]);
    expect(t.targets.advip).toBe(50);
    expect(t.targets.compliance).toBe(80);
    expect(t.targets.opip).toBeNull();
    expect(t.bands).toEqual({ on: 1, watch: 0.9 });
    expect(t.approved).toBe(true);
  });
  it("gives no target when it is not approved", async () => {
    await seedSettings({ ADVISED_TO_IP_TARGET: 0.5 }, false);
    const t = await settingsTargets().forUnits(["hitech", "banjara"]);
    expect(t.targets.advip).toBeNull();
  });
  it("pools a target only when every unit shares it", async () => {
    await seedSettings(
      { ADVISED_TO_IP_TARGET: { hitech: 0.5, banjara: 0.4, group: 0.5 } },
      true,
    );
    const src = settingsTargets();
    expect((await src.forUnits(["hitech", "nampally"])).targets.advip).toBe(50);
    expect(
      (await src.forUnits(["hitech", "banjara"])).targets.advip,
    ).toBeNull();
    expect(shared([]).targets.advip).toBeNull();
  });
});
