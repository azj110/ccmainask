import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, it, vi } from "vitest";

const fixture = JSON.parse(
  readFileSync(
    new URL("../../../scripts/octa-mock/fixture.json", import.meta.url),
    "utf8",
  ),
);
const source = readFileSync(
  new URL("../../web/public/octa/octa-app.js", import.meta.url),
  "utf8",
);
function boot() {
  const makeNode = (id: string) => ({
    id,
    value: "",
    min: "",
    max: "",
    style: { display: "none" },
    textContent: "",
    innerHTML: "",
    classList: {
      contains: vi.fn(() => false),
      add: vi.fn(),
      remove: vi.fn(),
      toggle: vi.fn(),
    },
    querySelectorAll: () => [],
    replaceChildren() {},
    parentElement: { querySelectorAll: () => [] },
  });
  const nodes = new Map<string, ReturnType<typeof makeNode>>();
  const node = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, makeNode(id));
    return nodes.get(id)!;
  };
  const document = {
    getElementById: node,
    addEventListener() {},
    dispatchEvent() {},
    querySelectorAll: () => [],
  };
  const context = createContext({
    document,
    console,
    CustomEvent: class {},
    OCTA_PAYLOAD: structuredClone(fixture),
  });
  context.window = context;
  runInContext(source, context);
  const run = (s: string) => runInContext(s, context);
  run(
    "const realGoCore=octaGoCore; octaGoCore=(v,o)=>selectView(v,o); refreshForFilters=async()=>{}; setActiveUnit=(u)=>{ACTIVE_UNIT=u};",
  );
  return { node, run, context };
}

it("date preset and comparison override one another; reversed range is disabled before Apply", async () => {
  const { node, run } = boot();
  run("setSeg('period','YoY',{parentElement:{querySelectorAll:()=>[]}})");
  expect(run("[gstate.dateFrom,gstate.dateTo]")).toEqual([
    "2026-01-01",
    "2026-11-02",
  ]);
  node("date-from").value = "2026-10-01";
  node("date-to").value = "2026-10-30";
  run("applyCustomDate()");
  expect(run("gstate.period")).toBe("");
  run(
    "renderPayload.fetcher=async (filters)=>{window.requestedPeriod=filters.period;throw Error('captured')}",
  );
  await expect(run("renderPayload.refetch()")).rejects.toThrow("captured");
  expect(run("window.requestedPeriod")).toBe("off");
  node("date-from").value = "2026-11-01";
  run("syncDateBounds()");
  expect(node("date-to").min).toBe("2026-11-01");
  node("date-to").value = "2026-10-01";
  run("applyCustomDate()");
  expect(run("gstate.dateTo")).toBe("2026-10-30");
  run("pickDatePreset('This month')");
  expect(run("gstate.period")).toBe("");
  await expect(run("renderPayload.refetch()")).rejects.toThrow("captured");
  expect(run("window.requestedPeriod")).toBe("off");
  run("setSeg('period','QoQ',{parentElement:{querySelectorAll:()=>[]}})");
  await expect(run("renderPayload.refetch()")).rejects.toThrow("captured");
  expect(run("window.requestedPeriod")).toBe("QoQ");
});

it("Back closes a dialog first, then restores every filter and view at each depth", async () => {
  const { node, run } = boot();
  run(
    // The Payor filter as released on Pipeline (hidden until then, owner 2026-12-08).
    "PAYOR_FILTER_VIEWS.push('pipeline'); state.view='pipeline'; NAV_STACK=[]; gstate.payor='CTI'; selectView('command'); gstate.payor='All'; selectView('conversion'); gstate.casemix='Surgical'; selectView('doctor'); gstate.casemix='All';",
  );
  expect(run("NAV_STACK.length")).toBe(3);
  node("modal-veil").classList.contains.mockReturnValueOnce(true);
  await run("goBack()");
  expect(node("modal-veil").classList.remove).toHaveBeenCalledWith("on");
  expect(run("NAV_STACK.length")).toBe(3);
  await run("goBack()");
  expect(run("[state.view,gstate.casemix]")).toEqual([
    "conversion",
    "Surgical",
  ]);
  await run("goBack()");
  await run("goBack()");
  expect(run("[state.view,gstate.payor,NAV_STACK.length]")).toEqual([
    "pipeline",
    "CTI",
    0,
  ]);
});

