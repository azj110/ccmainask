import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);

// Minimal DOM: only what runtime.js touches. Text-only, no layout.
type Node = {
  tag: string;
  id: string;
  textContent: string;
  children: Node[];
  dataset: Record<string, string>;
  style: Record<string, string>;
  hidden: boolean;
  className: string;
  disabled: boolean;
  onclick?: () => unknown;
  append(...c: Node[]): void;
  prepend(...c: Node[]): void;
  setAttribute(): void;
  getAttribute(): string | null;
  querySelectorAll(selector: string): Node[];
  querySelector(selector: string): Node | null;
  addEventListener(): void;
  removeEventListener(): void;
  replaceChildren(...c: Node[]): void;
  showModal(): void;
  close(): void;
  remove(): void;
  isConnected: boolean;
};
const allText = (n: Node): string =>
  [n.textContent, ...n.children.map(allText)].join(" ");
function makeDom(navViews: string[]) {
  const make = (tag: string): Node => {
    const n: Node = {
      tag,
      id: "",
      textContent: "",
      children: [],
      dataset: {},
      style: {},
      hidden: false,
      className: "",
      disabled: false,
      isConnected: true,
      append(...c) {
        this.children.push(...c);
      },
      prepend(...c) {
        this.children.unshift(...c);
      },
      setAttribute() {},
      getAttribute: () => null,
      querySelectorAll: (selector) => (selector === ".nav-btn" ? nav : []),
      querySelector: () => null,
      addEventListener() {},
      removeEventListener() {},
      replaceChildren(...c) {
        this.children = c;
      },
      showModal() {},
      close() {},
      remove() {},
    };
    return n;
  };
  const nav = navViews.map((view) => {
    const b = make("button");
    b.dataset.view = view;
    return b;
  });
  const page = make("main");
  const body = make("body");
  const views = new Map<string, Node>();
  const document = {
    body,
    createElement: make,
    querySelector: (selector: string) => (selector === ".page" ? page : null),
    querySelectorAll: (selector: string) =>
      selector === ".nav-btn" ? nav : [...views.values()],
    getElementById: (id: string) => {
      if (id === "octa-dialog")
        return (
          [...body.children].reverse().find((c) => c.tag === "dialog") ?? null
        );
      if (id === "view-doctor") {
        if (!views.has(id)) views.set(id, make("section"));
        return views.get(id)!;
      }
      return null;
    },
    addEventListener: (type: string, fn: () => void) => {
      if (type === "octa:rendered") listeners.push(fn);
    },
  };
  const listeners: (() => void)[] = [];
  return { document, page, body, nav, make, views, listeners };
}

const units = [
  { key: "hitech", label: "Hitech City" },
  { key: "nampally", label: "Nampally" },
];
const payload = (over: Record<string, unknown> = {}) => ({
  meta: { schemaVersion: "v21.1", sourceStatus: "partial", detail: "core" },
  scope: {
    units: [{ name: "Hitech City", unitId: "hitech" }],
    homeUnit: "Hitech City",
  },
  db: { compliance: {} },
  units: {},
  ...over,
});
type Options = {
  role: string;
  pages: string[];
  landing: string;
  tabRow: boolean;
  fetch?: (path: string) => { status?: number; body: unknown } | undefined;
  expectRender?: boolean;
  slowSection?: Promise<void>;
  /** How often a read that ran out of time is asked again (runtime.js fillUntil); none by default. */
  fillTries?: number;
};
async function boot({
  role,
  pages,
  landing,
  tabRow,
  fetch: custom,
  expectRender = true,
  slowSection,
  fillTries = 0,
}: Options) {
  const dom = makeDom([
    "command",
    "compliance",
    "conversion",
    "advised",
    "pipeline",
    "slm",
    "reports",
    "settings",
  ]);
  const calls: string[] = [];
  const rendered: {
    view?: string;
    persona?: string;
    detail?: string;
    depts?: unknown;
    payload?: Record<string, unknown>;
  }[] = [];
  const context = createContext({
    document: dom.document,
    console,
    URLSearchParams,
    AbortController,
    DOMException,
    CustomEvent: class {},
    setTimeout,
    addEventListener() {},
    location: { reload() {} },
    // The runtime's one quiet retry of a failed read, without its 3 s wait.
    OCTA_RETRY_MS: 0,
    OCTA_FILL_TRIES: fillTries,
    OCTA_FILL_MS: 0,
  }) as Record<string, unknown>;
  context.window = context;
  context.fetch = async (path: string) => {
    calls.push(path);
    const hit = custom?.(path);
    const respond = (status: number, body: unknown) => ({
      ok: status < 400,
      status,
      json: async () => body,
    });
    if (hit) return respond(hit.status ?? 200, hit.body);
    if (path.endsWith("/auth/session"))
      return respond(200, { principal: { userId: "synthetic" } });
    if (path.endsWith("/api/octa/me"))
      return respond(200, {
        pages,
        landing,
        tabRow,
        units,
        clusters: [],
        displayName: "Synthetic",
        profile: { role, patientDetail: true, exportAndEmail: true },
      });
    if (path.includes("/payload?")) return respond(200, payload());
    if (path.includes("/section/")) await slowSection;
    if (path.includes("/section/"))
      return respond(200, {
        section: "x",
        status: "available",
        patch: { db: { compliance: { depts: [["Synthetic", 1, 1]] } } },
        available: ["complianceDepartments"],
        unavailable: {},
      });
    return respond(200, {
      status: "available",
      columns: [{ key: "uhid", label: "UHID" }],
      rows: [],
      page: 1,
      pageSize: 100,
      hasMore: false,
    });
  };
  let current = "";
  const go = vi.fn((view: string) => {
    current = view;
  });
  dom.body.append = function (...nodes: Node[]) {
    this.children.push(...nodes);
    for (const node of nodes)
      if (node.tag === "script") {
        context.OCTA_RENDER = Object.assign(
          async (
            p: {
              meta: { detail?: string };
              db?: { compliance?: { depts?: unknown } };
            },
            options: {
              view?: string;
              persona?: string;
              render?: boolean;
            },
          ) => {
            rendered.push({
              view: options.view,
              persona: options.persona,
              detail: p.meta.detail,
              depts: p.db?.compliance?.depts,
              payload: JSON.parse(JSON.stringify(p)),
            });
            if (options.render !== false && options.view)
              (context.go as (v: string) => void)(options.view);
            dom.listeners.forEach((fn) => fn());
          },
          {
            filters: () => ({ unit: "Hitech City", basis: "adv" }),
            currentView: () => current,
            selectView() {},
            actionFilters: () => ({}),
          },
        );
        context.go = go;
        context.navTo = go;
        context.OCTA_APP_LOADED = true;
        (node as unknown as { onload: () => void }).onload();
      }
  };
  runInContext(script, context, { filename: "runtime.js" });
  if (expectRender)
    await vi.waitFor(() => expect(rendered.length).toBeGreaterThan(0));
  return { ...dom, context, calls, rendered, go };
}

