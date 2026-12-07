/**
 * am-crm-adapter acceptance tests: pipeline transfer (US-4.10 - 4.12), reassign from the digest (US-4.18) and
 * the tool lists by role. GIVEN / WHEN / THEN against the fake OCTA; synthetic data only.
 */
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import {
  ACTION_ROLES,
  ACTION_TOOL_BUDGET_BYTES,
  PER_TOOL_BUDGET_BYTES,
  type Principal,
} from "../../src/action/contracts.js";
import { listing, toolsFor } from "../../src/action/tools/defs.js";
import { runWorklist } from "../../src/action/worklist/jobs.js";
import { worklistDigestSection } from "../../src/action/worklist/digest-section.js";
import { withKnownWrites } from "../../src/action/crm/known.js";
import { CrmStore } from "../../src/action/crm/store.js";
import { FakeOcta } from "../../src/action/crm/fake-octa.js";
import { crmOf } from "../../src/action/crm/tools.js";
import { checkScope } from "../../src/action/scope.js";
import type { ToolsDeps } from "../../src/action/tools/deps.js";
import { peopleBook } from "../../src/action/tools/deps.js";
import type { Progress } from "../../src/action/crm/transfer.js";
import {
  NORTH,
  UH_NORTH,
  apiSetup,
  slmId,
  type CrmSetup,
} from "./crm-fixtures.js";
import { SLMS, TABLE, ist, setup } from "./worklist-fixtures.js";

type Out = { ok: boolean; result?: unknown };
const res = <T = Record<string, unknown>>(o: Out) => o.result as T;

/** Open leads SLM-A holds in syn-north. */
async function openOfA(s: CrmSetup) {
  return (await s.unitLeads(NORTH)).filter(
    (l) => l.outcome === "Open" && l.slm === "SLM-A",
  );
}

const transferArgs = {
  op: "preview",
  unitKey: NORTH,
  fromSlm: "SLM-A",
  toSlm: slmId("SLM-B"),
};

/** A confirmed transfer of SLM-A's leads to SLM-B, batches of 2. */
async function confirmed(prepare: (s: CrmSetup) => void = () => {}) {
  const s = await apiSetup();
  s.set("crm.transfer.batch_size", 2);
  prepare(s);
  const p = await s.call(UH_NORTH, "crm_transfer", transferArgs);
  const r = res<{ ok: boolean; runId: string; preview: { token: string } }>(
    p as Out,
  );
  const out = await s.confirm(UH_NORTH, r.preview.token, "t-1");
  return {
    s,
    runId: r.runId,
    first: res<{ ok: boolean; result: Progress }>(out as Out),
  };
}

