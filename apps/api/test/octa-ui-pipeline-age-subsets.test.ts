import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";
const assets = new URL("../../web/public/octa/", import.meta.url);
const script = (name: string) => readFileSync(new URL(name, assets), "utf8");
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../scripts/octa-mock/fixture.json", import.meta.url),
    "utf8",
  ),
);
// ponytail: DOM models script loading, events and text, not CSS/layout or HTML parsing.
// The actual renderer still runs; browser visual/accessibility coverage belongs in e2e.
class Element {
  id = "";
  className = "";
  text = "";
  html = "";
  value = "";
  options: Element[] = [];
  hidden = false;
  disabled = false;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: Element[] = [];
  parentNode?: Element;
  onclick?: () => Promise<unknown>;
  onload?: () => void;
  src?: string;
  classList = { add() {}, remove() {}, toggle() {} };
  constructor(
    readonly tagName: string,
    readonly document: MiniDocument,
  ) {}
  set textContent(value: string) {
    this.text = String(value);
    this.children = [];
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join(" ");
  }
  set innerHTML(value: string) {
    this.html = value;
    this.children = [];
    this.text = "";
    // Materialize only IDs required by legacy follow-up render calls.
    for (const match of value.matchAll(/\bid=["']([^"']+)["']/g)) {
      const child = new Element("DIV", this.document);
      child.id = match[1]!;
      if (match[1]!.startsWith("tbl-"))
        child.append(new Element("TBODY", this.document));
      this.append(child);
    }
  }
  get innerHTML() {
    return this.html;
  }
  append(...children: Element[]) {
    for (const child of children) {
      child.parentNode = this;
      this.children.push(child);
      if (child.tagName === "SCRIPT") this.document.loadScript?.(child);
    }
  }
  appendChild(child: Element) {
    this.append(child);
    return child;
  }
  prepend(child: Element) {
    child.parentNode = this;
    this.children.unshift(child);
  }
  replaceChildren(...children: Element[]) {
    this.text = "";
    this.html = "";
    this.children = [];
    this.append(...children);
  }
  remove() {
    if (this.parentNode)
      this.parentNode.children = this.parentNode.children.filter(
        (c) => c !== this,
      );
  }
  getContext() {
    return {};
  }
  setAttribute(key: string, value: string) {
    this.attributes[key] = value;
  }
  getAttribute(key: string) {
    return this.attributes[key] ?? null;
  }
  addEventListener() {}
  removeEventListener() {}
  showModal() {
    // The fake user always presses Download: the confirmation now comes before the request (J9).
    if (this.id === "octa-confirm")
      this.querySelectorAll("button").find((b) => b.textContent === "Download")!
        .onclick!();
  }
  close() {
    this.remove();
  }
  querySelectorAll(selector: string): Element[] {
    if (selector.includes(" ")) {
      const [parent, child] = selector.split(" ");
      return this.querySelectorAll(parent!).flatMap((e) =>
        e.querySelectorAll(child!),
      );
    }
    const all = this.children.flatMap((c) => [c, ...c.querySelectorAll("*")]);
    return all.filter(
      (e) =>
        selector === "*" ||
        selector
          .split(",")
          .some((s) =>
            s.startsWith("#")
              ? e.id === s.slice(1)
              : s.startsWith(".")
                ? e.className.split(" ").includes(s.slice(1))
                : e.tagName === s.toUpperCase(),
          ),
    );
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
class MiniDocument {
  body = new Element("BODY", this);
  head = this.body;
  documentElement = this.body;
  loadScript?: (element: Element) => void;
  listeners = new Map<string, (() => void)[]>();
  createElement(tag: string) {
    return new Element(tag.toUpperCase(), this);
  }
  getElementById(id: string) {
    return this.body.querySelector(`#${id}`);
  }
  querySelector(selector: string) {
    return this.body.querySelector(selector);
  }
  querySelectorAll(selector: string) {
    return this.body.querySelectorAll(selector);
  }
  addEventListener(name: string, callback: () => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), callback]);
  }
  dispatchEvent(event: { type: string }) {
    this.listeners.get(event.type)?.forEach((f) => f());
  }
}

