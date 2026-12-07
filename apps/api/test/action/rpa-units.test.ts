/**
 * am-rpa unit tests on a fake page (no browser): step timeouts, the localhost guard, the master switch and
 * service login, a lead OCTA does not have, a different lead opened, the screen matcher, and the smoke
 * test's gates. Synthetic ids only.
 */
import { describe, expect, it } from "vitest";
import { OctaError } from "../../src/action/crm/octa-api.js";
import type { ScreenPage } from "../../src/action/crm/rpa/driver.js";
import {
  assertLocalOnly,
  createOctaRobot,
  memoryEvidence,
} from "../../src/action/crm/rpa/robot.js";
import { matchScreen, pathWithin } from "../../src/action/crm/rpa/screens.js";
import {
  ROBOT_KEYS,
  ROBOT_SETTING_DEFINITIONS,
} from "../../src/action/crm/rpa/settings-defs.js";
import { runRobotSmoke } from "../../src/action/crm/rpa/smoke.js";
import { checkAllowed } from "../../src/action/settings/definitions.js";
import { crmSetup } from "./crm-fixtures.js";

const BASE = "http://127.0.0.1:9";

/** A page that shows one fixed screen; `hang` makes goto never finish. */
function fakePage(
  screen: {
    url: string;
    headings?: string[];
    labels?: string[];
    fields?: Record<string, string>;
    notice?: string | null;
  },
  opts: { hang?: boolean } = {},
): ScreenPage & { closed: boolean } {
  const p = {
    closed: false,
    goto: () => (opts.hang ? new Promise<void>(() => {}) : Promise.resolve()),
    url: () => screen.url,
    headings: async () => screen.headings ?? [],
    labels: async () => screen.labels ?? [],
    fill: async () => {},
    press: async () => {},
    field: async (t: string) => screen.fields?.[t] ?? null,
    list: async () => [],
    notice: async () => screen.notice ?? null,
    screenshot: async () => new Uint8Array([1, 2, 3]),
    close: async () => {
      p.closed = true;
    },
  };
  return p;
}

function robotWith(page: ScreenPage, set: Record<string, string | number>) {
  const s = crmSetup();
  s.set(ROBOT_KEYS.enabled, "on");
  for (const [k, v] of Object.entries(set)) s.set(k, v);
  const locked: unknown[] = [];
  const robot = createOctaRobot({
    baseUrl: BASE,
    openPage: async () => page,
    login: async () => ({ user: "robot-test", password: "fake-screens-only" }),
    settings: s.f.settings,
    evidence: memoryEvidence().store,
    locked: async (e) => {
      locked.push(e);
    },
  });
  return { robot, locked, s };
}

const W = {
  type: "add_note" as const,
  crmLeadId: "LD-00001",
  note: "synthetic",
  outcome: null,
  ref: "C-1",
};

async function kindOf(p: Promise<unknown>) {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof OctaError ? e.kind : "other";
  }
}