feature("am-crm-adapter: pipeline transfer", () => {
  story("US-4.10", "Pipeline transfer preview")
    .given("a departed SLM and a receiving SLM in the same unit", () =>
      apiSetup(),
    )
    .when("a transfer is previewed", async (s) => ({
      s,
      open: await openOfA(s),
      out: await s.call(UH_NORTH, "crm_transfer", transferArgs),
    }))
    .then(
      "the count of open leads is shown by doctor and department",
      ({ open, out }) => {
        const r = res<{
          ok: boolean;
          openLeads: number;
          byDoctor: { name: string; count: number }[];
          byDepartment: { name: string; count: number }[];
          preview: { token: string };
        }>(out as Out);
        expect(r.ok).toBe(true);
        expect(open.length).toBeGreaterThan(3);
        expect(r.openLeads).toBe(open.length);
        const sum = (xs: { count: number }[]) =>
          xs.reduce((n, x) => n + x.count, 0);
        expect(sum(r.byDoctor)).toBe(open.length);
        expect(sum(r.byDepartment)).toBe(open.length);
        const dept = open.filter(
          (l) => l.department === r.byDepartment[0]!.name,
        ).length;
        expect(r.byDepartment[0]!.count).toBe(dept);
        expect(r.preview.token).toBeTruthy();
      },
    )
    .then("nothing moves", ({ s }) => {
      expect(s.octa.calls).toHaveLength(0);
    });

  story("US-4.10", "Pipeline transfer preview")
    .given("a receiving SLM from another unit", () => apiSetup())
    .when("a transfer is previewed", (s) =>
      s.call(UH_NORTH, "crm_transfer", {
        ...transferArgs,
        toSlm: slmId("SLM-D"),
      }),
    )
    .then("it is refused", (out) => {
      expect(res<{ ok: boolean; code: string }>(out as Out)).toMatchObject({
        ok: false,
        code: "slm_out_of_unit",
      });
    });

  story("US-4.11", "Pipeline transfer run")
    .given("a confirmed transfer, batch size 40", () =>
      confirmed((s) => s.set("crm.transfer.batch_size", 40)),
    )
    .when("the bulk runner works through it", async ({ s, runId, first }) => {
      const steps: Progress[] = [first.result];
      for (let i = 0; i < 50; i += 1) {
        const r = await s.crm.transfers.runAll();
        if (!r.runs) break;
        steps.push((await s.crm.transfers.progressOf(runId))!);
      }
      return { s, steps };
    })
    .then(
      "leads move in batches and progress is visible",
      async ({ s, steps }) => {
        const open = await openOfA(s);
        expect(steps[0]!.moved).toHaveLength(40);
        expect(steps[1]!.moved).toHaveLength(80);
        const last = steps.at(-1)!;
        expect(last.status).toBe("done");
        expect(last.moved).toHaveLength(open.length);
        expect(last.unmoved).toHaveLength(0);
        for (const l of open)
          expect(s.octa.records.get(l.crmLeadId)!.slm).toBe("SLM-B");
        expect(s.octa.calls).toHaveLength(open.length);
      },
    )
    .then("the moved leads count at once in Command Center", async ({ s }) => {
      expect(await openOfA(s)).not.toHaveLength(0); // the warehouse is a day old
      expect(
        (await s.crm.adapter.unitLeads(NORTH)).filter(
          (l) => l.outcome === "Open" && l.slm === "SLM-A",
        ),
      ).toHaveLength(0);
    });

  story("US-4.11", "Pipeline transfer run")
    .given("a confirmed transfer where the third lead's write fails", () =>
      confirmed(),
    )
    .when("the runner reaches it", async ({ s, runId }) => {
      const third = (await s.crm.transfers.progressOf(runId)).unmoved[0]!;
      s.octa.failLead(third);
      await s.crm.transfers.runAll();
      return { s, runId, third, p: await s.crm.transfers.progressOf(runId) };
    })
    .then(
      "the run pauses with the list of moved and unmoved leads",
      async ({ s, third, p }) => {
        const open = await openOfA(s);
        expect(p.status).toBe("paused");
        expect(p.moved).toHaveLength(2);
        expect(p.failed).toEqual([third]);
        expect(p.unmoved).toHaveLength(open.length - 2);
        expect(p.pausedReason).toContain(third);
        expect(p.ticketId).toBeTruthy();
        // A paused run is not worked by the runner.
        const before = s.octa.calls.length;
        await s.crm.transfers.runAll();
        expect(s.octa.calls.length).toBe(before);
      },
    );

  story("US-4.11", "Pipeline transfer run")
    .given("a confirmed transfer where a lead reads back wrong", () =>
      confirmed(),
    )
    .when("the runner moves it", async ({ s, runId }) => {
      const next = (await s.crm.transfers.progressOf(runId)).unmoved[0]!;
      s.octa.wrongReadBack(next);
      await s.crm.transfers.runAll();
      return { s, next, p: await s.crm.transfers.progressOf(runId) };
    })
    .then(
      "the mismatch stops the run and raises a ticket",
      async ({ s, next, p }) => {
        expect(p.status).toBe("paused");
        expect(p.failed).toEqual([next]);
        const t = (await s.store.tickets(NORTH)).find(
          (x) => x.crmLeadId === next,
        );
        expect(t!.why).toBe("mismatch");
      },
    );

  story("US-4.11", "Pipeline transfer run")
    .given(
      "a transfer confirmed outside the allowed hours (22:00 IST)",
      async () => {
        const s = await apiSetup({ now: "2026-12-01T16:30:00.000Z" });
        const p = await s.call(UH_NORTH, "crm_transfer", transferArgs);
        const r = res<{ runId: string; preview: { token: string } }>(p as Out);
        await s.confirm(UH_NORTH, r.preview.token, "t-1");
        return { s, runId: r.runId };
      },
    )
    .when("the runner runs", async ({ s, runId }) => {
      await s.crm.transfers.runAll();
      return s.crm.transfers.progressOf(runId);
    })
    .then("nothing moves until the hours open", (p, { s }) => {
      expect(p.status).toBe("running");
      expect(p.moved).toHaveLength(0);
      expect(s.octa.calls).toHaveLength(0);
    });

  story("US-4.12", "Resume")
    .given("a transfer paused by a failure", async () => {
      const c = await confirmed();
      const third = (await c.s.crm.transfers.progressOf(c.runId)).unmoved[0]!;
      c.s.octa.failLead(third);
      await c.s.crm.transfers.runAll();
      c.s.octa.heal();
      return { ...c, third };
    })
    .when(
      "the Unit Head resumes it and the runner finishes",
      async ({ s, runId }) => {
        const before = [...s.octa.calls];
        s.set("crm.transfer.batch_size", 40);
        const r = await s.call(UH_NORTH, "crm_transfer", {
          op: "resume",
          runId,
        });
        for (let i = 0; i < 50; i += 1)
          if (!(await s.crm.transfers.runAll()).runs) break;
        return { r, before, p: await s.crm.transfers.progressOf(runId) };
      },
    )
    .then("only the unmoved leads are attempted", ({ before, p }, { s }) => {
      const movedFirst = new Set(
        before
          .filter((w) => s.octa.timesApplied(w.ref) === 1)
          .map((w) => w.crmLeadId),
      );
      expect(movedFirst.size).toBe(2);
      const after = s.octa.calls.slice(before.length).map((w) => w.crmLeadId);
      for (const id of after) expect(movedFirst.has(id)).toBe(false);
      expect(p.status).toBe("done");
      expect(p.unmoved).toHaveLength(0);
    });

  story("US-4.12", "Resume")
    .given("a paused transfer", async () => {
      const c = await confirmed();
      const third = (await c.s.crm.transfers.progressOf(c.runId)).unmoved[0]!;
      c.s.octa.failLead(third);
      await c.s.crm.transfers.runAll();
      return c;
    })
    .when("another unit's leader asks to resume it", ({ s, runId }) =>
      s.call(PRINCIPALS.clusterHead, "crm_transfer", { op: "resume", runId }),
    )
    .then("only the confirmer or a Prodigy admin may resume it", (out) => {
      expect(res<{ ok: boolean; code: string }>(out as Out)).toMatchObject({
        ok: false,
        code: "not_confirmer",
      });
    });

  story("US-4.11", "Pipeline transfer run")
    .given("the default route (manual)", async () => {
      const s = await apiSetup();
      s.set("crm.route.transfer_pipeline", "manual");
      return s;
    })
    .when("a transfer is confirmed", async (s) => {
      const p = await s.call(UH_NORTH, "crm_transfer", transferArgs);
      const r = res<{ preview: { token: string } }>(p as Out);
      return res<{ result: Progress }>(
        (await s.confirm(UH_NORTH, r.preview.token, "t-1")) as Out,
      );
    })
    .then("one ticket goes to support and nothing reaches OCTA", (r, s) => {
      expect(r.result.status).toBe("manual");
      expect(s.mails).toHaveLength(1);
      expect(s.octa.calls).toHaveLength(0);
    });
});