describe("role landing (item 1)", () => {
  const cases = [
    ["cxo", "group", "group", true],
    ["cluster-head", "cluster", "cluster", true],
    ["unit-head", "command", "unit", true],
  ] as const;
  it.each(cases)("%s lands on %s", async (role, view, persona) => {
    const ui = await boot({
      role,
      pages: ["command-center", "compliance", "reports", "doctor"],
      landing: "command-center",
      tabRow: false,
    });
    expect(ui.rendered[0]).toMatchObject({ view, persona });
  });
  it("gives leadership no tab row; Reports moves to the user menu", async () => {
    const ui = await boot({
      role: "cxo",
      pages: ["command-center", "compliance", "reports", "doctor"],
      landing: "command-center",
      tabRow: false,
    });
    const visible = ui.nav.filter((b) => !b.hidden).map((b) => b.dataset.view);
    expect(visible).toEqual([]);
  });
  it("keeps the operational row and compliance landing", async () => {
    const ui = await boot({
      role: "unit-user",
      pages: ["compliance", "conversion", "reports", "doctor"],
      landing: "compliance",
      tabRow: true,
    });
    expect(ui.rendered[0]).toMatchObject({
      view: "compliance",
      persona: "unit",
    });
    expect(ui.nav.filter((b) => !b.hidden).map((b) => b.dataset.view)).toEqual([
      "compliance",
      "conversion",
      "reports",
    ]);
  });
  it("lets ticks narrow leadership: no command-center means no group or cluster", async () => {
    const ui = await boot({
      role: "cxo",
      pages: ["compliance"],
      landing: "compliance",
      tabRow: false,
    });
    expect(ui.rendered[0]).toMatchObject({ view: "compliance" });
    (ui.context.go as (v: string) => void)("group");
    expect(ui.go.mock.calls.map((c) => c[0])).not.toContain("group");
  });
  it("lets admin reach Group and Cluster while still landing on Settings", async () => {
    const ui = await boot({
      role: "admin",
      pages: ["command-center", "settings"],
      landing: "settings",
      tabRow: true,
    });
    expect(ui.rendered[0]).toMatchObject({ view: "settings" });
    const go = ui.context.go as (v: string) => void;
    go("group");
    go("cluster");
    expect(ui.go.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining(["group", "cluster"]),
    );
  });
});

