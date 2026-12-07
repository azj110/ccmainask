/**
 * am-rpa acceptance tests: PRD Phase 4 US-4.6, US-4.16 and US-4.17, GIVEN / WHEN / THEN. The robot drives a
 * real Chromium against fake OCTA screens served on 127.0.0.1; the adapter, settings and ledger tools are
 * the real ones in the test host. Synthetic lead ids and SLM codes only.
 */
import { afterAll, afterEach, expect, vi } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import { CRM_KEYS } from "../../src/action/crm/settings-defs.js";
import { ROBOT_KEYS } from "../../src/action/crm/rpa/settings-defs.js";
import { runRobotSmoke } from "../../src/action/crm/rpa/smoke.js";
import type { OctaCrm } from "../../src/action/crm/octa-api.js";
import {
  NORTH,
  SOUTH,
  UH_NORTH,
  crmSetup,
  seedOcta,
  slmId,
  type CrmSetup,
} from "./crm-fixtures.js";
import {
  closeBrowser,
  fakeScreens,
  robotOn,
  stopScreens,
  type FakeOctaScreens,
} from "./rpa-fixtures.js";

// Integrator: each story drives a real browser through several screens; under a full gate run that can pass
// the 5 s default, so these get 30 s.
vi.setConfig({ testTimeout: 30_000 });

afterEach(stopScreens);
afterAll(closeBrowser);

const TEST_LEAD = "9000001";
const ADMIN = PRINCIPALS.prodigyAdmin;
const ROBOT_TIMEOUT = 60_000;

type Out = { ok: boolean; result?: unknown };
const res = <T>(o: Out) => o.result as T;

/** Applies a group setting as a process admin (a real version, which the smoke test can change). */
async function apply(s: CrmSetup, key: string, value: string | number) {
  const r = await s.f.settings.apply(ADMIN, {
    key,
    unitKey: null,
    value,
    startsOn: s.host.now().toISOString().slice(0, 10),
  });
  if (!r.ok) throw new Error(JSON.stringify(r));
}

/** The adapter with the fake API, the robot on fake screens seeded with every synthetic lead, robot on. */
async function robotSetup(
  opts: { fallback?: boolean; screens?: (x: FakeOctaScreens) => void } = {},
) {
  const screens = await fakeScreens();
  opts.screens?.(screens);
  let robot: OctaCrm | null = null;
  const proxy: OctaCrm = {
    route: "robot",
    write: (w, o) => robot!.write(w, o),
    read: (id) => robot!.read(id),
  };
  const s = crmSetup({ deps: { robot: proxy } });
  await seedOcta(s);
  const r = robotOn(screens, s.f.settings);
  robot = r.robot;
  for (const u of [NORTH, SOUTH])
    for (const l of await s.unitLeads(u)) screens.lead(l.crmLeadId, l.slm);
  screens.lead(TEST_LEAD, "SLM-A");
  s.set(ROBOT_KEYS.enabled, "on");
  s.set(ROBOT_KEYS.testLeadId, Number(TEST_LEAD));
  s.set(ROBOT_KEYS.smokeHour, 2);
  s.set(ROBOT_KEYS.dataLeadEmails, "data-lead@example.test");
  s.set("crm.support_emails", "crm-support@example.test");
  s.set(CRM_KEYS.route("reassign_lead"), "api");
  if (opts.fallback ?? true)
    await apply(s, CRM_KEYS.robotFallback("reassign_lead"), "on");
  return { s, screens, ...r };
}
type RobotSetup = Awaited<ReturnType<typeof robotSetup>>;

/** A confirmed reassign of one of SLM-A's open north leads to SLM-B. */
async function confirmReassign(x: RobotSetup, key = "k-1") {
  const lead = await x.s.openLead(NORTH, "SLM-A");
  const token = await x.s.previewToken(UH_NORTH, {
    type: "reassign_lead",
    unitKey: NORTH,
    crmLeadId: lead.crmLeadId,
    toSlm: slmId("SLM-B"),
  });
  const out = await x.s.confirm(UH_NORTH, token, key);
  return { lead, out };
}

