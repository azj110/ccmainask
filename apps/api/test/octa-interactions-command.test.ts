import { describe, expect, it } from "vitest";
import { approve, bootApp } from "./octa-interactions-harness.js";

describe("Command Center sections (PRD D.1)", () => {
  it("is the cards and the tables, nothing else, on every level (review 2026-11-25)", () => {
    const { run, node } = bootApp();
    run("renderCommand(); renderGroup(); renderCluster()");
    for (const view of ["command", "group", "cluster"]) {
      const html = node("view-" + view).innerHTML as string;
      const at = [
        'class="home-bar"',
        'class="kgrid kgrid-4"',
        'class="league-tabs ov-svc"',
        'class="tbl no-sort ov-mom"',
        "CONGO specialties",
      ].map((mark) => {
        const position = html.indexOf(mark);
        expect(position, view + " " + mark).toBeGreaterThan(-1);
        return position;
      });
      expect(at).toEqual([...at].sort((a, b) => a - b));
      for (const gone of [
        "unit vitals",
        "Admission Volume",
        "Top 3 specialties",
        "Priorities",
        "Diagnostics",
        "Capacity gap",
        "Problem Doctors",
        "Performance Matrix",
      ])
        expect(html, view).not.toContain(gone);
    }
  });

  it("names missing sections in plain words, only on their own page", () => {
    const { run } = bootApp((p) => {
      p.meta.unavailable = {
        reportsFlash: {},
        config: {},
        opp: {},
        slmConverted: {},
      };
    });
    expect(run("unavailableSentence('command')")).toBe("");
    const reports = run("unavailableSentence('reports')") as string;
    expect(reports).toContain("Flash report");
    expect(reports).not.toMatch(/reportsFlash|config|opp|slmConverted/);
  });

  it("writes dates the v21 way, in hospital time", () => {
    const { run } = bootApp();
    expect(run("octaDay('2026-07-04')")).toBe("Sat, 4 Jul 2026");
    expect(run("octaDay('2026-11-01T20:00:00Z')")).toBe("Mon, 2 Nov 2026");
    expect(run("octaDay('not a date')")).toBe("not a date");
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
});
