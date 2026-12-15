import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  figureCache,
  forgetStamp,
  snapshotStamp,
  statementKey,
  type FigureStore,
  type StoreItem,
} from "../src/octa/data/figure-cache.js";
import {
  firstLook,
  PAYOR_RELEASED,
  runWarm,
  WARM_WORKERS,
  warmPlan,
  warmPlanByScope,
  warmTiming,
  type WarmTask,
} from "../src/octa/data/figure-warm.js";
import { deps } from "../src/octa/platform/store.js";
import { UNITS } from "../src/octa/units.js";

/**
 * Lane perf (2026-12-07): the warm job reads its plan with several readers and in landing-page order,
 * the browser fetches its files and settings together, and a Command Center whose Overview read ran out
 * of time says it is still loading. None of it may change a figure: same rows in, same entries out.
 */
const h = vi.hoisted(() => ({
  query: (async () => []) as (
    sql: string,
    values: unknown[],
  ) => Promise<Record<string, unknown>[]>,
}));
vi.mock("../src/redshift-source.js", () => ({
  withRedshift: (work: (q: typeof h.query) => Promise<unknown>) =>
    work((sql, values) => h.query(sql, values)),
}));
vi.mock("../src/redshift.js", () => ({
  loadRedshiftCredentials: () => {
    throw new Error("live data forbidden");
  },
}));

const NOW = new Date("2026-12-07T07:00:00Z");
const key = (t: WarmTask) =>
  JSON.stringify([
    t.name,
    t.filter,
    t.section ?? null,
    t.metrics ?? null,
    t.list ?? null,
  ]);
const many = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    slmName: `SLM ${i}`,
    unitKeys: [UNITS[i % UNITS.length]!.key],
  }));

describe("warm plan: the same tasks, landing pages first", () => {
  const sets = [UNITS.slice(0, 4).map((u) => u.key)];
  const plan = warmPlan(NOW, sets, many(5), []);
  const plain = warmPlanByScope(NOW, sets, many(5), []);
  const from = "2026-12-01";

  it("holds exactly the tasks it held before, only reordered", () => {
    expect(plan).toHaveLength(plain.length);
    expect(plan.map(key).sort()).toEqual(plain.map(key).sort());
  });

  it("puts every rank before the next, keeping the old order within a rank", () => {
    const ranks = plan.map((t) => firstLook(t, from));
    for (let i = 1; i < ranks.length; i++)
      expect(ranks[i]!).toBeGreaterThanOrEqual(ranks[i - 1]!);
    for (const rank of [0, 1, 2] as const) {
      const mine = plan.filter((t) => firstLook(t, from) === rank);
      const before = plain.filter((t) => firstLook(t, from) === rank);
      expect(mine).toEqual(before);
    }
  });

  it("reads every unit list's landing page (hero cards, Overview, Compliance) first", () => {
    const lists = new Set(
      plain
        .filter(
          (t) =>
            t.filter.payor === "All" &&
            !t.filter.slmScope &&
            !t.list &&
            // Banjara alone reads only Compliance (its own OPD by doctor), as before.
            !t.name.startsWith("banjara-own"),
        )
        .map((t) => t.filter.unitKeys.join()),
    );
    const firstRank = plan.filter((t) => firstLook(t, from) === 0);
    for (const list of lists) {
      // Last month's turn and a split pair's members are not landing reads.
      if (
        !plan.some(
          (t) =>
            t.filter.unitKeys.join() === list &&
            t.filter.from === from &&
            !t.filter.split &&
            !t.filter.specialty &&
            !t.filter.slmScope &&
            !t.name.startsWith("banjara-own") &&
            t.filter.payor === "All",
        )
      )
        continue;
      const own = firstRank.filter(
        (t) =>
          t.filter.unitKeys.join() === list &&
          !t.filter.slmScope &&
          !t.name.startsWith("banjara-own"),
      );
      expect(own.map((t) => t.section ?? t.metrics?.part).sort()).toEqual(
        ["compliance", "core", "overview"].sort(),
      );
    }
    // An SLM lands on its own page.
    expect(
      firstRank
        .filter((t) => t.filter.slmScope === "SLM 0")
        .map((t) => t.section ?? t.metrics?.part),
    ).toEqual(["core", "slm"]);
    // Nothing of last month, another payor, a specialty or the OP base in the first rank.
    for (const t of firstRank) {
      expect(t.filter.from).toBe(from);
      expect(t.filter.payor).toBe("All");
      expect(t.filter.base).toBe("advised");
      expect(t.filter.specialty).toBeUndefined();
    }
    // Fewer than a fifth of the plan: one reader reaches it in the first minutes of a run.
    expect(firstRank.length).toBeLessThan(plan.length / 5);
  });

  // Owner 2026-12-08: payor reads are not warmed while the page and filter are hidden (PAYOR_RELEASED).
  it.skipIf(!PAYOR_RELEASED)(
    "reads the group's landing page with CTI and Non-CTI next, each hospital's later",
    () => {
      const payor = plan.filter(
        (t) => t.filter.payor !== "All" && firstLook(t, from) === 1,
      );
      expect(new Set(payor.map((t) => t.filter.payor))).toEqual(
        new Set(["CTI", "Non-CTI"]),
      );
      for (const t of payor) {
        expect(t.filter.unitKeys).toHaveLength(UNITS.length);
        expect(t.section ?? t.metrics?.part).toMatch(
          /^(core|overview|compliance)$/,
        );
      }
      const firstHospitalCti = plan.findIndex(
        (t) => t.filter.payor === "CTI" && t.filter.unitKeys.length <= 2,
      );
      expect(firstHospitalCti).toBeGreaterThan(plan.indexOf(payor.at(-1)!));
    },
  );
});

