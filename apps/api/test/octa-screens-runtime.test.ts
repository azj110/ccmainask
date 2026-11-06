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
};
async function boot({
  role,
  pages,
  landing,
  tabRow,
  fetch: custom,
  expectRender = true,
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
  it("gives leadership no tab row but keeps Reports, which has no drill route yet", async () => {
    const ui = await boot({
      role: "cxo",
      pages: ["command-center", "compliance", "reports", "doctor"],
      landing: "command-center",
      tabRow: false,
    });
    const visible = ui.nav.filter((b) => !b.hidden).map((b) => b.dataset.view);
    expect(visible).toEqual(["reports"]);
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

