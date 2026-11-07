import { describe, expect, it } from "vitest";
import { approve, bootApp } from "./octa-interactions-harness.js";

describe("Command Center sections (PRD D.1)", () => {
  it("emits every section in PRD order", () => {
    const { run, node } = bootApp();
    run("window.OCTA_PROFILE = { admin: true }; renderCommand()");
    const html = node("view-command").innerHTML as string;
    const at = [
      'class="kgrid kgrid-4"',
      // Owner decision 2026-11-07: v21's order, then the PRD-only blocks in PRD order, each closed under an expander.
      'class="cmd-mom-wrap"',
      'id="cmd-focus"',
      'id="cmdx-priorities"',
      'id="pri-queue"',
      'id="cmdx-insights"',
      'id="cmd-insights"',
      'id="cmdx-diagnostics"',
      'id="cmd-diag"',
      'id="cmdx-compliance"',
      'id="cmd-compliance-visual"',
      'id="cmdx-capacity"',
      'id="insight-grid"',
      'id="cmdx-doctors"',
      'id="cmd-problem-doctors"',
    ].map((mark) => {
      const position = html.indexOf(mark);
      expect(position, mark).toBeGreaterThan(-1);
      return position;
    });
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("stays neutral and says so with no approved targets", () => {
    const { run, node } = bootApp();
    run("renderCommand()");
    expect(
      String(node("pri-queue").innerHTML) +
        String(node("pri-queue").textContent),
    ).toMatch(/targets have not been saved/i);
    expect(node("view-command").innerHTML).not.toContain("sev-red");
    expect(node("view-command").innerHTML).not.toContain("sev-amber");
  });

  it("drives the queue and insights from approved targets only", () => {
    const { run, node } = bootApp((p) =>
      approve(p, {
        COMPLIANCE_TARGET: 0.95,
        STALE_RED: 0.3,
        STALE_WARN: 0.2,
        STALE_EXCELLENT: 0.05,
      }),
    );
    run("renderCommand()");
    const queue = node("pri-queue").innerHTML as string;
    expect(queue).toMatch(/Capture compliance/);
    expect(queue).toMatch(/sev-red|sev-amber/);
    expect(queue).toMatch(/stale/i);
    expect(queue).toContain("octaOpenDepartment(&#39;compliance&#39;");
    // No approved advised norm in this payload, so that family does not speak.
    expect(run("unitRuleResult(ACTIVE_UNIT).states.advisory.band")).toBe(
      "NEUTRAL",
    );
  });

  it("names missing sections in plain words, only on their own page", () => {
    const { run } = bootApp((p) => {
      p.meta.unavailable = { focus: {}, config: {}, opp: {}, slmConverted: {} };
    });
    const command = run("unavailableSentence('command')") as string;
    expect(command).toContain("Top specialties to focus on");
    expect(command).not.toMatch(/focus,|config|opp|slmConverted/);
    expect(run("unavailableSentence('reports')")).toBe("");
  });

  it("writes dates the v21 way, in hospital time", () => {
    const { run } = bootApp();
    expect(run("octaDay('2026-07-04')")).toBe("Sat, 4 Jul 2026");
    expect(run("octaDay('2026-11-01T20:00:00Z')")).toBe("Mon, 2 Nov 2026");
    expect(run("octaDay('not a date')")).toBe("not a date");
  });

  it("shows Diagnostics to every Command role and keeps provenance Admin-only", () => {
    const { run, node } = bootApp((p) =>
      approve(p, { COMPLIANCE_TARGET: 0.95 }),
    );
    run("window.OCTA_PROFILE = { admin: false }; renderCommand()");
    const html = node("view-command").innerHTML as string;
    expect(html).toContain('id="cmd-diag"');
    expect(node("cmd-diag").innerHTML).not.toMatch(/[A-Z]{3,}_[A-Z]{2,}/);
    expect(html).not.toContain("Configuration provenance");
  });

  it("lists every rule family's state in the diagnostic panel", () => {
    const { run, node } = bootApp((p) =>
      approve(p, { COMPLIANCE_TARGET: 0.95 }),
    );
    run("window.OCTA_PROFILE = { admin: true }; renderCommand()");
    const diag = node("cmd-diag").innerHTML as string;
    expect(diag).toContain("Prescription capture compliance");
    expect(diag).toMatch(/No target set/);
  });

  it("group view evaluates per-unit approved targets", () => {
    const { run } = bootApp((p) => approve(p, { COMPLIANCE_TARGET: 0.95 }));
    const group = run("GROUP_CACHE=null; getGroup()");
    expect(group.version).toBe("approved-targets");
    expect(group.priorities.length).toBe(1);
    expect(group.priorities[0].family).toBe("compliance");
    expect(group.units[0].score).toBeNull();
  });

  it("group view stays unavailable with no approval", () => {
    const { run } = bootApp();
    const group = run("GROUP_CACHE=null; getGroup()");
    expect(group.priorities.length).toBe(0);
    expect(group.units[0].score).toBeNull();
  });

  it("invents no zero average for an empty doctor directory", () => {
    const { run, node } = bootApp();
    run("renderCommand()");
    expect(run("adviseGapData().orgAvg")).toBeNull();
    expect(node("insight-grid").innerHTML).not.toContain(">0%<");
  });

  it("offers Pipeline, SLM and Reports routes to leadership", () => {
    const { run, node } = bootApp();
    run("renderCommand()");
    const html = node("view-command").innerHTML as string;
    for (const view of ["pipeline", "slm", "reports"])
      expect(html).toContain(`go(&#39;${view}&#39;)`);
  });
});