feature("am-crm-adapter: reassign from the digest", () => {
  story("US-4.18", "Reassign from the digest")
    .given(
      "a lead untouched for 48 hours in the south Unit Head's digest",
      async () => {
        const w = setup(ist("2026-11-28", "10:30"));
        await runWorklist(w.d);
        w.clock.now = ist("2026-11-29", "10:30");
        await runWorklist(w.d);
        w.clock.now = ist("2026-11-30", "10:30");
        await runWorklist(w.d);
        const section = await worklistDigestSection(
          { db: w.db, table: TABLE },
          { role: "unit-head", unitKeys: ["syn-south"] },
          "2026-12-01",
        );
        const lead = section!.untouched[0]!;
        const octa = new FakeOcta("api").lead(lead.crmLeadId, lead.slmName);
        const uh: Principal = PRINCIPALS.unitHeadSouth;
        const tools = {
          db: w.db,
          table: TABLE,
          now: () => w.clock.now,
          settings: w.settings,
          people: peopleBook(
            [
              {
                userId: uh.userId,
                name: "Synthetic Unit Head",
                role: uh.role,
                unitKeys: [...uh.unitKeys],
                reportsTo: null,
                channel: "email",
              },
            ],
            null,
          ),
        } as unknown as ToolsDeps;
        w.settings.overrides.set("crm.route.reassign_lead", "api");
        const store = new CrmStore(w.db, TABLE);
        const crm = crmOf({
          tools,
          store,
          octa,
          robot: null,
          leads: w.leads,
          slms: async () => SLMS,
          locked: async () => {},
          supportMail: async () => "sent",
          scopeCheck: checkScope,
        });
        return { w, crm, lead, uh, octa, store };
      },
    )
    .when(
      "they choose reassign, confirm the preview, and the next worklist is built",
      async ({ w, crm, lead, uh, store }) => {
        w.clock.now = ist("2026-12-01", "09:30");
        const listed = await crm.adapter.untouched(uh, "syn-south");
        const to = SLMS.find(
          (s) => s.unitKeys.includes("syn-south") && s.slmName !== lead.slmName,
        )!;
        const pv = await crm.adapter.previewFor(uh, {
          type: "reassign_lead",
          unitKey: "syn-south",
          crmLeadId: lead.crmLeadId,
          fields: { toSlm: to.userId },
        });
        if (!pv.ok) throw new Error(pv.message);
        const done = await crm.adapter.apply({
          token: pv.preview.token,
          userId: uh.userId,
        });
        w.d.leads = withKnownWrites(
          w.leads,
          store,
          () => w.clock.now,
          async () => 3,
        );
        w.clock.now = ist("2026-12-01", "10:30");
        await runWorklist(w.d);
        const next = await w.store.items(to.userId, "2026-12-01");
        return { listed, pv, done, to, next };
      },
    )
    .then(
      "the preview starts from the 48-hour item",
      ({ listed, pv }, { lead }) => {
        expect(
          "leads" in listed && listed.leads.map((l) => l.crmLeadId),
        ).toContain(lead.crmLeadId);
        expect(pv.ok && pv.warnings.join(" ")).toMatch(
          /Untouched for \d+ hours/,
        );
      },
    )
    .then(
      "the lead moves to the chosen SLM and appears on that SLM's next worklist",
      ({ done, to, next }, { lead, octa }) => {
        expect(done.status).toBe("done");
        expect(octa.records.get(lead.crmLeadId)!.slm).toBe(to.slmName);
        expect(next.map((r) => r.item.crmLeadId)).toContain(lead.crmLeadId);
      },
    )
    .then("it leaves the untouched list", async (_r, { crm, uh, lead }) => {
      const after = await crm.adapter.untouched(uh, "syn-south");
      expect(
        "leads" in after && after.leads.map((l) => l.crmLeadId),
      ).not.toContain(lead.crmLeadId);
    });
});