type ChartConfig = {
  type: string;
  data: { labels: string[] };
  options: {
    onClick?: (
      event: object,
      items: { index: number }[],
    ) => Promise<unknown> | undefined;
  };
};
async function boot(olderOpen: number | null = 17, role = "admin") {
  const document = new MiniDocument();
  const page = document.createElement("main");
  page.className = "page";
  document.body.append(page);
  for (const id of script("body.html").matchAll(/\bid=["']([^"']+)["']/g)) {
    const node = document.createElement("div");
    node.id = id[1]!;
    if (node.id.startsWith("view-")) node.className = "view";
    page.append(node);
  }
  const p = structuredClone(fixture);
  p.config.targetApproved = false;
  p.db.pipeline.olderOpen = olderOpen;
  p.db.pipeline.ageBuckets = [
    ["0–7 days", 1],
    ["8–14 days", 1],
    ["15–30 days", 1],
    ["31–60 days", 1],
    ["61–89 days", 1],
  ];
  for (const unit of Object.values(p.units) as {
    ruleInput: Record<string, unknown>;
  }[])
    unit.ruleInput.olderOpenN = olderOpen;
  const units = p.scope.units.map((u: { unitId?: string; name: string }) => ({
    key: u.unitId || u.name,
    label: u.name,
  }));
  units.push({ key: "other-synthetic", label: "Other synthetic unit" });
  const calls: URL[] = [];
  const exports: Record<string, unknown>[] = [];
  const chartConfigs = new Map<string, ChartConfig>();
  const context = createContext({
    document,
    console,
    URL,
    URLSearchParams,
    AbortController,
    DOMException,
    setTimeout,
    clearTimeout,
    CustomEvent: class {
      constructor(readonly type: string) {}
    },
    Chart: class {
      static defaults = { font: {} };
      constructor(_canvas: unknown, config: ChartConfig) {
        chartConfigs.set(
          config.type + ":" + JSON.stringify(config.data.labels),
          config,
        );
      }
      destroy() {}
    },
    scrollTo() {},
    addEventListener() {},
    confirm: () => false,
    fetch: async (path: string, options: { body?: string } = {}) => {
      const url = new URL(path, "https://example.test");
      // The tiles' own read runs beside the rows; these tests follow the rows.
      if (url.searchParams.get("view") !== "summary") calls.push(url);
      let body: unknown;
      if (url.pathname.endsWith("/auth/session")) body = { principal: {} };
      else if (url.pathname.endsWith("/me"))
        body = {
          profile: {
            role,
            patientDetail: true,
            exportAndEmail: true,
            doctorName: "Synthetic Doctor",
          },
          pages: ["command", "pipeline", "doctor", "group", "cluster"],
          units,
          landing: role === "doctor" ? "doctor" : "pipeline",
        };
      else if (url.pathname.endsWith("/payload")) body = p;
      else if (url.pathname.includes("/section/"))
        body = {
          status: "available",
          patch: {},
          available: [],
          unavailable: {},
        };
      else if (url.pathname.includes("/settings/"))
        body = { version: 0, value: null };
      else if (url.pathname.endsWith("/doctor"))
        body = {
          name: "Synthetic Doctor",
          units: [
            {
              name: units[0].label,
              unitId: units[0].key,
              metrics: { D4: { value: { volume: 3, olderOpen } } },
            },
          ],
        };
      else if (url.pathname.endsWith("/actions/export")) {
        exports.push(JSON.parse(options.body!));
        return {
          ok: true,
          status: 200,
          headers: new Headers({
            "Content-Type": "text/csv",
            "X-Export-Source-Status": "available",
            "X-Export-Pagination": "complete",
            "X-Export-Consistency": "single-query-bounded",
          }),
        };
      } else if (
        url.pathname.includes("/drill/") &&
        url.searchParams.get("pageSize") === "500"
      )
        // The cluster stale drill reads whole pages to group them by SLM.
        body = {
          status: "available",
          columns: ["slm", "doctor"],
          rows:
            url.searchParams.get("page") === "1"
              ? [
                  { slm: "Synthetic SLM A", doctor: "Dr One" },
                  { slm: "Synthetic SLM B", doctor: "Dr One" },
                ]
              : [{ slm: "Synthetic SLM A", doctor: "Dr Two" }],
          page: Number(url.searchParams.get("page")),
          pageSize: 500,
          hasMore: url.searchParams.get("page") === "1",
        };
      else if (url.pathname.includes("/drill/"))
        body = {
          status: "partial",
          reason: "Unmapped patient fields <synthetic>",
          columns: ["age"],
          rows: [{ age: 90 }],
          page: Number(url.searchParams.get("page")),
          pageSize: 100,
          hasMore: url.searchParams.get("page") === "1",
        };
      else throw new Error("Unexpected request " + url);
      return { ok: true, status: 200, json: async () => body };
    },
  });
  context.window = context;
  // runtime.js loads octa-app.js, then the WhatsApp settings files; run each real file it names.
  document.loadScript = (node) => {
    runInContext(script(String(node.src).split("/").pop()!), context);
    node.onload?.();
  };
  runInContext(script("octa-rules.js"), context);
  runInContext(script("runtime.js"), context);
  await vi.waitFor(() => {
    expect(page.children[0]?.textContent).toBe("");
    expect(typeof context.OCTA_RENDER).toBe("function");
  });
  return { context, document, calls, p, exports, chartConfigs };
}