const smokeDeps = (x: RobotSetup, notified: string[] = []) => ({
  settings: x.s.f.settings,
  robot: x.robot,
  notify: async (n: { toUserId: string }) => {
    notified.push(n.toUserId);
    return { delivered: ["email" as const], failed: [] };
  },
  usersByEmail: async (emails: readonly string[]) =>
    emails.includes("data-lead@example.test") ? ["u-data-lead"] : [],
  db: x.s.f.db,
  table: x.s.f.table,
  now: x.s.host.now,
});

feature("am-rpa: the OCTA robot", () => {
  story("US-4.6", "Fall back to the robot")
    .given(
      "the API fails and reassigning has the robot fallback on",
      async () => {
        const x = await robotSetup();
        x.s.octa.down();
        return x;
      },
    )
    .when("a Unit Head confirms a reassign", (x) => confirmReassign(x))
    .then(
      "the robot makes the change on OCTA's screens and the record shows route robot",
      async ({ lead, out }, x) => {
        const r = res<{
          ok: boolean;
          result: { status: string; route: string; changeId: string };
        }>(out as Out);
        expect(r.ok).toBe(true);
        expect(r.result.status).toBe("done");
        expect(r.result.route).toBe("robot");
        expect(x.screens.leads.get(lead.crmLeadId)!.slm).toBe("SLM-B");
        expect(x.screens.timesApplied(r.result.changeId)).toBe(1);
        const status = await x.s.crm.adapter.status(
          UH_NORTH,
          r.result.changeId,
        );
        expect(status.ok && status.change.route).toBe("robot");
        expect(
          status.ok &&
            status.change.attempts.map((a) => `${a.route} ${a.outcome}`),
        ).toEqual(["api failed", "robot ok"]);
      },
    )
    .then(
      "a screenshot of the read back is kept and referenced in the locked record",
      ({ out }, x) => {
        const changeId = res<{ result: { changeId: string } }>(out as Out)
          .result.changeId;
        const made = x.locked.find(
          (e) =>
            e.ref === `crm_change#${changeId}` && e.detail.outcome === "made",
        );
        expect(made?.detail.route).toBe("robot");
        const shot = x.evidence.shots.get(String(made?.detail.evidence));
        expect(shot?.bytes.length).toBeGreaterThan(1000);
      },
    );

  story("US-4.6", "Fall back to the robot")
    .given("a change the robot already made", async () => {
      const x = await robotSetup();
      const lead = await x.s.openLead(NORTH, "SLM-A");
      const w = {
        type: "reassign_lead" as const,
        crmLeadId: lead.crmLeadId,
        toSlm: "SLM-B",
        ref: "C-repeat-1",
      };
      await x.robot.write(w, { timeoutMs: ROBOT_TIMEOUT });
      return { x, w };
    })
    .when(
      "the same change (same ref) is sent to the robot again",
      async ({ x, w }) =>
        x.robot.write({ ...w, toSlm: "SLM-C" }, { timeoutMs: ROBOT_TIMEOUT }),
    )
    .then("it is a no-op: OCTA was changed once", (_, { x, w }) => {
      expect(x.screens.timesApplied(w.ref)).toBe(1);
      expect(x.screens.leads.get(w.crmLeadId)!.slm).toBe("SLM-B");
      expect(
        x.locked
          .filter((e) => e.ref === `crm_change#${w.ref}`)
          .map((e) => e.detail.outcome),
      ).toEqual(["made", "already_made"]);
    });

  story("US-4.6", "Fall back to the robot")
    .given("the robot on the fake screens", () => robotSetup())
    .when(
      "it sets a follow-up, adds a note and creates a call task",
      async (x) => {
        const lead = await x.s.openLead(SOUTH, "SLM-E");
        const id = lead.crmLeadId;
        const o = { timeoutMs: ROBOT_TIMEOUT };
        await x.robot.write(
          {
            type: "set_follow_up",
            crmLeadId: id,
            followUpOn: "2026-12-05",
            ref: "C-f",
          },
          o,
        );
        await x.robot.write(
          {
            type: "add_note",
            crmLeadId: id,
            note: "Called, will visit",
            outcome: "call back",
            ref: "C-n",
          },
          o,
        );
        await x.robot.write(
          {
            type: "create_call_task",
            crmLeadId: id,
            slm: "SLM-E",
            due: "2026-12-03",
            ref: "C-t",
          },
          o,
        );
        return { id, record: await x.robot.read(id) };
      },
    )
    .then(
      "the lead read back through the screens shows each change",
      ({ record }) => {
        expect(record).toMatchObject({
          followUpOn: "2026-12-05",
          noteRefs: ["C-n"],
          taskRefs: ["C-t"],
          slm: "SLM-E",
        });
      },
    );

  story("US-4.6", "Fall back to the robot")
    .given("a lead id OCTA does not have", () => robotSetup())
    .when("the robot is asked to read it and to change it", async (x) => ({
      read: await x.robot.read("LD-99999"),
      write: await x.robot
        .write(
          {
            type: "reassign_lead",
            crmLeadId: "LD-99999",
            toSlm: "SLM-B",
            ref: "C-nf",
          },
          { timeoutMs: ROBOT_TIMEOUT },
        )
        .then(
          () => "ok",
          (e: { kind?: string }) => e.kind,
        ),
    }))
    .then(
      "the read finds nothing and the change is refused as not found",
      (r, x) => {
        expect(r).toEqual({ read: null, write: "not_found" });
        expect(x.screens.applied.size).toBe(0);
      },
    );

  story("US-4.16", "Robot safety")
    .given(
      "OCTA's lead screen has a new layout the robot does not recognise",
      () =>
        robotSetup({
          screens: (sc) => {
            sc.changedDetail = true;
          },
        }).then((x) => {
          x.s.octa.down();
          return x;
        }),
    )
    .when("a reassign falls back to the robot", (x) => confirmReassign(x))
    .then("the robot stops and nothing is changed", ({ lead }, x) => {
      expect(x.screens.applied.size).toBe(0);
      expect(x.screens.leads.get(lead.crmLeadId)!.slm).toBe("SLM-A");
      expect(x.screens.hits.some((p) => p.endsWith("/reassign"))).toBe(false);
    })
    .then(
      "a screenshot is saved and referenced in the locked record",
      (_, x) => {
        const stop = x.locked.find(
          (e) => e.detail.outcome === "unfamiliar_screen",
        );
        expect(stop?.detail.step).toBe("lead_detail");
        expect(String(stop?.detail.reason)).toContain("Lead details");
        const shot = x.evidence.shots.get(String(stop?.detail.evidence));
        expect(shot?.bytes.length).toBeGreaterThan(1000);
      },
    )
    .then(
      "a ticket is raised and the user is told the change is not made",
      async ({ out }, x) => {
        const r = res<{
          ok: boolean;
          message: string;
          change: { status: string; ticketId: string };
        }>(out as Out);
        expect(r.ok).toBe(false);
        expect(r.change.status).toBe("failed");
        expect(r.change.ticketId).toMatch(/^CRM-T-/);
        expect(r.message).toMatch(/not made/);
        expect(x.s.mails).toHaveLength(1);
        expect(x.s.notices.map((n) => n.kind)).toEqual(["alarm"]);
        expect((await x.s.store.tickets(NORTH))[0]!.why).toBe("routes_failed");
        // Integrator (am-rpa R-1): the ticket names the screen the robot stopped on.
        expect(x.s.mails[0]!.html).toContain("Lead details");
      },
    );

  story("US-4.16", "Robot safety")
    .given(
      "the screen checks expect a field the reassign screen does not show",
      async () => {
        const x = await robotSetup();
        x.s.set(ROBOT_KEYS.labels("reassign"), "New SLM, Priority");
        return x;
      },
    )
    .when("the robot opens the reassign form", async (x) => {
      const lead = await x.s.openLead(NORTH, "SLM-A");
      const w = {
        type: "reassign_lead" as const,
        crmLeadId: lead.crmLeadId,
        toSlm: "SLM-B",
        ref: "C-chk",
      };
      return x.robot.write(w, { timeoutMs: ROBOT_TIMEOUT }).then(
        () => ({ error: null, w }),
        (e: Error & { kind?: string }) => ({ error: e, w }),
      );
    })
    .then(
      "it stops before typing anything, with a screenshot",
      ({ error, w }, x) => {
        expect(error?.kind).toBe("failed");
        expect(error?.message).toContain("missing labels: Priority");
        expect(x.screens.timesApplied(w.ref)).toBe(0);
        expect(x.locked.at(-1)?.detail).toMatchObject({
          step: "reassign",
          outcome: "unfamiliar_screen",
        });
      },
    );

  story("US-4.17", "Nightly smoke test")
    .given(
      "the robot fallback is on and OCTA stops saving on the test lead",
      async () => {
        const x = await robotSetup({ screens: (sc) => (sc.dropSaves = true) });
        await apply(x.s, CRM_KEYS.robotFallback("add_note"), "on");
        await apply(x.s, CRM_KEYS.route("create_call_task"), "robot");
        return x;
      },
    )
    .when("the nightly smoke test runs", async (x) => {
      const notified: string[] = [];
      return { notified, report: await runRobotSmoke(smokeDeps(x, notified)) };
    })
    .then(
      "the robot route is switched off, recorded as the system",
      async ({ report }, x) => {
        expect(report.outcome).toBe("failed");
        expect(report.reason).toBe("failed");
        expect(report.switched?.sort()).toEqual([
          "crm.robot_fallback.add_note=off",
          "crm.robot_fallback.reassign_lead=off",
          "crm.route.create_call_task=api",
        ]);
        const v = await x.s.f.settings.get(
          CRM_KEYS.robotFallback("reassign_lead"),
          null,
        );
        expect(v?.value).toBe("off");
        const h = await x.s.f.settings.history(
          CRM_KEYS.robotFallback("reassign_lead"),
          null,
        );
        expect(h.at(-1)?.changedBy).toBe("system:crm-robot-smoke");
      },
    )
    .then("the data lead is alarmed", ({ notified, report }) => {
      expect(notified).toEqual(["u-data-lead"]);
      expect(report.alarmed).toBe(1);
    })
    .then("a following change uses the API only", async (_, x) => {
      x.s.octa.down();
      const hits = x.screens.hits.length;
      const { out } = await confirmReassign(x, "k-after");
      const r = res<{ change: { status: string; changeId: string } }>(
        out as Out,
      );
      expect(r.change.status).toBe("failed");
      const st = await x.s.crm.adapter.status(UH_NORTH, r.change.changeId);
      expect(st.ok && st.change.attempts.map((a) => a.route)).toEqual(["api"]);
      expect(x.screens.hits.length).toBe(hits);
    });

  story("US-4.17", "Nightly smoke test")
    .given("no test lead is set", async () => {
      const x = await robotSetup();
      x.s.set(ROBOT_KEYS.testLeadId, 0);
      return x;
    })
    .when("the nightly smoke test runs", async (x) =>
      runRobotSmoke(smokeDeps(x)),
    )
    .then(
      "it reports not configured and changes nothing",
      async (report, x) => {
        expect(report).toMatchObject({
          outcome: "not_configured",
          reason: "no_test_lead",
        });
        expect(x.screens.hits).toHaveLength(0);
        const v = await x.s.f.settings.get(
          CRM_KEYS.robotFallback("reassign_lead"),
          null,
        );
        expect(v?.value).toBe("on");
      },
    );

  story("US-4.17", "Nightly smoke test")
    .given("a working robot and a test lead", () => robotSetup())
    .when("the smoke test runs twice in one night", async (x) => {
      const first = await runRobotSmoke(smokeDeps(x));
      const second = await runRobotSmoke(smokeDeps(x));
      return { first, second };
    })
    .then(
      "it passes once, leaves one smoke note on the test lead and keeps the fallback on",
      async ({ first, second }, x) => {
        expect(first.outcome).toBe("passed");
        expect(second.outcome).toBe("already_ran");
        expect(x.screens.leads.get(TEST_LEAD)!.notes.map((n) => n.ref)).toEqual(
          [`robot-smoke-${first.day}`],
        );
        const v = await x.s.f.settings.get(
          CRM_KEYS.robotFallback("reassign_lead"),
          null,
        );
        expect(v?.value).toBe("on");
      },
    );
});
