// Lane trg-actions (PRD-phase2 T5 THEN, T6 LIMITS, T7.3 firing log): recipients, compose, sends,
// limits, digest, escalation, test sends and backtest counts. Stubbed send path; no network.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DATASETS } from "../src/octa/platform/datasets.js";
import { deps } from "../src/octa/platform/store.js";
import {
  act,
  requestKey,
  runActionsTick,
  sendMailOnce,
  wouldSend,
} from "../src/octa/whatsapp/triggers/actions.js";
import {
  reportDeps,
  reportTarget,
  WHATSAPP_PDF_DATASETS,
} from "../src/octa/whatsapp/triggers/actions-report.js";
import {
  formatChange,
  formatValue,
  matchList,
  oneLine,
  summaryLines,
} from "../src/octa/whatsapp/triggers/compose.js";
import { getRun, listRuns } from "../src/octa/whatsapp/triggers/firing-log.js";
import { TRG_KEYS } from "../src/octa/whatsapp/triggers/keys.js";
import { ACT_KEYS } from "../src/octa/whatsapp/triggers/limits.js";
import {
  loadDirectory,
  resolveRecipients,
} from "../src/octa/whatsapp/triggers/recipients.js";
import type { ScopeRef } from "../src/octa/whatsapp/triggers/schema.js";
import { activeVersion, SAMPLES } from "./trg-fixtures.js";
import {
  emailsOn,
  limitsSetting,
  runOf,
  seedStaff,
  setSetting,
  slmRouting,
  stubHooks,
  unitScope,
  verdict,
} from "./trg-actions-fixtures.js";
import { freshStore } from "./wa-harness.js";

const saved = {
  now: deps.now,
  db: deps.db,
  sendMail: deps.sendMail,
  appUrl: deps.appUrl,
};
let mem: ReturnType<typeof freshStore>;
let hooks: ReturnType<typeof stubHooks>;
let mails: Parameters<typeof deps.sendMail>[0][];
const at = (iso: string) => (deps.now = () => new Date(iso));

const HITECH = unitScope("hitech", "Hitech City");
const BANJARA = unitScope("banjara", "Banjara Hills");
const T0 = "2026-11-30T05:30:00.000Z"; // 11:00 IST

beforeEach(async () => {
  mem = freshStore(new Date(T0));
  deps.appUrl = "https://cc.example";
  mails = [];
  deps.sendMail = async (m) => void mails.push(m);
  await seedStaff();
  hooks = stubHooks();
});
afterEach(() => {
  hooks.restore();
  Object.assign(deps, saved);
});

