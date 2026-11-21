import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createDrillLoader, LIST_SOURCES } from "../src/octa/data/drill.js";
import { LIST_FILTER_KINDS } from "../src/octa/data/drill-filter.js";
import { DATASETS } from "../src/octa/platform/datasets.js";
import { appSource, bootApp } from "./octa-interactions-harness.js";

const runtimeSource = readFileSync(
  new URL("../../web/public/octa/runtime.js", import.meta.url),
  "utf8",
);

describe("owner-approved minor UI items", () => {
  it("shows a change of rates as % at 2 dp, never pts (item 1)", () => {
    const { run } = bootApp();
    expect(run("octaPpText(6)")).toBe("6.00%");
    expect(run("octaPpText(null)")).toBe("Not available");
    expect(run("shortfallCell(0.85, 0.95, 'up')")).toContain("▼ 10.00%");
    const foot = run(
      "fstepFoot({ curr: 40, prev: 46, goodDir: 'up' })",
    ) as string;
    expect(foot).toContain("▼ 6.00%");
    expect(foot).not.toContain("pts");
    // No display string in the app spells a rate difference as points.
    expect(appSource).not.toMatch(/" pts|-pt gap|pts<\/span>/);
  });

  it("words the KPI comparison by Period and keeps its dates on hover (coordinator item)", () => {
    const { run } = bootApp();
    const card = (period: string) =>
      run(
        `P.meta.period = ${JSON.stringify(period)}; kpiCard({ label: "X", unit: "%", series: [1, 2, 3], currentValue: 40, previousValue: 54.5, comparisonLabel: "2026-10-01 – 2026-10-19", goodDir: "up" })`,
      ) as string;
    expect(card("MoM")).toContain("▼ 14.50% vs last month");
    expect(card("QoQ")).toContain("vs last quarter");
    expect(card("YoY")).toContain("vs last year");
    expect(card("MoM")).toContain(
      'title="Compared with 2026-10-01 – 2026-10-19"',
    );
    expect(card("MoM")).not.toContain("vs 2026-10-01");
  });

  it("keeps the Unit dropdown for leaders drilled into a unit (item 2)", () => {
    const { run, node } = bootApp();
    run("gstate.persona = 'unit'; window.OCTA_PROFILE = { role: 'cxo' }");
    run("syncPersonaFilters()");
    expect(node("gf-unit").style).toMatchObject({ display: "" });
    expect(node("f-unit").innerHTML).toContain("All units");
    run("window.OCTA_PROFILE = { role: 'unit-head' }; syncPersonaFilters()");
    expect(node("gf-unit").style).toMatchObject({ display: "none" });
    // A leader picking All units goes back to their own level.
    run("window.OCTA_PROFILE = { role: 'cluster-head' }");
    run("onUnitFilterChange('All units')");
    expect(run("gstate.persona")).toBe("cluster");
  });

  it("fills the Compliance Rate tile's change against last month, or says it is unavailable (item 3)", () => {
    const { run } = bootApp();
    run(
      "CMD_KPIS = [{ key: 'compliance', currentValue: 52, previousValue: 50, comparisonLabel: '2026-10-01 – 2026-10-19' }]; P.meta.period = 'MoM'",
    );
    const up = run("complianceVsLast({ filtered: false, rate: 52 })") as string;
    expect(up).toContain("▲ 2.00% vs last month");
    expect(up).toContain("delta-good");
    expect(
      run("complianceVsLast({ filtered: true, rate: 52 })") as string,
    ).toContain("Not available");
    run("CMD_KPIS = [{ key: 'compliance', currentValue: 52 }]");
    expect(
      run("complianceVsLast({ filtered: false, rate: 52 })") as string,
    ).toContain("vs last month: Not available");
  });

  it("opens Conversion on Admission when its tab is pressed again (item 4)", () => {
    const { run, context } = bootApp();
    const tab = { textContent: "Conversion – Admission" };
    context.document.querySelectorAll = (s: string) =>
      s === "#svc-tabs button" ? [tab] : [];
    const svcTab = vi.fn();
    run("go = () => {}; state.view = 'conversion'; CONV_TAB = 'USG'");
    context.svcTab = svcTab;
    run("navTo('conversion')");
    expect(svcTab).toHaveBeenCalledWith(tab, "Admission");
  });

  it("names the League BIC column by Base (item 5), Reports shows Payor/Period/Base (item 6)", () => {
    // The BIC column follows the Base and, since 2026-11-21, the league's service tab.
    expect(appSource).toContain(
      'const rateWord = (adv ? "Advised to " : "OP to ") + (isAdm ? "IP" : svcName);',
    );
    expect(appSource).toContain('label: "BIC " + rateWord');
    expect(appSource).not.toContain("BIC Adv to IP");
    expect(appSource).toContain(
      'gf.style.display = v === "settings" ? "none" : "flex"',
    );
    const { run, node } = bootApp();
    const dp = node("dp-wrap");
    node("gfilters").querySelector = () => dp;
    run("octaGoCore('reports')");
    expect(node("gfilters").style).toMatchObject({ display: "flex" });
    expect(dp.style).toMatchObject({ display: "none" });
    expect(node("gf-unit").style).toMatchObject({ display: "none" });
  });

  it("shows compliance at 2 dp and says tap for the status bands (item 7)", () => {
    const { run } = bootApp();
    expect(run("octaPctText(compPct(496, 1000))")).toBe("49.60%");
    expect(appSource).toContain("shown when you tap the status chip");
    expect(appSource).not.toContain("shown on hover over the status chip");
    expect(runtimeSource).toMatch(
      /figures\.captured \/ figures\.billed\) \* 100\)\.toLocaleString\(\s*"en-IN",\s*\{ minimumFractionDigits: 2, maximumFractionDigits: 2 \}/,
    );
  });

  it("starts the date picker at the first month with data (item 8)", () => {
    const { run, node } = bootApp();
    run(
      "DP_MIN = null; P.meta.monthLabels = ['Oct 25','Nov 25','Dec 25','Jan 26']; CMD_KPIS = [{ key: 'compliance', series: [null, null, 40, 41] }, { key: 'opip', series: [null, 0, 0, 5] }]",
    );
    expect(run("dpEarliest()")).toBe("2025-12-01");
    run("syncDateBounds()");
    expect(node("date-from").min).toBe("2025-12-01");
    // Not found yet (history still loading): the series' first month, not cached.
    run("DP_MIN = null; CMD_KPIS = []");
    expect(run("dpEarliest()")).toBe("2025-10-01");
  });

  it("opens a diagnostic insight's department expanded (item 9)", () => {
    const { run } = bootApp();
    run(
      "activeKpis = () => [{ key: 'compliance', label: 'Compliance %', nav: \"go('compliance')\", currentValue: 50 }]; diagFindings = () => [{ short: 'x', dept: 'Cardiology' }]",
    );
    const html = run("cmdInsightRows()") as string;
    expect(html).toContain("octaOpenDepartment('compliance','Cardiology')");
  });

  it("has a status line beside Share view with unit (item 10)", () => {
    expect(appSource).toMatch(
      /Share view with unit<\/button><span id="conv-tpl-note" class="note" role="status"/,
    );
  });

  it("lists a doctor's billed OPD visits from Flash Billed cells (item 11)", async () => {
    const { run } = bootApp();
    expect(run("FLASH_LISTS[2]")).toBe("billedVisits");
    expect(run("FLASH_LISTS[10]")).toBe("billedVisits");
    expect(LIST_SOURCES.billedVisits).toBeTruthy();
    expect(LIST_FILTER_KINDS).toContain("billedVisits");
    expect(DATASETS.billedVisits).toMatchObject({
      page: "reports",
      shape: "patient",
    });
    expect(runtimeSource).toContain("billedVisits: [");
    const source = vi.fn(async () => [] as Record<string, unknown>[]);
    const load = createDrillLoader(source);
    const filter = {
      from: "2026-03-01",
      to: "2026-03-31",
      unitKeys: ["hitech"],
      payor: "All" as const,
      casemix: "All" as const,
      base: "advised" as const,
      doctorLabel: "Dr A",
    };
    expect((await load(filter, "billedVisits", 1, 50, true)).status).toBe(
      "available",
    );
    const sql = source.mock.calls.map((c) => String(c[0])).join("\n");
    expect(sql).toContain("FROM care.opvisit");
    // Every billed visit, not only the ones without a capture; narrowed by the doctor label.
    expect(sql).not.toContain("cap.uhid IS NULL");
    expect(sql).toContain("COALESCE(c.visit_doctor,'(unmapped)')=");
    // Masked reads carry no identifiers, as every other list.
    source.mockClear();
    await load(filter, "billedVisits", 1, 50, false);
    expect(String(source.mock.calls[0]![0])).toContain("NULL::varchar AS uhid");
  });

  it("puts Saved / shared reports beside Download in the Reports toolbar (item 12)", () => {
    expect(runtimeSource).toContain(
      "root.querySelector('[onclick^=\"exportReportXLS\"]')",
    );
    expect(runtimeSource).toContain("if (download) download.after(b);");
  });

  it("checks thresholds as they are typed, within each one's range (item 13)", () => {
    const { run, context } = bootApp();
    const box = (value: string, attrs: Record<string, string>) => ({
      value,
      ...attrs,
      dataset: {},
      style: {},
      setAttribute: vi.fn(),
      setCustomValidity: vi.fn(),
    });
    context.thrPctBox = box("120", { min: "0", max: "100" });
    expect(run("octaCheckThreshold(thrPctBox)")).toBe(false);
    expect(context.thrPctBox.setCustomValidity).toHaveBeenCalledWith(
      "Enter a number from 0 to 100.",
    );
    context.thrPctBox = box("75.5", { min: "0", max: "100" });
    expect(run("octaCheckThreshold(thrPctBox)")).toBe(true);
    context.thrHoursBox = box("-1", { min: "0", max: "" });
    expect(run("octaCheckThreshold(thrHoursBox)")).toBe(false);
    context.thrHoursBox = box("", { min: "0", max: "" });
    expect(run("octaCheckThreshold(thrHoursBox)")).toBe(true);
    expect(appSource).toMatch(
      /<input type="number" min="0"\$\{isPct \? ' max="100"' : ""\} step="any" oninput="octaCheckThreshold\(this\)" id="thr-/,
    );
  });

  it("adds the inline Send pockets to SLMs on the stale item for users who may email (item 14)", () => {
    const { run } = bootApp();
    const rule =
      "({ actions: [{ label: 'Review rescue list →', kind: 'modal', target: 'stalehot' }] })";
    run("window.OCTA_PROFILE = { role: 'slm-head', exportAndEmail: true }");
    expect(run(`ruleActionLinks(${rule})`)).toContain(
      'octaWorkNow()">⚡ Send pockets to SLMs',
    );
    run("window.OCTA_PROFILE = { role: 'doctor' }");
    expect(run(`ruleActionLinks(${rule})`)).not.toContain("octaWorkNow");
    run("window.OCTA_PROFILE = { role: 'unit-head', exportAndEmail: false }");
    expect(run(`ruleActionLinks(${rule})`)).not.toContain("octaWorkNow");
    run("window.OCTA_PROFILE = { role: 'unit-head' }");
    expect(
      run(
        "ruleActionLinks({ actions: [{ label: 'x', kind: 'modal', target: 'lost' }] })",
      ),
    ).not.toContain("octaWorkNow");
  });
});