/** In-memory figure store and a synthetic, slow-ish warehouse: rows follow from the statement alone. */
let items: Map<string, StoreItem>;
const memoryStore: FigureStore = {
  async get(pk) {
    return items.get(pk);
  },
  async put(item) {
    items.set(item.pk, item);
  },
};
const sent: string[] = [];
let inFlight = 0;
let mostInFlight = 0;
const hash = (text: string) => {
  let n = 7;
  for (const c of text) n = (n * 31 + c.charCodeAt(0)) % 100_003;
  return n;
};
h.query = async (sql, values) => {
  sent.push(JSON.stringify([sql, values]));
  inFlight++;
  mostInFlight = Math.max(mostInFlight, inFlight);
  try {
    // Uneven delays, so readers overtake one another.
    await new Promise((resolve) =>
      setTimeout(resolve, hash(sql + JSON.stringify(values)) % 3),
    );
    if (sql.includes("pg_class") || sql.includes("pg_proc"))
      return sql.includes("captured_leads_summary") ? [{ present: 1 }] : [];
    if (sql.includes("MAX(refreshed_at)"))
      return [{ refreshed_at: "2026-12-07T06:40:00Z" }];
    // Aggregates the pages tolerate: nothing for most statements, a count for the rest.
    return hash(sql) % 2 ? [] : [{ n: hash(sql + JSON.stringify(values)) }];
  } finally {
    inFlight--;
  }
};
const originalDeps = { ...deps };
const originalStore = figureCache.store;
beforeEach(() => {
  items = new Map();
  sent.length = 0;
  inFlight = 0;
  mostInFlight = 0;
  forgetStamp();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  figureCache.store = () => memoryStore;
  deps.tables = { config: "test-config", auth: "test-auth" };
  deps.db = {
    get: async () => undefined,
    query: async () => ({ items: [] }),
    transact: async () => true,
    delete: async () => undefined,
    bump: async () => true,
  };
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  Object.assign(deps, originalDeps);
  figureCache.store = originalStore;
  warmTiming.workers = WARM_WORKERS;
  vi.restoreAllMocks();
});
const entries = () =>
  new Map(
    [...items.values()]
      .filter((item) => item.data)
      .map((item) => [
        item.pk,
        item.parts
          ? gunzipSync(Buffer.from(item.data!)).toString("utf8")
          : Buffer.from(item.data!).toString("base64"),
      ]),
  );

