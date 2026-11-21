import { describe, expect, it, vi } from "vitest";
import { appSource, bootApp } from "./octa-interactions-harness.js";

// User-reported issues on the live old design (2026-11-21), U1-U11.
describe("UAT user fixes", () => {
  const fillAddUser = (node: (id: string) => Record<string, unknown>) => {
    node("au-id").value = "slow.person";
    node("au-pass").value = "a-long-temp-pass-123";
    node("au-name").value = "Slow Person";
    node("au-role").value = "cxo";
  };

  it("U1: a saved account that answers late still clears the form and shows in the directory", async () => {
    const directory = vi.fn(async () => [{ userId: "slow.person" }]);
    const { node, run } = bootApp(undefined, {
      request: vi.fn(async () => {
        throw Object.assign(new Error("Data unavailable (504). Retry."), {
          status: 504,
        });
      }),
      staffDirectory: directory,
    });
    fillAddUser(node);
    await run("addUserFromForm()");
    expect(node("add-user-status").textContent).toMatch(/slow\.person added/);
    expect(node("au-id").value).toBe("");
    expect(directory).toHaveBeenLastCalledWith({ highlight: "slow.person" });
  });

  it("U1: a failed save whose account is not in the directory keeps the form and says why", async () => {
    const { node, run } = bootApp(undefined, {
      request: vi.fn(async () => {
        throw Object.assign(new Error("Data unavailable (504). Retry."), {
          status: 504,
        });
      }),
      staffDirectory: vi.fn(async () => [{ userId: "someone.else" }]),
    });
    fillAddUser(node);
    await run("addUserFromForm()");
    expect(node("add-user-status").textContent).toMatch(/504/);
    expect(node("au-id").value).toBe("slow.person");
  });

  it("U1: a taken User ID says so instead of a settings message", async () => {
    const { node, run } = bootApp(undefined, {
      request: vi.fn(async () => {
        throw Object.assign(new Error("Settings changed."), { status: 409 });
      }),
      staffDirectory: vi.fn(async () => [{ userId: "slow.person" }]),
    });
    fillAddUser(node);
    await run("addUserFromForm()");
    expect(node("add-user-status").textContent).toMatch(/already exists/);
  });

  it("U3: each league service tab reads that service's own rate", () => {
    const { run } = bootApp((p) => {
      const unit = Object.values(p.units)[0] as {
        matrix: Record<string, { op: number | null; adv: number | null }>;
      };
      unit.matrix = {
        ...unit.matrix,
        opip: { op: null, adv: 0.3 },
        oppet: { op: null, adv: 0.42 },
        opusg: { op: null, adv: 0.17 },
      };
    });
    const body = (svc: string) =>
      run(
        `BASIS='adv'; ACTIVE_LEAGUE_SERVICE=${JSON.stringify(svc)}; leagueBody(getGroup().units)`,
      ) as string;
    expect(body("Admission")).toContain("30.00%");
    expect(body("Admission")).toContain("Admitted to IP");
    expect(body("PET-CT")).toContain("42.00%");
    expect(body("PET-CT")).toContain("Advised to PET-CT");
    expect(body("PET-CT")).not.toContain("Admitted to IP");
    expect(body("USG")).toContain("17.00%");
  });

  it("U7: several Compliance departments narrow the tiles on the server and the tables here", () => {
    const sectionCards = vi.fn(async () => ({}));
    const { run } = bootApp(
      (p) => {
        p.db.compliance.depts = [
          ["Cardiology", 100, 60, 0],
          ["Neurology", 80, 40, 0],
          ["Urology", 50, 45, 0],
        ];
      },
      { sectionCards },
    );
    const names = ["Cardiology", "Urology"];
    run(`state.view='compliance'; COMP_DEPTS=${JSON.stringify(names)}`);
    const view = run("complianceView()") as { depts: [string][] };
    expect(view.depts.map((d) => d[0]).sort()).toEqual([...names].sort());
    expect(sectionCards).toHaveBeenCalledWith("compliance", {
      departments: JSON.stringify(names),
    });
  });

  it("U8: the column chooser has a Close button and closes on request", () => {
    expect(appSource).toContain('onclick="toggleConvCols(false)"');
    const { node, run } = bootApp();
    node("conv-col-panel").style = { display: "block" };
    run("toggleConvCols(false)");
    expect((node("conv-col-panel").style as { display: string }).display).toBe(
      "none",
    );
  });

  it("U9: the funnel footer says 'vs last month' in full", () => {
    const { run } = bootApp();
    expect(run("fstepFoot({ curr: 20, prev: 18, goodDir: 'up' })")).toContain(
      "vs last month",
    );
  });

  it("U11: a chart colour given as a CSS token is resolved before the canvas paints it", () => {
    const { run } = bootApp();
    run(
      "document.documentElement = {}; getComputedStyle = () => ({ getPropertyValue: (n) => (n === '--red' ? ' #f94839' : '') })",
    );
    const cfg = run(
      "(() => { const c = { data: { datasets: [{ backgroundColor: ['var(--red)', '#C7CEDC'], borderColor: 'var(--red)' }] } }; resolveChartColors(c); return c; })()",
    ) as {
      data: { datasets: { backgroundColor: string[]; borderColor: string }[] };
    };
    expect(cfg.data.datasets[0].backgroundColor).toEqual([
      "#f94839",
      "#C7CEDC",
    ]);
    expect(cfg.data.datasets[0].borderColor).toBe("#f94839");
  });
});
