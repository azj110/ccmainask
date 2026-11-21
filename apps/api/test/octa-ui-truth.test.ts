import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";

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

type FakeNode = {
  id: string;
  value: string;
  disabled: boolean;
  title: string;
  options: FakeNode[];
  className: string;
  textContent: string;
  innerHTML: string;
  style: Record<string, string>;
  parentNode?: FakeNode;
  children: FakeNode[];
  [key: string]: unknown;
};

function boot(mutate: (payload: typeof fixture) => void = () => {}) {
  const nodes = new Map<string, FakeNode>();
  const dateControl = { style: { display: "" } };
  const makeNode = (id: string): FakeNode => {
    const self: FakeNode = {
      id,
      value: "",
      disabled: false,
      title: "",
      options: [],
      className: "",
      textContent: "",
      innerHTML: "",
      style: {},
      children: [],
      classList: { contains: () => false, add() {}, remove() {}, toggle() {} },
      querySelectorAll: () => [],
      querySelector(selector: string) {
        return selector === ".octa-chart-na"
          ? (self.children.find((c) => c.className === "octa-chart-na") ?? null)
          : makeNode(selector);
      },
      appendChild(child: FakeNode) {
        self.children.push(child);
        self.options.push(child);
      },
      prepend() {},
      replaceChildren() {},
      remove() {},
      getContext: () => ({}),
    };
    return self;
  };
  const node = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, makeNode(id));
    return nodes.get(id)!;
  };
  const document = {
    addEventListener() {},
    dispatchEvent() {},
    querySelector: () => makeNode("query"),
    querySelectorAll: (selector: string) =>
      selector === "#gfilters .dp-wrap" ? [dateControl] : [],
    createElement: () => makeNode("created"),
    getElementById: node,
  };
  const built: string[] = [];
  const payload = structuredClone(fixture);
  mutate(payload);
  const context = createContext({
    document,
    console,
    CustomEvent: class {},
    OCTA_PAYLOAD: payload,
    built,
    Chart: class {
      static defaults = { font: {} };
      constructor(ctx: unknown, cfg: { data: unknown }) {
        built.push(JSON.stringify(cfg.data));
      }
      destroy() {}
    },
  });
  context.window = context;
  context.scrollTo = () => {};
  runInContext(source, context);
  const run = (code: string) => runInContext(code, context);
  run("refreshForFilters=async()=>{};");
  return { node, run, context, built, dateControl };
}

describe("OCTA v21 shows no sample or unbacked content", () => {
  it("ships no sample series, sample notice or unbacked claim", () => {
    for (const text of [
      "95, 98, 90, 93, 91, 74, 68, 67",
      "Sample build",
      "FIELD BLANK IN CRM",
      "Competitor leakage",
      "biggest leakage",
      "in production",
      "Star Health",
      "Aarogyasri",
      "CGHS",
      "Hitech City",
      "OPP_BENCHMARK",
      "the 95% benchmark",
      "r.cap < 70",
      ">76 <",
      "the 26 admitted",
    ])
      expect(source, text).not.toContain(text);
  });

  it.each([
    ["empty", []],
    ["null", [null, null]],
  ])("draws no chart for a %s series and says so", (_, series) => {
    const { node, run, context, built } = boot();
    const box = node("box");
    node("chart").parentNode = box;
    context.series = series;
    run(
      "makeChart('chart',{type:'line',data:{labels:['A','B'],datasets:[{data:series}]}})",
    );
    expect(built).toEqual([]);
    expect(box.children.map((c) => c.textContent)).toEqual(["Not available"]);
    expect(node("chart").style.display).toBe("none");
  });

  it("still draws a real zero and clears the note when data returns", () => {
    const { node, run, built } = boot();
    const box = node("box");
    node("chart").parentNode = box;
    run("makeChart('chart',{data:{datasets:[{data:[null]}]}})");
    expect(box.children).toHaveLength(1);
    run("makeChart('chart',{data:{datasets:[{data:[0,0]}]}})");
    expect(built).toHaveLength(1);
    expect(node("chart").style.display).toBe("");
  });

  it("conversion draws no capture trend and asserts no lead-loss cause", () => {
    const { node, run, built } = boot((payload) => {
      payload.db.conversion.moveHospital.vol = null;
    });
    run("renderConversion()");
    const html = node("view-conversion").innerHTML;
    expect(built.join()).not.toContain("95");
    expect(html).not.toContain("moved to another hospital");
    expect(html).toContain("where advised leads originate · Not available");
    // Service tabs fill from their own read when opened; no placeholder figures are drawn.
    expect(html).toContain(
      '<div id="svc-other" style="display:none;margin-top:16px"></div>',
    );
    expect(html).toContain("Pipeline · as on today");
    // The card's title says "as on today"; its footer shows the value only when there is one.
    expect(html).not.toContain("Pipeline value · as on today");
  });

  it("shows a moved-hospital count only when the source supplies one", () => {
    const { node, run } = boot((payload) => {
      payload.db.conversion.moveHospital.vol = 7;
    });
    run("renderConversion()");
    expect(node("view-conversion").innerHTML).toContain(
      "7 patients moved to another hospital",
    );
  });

  it("offers challenge values only from source rows, and Payor as the global choices", () => {
    const empty = boot();
    empty.run("mountFiltersFor('pipeline')");
    expect(empty.node("pipe-chal").disabled).toBe(true);
    expect(empty.node("pipe-chal").title).toBe("Not available");
    expect(empty.node("pipe-chal").options).toEqual([]);
    const sourced = boot((payload) => {
      const row = Array(12).fill(null);
      row[6] = "Payor from source";
      row[9] = "Challenge from source";
      payload.db.pipeline.fullDetail = [row];
    });
    sourced.run("mountFiltersFor('pipeline')");

    expect(sourced.node("pipe-chal").options.map((o) => o.textContent)).toEqual(
      ["Challenge from source"],
    );
  });
});