it("transports league stale scope by SLM and keeps each SLM's CSV identical", async () => {
  const { context, document, calls, p, exports } = await boot();
  const clicked = p.scope.units[0];
  const unitKey = clicked.unitId || clicked.name;
  runInContext(
    "renderPayload.selectedUnit='Other synthetic unit'; BASIS='op'; gstate.dateFrom='2026-11-01';gstate.dateTo='2026-11-02'",
    context,
  );
  const before = calls.length;
  await context.openStaleDrill(clicked.name);
  // Every page read is the clicked unit's stale subset only, never the global unit.
  const reads = calls.slice(before);
  expect(reads.map((u) => u.searchParams.get("page"))).toEqual(["1", "2"]);
  for (const u of reads) {
    expect(u.pathname).toBe("/uat/api/octa/drill/pipeline");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      ageSubset: "stale",
      unit: unitKey,
      base: "op",
      from: "2026-11-01",
      to: "2026-11-02",
      pageSize: "500",
    });
  }
  const dialog = document.getElementById("octa-dialog")!;
  expect(dialog.textContent).toContain("Stale leads by SLM");
  const rows = dialog
    .querySelectorAll("tbody")
    .flatMap((b) => b.querySelectorAll("tr"));
  expect(
    rows.map((tr) =>
      tr
        .querySelectorAll("td")
        .slice(1, 4)
        .map((td) => td.textContent.trim()),
    ),
  ).toEqual([
    ["Synthetic SLM A", "2", "2"],
    ["Synthetic SLM B", "1", "1"],
  ]);
  // Ticking an SLM enables the email; nothing is sent here.
  const send = dialog
    .querySelectorAll("button")
    .find((b) => b.textContent.startsWith("✉ Email ticked SLMs"))!;
  expect(send.disabled).toBe(true);
  (
    rows[0]!.querySelectorAll("input")[0] as unknown as {
      onchange: (e: object) => void;
    }
  ).onchange({ target: { checked: true } });
  expect(send.disabled).toBe(false);
  // One SLM's leads: the same stale unit subset narrowed to that SLM, list and CSV alike.
  await rows[0]!
    .querySelectorAll("button")
    .find((b) => b.textContent === "View leads")!.onclick!();
  const q = calls.at(-1)!.searchParams;
  expect(calls.at(-1)!.pathname).toBe("/uat/api/octa/drill/pipeline");
  expect(Object.fromEntries(q)).toMatchObject({
    ageSubset: "stale",
    unit: unitKey,
    slm: "Synthetic SLM A",
  });
  const button = document
    .getElementById("octa-dialog")!
    .querySelectorAll("button")
    .find((b) => b.textContent.startsWith("Download Excel"))!;
  await button.onclick!();
  expect(exports.at(-1)).toMatchObject({
    kind: "pipeline",
    ageSubset: "stale",
    slm: "Synthetic SLM A",
    unitKey: q.get("unit"),
    base: "op",
    from: "2026-11-01",
    to: "2026-11-02",
    format: "xlsx",
  });
});

