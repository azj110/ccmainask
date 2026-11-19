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
  showModal() {}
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
  for (const unit of Object.values(p.units) as {
    ruleInput: Record<string, unknown>;
  }[])
    unit.ruleInput.olderOpenN = olderOpen;
  const units = p.scope.units.map((u: { unitId?: string; name: string }) => ({
    key: u.unitId || u.name,
    label: u.name,
  }));
  const calls: URL[] = [];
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
      destroy() {}
    },
    scrollTo() {},
    addEventListener() {},
    fetch: async (path: string) => {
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
              key: units[0].key,
              metrics: { D4: { value: { volume: 3, olderOpen } } },
            },
          ],
        };
      else if (url.pathname.endsWith("/drill/olderOpen"))
        body = {
          status: "partial",
          reason: "Unmapped patient fields <synthetic>",
          columns: ["age"],
          rows: [{ age: 90 }],
          page: Number(url.searchParams.get("page")),
          pageSize: 100,
          hasMore: false,
        };
      else throw new Error("Unexpected request " + url);
      return { ok: true, status: 200, json: async () => body };
    },
  });
  context.window = context;
  document.loadScript = (node) => {
    runInContext(script("octa-app.js"), context);
    node.onload?.();
  };
  runInContext(script("octa-rules.js"), context);
  runInContext(script("runtime.js"), context);
  await vi.waitFor(() => {
    expect(page.children[0]?.textContent).toBe("");
    expect(typeof context.OCTA_RENDER).toBe("function");
  });
  return { context, document, calls, p };
}
it.each([17, 0, null])(
  "shows older source-open %s separately and drills using existing transport",
  async (count) => {
    const { context, document, calls } = await boot(count);
    const html = document.getElementById("view-pipeline")!.innerHTML;
    expect(html).toContain("Open 90 days or more");
    expect(html).toContain(
      `<div class="u-val">${count ?? "Not available"}</div>`,
    );
    expect(html).toContain("Excluded from under-90 pipeline; not Lost");
    const action = html.match(
      /onclick="([^"]+)"[^>]*>View older open leads/,
    )![1]!;
    runInContext("ACTIVE_UNIT=P.scope.homeUnit; BASIS='op'", context);
    await runInContext(action, context);
    const call = calls.at(-1)!;
    expect(call.pathname).toBe("/uat/api/octa/drill/olderOpen");
    expect(call.searchParams.get("unit")).toBeTruthy();
    expect(call.searchParams.get("base")).toBe("op");
    expect(call.searchParams.get("page")).toBe("1");
    expect(document.getElementById("octa-dialog")!.textContent).toContain("90");
  },
);

it("carries older-open through home/unit/group rules without changing pipeline or stale", async () => {
  const { context, p } = await boot();
  const rules = context.OCTARules;
  expect(rules.fromDashboardDB(p.db).olderOpenN).toBe(17);
  const base = Object.values(p.units)[0] as {
    ruleInput: Record<string, unknown>;
  };
  const input = {
    ...base.ruleInput,
    pipelineOpenN: 100,
    staleN: 20,
    olderOpenN: 17,
  };
  expect(rules.evaluate(input).metrics).toMatchObject({
    olderOpenN: 17,
    staleN: 20,
    staleShare: 0.2,
  });
  expect(
    rules.evaluateGroup([
      { name: "A", data: input },
      { name: "B", data: { ...input, olderOpenN: 0 } },
    ]).aggregates,
  ).toMatchObject({ olderOpenN: 17, pipelineOpenN: 200, staleN: 40 });
  for (const olderOpenN of [null, undefined, NaN, Infinity, -1]) {
    expect(
      rules.evaluate({ ...input, olderOpenN }).metrics.olderOpenN,
    ).toBeNull();
    expect(
      rules.evaluateGroup([
        { name: "A", data: input },
        { name: "B", data: { ...input, olderOpenN } },
      ]).aggregates.olderOpenN,
    ).toBeNull();
  }
  expect(rules.evaluateGroup([]).aggregates.olderOpenN).toBeNull();
});
it.each([17, 0, null])(
  "renders separate unit and group older-open %s without approved targets",
  async (count) => {
    const { context, document } = await boot(count);
    runInContext("renderCommand(); renderGroup();", context);
    for (const view of ["command", "group"]) {
      const html = document.getElementById("view-" + view)!.innerHTML;
      expect(html).toContain("Open 90 days or more");
      const total =
        view === "group" && count != null
          ? runInContext("buildGroup().length", context) * count
          : count;
      expect(html).toContain(
        `<div class="u-val">${total ?? "Not available"}</div>`,
      );
    }
  },
);
it.each([17, 0, null])(
  "renders doctor older-open %s and drills authorized doctor scope",
  async (count) => {
    const { context, document, calls } = await boot(count, "doctor");
    await context.go("doctor");
    const view = document.getElementById("view-doctor")!;
    expect(view.textContent).toContain("Open 90 days or more");
    expect(view.textContent).not.toContain("[object Object]");
    expect(view.textContent).toContain("Open pipeline, as on today");
    expect(view.textContent).not.toMatch(/\bD\d+\b/);
    const card = view
      .querySelectorAll(".doc-tile")
      .find((c) => c.textContent.includes("Open 90 days or more"))!;
    expect(card.textContent).toContain(String(count ?? "Not available"));
    await card
      .querySelectorAll("button")
      .find((b) => b.textContent.includes("older open"))!.onclick!();
    expect(calls.at(-1)!.pathname).toBe("/uat/api/octa/drill/olderOpen");
    expect(calls.at(-1)!.searchParams.get("unit")).toBeTruthy();
    // His own sign-in names nobody: the server binds him.
    expect(calls.at(-1)!.searchParams.has("doctor")).toBe(false);
    expect(calls.at(-1)!.searchParams.has("doctorLabel")).toBe(false);
    expect(
      view
        .querySelectorAll("button")
        .filter((b) => /Download|Email/.test(b.textContent)),
    ).toHaveLength(0);
  },
);
it("keeps day 90 out of operational age bands", async () => {
  const { context } = await boot();
  expect(runInContext("ageBucketOf(89)", context)).toBe("More than 1 month");
  expect(runInContext("ageBucketOf(90)", context)).toBe("Not available");
  expect(context.ncAgeBucket(90)).toBe("Not available");
});

