/**
 * Lane am-admin-gaps: the Changes page's reads and writes (CRM list, detail, retry, transfers, cancel), the
 * Rules page's built-in rules view, Run detection now (route, confirm_write and data_status op "run"), the
 * setting simulation replay (US-1.18), the setting-change notice kind (US-1.17) and the empty owner-address
 * warnings. Synthetic units, SLM codes and lead ids only: no patient detail anywhere.
 */
import { describe, expect, it } from "vitest";
import type {
  Notice,
  Principal,
  WriteResult,
} from "../../src/action/contracts.js";
import {
  ACTION_ROLES,
  ACTION_TOOL_BUDGET_BYTES,
} from "../../src/action/contracts.js";
import { listing, toolsFor } from "../../src/action/tools/defs.js";
import type { ToolsDeps } from "../../src/action/tools/deps.js";
import {
  changeDetail,
  changesList,
  previewCancel,
  previewRetry,
  transfersList,
} from "../../src/action/admin/crm-admin.js";
import {
  dataStatusRun,
  detectRuns,
  isDataStatusRun,
  previewDetectRun,
} from "../../src/action/admin/detect-run.js";
import { builtinRules } from "../../src/action/admin/rules-admin.js";
import {
  OWNER_ADDRESS_WARNINGS,
  ownerAddressWarning,
} from "../../src/action/admin/owner-addresses.js";
import {
  createSettingsReplay,
  replayable,
} from "../../src/action/admin/settings-replay.js";
import { ADMIN_KEYS } from "../../src/action/admin/settings-defs.js";
import { settingsView } from "../../src/action/tools/settings-ops.js";
import { definitionFor } from "../../src/action/settings/definitions.js";
import { SettingsService } from "../../src/action/settings/service.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import { auditPk } from "../../src/action/ledger/keys.js";
import { unitPk } from "../../src/action/worklist/keys.js";
import { RULES } from "../../src/action/detection/rules/index.js";
import { noticeMessage } from "../../src/action/notify/staff-text.js";
import { noticeMail } from "../../src/action/notify/email.js";
import { readFeedSnapshot } from "../../src/action/feed-gate.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import {
  NORTH,
  UH_NORTH,
  UH_SOUTH,
  apiSetup,
  slmId,
  type CrmSetup,
} from "./crm-fixtures.js";
import {
  UNITS,
  setup as detectionSetup,
  syntheticSource,
} from "./detection-fixtures.js";
import { TABLE, fakeNotify, scopeCheck } from "./ledger-fakes.js";
import {
  NOW as FEED_NOW,
  REFRESHED,
  YESTERDAY as FEED_YESTERDAY,
  fakeRunner,
  fullRows,
  setRow,
} from "../action-feed-fixtures.js";

type Out = { ok: boolean; result?: unknown };
const res = <T = Record<string, unknown>>(o: unknown) => (o as Out).result as T;
const PATIENT_LIKE = /\b\d{10}\b|UHID|patient/i;

// ---------------------------------------------------------------------------------------------
// Changes page
// ---------------------------------------------------------------------------------------------

async function failedChange(): Promise<{ s: CrmSetup; changeId: string }> {
  const s = await apiSetup();
  s.octa.down();
  s.robot.down();
  s.set("crm.robot_fallback.reassign_lead", "on");
  const lead = await s.openLead(NORTH, "SLM-A");
  const token = await s.previewToken(UH_NORTH, {
    type: "reassign_lead",
    unitKey: NORTH,
    crmLeadId: lead.crmLeadId,
    toSlm: slmId("SLM-B"),
  });
  await s.confirm(UH_NORTH, token);
  const [c] = await s.store.changes(NORTH);
  return { s, changeId: c!.changeId };
}