describe("am-rpa robot units", () => {
  it("refuses any base address that is not localhost", () => {
    expect(() => assertLocalOnly("https://octa.example.com")).toThrow(
      /localhost/,
    );
    expect(() => assertLocalOnly("file:///tmp/x")).toThrow();
    expect(() => assertLocalOnly("not a url")).toThrow();
    expect(() => assertLocalOnly("http://localhost:4000/")).not.toThrow();
    expect(() => assertLocalOnly("http://127.0.0.1:4000")).not.toThrow();
  });

  it("is not configured while the master switch is off or without a login", async () => {
    const page = fakePage({ url: `${BASE}/octa/login` });
    const off = robotWith(page, { [ROBOT_KEYS.enabled]: "off" });
    expect(await kindOf(off.robot.write(W, { timeoutMs: 5000 }))).toBe(
      "not_configured",
    );
    const s = crmSetup();
    s.set(ROBOT_KEYS.enabled, "on");
    const noLogin = createOctaRobot({
      baseUrl: BASE,
      openPage: async () => page,
      login: async () => null,
      settings: s.f.settings,
      evidence: memoryEvidence().store,
      locked: async () => {},
    });
    expect(await kindOf(noLogin.read("LD-00001"))).toBe("not_configured");
  });

  it("times out a step that does not finish, and closes the page", async () => {
    const page = fakePage({ url: `${BASE}/octa/login` }, { hang: true });
    const { robot } = robotWith(page, {
      [ROBOT_KEYS.actionTimeoutSeconds]: 2,
    });
    const t0 = Date.now();
    expect(await kindOf(robot.write(W, { timeoutMs: 60_000 }))).toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(page.closed).toBe(true);
  });

  it("keeps the whole change inside the adapter's timeout", async () => {
    const page = fakePage({ url: `${BASE}/octa/login` }, { hang: true });
    const { robot } = robotWith(page, {
      [ROBOT_KEYS.actionTimeoutSeconds]: 60,
    });
    const t0 = Date.now();
    expect(await kindOf(robot.write(W, { timeoutMs: 300 }))).toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it("stops with a screenshot on an address that is not the expected screen", async () => {
    const page = fakePage({
      url: `${BASE}/somewhere/else`,
      headings: ["Sign in"],
      labels: ["User name", "Password"],
    });
    const { robot, locked } = robotWith(page, {});
    expect(await kindOf(robot.write(W, { timeoutMs: 5000 }))).toBe("failed");
    expect(locked).toHaveLength(1);
    expect(locked[0]).toMatchObject({
      actor: "system:crm-robot",
      ref: "crm_change#C-1",
      detail: { step: "sign_in", outcome: "unfamiliar_screen" },
    });
  });

  it("matches screens by address, headings and labels, ignoring case and spacing", async () => {
    const page = fakePage({
      url: `${BASE}/octa/leads/LD-1`,
      headings: ["lead  DETAILS"],
      labels: ["Lead id", "Assigned SLM"],
    });
    expect(
      await matchScreen(page, BASE, "lead_detail", {
        headings: ["Lead details"],
        labels: ["Lead id", "assigned slm"],
      }),
    ).toEqual({ ok: true });
    expect(
      await matchScreen(page, BASE, "lead_detail", {
        headings: ["Lead details", "Activity"],
        labels: ["Lead id"],
      }),
    ).toEqual({ ok: false, reason: "missing headings: Activity" });
    expect(pathWithin(BASE, "http://127.0.0.1:10/octa/login")).toBeNull();
    expect(pathWithin(`${BASE}/crm/`, `${BASE}/crm/octa/login?x=1`)).toBe(
      "/octa/login",
    );
  });

  it("gives every robot setting a best-practice default its own rule allows", () => {
    for (const def of ROBOT_SETTING_DEFINITIONS)
      expect(checkAllowed(def, def.bestPractice), def.key).toBeNull();
    const byKey = new Map(ROBOT_SETTING_DEFINITIONS.map((d) => [d.key, d]));
    expect(byKey.get(ROBOT_KEYS.enabled)?.bestPractice).toBe("off");
    expect(byKey.get(ROBOT_KEYS.testLeadId)?.bestPractice).toBe(0);
  });
});

describe("am-rpa smoke test gates", () => {
  const deps = (s: ReturnType<typeof crmSetup>, robot: unknown) => ({
    settings: s.f.settings,
    robot: robot as never,
    notify: async () => ({ delivered: [], failed: [] }),
    usersByEmail: async () => [],
    db: s.f.db,
    table: s.f.table,
    now: s.host.now,
  });
  const robotStub = {
    route: "robot" as const,
    write: async () => {
      throw new Error("must not be called");
    },
    read: async () => null,
  };

  it("waits for the smoke hour (IST)", async () => {
    const s = crmSetup(); // 10:00 IST
    s.set(ROBOT_KEYS.smokeHour, 23);
    s.set(ROBOT_KEYS.testLeadId, 9000001);
    expect((await runRobotSmoke(deps(s, robotStub))).outcome).toBe("not_due");
  });

  it("is not configured without a robot or with the robot switched off", async () => {
    const s = crmSetup();
    s.set(ROBOT_KEYS.testLeadId, 9000001);
    expect(await runRobotSmoke(deps(s, null))).toMatchObject({
      outcome: "not_configured",
      reason: "no_robot",
    });
    expect(await runRobotSmoke(deps(s, robotStub))).toMatchObject({
      outcome: "not_configured",
      reason: "robot_switched_off",
    });
  });
});
