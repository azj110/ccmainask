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
    // Review 2026-12-02: no Lead Source chart, no trend panel; the cards open a trend pop-up.
    expect(html).not.toContain("where advised leads originate");
    expect(html).not.toContain("trend-panel");
    expect(html).toContain("Click any card to see its trend");
    // Service tabs fill from their own read when opened; no placeholder figures are drawn.
    expect(html).toContain(
      '<div id="svc-other" style="display:none;margin-top:16px"></div>',
    );
    // The pipeline card is the dates' pipeline with today's total in its footer (review 2026-12-03);
    // its title no longer repeats the dates, and Lost reads the same way (owner 2026-12-07).
    expect(html).toMatch(/class="fs-lbl">Pipeline</);
    expect(html).not.toContain("these dates<");
    expect(html).toContain("Overall pipeline");
    expect(html).toContain("Overall lost");
    expect(html).not.toContain("without ARPD");
  });

  it("says how many lost patients chose another hospital, from the lost reasons (review 2026-12-03)", () => {
    const { node, run } = boot((payload) => {
      payload.db.conversion.moveHospital.vol = 7;
      payload.db.conversion.leadLost.vol = 10;
      payload.db.conversion.leadLost.reasons = [
        ["Move to Another Hospital", 4],
        ["Personal reasons", 6],
      ];
    });
    run("renderConversion()");
    const html = node("view-conversion").innerHTML;
    // From the chart's own reason rows, not the old separate tile.
    expect(html).toContain("<b>4</b> patients chose another hospital");
    expect(html).toContain("40.00% of lost");
    expect(html).not.toContain("moved to another hospital");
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
});

describe("OCTA v21 PRD navigation behaviour", () => {
  it("routes the Advised % card to the Advised page (D-53 card routing)", () => {
    const { run } = boot();
    run("var seen=[]; go=(v)=>seen.push(v); goService('advrate')");
    expect(run("seen")).toEqual(["advised"]);
  });

  // Owner-approved mockup (2026-12-02): the Pipeline page's dates pick when its leads were advised.
  it("shows the date control on Pipeline and says the leads are open as on today", () => {
    const { node, run, dateControl } = boot();
    dateControl.style.display = "none";
    run("VIEWMETA.pipeline.w=pipelineAsOn(); selectView('pipeline')");
    expect(dateControl.style.display).toBe("");
    const window = run("octaWindowText(P.meta.window.label)");
    expect(node("window-label").innerHTML).toBe(
      "Advised " + window + " · open as on Mon, 2 Nov 2026",
    );
    run("selectView('conversion')");
    expect(dateControl.style.display).toBe("");
  });

  // Owner 2026-12-08: the dates line under the filters repeated the header and went; the cards hint
  // stays, at the right; Stale & valuable says how it counts.
  it("keeps the dates in the header only and explains Stale & valuable", () => {
    const { node, run } = boot();
    run("renderPipeline()");
    const html = node("view-pipeline").innerHTML;
    expect(html).not.toContain("open as on");
    expect(html).toContain(
      '<div class="pf-top"><span class="pf-tip">Click on the cards',
    );
    expect(html).toContain(
      "How this table counts leads.</b> Stale = an open lead",
    );
    expect(node("view-pipeline").innerHTML).toContain(
      "every lead since go-live that is neither won nor lost, whatever its advice date",
    );
  });

  // Owner 2026-12-08: Payor Wise Conversion shows the payor groups picked (All to start, one at least,
  // several side by side) and narrows to several departments and doctors at once.
  it("Payor Wise Conversion picks payor groups and several departments and doctors", () => {
    const { run } = boot();
    expect(run("PW_SHOW")).toEqual([0]);
    run("pwSide(0)");
    expect(run("PW_SHOW")).toEqual([0]);
    run("pwSide(2); pwSide(1)");
    expect(run("PW_SHOW")).toEqual([0, 1, 2]);
    run("pwSide(0)");
    expect(run("PW_SHOW")).toEqual([1, 2]);
    run("PW_DEPTS=['Cardiology','Neurology']; PW_DOCS=['Dr A']");
    expect(run("pwNarrow()")).toEqual({
      departments: JSON.stringify(["Cardiology", "Neurology"]),
      doctors: JSON.stringify(["Dr A"]),
    });
    run("PW_DEPTS=[]; PW_DOCS=[]");
    expect(run("pwNarrow()")).toEqual({});
  });

  // Owner 2026-12-08: the hero cards' trendline follows Period as Command Center's does.
  it("Payor Wise Conversion trendline: last three months, quarters added up before dividing", () => {
    const { run } = boot();
    const month = (key: string, billed: number, his: number) => ({
      key,
      cells: {
        billed: [billed, billed / 2, billed / 2],
        his: [his, his / 2, his / 2],
      },
    });
    const months = [
      month("2026-07", 100, 10),
      month("2026-08", 100, 20),
      month("2026-09", 200, 20),
      month("2026-10", 100, 30),
      month("2026-11", 300, 30),
    ];
    const mom = run(
      `pwTrend(${JSON.stringify(months.slice(-3))}, "opipEr", 0, "MoM")`,
    );
    expect(mom).toEqual({
      points: [10, 30, 10],
      labels: ["Sep", "Oct", "Nov"],
    });
    expect(
      run(`pwTrend(${JSON.stringify(months.slice(-3))}, "billed", 1, "MoM")`)
        .points,
    ).toEqual([100, 50, 150]);
    // Q3 is (10+20+20)/(100+100+200), Q4 so far (Oct–Nov) is 60/400.
    const qoq = run(`pwTrend(${JSON.stringify(months)}, "opipEr", 0, "QoQ")`);
    expect(qoq.labels).toEqual(["Q3 2026", "Q4 (Oct–Nov)"]);
    expect(qoq.points).toEqual([12.5, 15]);
    // No Period, no trendline.
    expect(run("gstate.period='off'; pwTrendSpan()")).toBeNull();
    expect(run("gstate.period='MoM'; pwTrendSpan().period")).toBe("MoM");
  });

  it("does not tag Pipeline or the Conversion report as month-to-date", () => {
    expect(source).toContain(
      '!["reports", "settings", "pipeline", "conversion"].includes(v)',
    );
  });

  it("Back survives tab switches one step at a time", async () => {
    const { run } = boot();
    // CTI/Non-CTI is a Pipeline-only choice (owner, 2026-12-07), so the trail starts there.
    // As released on Pipeline (hidden until then, owner 2026-12-08).
    run(
      "PAYOR_FILTER_VIEWS.push('pipeline'); octaGoCore=(v,o)=>selectView(v,o); state.view='pipeline';",
    );
    run("gstate.payor='CTI'; navTo('command'); gstate.payor='All';");
    run("navTo('conversion')");
    expect(run("NAV_STACK.length")).toBe(2);
    await run("goBack()");
    expect(run("[state.view,gstate.payor]")).toEqual(["command", "All"]);
    await run("goBack()");
    expect(run("[state.view,gstate.payor,NAV_STACK.length]")).toEqual([
      "pipeline",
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