describe("warm run: several readers store exactly what one did", () => {
  it("same entries under the same keys, each statement sent once, reads overlapping", async () => {
    warmTiming.workers = 1;
    const one = await runWarm(NOW);
    const oneEntries = entries();
    const oneSent = [...sent].sort();
    expect(one.stopped).toBe("finished");
    expect(mostInFlight).toBe(1);

    items = new Map();
    sent.length = 0;
    mostInFlight = 0;
    forgetStamp();
    warmTiming.workers = 3;
    const three = await runWarm(NOW);
    expect(three.stopped).toBe("finished");
    expect(mostInFlight).toBeGreaterThan(1);
    expect(mostInFlight).toBeLessThanOrEqual(3);
    expect(three.tasks).toBe(one.tasks);
    expect(three.warmed + three.alreadyWarm).toBe(three.tasks);
    expect(three.notReached).toBe(0);
    // Same keys, same rows: no figure can differ.
    expect(oneEntries.size).toBeGreaterThan(50);
    expect(entries()).toEqual(oneEntries);
    // A statement two readers needed at once went to the cluster once, as with one reader.
    expect([...sent].sort()).toEqual(oneSent);
    expect(three.statements.read).toBe(one.statements.read);
  }, 120_000);

  it("still stops after failures in a row, and counts every task it began", async () => {
    warmTiming.workers = 3;
    const real = h.query;
    const refused: [string, unknown[]][] = [];
    h.query = async (sql, values) => {
      if (
        !sql.includes("pg_class") &&
        !sql.includes("pg_proc") &&
        !sql.includes("MAX(refreshed_at)") &&
        !sql.startsWith("SELECT 'op' feed")
      ) {
        refused.push([sql, values]);
        throw new Error("Query read timeout");
      }
      return real(sql, values);
    };
    try {
      const busy = await runWarm(NOW);
      expect(busy.stopped).toBe("busy");
      expect(busy.failed).toBeGreaterThanOrEqual(3);
      expect(busy.failed).toBeLessThanOrEqual(5);
      expect(busy.warmed + busy.failed + busy.alreadyWarm).toBe(
        busy.tasks - busy.notReached,
      );
      // Nothing failed is stored.
      expect(refused.length).toBeGreaterThan(0);
      const stamp = snapshotStamp();
      for (const [sql, values] of refused)
        expect(items.has(statementKey(stamp, sql, values))).toBe(false);
    } finally {
      h.query = real;
    }
  }, 60_000);
});

const web = (name: string) =>
  readFileSync(
    new URL(`../../web/public/octa/${name}`, import.meta.url),
    "utf8",
  );

describe("browser: files and settings together, not one after another", () => {
  const runtime = web("runtime.js");
  it("preloads the app and the WhatsApp files, in their load order, before reading the figures", () => {
    const boot = runtime.slice(runtime.indexOf("async function boot()"));
    const preload = boot.indexOf('rel: "preload"');
    const figures = boot.indexOf("payload = await refetch();");
    expect(preload).toBeGreaterThan(0);
    expect(preload).toBeLessThan(figures);
    const listed = [...boot.slice(0, preload).matchAll(/"([a-z-]+\.js)"/g)]
      .map((m) => m[1])
      .slice(-7);
    const loaded = [
      "octa-app.js",
      ...[
        ...boot
          .slice(boot.indexOf("const WA_SCRIPTS"))
          .matchAll(/"(wa-[a-z]+\.js)"/g),
      ]
        .map((m) => m[1])
        .slice(0, 6),
    ];
    expect(listed).toEqual(loaded);
    // The scripts themselves still run one after another, app first.
    expect(boot.indexOf('src: base + "/octa/octa-app.js"')).toBeGreaterThan(
      figures,
    );
  });
  it("asks for the five settings at once", () => {
    const app = web("octa-app.js");
    const at = app.indexOf("const settingKeys = [");
    expect(at).toBeGreaterThan(0);
    expect(app.slice(at, at + 1500)).toContain("await Promise.all(");
  });
});