it("requests all-unit detail without naming a unit and preserves filters after selecting one", async () => {
  const { context, calls } = await boot();
  runInContext(
    "renderPayload.selectedUnit='All units'; gstate.dateFrom='2026-11-01'; gstate.dateTo='2026-11-02'; gstate.payor='All'; gstate.casemix='Surgical'; BASIS='op'",
    context,
  );
  const before = calls.length;
  await context.openOlderOpen();
  expect(calls).toHaveLength(before + 1);
  expect(calls.at(-1)!.searchParams.has("unit")).toBe(false);
  runInContext("renderPayload.selectedUnit=P.scope.units[0].name", context);
  await context.openOlderOpen();
  const q = calls.at(-1)!.searchParams;
  expect(q.get("unit")).toBeTruthy();
  expect(Object.fromEntries(q)).toMatchObject({
    from: "2026-11-01",
    to: "2026-11-02",
    payor: "All",
    casemix: "Surgical",
    base: "op",
    page: "1",
    pageSize: "100",
  });
});
it("never broadens a selected-doctor card into an unfiltered admin drill", async () => {
  const { context, document, calls } = await boot();
  await context.go("doctor", { name: "Synthetic Doctor" });
  const view = document.getElementById("view-doctor")!;
  expect(view.textContent).toContain("Open 90 days or more");
  const drills = view
    .querySelectorAll("button")
    .filter((b) => b.textContent.startsWith("View "));
  expect(drills.length).toBeGreaterThan(1);
  for (const button of drills) {
    await button.onclick!();
    const drill = calls.at(-1)!;
    expect(drill.pathname).toContain("/uat/api/octa/drill/");
    expect(drill.searchParams.get("doctor")).toBe("Synthetic Doctor");
    expect(drill.searchParams.get("casemix")).toBe("All");
  }
});
it("preserves native hidden semantics over authored layout", () => {
  expect(script("octa.css")).toMatch(
    /\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/,
  );
});
it.each([null, 0])(
  "formats unavailable pipeline values without units or invented shares (%s)",
  async (value) => {
    const { context, document } = await boot();
    expect(runInContext("fmtIN(0, ' L', '₹')", context)).toBe("₹0.00 L");
    expect(runInContext("fmtIN(null, ' L', '₹')", context)).toBe(
      "Not available",
    );
    context.testValue = value;
    runInContext(
      `Object.assign(DB.pipeline, {
    vol:testValue,valueLacs:null,avgAge:null,stale:{count:null,pct:null},
    estimate:{yes:null}, challenges:[],staleHot:[['SLM','Dept','Doctor',testValue,null,null]],
    slmRows:[['SLM','Dept','Doctor',testValue,null,null,null,null]],
    slmTotal:{vol:testValue,valLacs:null,avgAge:null}
  }); renderPipeline();`,
      context,
    );
    const html =
      document
        .getElementById("view-pipeline")!
        .innerHTML.replace(/onclick="[^"]*"/g, "") +
      document.querySelector("#tbl-pipe-slm tbody")!.innerHTML;
    expect(html).not.toMatch(
      /₹Not available|Not available(?:<small>)?(?:%| days| d)|>null(?: d| days|%)?<|100%|discipline problem/,
    );
    expect(html).toContain("Challenge data: Not available");
    if (value === 0) expect(html).toContain('<div class="u-val">0</div>');
  },
);
it("shows the partial drill reason alongside available rows", async () => {
  const { context, document } = await boot();
  await context.openOlderOpen();
  const text = document.getElementById("octa-dialog")!.textContent;
  expect(text).toContain("Some patient details are not available");
  expect(text).not.toContain("Unmapped patient fields");
  expect(text).toContain("90");
});
it("sets the doctor heading and refreshes the selected filter dates", async () => {
  const { context, document } = await boot(17, "doctor");
  runInContext(
    "gstate.dateFrom='2026-11-01';gstate.dateTo='2026-11-02'",
    context,
  );
  await context.go("doctor");
  expect(runInContext("state.view", context)).toBe("doctor");
  expect(document.getElementById("page-title")!.textContent).toBe("Doctor");
  expect(document.getElementById("window-label")!.innerHTML).toContain(
    "1 Nov – 2 Nov 2026",
  );
  runInContext(
    "gstate.dateFrom='2026-10-03';gstate.dateTo='2026-10-04'",
    context,
  );
  await context.go("doctor");
  expect(document.getElementById("window-label")!.innerHTML).toContain(
    "3 Oct – 4 Oct 2026",
  );
  await context.go("pipeline");
  expect(document.getElementById("page-title")!.textContent).toBe(
    "Admission Pipeline",
  );
});

it("keeps patient-detail denial in the existing runtime entrypoint", async () => {
  const { context, calls, p } = await boot();
  context.OCTA_PROFILE.patientDetail = false;
  const before = calls.length;
  await context.openOlderOpen();
  expect(calls).toHaveLength(before);
  expect(p.db.pipeline.olderOpen).toBe(17);
});