describe("load order and degraded boot (items 8, 9)", () => {
  const leader = {
    role: "cxo",
    pages: ["command-center", "compliance", "reports", "settings"],
    landing: "command-center",
    tabRow: false,
  };
  const late = [
    { detail: "service" },
    { detail: "history", part: "leads" },
    { detail: "history", part: "headline" },
  ];
  const core = () =>
    payload({
      meta: {
        schemaVersion: "v21.1",
        sourceStatus: "partial",
        detail: "core",
        late,
        freshness: ["Billing last landed 31 Oct 2026."],
      },
      cmdKpis: [
        { key: "compliance", currentValue: 55, series: [null] },
        { key: "opip", currentValue: 12, series: [null] },
        { key: "ct", currentValue: null, reason: "Loading…", series: [null] },
      ],
    });
  const answer = (over: Record<string, unknown>) => ({
    body: {
      schemaVersion: "v21.1",
      status: "available",
      home: {},
      scorecards: [],
      services: {},
      patch: {},
      available: [],
      unavailable: {},
      ...over,
    },
  });
  const cards = (ui: { rendered: { payload?: Record<string, unknown> }[] }) =>
    Object.fromEntries(
      (
        ui.rendered.at(-1)!.payload!.cmdKpis as {
          key: string;
          currentValue: number | null;
          series: unknown[];
          reason?: string;
        }[]
      ).map((c) => [c.key, c]),
    );
  const lateFetch =
    (fail: (path: string) => boolean = () => false) =>
    (path: string) =>
      !path.includes("/payload?")
        ? undefined
        : path.includes("detail=core")
          ? { body: core() }
          : fail(path)
            ? { status: 504, body: {} }
            : path.includes("detail=service")
              ? answer({
                  home: {
                    ct: { currentValue: 40, status: "available", reason: null },
                  },
                })
              : path.includes("part=leads")
                ? answer({
                    home: { compliance: { series: [50], previousValue: 48 } },
                    available: ["trends"],
                  })
                : answer({ home: { opip: { series: [11] } } });
  it("reads the late parts one at a time, after paint, in order", async () => {
    const ui = await boot({ ...leader, fetch: lateFetch() });
    await vi.waitFor(() => expect(cards(ui).opip!.series).toEqual([11]));
    const reads = ui.calls.filter((c) => c.includes("/payload?"));
    expect(reads[0]).toContain("detail=core");
    expect(reads[1]).toContain("detail=service");
    expect(reads[2]).toContain("part=leads");
    expect(reads[3]).toContain("part=headline");
    expect(reads).toHaveLength(4);
    expect(reads.some((c) => c.includes("detail=full"))).toBe(false);
  });
  it("merges only what each part owns and keeps the current figures", async () => {
    const ui = await boot({ ...leader, fetch: lateFetch() });
    await vi.waitFor(() => expect(cards(ui).opip!.series).toEqual([11]));
    const now = cards(ui);
    expect(now.compliance!.currentValue).toBe(55);
    expect(now.compliance!.series).toEqual([50]);
    expect(now.opip!.currentValue).toBe(12);
    expect(now.ct!.currentValue).toBe(40);
  });
  it("a failed history part leaves the figures, says so plainly, and the others still arrive", async () => {
    const ui = await boot({
      ...leader,
      fetch: lateFetch((path) => path.includes("part=leads")),
    });
    await vi.waitFor(() =>
      expect(ui.page.children[0]!.textContent).toContain(
        "Trend history: not available",
      ),
    );
    const now = cards(ui);
    expect(now.compliance!.currentValue).toBe(55);
    expect(now.compliance!.series).toEqual([null]);
    expect(now.opip!.series).toEqual([11]);
  });
  it("Retry refetches only what failed", async () => {
    let broken = true;
    const ui = await boot({
      ...leader,
      fetch: lateFetch((path) => broken && path.includes("part=leads")),
    });
    await vi.waitFor(() =>
      expect(ui.page.children[0]!.children).toHaveLength(1),
    );
    const button = ui.page.children[0]!.children[0]!;
    expect(button.textContent).toBe("Retry");
    broken = false;
    const before = ui.calls.length;
    await button.onclick!();
    expect(ui.calls.slice(before)).toHaveLength(1);
    expect(ui.calls.at(-1)).toContain("part=leads");
    expect(cards(ui).compliance!.series).toEqual([50]);
    expect(ui.page.children[0]!.textContent).toBe("");
  });
  it("fills a Month-on-month row from its own read and leaves the others", async () => {
    const rows = () => [
      ["Capture", [1], "pct"],
      ["To LAB", [null], "pct"],
    ];
    const ui = await boot({
      ...leader,
      fetch: (path) => {
        if (path.includes("detail=core")) {
          const body = core() as unknown as {
            units: Record<string, unknown>;
          };
          body.units.Hitech = { momRows: { LAB: rows() } };
          return { body };
        }
        if (path.includes("detail=service"))
          return answer({
            scorecards: [
              {
                scope: "units",
                name: "Hitech",
                cards: {},
                patch: {},
                mom: { LAB: { 1: [12] } },
              },
            ],
          });
        return lateFetch()(path);
      },
    });
    await vi.waitFor(() => expect(cards(ui).opip!.series).toEqual([11]));
    const units = ui.rendered.at(-1)!.payload!.units as Record<
      string,
      { momRows: { LAB: unknown[][] } }
    >;
    expect(units.Hitech!.momRows.LAB[1]![1]).toEqual([12]);
    expect(units.Hitech!.momRows.LAB[0]![1]).toEqual([1]);
  });
  it("marks the late flow settled only once every history part landed", async () => {
    const done = await boot({ ...leader, fetch: lateFetch() });
    await vi.waitFor(() =>
      expect(
        (done.rendered.at(-1)!.payload as { meta: { lateSettled?: boolean } })
          .meta.lateSettled,
      ).toBe(true),
    );
    const broken = await boot({
      ...leader,
      fetch: lateFetch((path) => path.includes("part=leads")),
    });
    await vi.waitFor(() =>
      expect(broken.page.children[0]!.textContent).toContain("Trend history"),
    );
    expect(
      (broken.rendered.at(-1)!.payload as { meta: { lateSettled?: boolean } })
        .meta.lateSettled,
    ).toBe(false);
  });
  it("styles Retry as a v21 action", async () => {
    const ui = await boot({
      ...leader,
      fetch: lateFetch((path) => path.includes("part=leads")),
    });
    await vi.waitFor(() =>
      expect(ui.page.children[0]!.children).toHaveLength(1),
    );
    expect(ui.page.children[0]!.children[0]!.className).toBe("mx-action");
  });
  it("a failed service read stops saying Loading", async () => {
    const ui = await boot({
      ...leader,
      fetch: lateFetch((path) => path.includes("detail=service")),
    });
    await vi.waitFor(() =>
      expect(ui.page.children[0]!.textContent).toContain(
        "Lab figures: not available",
      ),
    );
    expect(cards(ui).ct!.reason).toBe("Not available");
    expect(cards(ui).compliance!.currentValue).toBe(55);
  });
  it("ignores an answer that says its source was unavailable", async () => {
    const ui = await boot({
      ...leader,
      fetch: (path) =>
        path.includes("detail=core")
          ? { body: core() }
          : path.includes("part=leads")
            ? {
                body: {
                  status: "source_unavailable",
                  home: { compliance: { currentValue: null, series: [] } },
                },
              }
            : lateFetch()(path),
    });
    await vi.waitFor(() =>
      expect(ui.page.children[0]!.textContent).toMatch(/Trend history/),
    );
    expect(cards(ui).compliance!.currentValue).toBe(55);
    expect(cards(ui).compliance!.series).toEqual([null]);
  });
  it("shows no data line above the page (review 2026-11-25)", async () => {
    const ui = await boot({ ...leader, fetch: lateFetch() });
    expect(ui.page.children).toHaveLength(1);
    expect(ui.page.children[0]!.textContent).not.toContain("Billing last");
  });
  it("still boots, including Settings, when the payload request fails outright", async () => {
    const ui = await boot({
      role: "admin",
      pages: ["command-center", "settings"],
      landing: "settings",
      tabRow: true,
      fetch: (path) =>
        path.includes("detail=core")
          ? { status: 504, body: {} }
          : path.includes("detail=shell")
            ? {
                body: payload({
                  meta: {
                    schemaVersion: "v21.1",
                    sourceStatus: "source_unavailable",
                    detail: "shell",
                  },
                }),
              }
            : undefined,
    });
    expect(ui.rendered[0]).toMatchObject({ view: "settings", detail: "shell" });
    expect(ui.page.children[0]!.textContent).toContain("Not available");
    expect(ui.page.children[0]!.children[0]!.textContent).toBe("Retry");
    expect(ui.go.mock.calls.map((c) => c[0])).toContain("settings");
  });
  it("shows the plain failure only when even the shell cannot load", async () => {
    const ui = await boot({
      ...leader,
      expectRender: false,
      fetch: (path) =>
        path.includes("/payload?") ? { status: 504, body: {} } : undefined,
    });
    await vi.waitFor(() =>
      expect(ui.page.children[0]!.textContent).toContain(
        "The figures couldn't be loaded.",
      ),
    );
    // QA UI-11: the status code stays on the error, never on the screen.
    expect(ui.page.children[0]!.textContent).not.toContain("504");
    // The core read, its one quiet retry, then the shell.
    expect(ui.calls.filter((c) => c.includes("/payload?"))).toHaveLength(3);
    expect(ui.rendered).toHaveLength(0);
  });
  it.each([401, 403])("does not degrade past a %i", async (status) => {
    const ui = await boot({
      ...leader,
      expectRender: false,
      fetch: (path) =>
        path.includes("/payload?") ? { status, body: {} } : undefined,
    });
    await vi.waitFor(() =>
      expect(ui.calls.some((c) => c.includes("detail=core"))).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(ui.calls.filter((c) => c.includes("/payload?"))).toHaveLength(1);
    expect(ui.rendered).toHaveLength(0);
  });
  it("loads a page's tables on arrival, once, and re-renders it", async () => {
    const ui = await boot({
      ...leader,
      fetch: (path) =>
        path.includes("detail=full") ? { status: 504, body: {} } : undefined,
    });
    const go = ui.context.go as (v: string) => void;
    go("compliance");
    await vi.waitFor(() =>
      expect(ui.rendered.at(-1)).toMatchObject({
        view: "compliance",
        depts: [["Synthetic", 1, 1]],
      }),
    );
    const section = ui.calls.filter((c) => c.includes("/section/compliance?"));
    expect(section).toHaveLength(1);
    go("compliance");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(
      ui.calls.filter((c) => c.includes("/section/compliance?")),
    ).toHaveLength(1);
  });
  it("sends no empty period and no hidden case mix on a page's table read", async () => {
    const ui = await boot({
      ...leader,
      fetch: (path) =>
        path.includes("detail=full") ? { status: 504, body: {} } : undefined,
    });
    (ui.context.OCTA_RENDER as { filters: () => object }).filters = () => ({
      unit: "Hitech City",
      basis: "adv",
      period: "",
      casemix: "Surgical",
    });
    (ui.context.go as (v: string) => void)("compliance");
    await vi.waitFor(() =>
      expect(ui.calls.some((c) => c.includes("/section/compliance?"))).toBe(
        true,
      ),
    );
    const read = ui.calls.find((c) => c.includes("/section/compliance?"))!;
    expect(read).not.toContain("period=");
    expect(read).toContain("casemix=All");
  });
  it("keeps a table that arrives while a late part merges", async () => {
    let releaseSection = () => {};
    const held = new Promise<void>((resolve) => {
      releaseSection = resolve;
    });
    const ui = await boot({
      role: "unit-user",
      pages: ["compliance"],
      landing: "compliance",
      tabRow: true,
      slowSection: held,
      fetch: lateFetch(),
    });
    await vi.waitFor(() => expect(cards(ui).opip!.series).toEqual([11]));
    releaseSection();
    await vi.waitFor(() =>
      expect(ui.rendered.at(-1)).toMatchObject({
        depts: [["Synthetic", 1, 1]],
      }),
    );
    expect(cards(ui).opip!.series).toEqual([11]);
  });
  it("marks a failed section and keeps the page", async () => {
    const ui = await boot({
      ...leader,
      fetch: (path) =>
        path.includes("/section/")
          ? { status: 503, body: {} }
          : path.includes("detail=full")
            ? { status: 504, body: {} }
            : undefined,
    });
    const go = ui.context.go as (v: string) => void;
    go("compliance");
    await vi.waitFor(() =>
      expect(ui.rendered.at(-1)).toMatchObject({ view: "compliance" }),
    );
    expect(ui.go.mock.calls.map((c) => c[0])).toContain("compliance");
  });
  it("offers Retry for a failed section, asks once until pressed, then refetches it", async () => {
    let broken = true;
    const ui = await boot({
      ...leader,
      fetch: (path) =>
        broken && path.includes("/section/")
          ? { status: 503, body: {} }
          : undefined,
    });
    const go = ui.context.go as (v: string) => void;
    go("compliance");
    await vi.waitFor(() =>
      expect(ui.page.children[0]!.textContent).toContain(
        "Compliance tables didn't load.",
      ),
    );
    const button = ui.page.children[0]!.children[0]!;
    expect(button.textContent).toBe("Retry");
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The first read and its one quiet retry; then nothing until Retry is pressed.
    expect(
      ui.calls.filter((c) => c.includes("/section/compliance?")),
    ).toHaveLength(2);
    broken = false;
    await button.onclick!();
    await vi.waitFor(() =>
      expect(ui.rendered.at(-1)).toMatchObject({
        depts: [["Synthetic", 1, 1]],
      }),
    );
    expect(
      ui.calls.filter((c) => c.includes("/section/compliance?")).length,
    ).toBeGreaterThanOrEqual(2);
    expect(ui.page.children[0]!.textContent).toBe("");
  });
  it("retries a section once when a statement ran out of time, and keeps the fuller answer", async () => {
    let reads = 0;
    const ui = await boot({
      ...leader,
      fetch: (path) => {
        if (!path.includes("/section/")) return undefined;
        reads++;
        return reads === 1
          ? {
              body: {
                status: "partial",
                patch: {},
                available: [],
                unavailable: { complianceDepartments: "Not available" },
              },
            }
          : undefined;
      },
    });
    (ui.context.go as (v: string) => void)("compliance");
    await vi.waitFor(() =>
      expect(ui.rendered.at(-1)).toMatchObject({
        depts: [["Synthetic", 1, 1]],
      }),
    );
    expect(
      ui.calls.filter((c) => c.includes("/section/compliance?")),
    ).toHaveLength(2);
    // The second answer was complete, so no Retry is left on the page.
    expect(ui.page.children[0]!.children).toHaveLength(0);
  });
  // Review 2026-12-03: figures that ran out of time are read in the background (backfill.ts), so the
  // page keeps asking, with its loader up, until they are in; only then would it say they didn't load.
  it("keeps asking for a page's tables that ran out of time until they are in, loader up meanwhile", async () => {
    let reads = 0;
    const ui = await boot({
      ...leader,
      fillTries: 5,
      fetch: (path) => {
        if (!path.includes("/section/")) return undefined;
        reads++;
        return reads <= 3
          ? {
              body: {
                status: "partial",
                patch: {},
                available: [],
                unavailable: { complianceDepartments: "Not available" },
              },
            }
          : undefined;
      },
    });
    (ui.context.go as (v: string) => void)("compliance");
    await vi.waitFor(() =>
      expect(ui.rendered.at(-1)).toMatchObject({
        depts: [["Synthetic", 1, 1]],
      }),
    );
    expect(
      ui.calls.filter((c) => c.includes("/section/compliance?")),
    ).toHaveLength(4);
    expect(ui.page.children[0]!.textContent).toBe("");
    const pill = ui.document.getElementById("octa-loading-pill");
    if (pill) await vi.waitFor(() => expect(pill.hidden).toBe(true));
  });
  it("says a page's tables didn't load only after asking again has run out", async () => {
    const ui = await boot({
      ...leader,
      fillTries: 2,
      fetch: (path) =>
        path.includes("/section/")
          ? {
              body: {
                status: "partial",
                patch: {},
                available: [],
                unavailable: { complianceDepartments: "Not available" },
              },
            }
          : undefined,
    });
    (ui.context.go as (v: string) => void)("compliance");
    await vi.waitFor(() =>
      expect(ui.page.children[0]!.textContent).toContain(
        "Compliance tables didn't load.",
      ),
    );
    // First read, its quick retry, then two more asks.
    expect(
      ui.calls.filter((c) => c.includes("/section/compliance?")),
    ).toHaveLength(4);
  });
  it("asks again for headline figures that ran out of time and redraws on the fuller answer", async () => {
    let cores = 0;
    const ui = await boot({
      ...leader,
      fillTries: 5,
      fetch: (path) => {
        if (!path.includes("detail=core")) return undefined;
        cores++;
        return {
          body: payload({
            meta: {
              schemaVersion: "v21.1",
              sourceStatus: "partial",
              detail: "core",
              ...(cores === 1 ? { incomplete: 2 } : {}),
            },
            cmdKpis: [
              { key: "compliance", currentValue: cores === 1 ? null : 61 },
            ],
          }),
        };
      },
    });
    await vi.waitFor(() =>
      expect(
        (ui.rendered.at(-1)!.payload!.cmdKpis as { currentValue: number }[])[0]!
          .currentValue,
      ).toBe(61),
    );
    expect(cores).toBe(2);
  });
  it("asks again for a trend part that ran out of time before saying it is not available", async () => {
    let leads = 0;
    const ui = await boot({
      ...leader,
      fillTries: 5,
      fetch: lateFetch((path) => path.includes("part=leads") && ++leads <= 3),
    });
    await vi.waitFor(() => expect(cards(ui).compliance!.series).toEqual([50]));
    expect(ui.page.children[0]!.textContent).not.toContain("Trend history");
  });
  it("does not offer Retry for a table nobody can load yet", async () => {
    const ui = await boot({
      ...leader,
      fetch: (path) =>
        path.includes("/section/")
          ? {
              body: {
                status: "partial",
                patch: {},
                available: [],
                unavailable: { focus: "No approved target" },
              },
            }
          : undefined,
    });
    (ui.context.go as (v: string) => void)("compliance");
    await vi.waitFor(() =>
      expect(ui.calls.some((c) => c.includes("/section/compliance?"))).toBe(
        true,
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(ui.page.children[0]!.children).toHaveLength(0);
  });
});

// Owner decision 2026-12-03: a combined unit asks for itself, or for the member its sub-filter picks.
describe("combined units", () => {
  const groups = [
    {
      key: "banjara-hills",
      label: "Banjara Hills",
      split: true,
      members: [
        { key: "banjara", label: "Banjara Hills (IP)" },
        { key: "copc", label: "COPC" },
      ],
    },
    {
      key: "vizag",
      label: "Vizag",
      members: [
        { key: "vizag-healthcity", label: "Health City" },
        { key: "vizag-ramnagar", label: "Ramnagar" },
      ],
    },
  ];
  const me = (path: string) =>
    path.endsWith("/api/octa/me")
      ? {
          body: {
            pages: ["command-center", "compliance"],
            landing: "command-center",
            tabRow: false,
            units: [
              { key: "hitech", label: "Hitech City" },
              { key: "banjara", label: "Banjara Hills" },
              { key: "copc", label: "COPC Banjara" },
              { key: "vizag-healthcity", label: "Vizag Health City" },
              { key: "vizag-ramnagar", label: "Vizag Ramnagar" },
            ],
            unitGroups: groups,
            clusters: [],
            displayName: "Synthetic",
            profile: { role: "cxo", patientDetail: true, exportAndEmail: true },
          },
        }
      : undefined;
  it("sends Both as the pair (Banjara as itself) and a member with its pair", async () => {
    const ui = await boot({
      role: "cxo",
      pages: ["command-center", "compliance"],
      landing: "command-center",
      tabRow: false,
      fetch: me,
    });
    const refetch = (
      ui.context.OCTA as { refetch: (f: unknown) => Promise<unknown> }
    ).refetch;
    const last = () =>
      new URLSearchParams(
        ui.calls
          .filter((c) => c.includes("detail=core"))
          .at(-1)!
          .split("?")[1],
      );
    await refetch({ unit: "Banjara Hills" });
    expect(last().get("unit")).toBe("banjara");
    expect(last().has("member")).toBe(false);
    await refetch({ unit: "Banjara Hills", member: "copc" });
    expect(last().get("unit")).toBe("banjara-hills");
    expect(last().get("member")).toBe("copc");
    await refetch({ unit: "Vizag" });
    expect(last().get("unit")).toBe("vizag");
    await refetch({ unit: "Vizag", member: "vizag-ramnagar" });
    expect(last().get("member")).toBe("vizag-ramnagar");
    // A member that is not the pair's is never sent.
    await refetch({ unit: "Vizag", member: "copc" });
    expect(last().get("unit")).toBe("vizag");
    expect(last().has("member")).toBe(false);
  });
});

describe("modal drills (item 6)", () => {
  const start = () =>
    boot({
      role: "unit-head",
      pages: ["command-center", "compliance", "conversion", "pipeline", "slm"],
      landing: "command-center",
      tabRow: false,
    });
  const lastDrill = (calls: string[]) =>
    calls.filter((c) => c.includes("/drill/")).at(-1) ?? "";
  it.each([
    ["reconcile", "recon"],
    ["capnotbilled", "capNotBilled"],
    ["billednotcap", "billedNotCap"],
    ["leadlost", "lost"],
    ["slmcalls", "calls"],
    ["notattempted", "calls"],
    ["slmconv", "converted"],
    ["pipefull", "pipeline"],
    ["movehosp", "lost"],
    ["stalehot", "pipeline"],
  ])("%s requests the %s list", async (key, kind) => {
    const ui = await start();
    await (ui.context.openModal as (k: string) => Promise<void>)(key);
    expect(lastDrill(ui.calls)).toContain("/drill/" + kind + "?");
    expect(ui.page.children[0]!.textContent).not.toMatch(/Selected list/);
  });
  it("oppleak opens the OPP patients the unit has not marked converted", async () => {
    const ui = await start();
    await (ui.context.openModal as (k: string) => Promise<void>)("oppleak");
    expect(
      ui.calls.some(
        (c) =>
          c.includes("/list/opp?") && c.includes("listStatus=Not+converted"),
      ),
    ).toBe(true);
    expect(allText(ui.body)).toContain("OPP advised, not converted");
  });
  it("narrows the two subset drills instead of broadening them", async () => {
    const ui = await start();
    const open = ui.context.openModal as (k: string) => Promise<void>;
    await open("movehosp");
    expect(lastDrill(ui.calls)).toContain(
      "reasonGroup=Move+to+Another+Hospital",
    );
    await open("stalehot");
    expect(lastDrill(ui.calls)).toContain("ageSubset=stale");
  });
  it.each(["not-a-modal"])(
    "%s says Not available yet without any request",
    async (key) => {
      const ui = await start();
      const before = ui.calls.length;
      await (ui.context.openModal as (k: string) => Promise<void>)(key);
      expect(ui.calls).toHaveLength(before);
      expect(allText(ui.body)).toContain("Not available yet");
    },
  );
  it("leadsource shows the advised leads by source from the page data, without a request", async () => {
    const ui = await start();
    const before = ui.calls.length;
    await (ui.context.openModal as (k: string) => Promise<void>)("leadsource");
    expect(ui.calls).toHaveLength(before);
    expect(allText(ui.body)).toContain("Lead source");
    expect(allText(ui.body)).not.toContain("isn't mapped");
  });
  describe("a list with no source says why, in plain words, for every role", () => {
    const REASON =
      "SLM Lead Status2 source mapping and unique-per-day call grain are not validated";
    const refusing = (role: string, admin: boolean) =>
      boot({
        role,
        pages: ["command-center", "compliance", "conversion", "slm"],
        landing: "command-center",
        tabRow: false,
        fetch: (path) =>
          path.includes("/drill/")
            ? {
                body: {
                  status: "source_unavailable",
                  reason: REASON,
                  rows: [],
                },
              }
            : path.endsWith("/api/octa/me")
              ? {
                  body: {
                    userId: "u1",
                    displayName: "U",
                    profile: {
                      role,
                      admin,
                      patientDetail: true,
                      exportAndEmail: true,
                    },
                    pages: [
                      "command-center",
                      "compliance",
                      "conversion",
                      "slm",
                    ],
                    landing: "command-center",
                    tabRow: false,
                    units: [{ key: "hitech", label: "Hitech City" }],
                    clusters: [],
                  },
                }
              : undefined,
      });
    const openList = async (role: string, admin: boolean, kind: string) => {
      const ui = await refusing(role, admin);
      await (ui.context.octaList as (k: string) => Promise<void>)(kind);
      await vi.waitFor(() =>
        expect(allText(ui.body)).toContain("Not available"),
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
      return allText(ui.body);
    };
    it.each([
      ["recon", "hospital admissions couldn't be matched"],
      ["neverCalled", "SLM call records"],
      ["calls", "SLM call records"],
      ["converted", "converted lead"],
      ["billed", "billed visits have no patient details"],
    ])("%s names its reason to a hospital user", async (kind, words) => {
      for (const role of ["unit-head", "slm", "cxo"]) {
        const text = await openList(role, false, kind);
        expect(text).toContain(words);
        expect(text).not.toContain("Status2");
        expect(text).not.toContain("not validated");
        expect(text).not.toContain("source_unavailable");
      }
    });
    it("Admin reads the same words, then the source detail", async () => {
      const text = await openList("admin", true, "neverCalled");
      expect(text).toContain("SLM call records");
      expect(text).toContain("Source detail: " + REASON);
    });
    it("a list that has a source says the read failed, not that it isn't mapped", async () => {
      const text = await openList("unit-head", false, "pipeline");
      expect(text).toContain("the source couldn't be read");
      expect(text).not.toContain("Not available yet");
    });
    it("a caller's own title and subtitle win; without one the list's own shows", async () => {
      const ui = await start();
      const list = ui.context.octaList as (
        k: string,
        s?: object,
      ) => Promise<void>;
      await list("recon", { title: "Missed — Dr A", sub: "This doctor" });
      expect(allText(ui.body)).toContain("Missed — Dr A");
      expect(allText(ui.body)).toContain("This doctor");
      expect(allText(ui.body)).not.toContain(
        "HIS admissions with no converted",
      );
      await list("recon");
      expect(allText(ui.body)).toContain("HIS admissions with no converted");
    });
  });
  it("opens a drill across the whole scope without naming a unit", async () => {
    const ui = await start();
    (ui.context.OCTA_RENDER as { filters: () => object }).filters = () => ({
      unit: "All units",
      basis: "adv",
    });
    await (ui.context.openModal as (k: string) => Promise<void>)("pipefull");
    expect(lastDrill(ui.calls)).not.toContain("unit=");
  });
  it("shows a missing patient field as Not available, never a blank or zero", async () => {
    const ui = await boot({
      role: "unit-head",
      pages: ["pipeline"],
      landing: "pipeline",
      tabRow: false,
      fetch: (path) =>
        path.includes("/drill/")
          ? {
              body: {
                status: "available",
                columns: [
                  { key: "uhid", label: "UHID" },
                  { key: "remarks", label: "Remarks" },
                ],
                rows: [{ uhid: "SYNTHETIC-1", remarks: null }],
                page: 1,
                pageSize: 100,
                hasMore: false,
              },
            }
          : undefined,
    });
    await (ui.context.openModal as (k: string) => Promise<void>)("pipefull");
    const text = allText(ui.body);
    expect(text).toContain("SYNTHETIC-1");
    expect(text).toContain("Not available");
    expect(text).toContain("Remarks");
  });
});

describe("Doctor page (item 6)", () => {
  const metrics = {
    D1: { value: 120, status: "available" },
    D2: { value: 12.5, status: "available" },
    D3: { value: 25, status: "available" },
    D4: {
      value: { volume: 3, olderOpen: 2 },
      status: "available",
    },
    D5: { value: null, status: "unsupported", reason: "Mapping not validated" },
    D6: { value: 4, status: "available" },
    D7: { value: null, status: "unsupported", reason: "Cohort unvalidated" },
    D8: { value: null, status: "unavailable", reason: "No billing feed" },
    D10: { value: 9.5, status: "available" },
    D11: { value: 0, status: "available" },
  };
  const open = async (admin = false) => {
    const ui = await boot({
      role: "doctor",
      pages: ["doctor"],
      landing: "doctor",
      tabRow: false,
      fetch: (path) =>
        path.includes("/api/octa/doctor?")
          ? {
              body: {
                name: "Synthetic Doctor",
                base: "advised",
                status: "partial",
                units: [{ key: "hitech", name: "Hitech City", metrics }],
              },
            }
          : admin && path.endsWith("/api/octa/me")
            ? {
                body: {
                  pages: ["doctor"],
                  landing: "doctor",
                  tabRow: false,
                  units: [{ key: "hitech", label: "Hitech City" }],
                  clusters: [],
                  displayName: "Synthetic",
                  profile: {
                    role: "doctor",
                    admin: true,
                    patientDetail: true,
                    exportAndEmail: true,
                  },
                },
              }
            : undefined,
    });
    await vi.waitFor(() =>
      expect(ui.calls.some((c) => c.includes("/api/octa/doctor?"))).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    return allText(ui.views.get("view-doctor")!);
  };
  it("labels cards in words, never raw metric IDs or object text", async () => {
    const text = await open();
    expect(text).not.toMatch(/\bD\d+\b/);
    expect(text).not.toContain("[object Object]");
    for (const label of [
      "OP consults",
      "Advised to IP",
      "Advised to CT",
      "Advised to MRI",
      "Advised to Pharmacy",
      "Lost leads",
      "Open pipeline, as on today",
      "Procedure Mix",
      "How You Compare",
    ])
      expect(text).toContain(label);
  });
  it("formats figures and keeps a real zero distinct from missing", async () => {
    const text = await open();
    expect(text).toContain("12.50%");
    expect(text).toContain("0.00%");
    expect(text).toContain("Not available");
    // Server reasons name source mappings: not for hospital users.
    expect(text).not.toContain("No billing feed");
  });
  it("gives every missing figure a plain reason, with no source names", async () => {
    const text = await open();
    // DOC-2: the tile already says Not available, so the note says only why.
    expect(text).toContain(
      "This doctor's specialty peers in your units couldn't be compared",
    );
    expect(text).toContain(
      "Advised procedures are recorded as unnamed service codes",
    );
    expect(text).not.toContain("Not available because");
    expect(text).not.toContain("worked out for a doctor sign-in");
    expect(text).toContain("no billed visits for these dates");
    expect(text).not.toContain("Mapping not validated");
  });
  it("Admin reads the same words, then the source detail", async () => {
    const text = await open(true);
    expect(text).toContain("Pharmacy billing records");
    // DOC-2: Admin's source detail sits on an (i) marker, not inline.
    expect(text).not.toContain("Source detail:");
  });
  it("hides PET when the server omits it for that unit", async () => {
    expect(await open()).not.toContain("to PET");
  });
});