describe("OCTA v21 colours come from approved targets only", () => {
  it("never evaluates default rule thresholds, even when a target is approved", () => {
    const { run, context } = boot((payload) => {
      payload.config.targetApproved = true;
      payload.config.engine = {};
    });
    context.OCTARules = {
      evaluateGroup() {
        throw new Error("default thresholds evaluated");
      },
    };
    expect(run("getGroup().version")).toBe("unavailable");
  });

  it("has no capture benchmark without an approved compliance target", () => {
    const { node, run } = boot((payload) => {
      payload.config.targetApproved = true;
      payload.deptEcon = {
        Cardiology: { opd3mo: 100, adv: 0.1, conv: 0.1, arpd: 1000 },
      };
      payload.db.compliance.depts = [["Cardiology", 100, 10]];
    });
    run(
      "CMD_KPIS=[{key:'compliance',targetApproved:false,target:95}]; DEPT_ECON=P.deptEcon;",
    );
    expect(run("oppBenchmark()")).toBeNull();
    expect(run("oppRows().length")).toBe(0);
    run("renderCapGapBody()");
    expect(node("capgap-host").innerHTML).toContain("Not available");
    expect(node("capgap-host").innerHTML).not.toContain("95");
  });

  it("uses the approved target, not a fixed number, as the benchmark", () => {
    const { run } = boot((payload) => {
      payload.config.targetApproved = true;
    });
    run("CMD_KPIS=[{key:'compliance',targetApproved:true,target:80}]");
    expect(run("oppBenchmark()")).toBe(80);
  });
});

describe("OCTA v21 PRD navigation behaviour", () => {
  it("routes the Advised % card to the Advised page (D-53 card routing)", () => {
    const { run } = boot();
    run("var seen=[]; go=(v)=>seen.push(v); goService('advrate')");
    expect(run("seen")).toEqual(["advised"]);
  });

  it("hides the date control and states the as-on date on Pipeline only", () => {
    const { node, run, dateControl } = boot();
    node("dp-panel").style.display = "block";
    run("VIEWMETA.pipeline.w=pipelineAsOn(); selectView('pipeline')");
    expect(dateControl.style.display).toBe("none");
    expect(node("dp-panel").style.display).toBe("none");
    expect(node("window-label").innerHTML).toBe(
      "Pipeline as on Mon, 2 Nov 2026",
    );
    run("selectView('conversion')");
    expect(dateControl.style.display).toBe("");
  });

  it("states the as-on date inside the Pipeline view", () => {
    const { node, run } = boot();
    run("renderPipeline()");
    expect(node("view-pipeline").innerHTML).toContain(
      "Pipeline as on Mon, 2 Nov 2026 · open leads under 90 days",
    );
  });

  it("does not tag Pipeline as month-to-date", () => {
    expect(source).toContain(
      '!["reports", "settings", "pipeline"].includes(v)',
    );
  });

  it("Back survives tab switches one step at a time", async () => {
    const { run } = boot();
    // CTI/Non-CTI is a Compliance-only choice (owner decision), so the trail starts there.
    run("octaGoCore=(v,o)=>selectView(v,o); state.view='compliance';");
    run("gstate.payor='CTI'; navTo('command'); gstate.payor='All';");
    run("navTo('conversion')");
    expect(run("NAV_STACK.length")).toBe(2);
    await run("goBack()");
    expect(run("[state.view,gstate.payor]")).toEqual(["command", "All"]);
    await run("goBack()");
    expect(run("[state.view,gstate.payor,NAV_STACK.length]")).toEqual([
      "compliance",
      "CTI",
      0,
    ]);
  });

  it("renders a clickable breadcrumb and jumps straight to a level", async () => {
    const { node, run } = boot();
    run("octaGoCore=(v,o)=>selectView(v,o); state.view='command';");
    run("go('compliance'); go('conversion'); go('pipeline')");
    const crumb = node("crumb");
    expect(crumb.innerHTML).toContain('onclick="jumpCrumb(0)"');
    expect(crumb.innerHTML).toContain('onclick="jumpCrumb(2)"');
    expect(crumb.innerHTML).toContain(
      '<span aria-current="page">Admission Pipeline</span>',
    );
    await run("jumpCrumb(1)");
    expect(run("[state.view,NAV_STACK.length]")).toEqual(["compliance", 1]);
    await run("jumpCrumb(99)");
    expect(run("state.view")).toBe("compliance");
  });

  it("a tab click starts a new trail but Back and the old trail still return", async () => {
    const { node, run } = boot();
    run("octaGoCore=(v,o)=>selectView(v,o); state.view='command';");
    run("go('compliance'); navTo('conversion')");
    const crumb = node("crumb");
    expect(crumb.innerHTML).not.toContain("jumpCrumb");
    expect(crumb.style.display).toBe("none");
    run("go('pipeline')");
    expect(crumb.innerHTML).toContain('onclick="jumpCrumb(2)"');
    expect(crumb.innerHTML).not.toContain("jumpCrumb(0)");
    await run("goBack()");
    await run("goBack()");
    expect(run("state.view")).toBe("compliance");
    expect(crumb.innerHTML).toContain('onclick="jumpCrumb(0)"');
    await run("goBack()");
    expect(crumb.innerHTML).toBe("Daily Operations Briefing");
    expect(crumb.style.display).toBe("");
  });
});