it("Payor is on Pipeline only: other pages hide it and read All, and leaving Pipeline drops CTI", () => {
  const { node, run } = boot();
  // As released on Pipeline (hidden until then, owner 2026-12-08).
  run(
    "PAYOR_FILTER_VIEWS.push('pipeline'); state.view='pipeline'; gstate.payor='CTI'; syncPayorAvailability();",
  );
  expect(node("gf-payor").style.display).toBe("");
  expect(run("gstate.payor")).toBe("CTI");
  for (const v of [
    "command",
    "conversion",
    "compliance",
    "reports",
    "advised",
    "slm",
    "insights",
  ]) {
    run(
      "gstate.payor='CTI'; state.view='pipeline'; syncPayorAvailability(); state.view='" +
        v +
        "'",
    );
    expect(run("syncPayorAvailability()")).toBe(true);
    expect(run("gstate.payor")).toBe("All");
    expect(node("gf-payor").style.display).toBe("none");
    expect(run("payorGroupsOn('" + v + "')")).toBe(false);
  }
  expect(run("payorGroupsOn('pipeline')")).toBe(true);
  // A CTI pick from anywhere but Pipeline is ignored.
  run(
    "state.view='command'; setSeg('payor','CTI',{parentElement:{querySelectorAll:()=>[]}})",
  );
  expect(run("gstate.payor")).toBe("All");
});

it("authenticated top-nav keeps Back history, and denied navigation changes nothing", async () => {
  const { run, context } = boot();
  const notice = {
    textContent: "",
    hidden: true,
    style: {},
    setAttribute() {},
  };
  context.document.querySelector = () => ({ prepend() {} });
  context.document.createElement = () => notice;
  context.addEventListener = () => {};
  const runtime = readFileSync(
    new URL("../../web/public/octa/runtime.js", import.meta.url),
    "utf8",
  );
  runInContext(
    runtime.replace(
      "  boot();\n})();",
      "  me = { pages: ['command', 'conversion', 'compliance'], profile: { role: 'unit-head' } }; hooks();\n})();",
    ),
    context,
  );
  run("state.view='command'; go('conversion'); go('compliance')");
  expect(run("NAV_STACK.length")).toBe(2);
  run("navTo('settings')");
  expect(run("[state.view,NAV_STACK.length]")).toEqual(["compliance", 2]);
  expect(notice.textContent).toBe("This page is not authorized");
  run("navTo('command')");
  expect(run("[state.view,NAV_STACK.length]")).toEqual(["command", 3]);
  await run("goBack()");
  expect(run("state.view")).toBe("compliance");
  run("go('conversion')");
  expect(run("[state.view,NAV_STACK.length]")).toEqual(["conversion", 3]);
  await run("goBack()");
  expect(run("state.view")).toBe("compliance");
});