describe("Command Center: an Overview read still filling says so", () => {
  const app = web("octa-app.js");
  const body = (start: string, end: string) =>
    app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
  const ovState = (
    unavailable: Record<string, unknown>,
    filling: boolean,
    overview: unknown = { rates: {} },
  ) =>
    runInNewContext(
      `${body("const OV_READS = {", "function ovState(")}${body("function ovState(key) {", "function ovRetry()")} [ovState("rates"), ovState("specialties")]`,
      {
        P: { overview, meta: { unavailable } },
        window: {
          OCTA: {
            filling: (k: string) => filling && k === "section:overview",
            hasProblem: () => false,
          },
        },
      },
    ) as Record<string, unknown>[];
  it("the whole read out of time under its page key: loading while asked again, never figures", () => {
    const whole = {
      overview: { status: "source_unavailable", reason: "Not available" },
    };
    expect(ovState(whole, true)).toEqual([
      { loading: true },
      { loading: true },
    ]);
    expect(ovState(whole, false)[0]).toEqual({
      reason: "did not load",
      retry: true,
    });
  });
  it("one table out of time: loading while filling, then Retry", () => {
    const one = {
      overviewRates: { status: "source_unavailable", reason: "Not available" },
    };
    expect(ovState(one, true)[0]).toEqual({ loading: true });
    expect(ovState(one, false)[0]).toEqual({
      reason: "did not load",
      retry: true,
    });
  });
  it("a complete answer is ready, as before", () => {
    expect(ovState({}, false, { rates: {}, specialties: {} })).toEqual([
      { ready: true },
      { ready: true },
    ]);
  });
  type Merged = {
    meta: { unavailable: Record<string, unknown> };
    overview?: unknown;
  };
  it("a later answer with tables clears the page key the route set, so the page draws them", () => {
    const runtime = web("runtime.js");
    const fn = runtime.slice(
      runtime.indexOf("  function merge("),
      runtime.indexOf("  // One page's tables, on demand."),
    );
    const target = {
      meta: { unavailable: { overview: { reason: "Not available" } } },
    } as Merged;
    runInNewContext(`${fn}; applySection(target, result)`, {
      target,
      result: {
        section: "overview",
        available: ["overviewRates"],
        unavailable: { overviewSpecialties: "Not available" },
        patch: { overview: { rates: { a: 1 } } },
      },
    });
    expect(target.meta.unavailable.overview).toBeUndefined();
    expect(target.meta.unavailable.overviewSpecialties).toEqual({
      status: "source_unavailable",
      reason: "Not available",
    });
    expect(target.overview).toEqual({ rates: { a: 1 } });
    // An answer with nothing in it leaves the mark.
    const failed = {
      meta: { unavailable: { overview: { reason: "Not available" } } },
    } as Merged;
    runInNewContext(`${fn}; applySection(target, result)`, {
      target: failed,
      result: {
        section: "overview",
        available: [],
        unavailable: { overview: "Not available" },
        patch: {},
      },
    });
    expect(failed.meta.unavailable.overview).toEqual({
      status: "source_unavailable",
      reason: "Not available",
    });
  });
  it("a background fill of the Overview redraws the level on screen", () => {
    const runtime = web("runtime.js");
    expect(runtime).toContain(
      '(view === "overview" && HOME_VIEWS.includes(activeView()))',
    );
    const fill = runtime.slice(
      runtime.indexOf("fillUntil({\n            alive,"),
      runtime.indexOf(
        "    if (activeView() === view)\n      await window.OCTA_RENDER(payload, { view }).catch(fail);\n  }",
      ),
    );
    expect(fill.match(/showsSection\(view\)/g)).toHaveLength(2);
  });
});