feature("am-crm-adapter: tools by role", () => {
  story("US-1.10", "Claude sees only the tools of the caller's role")
    .given(
      "every Action MCP role, with the CRM tools added",
      () => ACTION_ROLES,
    )
    .when("the tool list is built per role", (roles) =>
      roles.map((role) => {
        const tools = toolsFor(role).map(listing);
        return {
          role,
          names: tools.map((t) => t.name),
          bytes: JSON.stringify(tools).length,
          biggest: Math.max(...tools.map((t) => JSON.stringify(t).length)),
        };
      }),
    )
    .then(
      "each list fits the budget, and only leaders see the CRM tools",
      (lists) => {
        for (const l of lists) {
          expect(l.bytes, l.role).toBeLessThanOrEqual(ACTION_TOOL_BUDGET_BYTES);
          expect(l.biggest, l.role).toBeLessThanOrEqual(PER_TOOL_BUDGET_BYTES);
        }
        const sees = (role: string) =>
          lists.find((l) => l.role === role)!.names.includes("crm_change");
        for (const r of [
          "unit-head",
          "cluster-head",
          "group-ceo",
          "prodigy-admin",
        ])
          expect(sees(r), r).toBe(true);
        for (const r of [
          "slm",
          "marketing",
          "analyst",
          "unit-staff",
          "medical-director",
        ])
          expect(sees(r), r).toBe(false);
      },
    );

  story("US-4.8", "Scope on changes")
    .given("an SLM", () => apiSetup())
    .when("they call crm_change", async (s) => {
      const lead = await s.openLead(NORTH, "SLM-B");
      return {
        s,
        out: await s.call(PRINCIPALS.slmB, "crm_change", {
          type: "set_follow_up",
          unitKey: NORTH,
          crmLeadId: lead.crmLeadId,
          followUpOn: "2026-12-04",
        }),
      };
    })
    .then("it is refused and nothing changes", ({ s, out }) => {
      expect(out.ok).toBe(false);
      expect(s.octa.calls).toHaveLength(0);
    });
});