// Owner-approved bands and the drill tokens they narrow to.
const bands = [
  ["0–7 days", "0-7"],
  ["8–14 days", "8-14"],
  ["15–30 days", "15-30"],
  ["31–60 days", "31-60"],
  ["61–89 days", "61-89"],
];
it.each(["pipe-age", "pf-age"])(
  "normalizes actual %s labels for list and CSV",
  async (id) => {
    const { context, document, calls, exports } = await boot();
    let select = document.getElementById(id);
    if (!select) {
      select = document.createElement("select");
      select.id = id;
      document.body.append(select);
    }
    for (const [label, token] of bands) {
      select.value = label!;
      await context.openPipeDetail();
      expect(calls.at(-1)!.pathname).toBe("/uat/api/octa/drill/pipeline");
      expect(calls.at(-1)!.searchParams.get("ageSubset")).toBe(token);
      await context.downloadPipeUhid();
      expect(exports.at(-1)).toMatchObject({
        kind: "pipeline",
        ageSubset: token,
      });
    }
  },
);
it("uses the actual stale card and age-chart handlers", async () => {
  const { context, document, calls, chartConfigs } = await boot();
  const html = document.getElementById("view-pipeline")!.innerHTML;
  const stale = [...html.matchAll(/onclick="([^"]+)"/g)].find((m) =>
    m[1]!.includes("Stale leads"),
  )![1]!;
  await runInContext(stale, context);
  expect(calls.at(-1)!.pathname).toBe("/uat/api/octa/drill/pipeline");
  expect(calls.at(-1)!.searchParams.get("ageSubset")).toBe("stale");
  const chart = [...chartConfigs.values()].find((c) =>
    c.data.labels.includes("0–7 days"),
  )!;
  expect(chart.options.onClick).toBeTypeOf("function");
  for (let index = 0; index < bands.length; index++) {
    await chart.options.onClick!({}, [{ index }]);
    expect(calls.at(-1)!.searchParams.get("ageSubset")).toBe(bands[index]![1]);
  }
  const before = calls.length;
  await chart.options.onClick!({}, []);
  expect(calls).toHaveLength(before);
  const details = [...html.matchAll(/onclick="([^"]+)"/g)].find((m) =>
    m[1]!.includes("By lead age"),
  )![1]!;
  await runInContext(details, context);
  expect(calls.at(-1)!.pathname).toBe("/uat/api/octa/drill/pipeline");
  expect(calls.at(-1)!.searchParams.has("ageSubset")).toBe(false);
});
it.each([
  "stale",
  "0-7",
  "8-14",
  "8-30",
  "0-14",
  "15-30",
  "31-60",
  "61-89",
  "over30",
])(
  "sends %s and doctor identically on pagination and export",
  async (ageSubset) => {
    const { context, document, calls, exports } = await boot();
    await context.OCTA.drill("pipeline", {
      ageSubset,
      doctor: "Synthetic Doctor",
    });
    expect(Object.fromEntries(calls.at(-1)!.searchParams)).toMatchObject({
      ageSubset,
      doctor: "Synthetic Doctor",
      page: "1",
    });
    const dialog = document.getElementById("octa-dialog")!;
    await dialog
      .querySelectorAll("button")
      .find((b) => b.textContent === "Load more")!.onclick!();
    expect(Object.fromEntries(calls.at(-1)!.searchParams)).toMatchObject({
      ageSubset,
      doctor: "Synthetic Doctor",
      page: "2",
    });
    await dialog
      .querySelectorAll("button")
      .find((b) => b.textContent.startsWith("Download Excel"))!.onclick!();
    expect(exports.at(-1)).toMatchObject({
      ageSubset,
      doctor: "Synthetic Doctor",
    });
  },
);
it.each([
  { age: "unknown" },
  { age: "buckets" },
  { ageSubset: "90+" },
  { ageSubset: "" },
  { ageSubset: null },
  { ageSubset: "toString" },
  { age: "toString" },
  { ageSubset: "stale", age: "0–7 days" },
  { dept: "Synthetic" },
  { predicate: () => true },
  { age: () => true },
  { ageSubset: ["stale"] },
])(
  "rejects unsupported scope %j without requesting broader rows",
  async (scope) => {
    const { context, calls } = await boot();
    const before = calls.length;
    await expect(context.OCTA.drill("pipeline", scope)).rejects.toThrow();
    await expect(context.OCTA.exportView("pipeline", scope)).rejects.toThrow();
    expect(calls).toHaveLength(before);
  },
);
it.each(["olderOpen", "lost", "neverCalled"])(
  "does not apply pipeline age subsets to %s",
  async (kind) => {
    const { context, calls } = await boot();
    const before = calls.length;
    await expect(
      context.OCTA.drill(kind, { ageSubset: "stale" }),
    ).rejects.toThrow();
    await expect(
      context.OCTA.exportView(kind, { ageSubset: "stale" }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(before);
  },
);
it("rejects a foreign clicked unit rather than using the global unit", async () => {
  const { context, calls } = await boot();
  const before = calls.length;
  await expect(
    context.OCTA.drill("pipeline", { unit: "foreign", ageSubset: "stale" }),
  ).rejects.toThrow("Unit is not authorized");
  await expect(
    context.OCTA.exportView("pipeline", {
      unit: "foreign",
      ageSubset: "stale",
    }),
  ).rejects.toThrow("Unit is not authorized");
  expect(calls).toHaveLength(before);
});

it("offers keyboard buttons for exactly the five approved age bands", async () => {
  const { context, document, calls } = await boot();
  const html = document.getElementById("view-pipeline")!.innerHTML;
  const buttons = [
    ...html.matchAll(
      /<button type="button" class="mx-action" data-age-drill="([^"]+)" onclick="([^"]+)">/g,
    ),
  ];
  expect(buttons.map((m) => m[1])).toEqual([
    "0-7",
    "8-14",
    "15-30",
    "31-60",
    "61-89",
  ]);
  for (const [, token, handler] of buttons) {
    await runInContext(handler!, context);
    expect(calls.at(-1)!.searchParams.get("ageSubset")).toBe(token);
  }
});