it("authenticated follow-up posts the visible view after top-nav and Back", async () => {
  const { run, context } = boot();
  type El = {
    tag: string;
    value: string;
    textContent: string;
    children: El[];
    style: object;
    hidden: boolean;
    disabled: boolean;
    onsubmit?: (e: { preventDefault(): void }) => Promise<void>;
    onclick?: () => Promise<void>;
    append(...children: El[]): void;
    querySelectorAll(selector: string): El[];
    remove(): void;
    addEventListener(): void;
    removeEventListener(): void;
    showModal(): void;
    close(): void;
    setAttribute(): void;
  };
  const nodes: El[] = [];
  const make = (tag: string): El => {
    const n: El = {
      tag,
      value: "",
      textContent: "",
      children: [],
      style: {},
      hidden: false,
      disabled: false,
      append(...children) {
        this.children.push(...children);
      },
      querySelectorAll(selector) {
        return this.children
          .flatMap((c) => [c, ...c.querySelectorAll("*")])
          .filter(
            (c) => selector === "*" || selector.split(",").includes(c.tag),
          );
      },
      remove() {},
      addEventListener() {},
      removeEventListener() {},
      showModal() {},
      close() {},
      setAttribute() {},
    };
    nodes.push(n);
    return n;
  };
  const posts: Array<{ page: string }> = [];
  context.document.querySelector = () => ({ prepend() {} });
  context.document.createElement = make;
  const getNode = context.document.getElementById;
  context.document.getElementById = (id: string) =>
    id === "octa-dialog"
      ? nodes.findLast((n) => n.tag === "dialog")
      : getNode(id);
  context.document.body = { append() {} };
  context.addEventListener = () => {};
  context.crypto = { randomUUID: () => "synthetic-request-id" };
  context.fetch = async (path: string, options: { body?: string } = {}) => {
    if (path.endsWith("/actions/followup"))
      posts.push(JSON.parse(options.body!) as { page: string });
    return { ok: true, status: 200, json: async () => ({ followups: [] }) };
  };
  context.OCTA_RENDER.filters = () => ({ unit: "Unit A" });
  const runtime = readFileSync(
    new URL("../../web/public/octa/runtime.js", import.meta.url),
    "utf8",
  );
  runInContext(
    runtime.replace(
      "  boot();\n})();",
      "  me = { userId: 'synthetic', pages: ['command', 'conversion', 'compliance'], units: [{key:'unit-a',label:'Unit A'}], profile: { role: 'unit-head', exportAndEmail: true } }; hooks();\n})();",
    ),
    context,
  );
  const send = async () => {
    await context.OCTA.compose(
      "owner@care.test",
      "Follow up",
      "Please follow up",
      true,
    );
    const dialog = nodes.findLast((n) => n.tag === "dialog")!;
    const form = dialog.children.find((n) => n.tag === "form")!;
    await form.onsubmit!({ preventDefault() {} });
  };
  run("state.view='command'; navTo('conversion')");
  await send();
  run("go('compliance')");
  await send();
  await run("goBack()");
  await send();
  run("navTo('settings')");
  expect(run("[state.view,NAV_STACK.length]")).toEqual(["conversion", 1]);
  await send();
  await run("drillUnit('Unit A')");
  await send();
  await run("goBack()");
  await send();
  expect(posts.map((p) => p.page)).toEqual([
    "conversion",
    "compliance",
    "conversion",
    "conversion",
    "command-center",
    "conversion",
  ]);
});

it("re-query retains opened departments and hides Case Mix outside applicable views", async () => {
  const { run } = boot();
  run(
    "compExpanded.Cardiology=true; advDeptExpanded.Cardiology=true; cardioOpen=true; state.view='compliance'; gstate.casemix='Surgical';",
  );
  expect(run("caseMixPass({admType:'Medical'})")).toBe(true);
  run("state.view='conversion'");
  expect(run("caseMixPass({admType:'Medical'})")).toBe(false);
  await run("renderPayload(P,{render:false})");
  expect(
    run("[compExpanded.Cardiology,advDeptExpanded.Cardiology,cardioOpen]"),
  ).toEqual([true, true, true]);
});

it("cross-view navigation re-queries without Case Mix on Compliance and restores it on Conversion", () => {
  const { run } = boot();
  run(
    "octaGoCore=realGoCore; gstate.casemix='Surgical'; renderPayload.appliedCaseMix='Surgical'; state.view='conversion'; requested=[]; refreshForFilters=()=>{requested.push(state.view)};",
  );
  run("octaGoCore('compliance')");
  expect(run("requested")).toEqual(["compliance"]);
  run("renderPayload.appliedCaseMix='All'; octaGoCore('conversion')");
  expect(run("requested")).toEqual(["compliance", "conversion"]);
});

it("league unit and matrix Compliance drill return to their exact parent", async () => {
  const { run } = boot();
  run("state.view='cluster'; gstate.persona='cluster'; NAV_STACK=[];");
  await run("drillUnit('Unit A')");
  expect(run("[state.view,NAV_STACK[0].v,NAV_STACK[0].p]")).toEqual([
    "command",
    "cluster",
    "cluster",
  ]);
  await run("goBack()");
  expect(run("state.view")).toBe("cluster");
  await run("drillUnitMetric('Unit A','compliance')");
  expect(run("[state.view,NAV_STACK.length,NAV_STACK[0].v]")).toEqual([
    "compliance",
    1,
    "cluster",
  ]);
  // v21: one Back returns to the matrix, not through the unit's Command Center.
  await run("goBack()");
  expect(run("state.view")).toBe("cluster");
});