const quarter = (over = {}) => activeVersion(SAMPLES.quarterFall, over);
const keyRe = /^[A-Za-z0-9:_.#-]{1,160}$/;

describe("recipients (T4.5, T5.4)", () => {
  const resolve = async (
    recipients: Parameters<typeof resolveRecipients>[0],
    scope: ScopeRef,
    trigger = quarter(),
  ) => {
    const r = await resolveRecipients(
      recipients,
      scope,
      trigger,
      await loadDirectory(),
    );
    return {
      to: r.to.map((x) => x.user.userId).sort(),
      dropped: r.dropped,
    };
  };
  const none = { users: [], roles: [], groups: [] };

  it("resolves roles for the scope at fire time and only active users who can see it", async () => {
    expect(
      (await resolve({ ...none, roles: ["unit_head"] }, HITECH)).to,
    ).toEqual(["uh_hitech"]);
    expect(
      (
        await resolve(
          { ...none, roles: ["cluster_head", "cxo", "ops_head"] },
          HITECH,
        )
      ).to,
    ).toEqual(["ceo", "ch_hyd", "ops_hitech"]);
    const named = await resolve(
      { ...none, users: ["uh_banjara", "gone", "nobody"] },
      HITECH,
    );
    expect(named.to).toEqual([]);
    expect(named.dropped.map((d) => d.reason).sort()).toEqual([
      "cannot_see_scope",
      "inactive",
      "no_user",
    ]);
  });

  it("uses the level's default receiver when the trigger names nobody", async () => {
    expect((await resolve(none, HITECH)).to).toEqual(["uh_hitech"]);
    expect(
      (await resolve(none, { level: "group", key: "group", label: "Group" }))
        .to,
    ).toEqual(["ceo"]);
    expect(
      (
        await resolve(none, {
          level: "cluster",
          key: "cluster:hyderabad",
          label: "Hyderabad",
          clusterKey: "hyderabad",
        })
      ).to,
    ).toEqual(["ch_hyd"]);
    const card: ScopeRef = {
      level: "department",
      key: "department:hitech:Cardiology",
      label: "Cardiology at Hitech",
      unitKey: "hitech",
      department: "Cardiology",
    };
    // No SLM mapped yet: the unit head gets it.
    expect((await resolve(none, card)).to).toEqual(["uh_hitech"]);
    await slmRouting();
    expect((await resolve(none, card)).to).toEqual(["slm_card"]);
  });

  it("adds WhatsApp groups of users", async () => {
    await setSetting(TRG_KEYS.groups, {
      groups: [{ id: "leaders", name: "Leaders", users: ["ceo", "uh_hitech"] }],
    });
    expect(
      (await resolve({ ...none, groups: ["leaders"] }, HITECH)).to,
    ).toEqual(["ceo", "uh_hitech"]);
  });

  it("never sends a doctor their own figures unless named", async () => {
    await setSetting(TRG_KEYS.groups, {
      groups: [{ id: "docs", name: "Doctors", users: ["dr_x"] }],
    });
    const doc: ScopeRef = {
      level: "doctor",
      key: "doctor:hitech:Dr X",
      label: "Dr X",
      unitKey: "hitech",
      doctor: "Dr X",
    };
    const t = activeVersion(SAMPLES.doctorMonth);
    expect((await resolve(none, doc, t)).to).toEqual(["uh_hitech"]);
    const viaGroup = await resolve({ ...none, groups: ["docs"] }, doc, t);
    expect(viaGroup.to).toEqual([]);
    expect(viaGroup.dropped[0]?.reason).toBe("doctor_self");
    expect((await resolve({ ...none, users: ["dr_x"] }, doc, t)).to).toEqual([
      "dr_x",
    ]);
  });
});

describe("compose (T5.1): totals and rates, one line, ≤ 200", () => {
  it("formats like the screens and never shows 0 for unknown", () => {
    expect(formatValue(41.234, false)).toBe("41.2%");
    expect(formatValue(1234, true)).toBe("1,234");
    expect(formatValue(null, false)).toBe("not available");
    expect(formatChange(-7, false)).toBe("−7.0 pts");
    expect(formatChange(2.5, false)).toBe("+2.5 pts");
    expect(formatChange(-12, true)).toBe("−12");
    expect(oneLine("a\nb\tc" + " ".repeat(8) + "d")).toBe("a b c d");
    expect(oneLine("x".repeat(300))).toHaveLength(200);
  });
  it("lists matches with +N more and summary lines", () => {
    const t = quarter();
    const many = Array.from({ length: 14 }, (_, i) =>
      verdict(unitScope(`u${i}`, `Unit ${i}`)),
    );
    const list = matchList(t, many);
    expect(list).toMatch(/^Unit 0 41\.2%, .* \+4 more$/);
    expect(list.length).toBeLessThanOrEqual(200);
    expect(summaryLines(t, verdict(HITECH))).toEqual([
      "Advised → IP 41.2% vs 48.2% (−7.0 pts)",
    ]);
  });
  it("builds request keys the send path accepts, even for unsafe scope keys", () => {
    const k = requestKey(
      "g_1",
      3,
      "run 1/x",
      "uh_hitech",
      "doctor:hitech:Dr X",
    );
    expect(k).toMatch(keyRe);
    expect(k).toBe(
      requestKey("g_1", 3, "run 1/x", "uh_hitech", "doctor:hitech:Dr X"),
    );
    expect(requestKey("g_1", 3, "r1", "u", "unit:hitech")).toBe(
      "trg:g_1:3:r1:u:unit:hitech",
    );
  });
});

describe("act: WhatsApp per scope, alerts, log (T5.1, T5.5, T5.6, T7.3)", () => {
  it("sends one message per fired scope to its unit head, records alerts and the log", async () => {
    const t = quarter();
    const run = runOf(t, "run1", T0, [
      verdict(HITECH),
      verdict(BANJARA, "fired", 39),
      verdict(unitScope("copc", "COPC"), "clear", 50),
      {
        ...verdict(unitScope("nampally", "Nampally")),
        verdict: "not_checked",
        reason: "stale_data",
      },
    ]);
    const out = await act(t, run, {});
    expect(out).toEqual({ messages: 2, alerts: 2, held: 0 });
    expect(hooks.sends.map((s) => s.requestKey).sort()).toEqual([
      "trg:g_0123456789abcdef:1:run1:uh_banjara:unit:banjara",
      "trg:g_0123456789abcdef:1:run1:uh_hitech:unit:hitech",
    ]);
    const hitech = hooks.sends.find((s) => s.userId === "uh_hitech")!;
    expect(hitech.values).toEqual({
      unit: "Hitech City",
      kpi_name: "Advised → IP",
      kpi_value: "41.2%",
      change: "−7.0 pts",
      period: "Q3 FY27 to date",
    });
    expect(hitech.reason).toEqual({
      kind: "trigger",
      triggerId: t.triggerId,
      version: 1,
    });
    expect([...hooks.alerts.values()].map((a) => a.summary)).toContainEqual([
      "Advised → IP 41.2% vs 48.2% (−7.0 pts)",
    ]);
    // Escalation step 1 (4 h) for each alert.
    expect(
      mem
        .items(deps.tables.config)
        .filter((i) => i.pk === TRG_KEYS.escalations),
    ).toHaveLength(2);
    // Firing log.
    const runs = await listRuns({ from: "2026-11-30", to: "2026-11-30" });
    expect(runs).toEqual([
      expect.objectContaining({
        runId: "run1",
        fired: 2,
        notChecked: 1,
        messages: 2,
        held: 0,
      }),
    ]);
    const detail = await getRun("run1");
    expect(detail?.run.verdicts).toHaveLength(4);
    expect(
      detail?.messages.map((m) => [m.userId, m.channel, m.status]).sort(),
    ).toEqual([
      ["uh_banjara", "whatsapp", "sent"],
      ["uh_hitech", "whatsapp", "sent"],
    ]);
    // Audit: ids and counts, never a value.
    const audits = mem
      .items(deps.tables.config)
      .filter((i) => i.pk.startsWith("OCTA#AUDIT#"));
    expect(audits.some((a) => a.action === "whatsapp.trigger.run")).toBe(true);
    expect(JSON.stringify(audits)).not.toContain("41.2");
  });

  it("a retried run never sends twice", async () => {
    const t = quarter();
    const run = runOf(t, "run1", T0, [verdict(HITECH)]);
    await act(t, run, {});
    await act(t, run, {});
    expect(hooks.sends).toHaveLength(1);
    expect(hooks.alerts.size).toBe(1);
  });

  it("one_list sends one message per person listing every match", async () => {
    const t = activeVersion(SAMPLES.doctorMonth);
    const doc = (name: string): ScopeRef => ({
      level: "doctor",
      key: `doctor:hitech:${name}`,
      label: name,
      unitKey: "hitech",
      doctor: name,
    });
    const run = runOf(t, "run-d", T0, [
      verdict(doc("Dr A")),
      verdict(doc("Dr B")),
      verdict(doc("Dr C")),
    ]);
    await act(t, run, {});
    expect(hooks.sends).toHaveLength(1);
    expect(hooks.sends[0]!.userId).toBe("uh_hitech");
    expect(hooks.sends[0]!.requestKey).toMatch(/:uh_hitech:list$/);
    expect(hooks.sends[0]!.values.kpi_name).toBe(
      "Dr A 41.2%, Dr B 41.2%, Dr C 41.2%",
    );
    expect(hooks.sends[0]!.values.change).toBe("3");
  });

  it("refuses plainly when the template is not sendable or a field has no source", async () => {
    const t = quarter({
      actions: [{ kind: "whatsapp", templateId: "t_missing", fields: {} }],
    });
    await act(t, runOf(t, "r", T0, [verdict(HITECH)]), {});
    expect(hooks.sends).toHaveLength(0);
    expect((await getRun("r"))?.messages[0]).toMatchObject({
      status: "refused",
      reasonCode: "template_not_sendable",
    });
  });
});

describe("email (T5.2)", () => {
  const withEmail = (fallbackOnly: boolean) =>
    quarter({
      actions: [
        SAMPLES.quarterFall.actions[0] as never,
        { kind: "email", fallbackOnly },
      ],
    });

  it("falls back to email only when WhatsApp is refused or fails, never when uncertain", async () => {
    await emailsOn();
    hooks.restore();
    hooks = stubHooks((r) =>
      r.userId === "uh_hitech"
        ? { status: "refused", reasonCode: "no_consent" }
        : { status: "uncertain", reasonCode: "uncertain" },
    );
    const t = withEmail(true);
    await act(t, runOf(t, "r", T0, [verdict(HITECH), verdict(BANJARA)]), {});
    expect(mails.map((m) => m.to)).toEqual([["uh.hitech@care.test"]]);
    expect(mails[0]!.html).toContain("41.2%");
    expect(mails[0]!.html).not.toMatch(/uhid|patient/i);
  });

  it("sends as well when not fallback-only, and not while automatic emails are off", async () => {
    const t = withEmail(false);
    await act(t, runOf(t, "r1", T0, [verdict(HITECH)]), {});
    expect(mails).toHaveLength(0);
    expect(
      (await getRun("r1"))?.messages.find((m) => m.channel === "email"),
    ).toMatchObject({ status: "refused", reasonCode: "automatic_emails_off" });
    await emailsOn();
    const t2 = { ...t, triggerId: "g_other" };
    await act(t2, runOf(t2, "r2", T0, [verdict(HITECH)]), {});
    expect(mails).toHaveLength(1);
  });

  it("claims an email once: a retry or an uncertain send is never resent", async () => {
    deps.sendMail = async () => {
      throw new Error("socket closed after DATA");
    };
    const mail = { to: ["a@care.test"], subject: "s", html: "h" };
    expect(await sendMailOnce("g_1", "k1", "u", mail)).toBe("uncertain");
    let calls = 0;
    deps.sendMail = async () => void calls++;
    expect(await sendMailOnce("g_1", "k1", "u", mail)).toBe("uncertain");
    expect(await sendMailOnce("g_1", "k2", "u", mail)).toBe("sent");
    expect(await sendMailOnce("g_1", "k2", "u", mail)).toBe("sent");
    expect(calls).toBe(1);
  });
});

describe("reports (T5.3, rule F)", () => {
  it("allows a WhatsApp PDF only for an explicit list of aggregate datasets", () => {
    expect([...WHATSAPP_PDF_DATASETS].sort()).toEqual([
      "flash",
      "mom",
      "opportunity",
    ]);
    for (const key of WHATSAPP_PDF_DATASETS)
      expect(DATASETS[key].shape).toBe("report");
    for (const [key, d] of Object.entries(DATASETS))
      if (d.shape === "patient" || d.shape === "doctor")
        expect(WHATSAPP_PDF_DATASETS).not.toContain(key);
  });

  const saveReport = (id: string, dataset: string) =>
    deps.db.transact([
      {
        table: deps.tables.config,
        item: {
          pk: "OCTA#REPORTS",
          sk: `REPORT#${id}`,
          version: 1,
          report: {
            id,
            ownerUserId: "admin1",
            name: `Report ${id}`,
            unitKey: "hitech",
            shared: true,
            definition: { dataset },
          },
        },
      },
    ]);

  it("refuses patient reports on WhatsApp and anyone who cannot see the unit", async () => {
    await saveReport("r_pipe", "pipeline");
    await saveReport("r_flash", "flash");
    const dir = await loadDirectory();
    const user = (id: string) => dir.users.find((u) => u.userId === id)!;
    expect(
      await reportTarget("r_pipe", "hitech", user("uh_hitech"), "whatsapp_pdf"),
    ).toEqual({ ok: false, reason: "report_has_patient_rows" });
    expect(
      (await reportTarget("r_pipe", "hitech", user("uh_hitech"), "email")).ok,
    ).toBe(true);
    expect(
      await reportTarget("r_pipe", "hitech", user("uh_banjara"), "email"),
    ).toEqual({ ok: false, reason: "report_scope_denied" });
    expect(
      await reportTarget("r_flash", "hitech", user("dr_x"), "email"),
    ).toEqual({ ok: false, reason: "report_scope_denied" });
    expect(
      (
        await reportTarget(
          "r_flash",
          "hitech",
          user("uh_hitech"),
          "whatsapp_pdf",
        )
      ).ok,
    ).toBe(true);
  });

  it("emails the report as Excel for the fired unit under the recipient's access", async () => {
    await emailsOn();
    await saveReport("r_pipe", "pipeline");
    const savedEmail = reportDeps.email;
    const ran: [string, string][] = [];
    reportDeps.email = async (report, unitKey, user) => {
      ran.push([unitKey, user.email]);
      return {
        html: "<p>2 records</p>",
        attachments: [
          { filename: "x.xlsx", contentType: "x", content: Buffer.from("x") },
        ],
      };
    };
    try {
      const t = quarter({
        actions: [{ kind: "report", reportId: "r_pipe", via: "email" }],
      });
      await act(t, runOf(t, "r", T0, [verdict(BANJARA)]), {});
      expect(ran).toEqual([["banjara", "uh.banjara@care.test"]]);
      expect(mails).toHaveLength(1);
      expect(mails[0]!.attachments).toHaveLength(1);
    } finally {
      reportDeps.email = savedEmail;
    }
  });
});

describe("limits (T6)", () => {
  it("cooldown, then re-arm only after the scope cleared", async () => {
    const t = quarter();
    await act(t, runOf(t, "r1", T0, [verdict(HITECH)]), {});
    at("2026-11-30T06:30:00.000Z");
    await act(
      t,
      runOf(t, "r2", "2026-11-30T06:30:00.000Z", [verdict(HITECH)]),
      {},
    );
    expect((await getRun("r2"))?.limits).toEqual({ "unit:hitech": "cooldown" });
    at("2026-12-01T06:30:00.000Z");
    await act(
      t,
      runOf(t, "r3", "2026-12-01T06:30:00.000Z", [verdict(HITECH)]),
      {},
    );
    expect((await getRun("r3"))?.limits).toEqual({
      "unit:hitech": "not_rearmed",
    });
    await act(
      t,
      runOf(t, "r4", "2026-12-01T06:30:00.000Z", [
        verdict(HITECH, "clear", 50),
      ]),
      {},
    );
    at("2026-12-01T07:00:00.000Z");
    await act(
      t,
      runOf(t, "r5", "2026-12-01T07:00:00.000Z", [verdict(HITECH)]),
      {},
    );
    expect(hooks.sends.map((s) => s.requestKey)).toEqual([
      "trg:g_0123456789abcdef:1:r1:uh_hitech:unit:hitech",
      "trg:g_0123456789abcdef:1:r5:uh_hitech:unit:hitech",
    ]);
  });

  it("repeat_days fires again while true after N days", async () => {
    const t = quarter({
      limits: {
        cooldownHours: 1,
        rearm: { kind: "repeat_days", days: 2 },
        quietHours: "follow",
      },
    });
    for (const [i, day] of [
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ].entries()) {
      const iso = `${day}T05:30:00.000Z`;
      at(iso);
      await act(t, runOf(t, `r${i}`, iso, [verdict(HITECH)]), {});
    }
    expect(hooks.sends.map((s) => s.requestKey.split(":")[3])).toEqual([
      "r0",
      "r2",
    ]);
  });

  it("holds Normal in quiet hours and releases it when they end", async () => {
    const t = quarter({ priority: "normal", escalation: { steps: [] } });
    hooks.triggers.set(`${t.triggerId}#1`, t);
    const night = "2026-11-30T17:00:00.000Z"; // 22:30 IST
    at(night);
    const out = await act(t, runOf(t, "rn", night, [verdict(HITECH)]), {});
    expect(out).toMatchObject({ messages: 0, held: 1 });
    expect(hooks.sends).toHaveLength(0);
    expect(
      await runActionsTick(new Date("2026-12-01T02:00:00.000Z")),
    ).toMatchObject({ released: 0 });
    const morning = new Date("2026-12-01T02:31:00.000Z"); // 08:01 IST
    at(morning.toISOString());
    expect(await runActionsTick(morning)).toMatchObject({ released: 1 });
    expect(hooks.sends.map((s) => s.requestKey)).toEqual([
      "trg:g_0123456789abcdef:1:rn:uh_hitech:unit:hitech",
    ]);
    expect((await getRun("rn"))?.messages[0]).toMatchObject({
      status: "sent",
      heldReason: "quiet_hours",
    });
    expect(await runActionsTick(morning)).toMatchObject({ released: 0 });
    expect(hooks.sends).toHaveLength(1);
  });

  it("sends High in quiet hours; Low goes to the digest at digestAt", async () => {
    await emailsOn();
    const night = "2026-11-30T17:00:00.000Z";
    at(night);
    const high = quarter({ priority: "high" });
    await act(high, runOf(high, "rh", night, [verdict(HITECH)]), {});
    expect(hooks.sends).toHaveLength(1);
    const low = quarter({ triggerId: "g_low", priority: "low" });
    expect(
      await act(low, runOf(low, "rl", night, [verdict(HITECH)]), {}),
    ).toMatchObject({ held: 1 });
    expect(hooks.sends).toHaveLength(1);
    expect(
      await runActionsTick(new Date("2026-12-01T03:00:00.000Z")),
    ).toMatchObject({ digests: 0 }); // 08:30 IST
    at("2026-12-01T03:31:00.000Z");
    expect(
      await runActionsTick(new Date("2026-12-01T03:31:00.000Z")),
    ).toMatchObject({ digests: 1 });
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toEqual(["uh.hitech@care.test"]);
    expect(mails[0]!.html).toContain("Hitech City 41.2%");
    expect(
      await runActionsTick(new Date("2026-12-01T04:00:00.000Z")),
    ).toMatchObject({ digests: 0 });
  });

  it("never holds a High-priority message for the daily cap", async () => {
    await limitsSetting({ dailyCap: 1, digestTemplateId: "t_digest" });
    const t = quarter({
      priority: "high",
      recipients: { users: ["ceo"], roles: [], groups: [] },
    });
    const out = await act(
      t,
      runOf(t, "rh", T0, [verdict(HITECH), verdict(BANJARA)]),
      {},
    );
    expect(out).toMatchObject({ messages: 2, held: 0 });
  });
  it("caps messages per person per day; over the cap goes to the WhatsApp digest", async () => {
    await limitsSetting({ dailyCap: 1, digestTemplateId: "t_digest" });
    const t = quarter({
      priority: "normal",
      recipients: { users: ["ceo"], roles: [], groups: [] },
    });
    const out = await act(
      t,
      runOf(t, "rc", T0, [verdict(HITECH), verdict(BANJARA)]),
      {},
    );
    expect(out).toMatchObject({ messages: 1, held: 1 });
    // The digest for today was due at 09:00 IST, already past at 11:00: it goes tomorrow.
    at("2026-12-01T03:31:00.000Z");
    expect(await runActionsTick(deps.now())).toMatchObject({ digests: 1 });
    const digest = hooks.sends.at(-1)!;
    expect(digest.templateId).toBe("t_digest");
    expect(digest.requestKey).toBe("trg:digest:2026-12-01:ceo");
    expect(digest.values.kpi_name).toBe("1 alert");
    expect(digest.values.kpi_value).toMatch(
      /Banjara Hills 41\.2%|Hitech City 41\.2%/,
    );
  });

  it("does nothing outside the active dates", async () => {
    const t = quarter({
      limits: {
        cooldownHours: 24,
        rearm: { kind: "after_clear" },
        quietHours: "follow",
        activeFrom: "2026-12-05",
      },
    });
    expect(await act(t, runOf(t, "r", T0, [verdict(HITECH)]), {})).toEqual({
      messages: 0,
      alerts: 0,
      held: 0,
    });
  });
});

describe("escalation (T5.5)", () => {
  it("sends step 1 to the cluster head after 4 h while the alert is open, and stops once acknowledged", async () => {
    const t = quarter();
    hooks.triggers.set(`${t.triggerId}#1`, t);
    await act(t, runOf(t, "r", T0, [verdict(HITECH), verdict(BANJARA)]), {});
    expect(
      await runActionsTick(new Date("2026-11-30T09:00:00.000Z")),
    ).toMatchObject({ escalated: 0 });
    // Hitech is acknowledged in the app; Banjara is not.
    const hitechAlert = [...hooks.alerts.values()].find(
      (a) => a.scope.key === "unit:hitech",
    )!;
    hooks.alerts.set(hitechAlert.alertId, {
      ...hitechAlert,
      status: "acknowledged",
    });
    const later = new Date("2026-11-30T09:31:00.000Z");
    at(later.toISOString());
    expect(await runActionsTick(later)).toMatchObject({ escalated: 1 });
    const esc = hooks.sends.filter((s) => s.userId === "ch_hyd");
    expect(esc.map((s) => s.requestKey)).toEqual([
      "trg:g_0123456789abcdef:1:r:ch_hyd:esc1.unit:banjara",
    ]);
    expect(hooks.escalated).toHaveLength(1);
    expect(hooks.escalated[0]![1]).toBe(1);
    expect(
      mem
        .items(deps.tables.config)
        .filter((i) => i.pk === TRG_KEYS.escalations),
    ).toHaveLength(0);
  });
});

describe("test now (T7.1) and backtest counts (T7.2)", () => {
  it("testTo sends only to that user, ignores limits, writes no alert, escalation or state", async () => {
    const t = quarter({ priority: "low" });
    const night = "2026-11-30T17:00:00.000Z";
    at(night);
    const out = await act(
      t,
      runOf(t, "rt", night, [verdict(HITECH), verdict(BANJARA)]),
      {
        testTo: "admin1",
      },
    );
    expect(out).toEqual({ messages: 2, alerts: 0, held: 0 });
    expect(new Set(hooks.sends.map((s) => s.userId))).toEqual(
      new Set(["admin1"]),
    );
    expect(hooks.sends[0]!.reason).toEqual({ kind: "test", by: "admin1" });
    expect(hooks.alerts.size).toBe(0);
    const items = mem.items(deps.tables.config);
    expect(items.filter((i) => i.pk === TRG_KEYS.escalations)).toHaveLength(0);
    expect(
      items.filter((i) => i.pk === ACT_KEYS.trigger(t.triggerId)),
    ).toHaveLength(0);
    expect(
      (await listRuns({ from: "2026-11-30", to: "2026-11-30" }))[0]?.cause,
    ).toBe("test");
  });

  it("wouldSend counts messages after cooldown and cap, sends and stores nothing", async () => {
    const t = quarter();
    const runs = ["2026-11-01", "2026-11-01", "2026-11-02", "2026-11-03"].map(
      (d, i) =>
        runOf(t, `b${i}`, `${d}T05:30:00.000Z`, [
          verdict(HITECH, i === 2 ? "clear" : "fired"),
          verdict(BANJARA),
        ]),
    );
    const before = mem.items(deps.tables.config).length;
    expect(await wouldSend(t, runs)).toEqual({ uh_hitech: 2, uh_banjara: 1 });
    expect(hooks.sends).toHaveLength(0);
    expect(mem.items(deps.tables.config).length).toBe(before);
  });
});