describe("am-admin-gaps: Changes page", () => {
  it("lists a leader's changes with counts, and filters by status, route and type", async () => {
    const { s, changeId } = await failedChange();
    const all = await changesList(s.f, UH_NORTH, {});
    if (!all.ok) throw new Error(JSON.stringify(all));
    expect(all.total).toBe(1);
    expect(all.byStatus).toEqual({ failed: 1 });
    expect(all.changes[0]).toMatchObject({
      changeId,
      unitKey: NORTH,
      type: "reassign_lead",
      status: "failed",
      requestedBy: UH_NORTH.userId,
    });
    const none = await changesList(s.f, UH_NORTH, { status: "done" });
    expect(none.ok && none.changes).toEqual([]);
    const byType = await changesList(s.f, UH_NORTH, { type: "add_note" });
    expect(byType.ok && byType.changes).toEqual([]);
    expect(JSON.stringify(all)).not.toMatch(PATIENT_LIKE);
  });

  it("refuses another unit and a role that is not a leader", async () => {
    const { s } = await failedChange();
    expect(
      await changesList(s.f, UH_NORTH, { unit: "syn-south" }),
    ).toMatchObject({ ok: false, code: "out_of_scope" });
    expect(await changesList(s.f, PRINCIPALS.slmB, {})).toMatchObject({
      ok: false,
      code: "role_not_allowed",
    });
    // A Unit Head of the other unit cannot open the change.
    const [c] = await s.store.changes(NORTH);
    expect(await changeDetail(s.f, UH_SOUTH, c!.changeId)).toMatchObject({
      ok: false,
    });
  });

  it("shows one change with its ticket, and a failed change can be retried through preview and confirm", async () => {
    const { s, changeId } = await failedChange();
    const d = await changeDetail(s.f, UH_NORTH, changeId);
    if (!d.ok) throw new Error(JSON.stringify(d));
    expect(d.ticket).toMatchObject({ why: "routes_failed", mail: "sent" });
    expect(d.retry.allowed).toBe(true);
    s.octa.heal();
    const p = await previewRetry(s.f, UH_NORTH, changeId);
    if (!("preview" in p)) throw new Error(JSON.stringify(p));
    expect(p.warnings[0]).toContain(changeId);
    const out = await s.confirm(UH_NORTH, p.preview.token, "retry-1");
    expect(
      res<{ ok: boolean; result: { status: string } }>(out).result.status,
    ).toBe("done");
    const after = await changesList(s.f, UH_NORTH, {});
    expect(after.ok && after.byStatus).toEqual({ failed: 1, done: 1 });
    // The first request stays failed and is still retryable only as its own new request.
    const again = await changeDetail(s.f, UH_NORTH, changeId);
    expect(again.ok && again.change.status).toBe("failed");
  });

  it("does not retry a change that is done", async () => {
    const s = await apiSetup();
    const lead = await s.openLead(NORTH, "SLM-A");
    const token = await s.previewToken(UH_NORTH, {
      type: "reassign_lead",
      unitKey: NORTH,
      crmLeadId: lead.crmLeadId,
      toSlm: slmId("SLM-B"),
    });
    await s.confirm(UH_NORTH, token);
    const [c] = await s.store.changes(NORTH);
    const d = await changeDetail(s.f, UH_NORTH, c!.changeId);
    expect(d.ok && d.retry.allowed).toBe(false);
    expect(await previewRetry(s.f, UH_NORTH, c!.changeId)).toMatchObject({
      ok: false,
      code: "not_retryable",
    });
  });

  it("lists a paused transfer, and its confirmer cancels it through preview and confirm, with an audit row", async () => {
    const s = await apiSetup();
    s.set("crm.transfer.batch_size", 2);
    s.octa.down();
    const p = await s.call(UH_NORTH, "crm_transfer", {
      op: "preview",
      unitKey: NORTH,
      fromSlm: "SLM-A",
      toSlm: slmId("SLM-B"),
    });
    const r = res<{ runId: string; preview: { token: string } }>(p);
    await s.confirm(UH_NORTH, r.preview.token, "t-1");
    const list = await transfersList(s.f, UH_NORTH, NORTH);
    if (!list.ok) throw new Error(JSON.stringify(list));
    const row = list.transfers.find((t) => t.runId === r.runId)!;
    expect(row.status).toBe("paused");
    expect(row).toMatchObject({ canResume: true, canCancel: true });
    // Somebody else may not cancel it.
    expect(
      await previewCancel(s.f, PRINCIPALS.groupCeo, r.runId),
    ).toMatchObject({ ok: false, code: "not_confirmer" });
    const c = await previewCancel(s.f, UH_NORTH, r.runId);
    if (!c.ok) throw new Error(JSON.stringify(c));
    const out = await s.confirm(UH_NORTH, c.preview.token, "cancel-1");
    expect(res<{ ok: boolean; result: { status: string } }>(out)).toMatchObject(
      { ok: true, result: { status: "cancelled" } },
    );
    const audit = s.f.db
      .items(s.f.table)
      .filter((i) => i.action === "crm.transfer_cancelled");
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toMatch(PATIENT_LIKE);
    const after = await transfersList(s.f, UH_NORTH, NORTH);
    expect(
      after.ok && after.transfers.find((t) => t.runId === r.runId),
    ).toMatchObject({
      status: "cancelled",
      canCancel: false,
      canResume: false,
    });
  });

  it("refuses a cancel whose transfer moved on since the preview (409)", async () => {
    const s = await apiSetup();
    s.set("crm.transfer.batch_size", 2);
    s.octa.down();
    const p = await s.call(UH_NORTH, "crm_transfer", {
      op: "preview",
      unitKey: NORTH,
      fromSlm: "SLM-A",
      toSlm: slmId("SLM-B"),
    });
    const r = res<{ runId: string; preview: { token: string } }>(p);
    await s.confirm(UH_NORTH, r.preview.token, "t-1");
    const c = await previewCancel(s.f, UH_NORTH, r.runId);
    if (!c.ok) throw new Error(JSON.stringify(c));
    const run = (await s.store.run(r.runId))!;
    await s.store.saveRun(run, { ...run, updatedAt: "2026-12-07T05:00:00Z" });
    const out = await s.confirm(UH_NORTH, c.preview.token, "cancel-2");
    expect(res<WriteResult<unknown>>(out)).toMatchObject({
      ok: false,
      reason: "conflict",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Run detection now
// ---------------------------------------------------------------------------------------------

/** The ledger tools' deps with the detection job on the synthetic data, clock on 2026-11-13 (IST). */
async function detectSetup(day = "2026-11-13") {
  const s = await apiSetup({ now: `${day}T04:45:00.000Z` });
  const job = detectionSetup(day);
  (s.f as ToolsDeps).detectJob = async () => job.d;
  return { s, job, f: s.f as ToolsDeps };
}

const UH_SYN_SOUTH: Principal = UH_SOUTH;

describe("am-admin-gaps: Run detection now", () => {
  it("previews, runs once on confirm through the job's path, audits counts only, and is idempotent", async () => {
    const { s, job, f } = await detectSetup();
    const p = await previewDetectRun(f, UH_NORTH, { unitKey: NORTH });
    if (!p.ok) throw new Error(JSON.stringify(p));
    expect(p.preview.proposed).toMatchObject({
      unitKey: NORTH,
      day: "2026-11-12",
    });
    const out = await s.confirm(UH_NORTH, p.preview.token, "run-1");
    const r = res<{ ok: boolean; result: { status: string } }>(out);
    expect(r).toMatchObject({ ok: true, result: { status: "ran" } });
    // The job's own run record: the daily run skips this unit and day.
    expect(
      await job.db.get(
        job.d.table,
        "ACTIONJOB#RUN",
        `detect#2026-11-12#${NORTH}`,
      ),
    ).toBeTruthy();
    const audit = f.db
      .items(f.table)
      .filter((i) => i.action === "detection.run_now");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.pk).toBe(auditPk("2026-11-13"));
    expect(JSON.stringify(audit)).not.toMatch(PATIENT_LIKE);
    // A second preview says it already ran.
    expect(
      await previewDetectRun(f, UH_NORTH, { unitKey: NORTH }),
    ).toMatchObject({ ok: false, code: "already_ran" });
    // The same confirm again answers the first result (idempotency key), nothing new is run.
    const again = await s.confirm(UH_NORTH, p.preview.token, "run-1");
    expect(res<{ ok: boolean }>(again).ok).toBe(true);
    expect(
      f.db.items(f.table).filter((i) => i.action === "detection.run_now"),
    ).toHaveLength(1);
  });

  it("refuses while the day's data is incomplete (feed gate)", async () => {
    const { f } = await detectSetup();
    // syn-south's 2026-11-12 is the planted missing day of the synthetic data.
    const p = await previewDetectRun(f, UH_SYN_SOUTH, { unitKey: "syn-south" });
    expect(p).toMatchObject({ ok: false, code: "not_actionable_day" });
  });

  it("refuses another unit, a non-leader, a future day and a day past the catch-up window", async () => {
    const { f } = await detectSetup();
    expect(
      await previewDetectRun(f, UH_NORTH, { unitKey: "syn-south" }),
    ).toMatchObject({ ok: false, code: "out_of_scope" });
    expect(
      await previewDetectRun(f, PRINCIPALS.slmB, { unitKey: NORTH }),
    ).toMatchObject({ ok: false, code: "role_not_allowed" });
    expect(
      await previewDetectRun(f, UH_NORTH, {
        unitKey: NORTH,
        day: "2026-11-13",
      }),
    ).toMatchObject({ ok: false, code: "invalid_day" });
    expect(
      await previewDetectRun(f, UH_NORTH, {
        unitKey: NORTH,
        day: "2026-09-01",
      }),
    ).toMatchObject({ ok: false, code: "invalid_day" });
  });

  it("is rate-limited per unit and hour (detection.run_now_per_hour)", async () => {
    const { s, f } = await detectSetup();
    s.set(ADMIN_KEYS.runNowPerHour, 1);
    const p = await previewDetectRun(f, UH_NORTH, { unitKey: NORTH });
    if (!p.ok) throw new Error(JSON.stringify(p));
    await s.confirm(UH_NORTH, p.preview.token, "run-1");
    const next = await previewDetectRun(f, UH_NORTH, {
      unitKey: NORTH,
      day: "2026-11-11",
    });
    expect(next).toMatchObject({ ok: false, code: "rate_limited" });
  });

  it("lists recent runs with data status and the hourly use", async () => {
    const { s, f } = await detectSetup();
    const p = await previewDetectRun(f, UH_NORTH, { unitKey: NORTH });
    if (!p.ok) throw new Error(JSON.stringify(p));
    await s.confirm(UH_NORTH, p.preview.token, "run-1");
    const r = await detectRuns(f, UH_NORTH, NORTH);
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.configured).toBe(true);
    expect(r.usedThisHour).toBe(1);
    expect(r.days[0]).toMatchObject({ day: "2026-11-12" });
    expect(r.days[0]!.ran).not.toBeNull();
  });

  it("data_status op run previews for one unit, as Claude's door", async () => {
    const { f } = await detectSetup();
    expect(isDataStatusRun({ op: "run" })).toBe(true);
    expect(isDataStatusRun({ op: "status" })).toBe(false);
    const p = await dataStatusRun(f, UH_NORTH, { op: "run", units: [NORTH] });
    expect(p).toMatchObject({ ok: true, preview: { operation: "detect_run" } });
    expect(
      await dataStatusRun(f, UH_NORTH, {
        op: "run",
        units: [NORTH, "syn-south"],
      }),
    ).toMatchObject({ ok: false });
    expect(
      await dataStatusRun(f, null, { op: "run", units: [NORTH] }),
    ).toMatchObject({ ok: false, code: "role_not_allowed" });
  });
});

// ---------------------------------------------------------------------------------------------
// Rules page
// ---------------------------------------------------------------------------------------------

describe("am-admin-gaps: Rules page", () => {
  it("lays out each built-in rule's switch and thresholds, with versions and who changed what", async () => {
    const s = await apiSetup();
    const admin = PRINCIPALS.prodigyAdmin;
    const key = "detection.target.compliance_pct";
    const prior = await s.f.settings.get(key, null);
    const applied = await s.f.settings.apply(admin, {
      key,
      unitKey: null,
      value: Number(prior!.value) + 5,
      startsOn: "2026-12-08",
      note: "Raise the bar",
    });
    expect(applied.ok).toBe(true);
    const b = await builtinRules(s.f, admin);
    if (!b.ok) throw new Error(JSON.stringify(b));
    expect(b.rules.map((r) => r.name)).toEqual(RULES.map((r) => r.name));
    const comp = b.rules.find((r) => r.name === "compliance-gap")!;
    expect(comp.thresholds[0]).toMatchObject({
      key,
      simulate: true,
      canChange: { ok: true },
    });
    expect(comp.thresholds[0]!.history[0]).toMatchObject({
      changedBy: admin.userId,
      note: "Raise the bar",
    });
    expect(b.changes[0]).toMatchObject({ key, changedBy: admin.userId });
    // A Unit Head reads, but cannot change a group setting.
    const uh = await builtinRules(s.f, UH_NORTH);
    expect(uh.ok && uh.shared[0]!.canChange.ok).toBe(false);
    // An SLM does not see the page.
    expect(await builtinRules(s.f, PRINCIPALS.slmB)).toMatchObject({
      ok: false,
      code: "role_not_allowed",
    });
  });
});

// ---------------------------------------------------------------------------------------------
// US-1.18 simulation replay
// ---------------------------------------------------------------------------------------------

function replaySetup(
  over: Partial<Parameters<typeof createSettingsReplay>[0]> = {},
  now = new Date("2026-11-20T04:45:00Z"),
) {
  const db = memoryDb();
  const { notify } = fakeNotify();
  let reader: SettingsService | null = null;
  const replay = createSettingsReplay({
    settings: { get: (k, u, d) => reader!.get(k, u, d) },
    counts: syntheticSource(),
    db,
    table: TABLE,
    unitKeys: UNITS,
    now: () => now,
    ...over,
  });
  const settings = new SettingsService({
    db,
    table: TABLE,
    scopeCheck,
    notify,
    processAdmins: async () => ["u-admin", "u-review"],
    now: () => now,
    replay,
  });
  reader = settings;
  return { db, settings };
}

const ADMIN = PRINCIPALS.prodigyAdmin;

describe("am-admin-gaps: setting simulation (US-1.18)", () => {
  it("replays a detection threshold on the job's counts and reports findings", async () => {
    const { settings } = replaySetup();
    const r = await settings.simulate(ADMIN, {
      key: "detection.min_base",
      unitKey: null,
      value: 1000,
      startsOn: "2026-11-21",
    });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.report.deltas.proposals).toBeLessThanOrEqual(0);
    expect(r.report.deltas.escalations).toBe(0);
    expect(r.report.details?.length).toBeGreaterThan(0);
    expect(r.report.note).toBeTruthy();
  });

  it("switching a rule off never adds proposals", async () => {
    const { settings } = replaySetup();
    const r = await settings.simulate(ADMIN, {
      key: RULES[0]!.setting,
      unitKey: null,
      value: "off",
      startsOn: "2026-11-21",
    });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.report.deltas.proposals).toBeLessThanOrEqual(0);
  });

  it("detection with no counts connected says why, never 0", async () => {
    const { settings } = replaySetup({ counts: null });
    const r = await settings.simulate(ADMIN, {
      key: "detection.min_base",
      unitKey: null,
      value: 50,
      startsOn: "2026-11-21",
    });
    expect(r).toMatchObject({ ok: false, code: "no_counts" });
  });

  it("replays the worklist cap from the stored daily lists", async () => {
    const { db, settings } = replaySetup();
    const put = (
      unit: string,
      day: string,
      slm: string,
      qualifying: number | null,
    ) =>
      db.transact([
        {
          table: TABLE,
          item: {
            pk: unitPk(unit),
            sk: `${day}#${slm}`,
            summary: { day, qualifying },
          },
        },
      ]);
    await put(NORTH, "2026-11-18", "SLM-A", 30);
    await put(NORTH, "2026-11-19", "SLM-A", 8);
    await put(NORTH, "2026-11-19", "SLM-B", null);
    const r = await settings.simulate(ADMIN, {
      key: "worklist.daily_cap",
      unitKey: null,
      value: 10,
      startsOn: "2026-11-21",
    });
    if (!r.ok) throw new Error(JSON.stringify(r));
    // best practice 20: 20 + 8 = 28 now; at 10: 10 + 8 = 18.
    expect(r.report.details?.[0]).toMatchObject({ current: 28, proposed: 18 });
    expect(r.report.deltas).toEqual({
      proposals: 0,
      escalations: null,
      reminders: null,
    });
    expect(r.report.note).toContain("carried");
  });

  it("the worklist cap with no lists says why", async () => {
    const { settings } = replaySetup();
    const r = await settings.simulate(ADMIN, {
      key: "worklist.daily_cap",
      unitKey: null,
      value: 10,
      startsOn: "2026-11-21",
    });
    expect(r).toMatchObject({ ok: false, code: "no_lists" });
  });

  it("replays a feed floor on the feed status table: incomplete unit-days, deltas unknown", async () => {
    const rows = setRow(
      fullRows(["hitech"]),
      "hitech",
      FEED_YESTERDAY,
      "admission",
      60,
    );
    const { run } = fakeRunner({ rows, refreshedAt: REFRESHED });
    const { settings } = replaySetup(
      {
        feedSnapshot: () => readFeedSnapshot(run, "cc_ai_m"),
        unitKeys: ["hitech"],
      },
      FEED_NOW,
    );
    const r = await settings.simulate(ADMIN, {
      key: "feed.floor_pct.admission",
      unitKey: null,
      value: 70,
      startsOn: "2026-12-08",
    });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.report.deltas).toEqual({
      proposals: null,
      escalations: null,
      reminders: null,
    });
    const first = r.report.details![0]!;
    expect(first.proposed! - first.current!).toBe(1);
  });

  it("any other setting answers not available, with the reason", async () => {
    const { settings } = replaySetup();
    expect(replayable("unit.open_performance_cap")).toBe(false);
    const r = await settings.simulate(ADMIN, {
      key: "unit.open_performance_cap",
      unitKey: null,
      value: 4,
      startsOn: "2026-11-21",
    });
    expect(r).toMatchObject({ ok: false, code: "not_replayable" });
    expect((r as { message: string }).message).toMatch(/backlog/);
  });
});

// ---------------------------------------------------------------------------------------------
// US-1.17 notice kind, owner addresses, new settings, tool budget
// ---------------------------------------------------------------------------------------------

describe("am-admin-gaps: setting-change notice (US-1.17)", () => {
  it("a setting change tells the other process admin with kind setting_changed, not alarm", async () => {
    const db = memoryDb();
    const { sent, notify } = fakeNotify();
    const settings = new SettingsService({
      db,
      table: TABLE,
      scopeCheck,
      notify,
      processAdmins: async () => ["u-admin", "u-review"],
      now: () => new Date("2026-12-07T04:45:00Z"),
    });
    await settings.apply(ADMIN, {
      key: "unit.open_performance_cap",
      unitKey: null,
      value: 4,
      startsOn: "2026-12-08",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.kind).toBe("setting_changed");
  });

  it("the email and the WhatsApp text ask to review it in Settings", () => {
    const n: Notice = {
      kind: "setting_changed",
      toUserId: "u-review",
      link: "/octa/settings/unit.open_performance_cap",
      summary: "unit.open_performance_cap changed to 4 from 2026-12-08",
    };
    const mail = noticeMail(
      n,
      "review@example.test",
      "https://cc.example.test",
      null,
    );
    expect(mail.html).toContain("review the change in Settings");
    expect(mail.html).not.toContain("Please look into it");
    const wa = noticeMessage(n, null);
    expect(wa.text).toContain("Open Settings in Command Center");
  });
});

describe("am-admin-gaps: owner addresses and new settings", () => {
  it("an empty owner address shows 'not set: alarms are only logged'; a set one does not", async () => {
    for (const key of Object.keys(OWNER_ADDRESS_WARNINGS)) {
      expect(definitionFor(key)).toBeTruthy();
      expect(ownerAddressWarning(key, "")).toMatch(
        /^Not set: alarms are only logged/,
      );
      expect(ownerAddressWarning(key, "ops@example.test")).toBeNull();
    }
    const s = await apiSetup();
    s.set("crm.support_emails", "");
    const view = await settingsView(s.f, ADMIN, null);
    const items = (
      view as { items: { definition: { key: string }; warning?: string }[] }
    ).items;
    const warned = items.filter((i) => i.warning).map((i) => i.definition.key);
    expect(warned).toEqual(
      expect.arrayContaining(["crm.support_emails", "feed.alarm_recipients"]),
    );
    // Nothing invents an address: the defaults are empty.
    for (const key of Object.keys(OWNER_ADDRESS_WARNINGS))
      expect(definitionFor(key)!.bestPractice).toBe("");
  });

  it("registers the lane's two settings with safe defaults", () => {
    expect(definitionFor(ADMIN_KEYS.runNowPerHour)).toMatchObject({
      level: "group",
      bestPractice: 2,
      allowed: { kind: "int", min: 1, max: 10 },
    });
    expect(definitionFor(ADMIN_KEYS.simulateStepDays)).toMatchObject({
      level: "group",
      bestPractice: 7,
    });
  });

  it("adds no Action tool: every role's tool list stays under the budget", () => {
    for (const role of ACTION_ROLES) {
      const bytes = Buffer.byteLength(
        JSON.stringify(toolsFor(role).map(listing)),
      );
      expect(bytes, role).toBeLessThan(ACTION_TOOL_BUDGET_BYTES);
    }
  });
});
