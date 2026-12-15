/**
 * Lane am-wa-push: Claude's push tools (send_staff_message, send_patient_message) through the real dispatch
 * and confirm_write, on the synthetic ledger fixture with fake send paths; and the UAT test-patient channel.
 * Synthetic people and patients only; nothing reaches Meta.
 */
import { describe, expect, it } from "vitest";
import type {
  Principal,
  StaffMessage,
  StaffSendResult,
} from "../../src/action/contracts.js";
import { callLedgerTool } from "../../src/action/tools/dispatch.js";
import { confirm } from "../../src/action/tools/writes.js";
import { checkScope } from "../../src/action/scope.js";
import { istDay } from "../../src/action/settings/calendar.js";
import {
  attachPush,
  type PushDeps,
} from "../../src/action/notify/push-tools.js";
import {
  checkPairs,
  parsePairs,
  WA_PUSH_KEYS,
} from "../../src/action/notify/wa-push-settings.js";
import {
  chooseChannel,
  testPatientChannel,
  type TestPatientMap,
} from "../../src/action/journeys/uat-channel.js";
import type { PatientMessage } from "../../src/action/journeys/journey-send.js";
import type {
  SendRequest,
  TemplateVersion,
  TextSendRequest,
} from "../../src/octa/whatsapp/types.js";
import { PRINCIPALS } from "../../../../tests/action-mcp/principals.js";
import { ledgerFixture } from "../../../../tests/action-mcp/ledger-fixture.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";

/** A tool's JSON answer, read field by field in the checks. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const PATIENT = "SYN000123";

function setup() {
  const f = ledgerFixture();
  const staffSent: StaffMessage[] = [];
  const patientSent: PatientMessage[] = [];
  const state = {
    staffResult: { status: "sent" } as StaffSendResult,
    staffWindow: false,
    patientWindow: false,
    optedOut: new Set<string>(),
    route: { channel: "octa" } as Awaited<
      ReturnType<PushDeps["patients"]["route"]>
    >,
  };
  attachPush(f, {
    staff: {
      send: async (m) => {
        staffSent.push(m);
        return state.staffResult;
      },
      windowOpen: async () => state.staffWindow,
      template: async (t) => (t === "reminder" ? { fields: 3 } : null),
    },
    patients: {
      send: async (m) => {
        patientSent.push(m);
        return "sent";
      },
      isOptedOut: async (id) => state.optedOut.has(id),
      windowOpen: async () => state.patientWindow,
      template: async (n) => (n === "appt_reminder" ? { fields: 2 } : null),
      route: async () => state.route,
    },
  });
  const call = (name: string, p: Principal, args: unknown) =>
    callLedgerTool(name, args, p, f, checkScope).then((r) => r.result as Json);
  let n = 0;
  const go = async (r: Json, p: Principal) =>
    confirm(
      f,
      p,
      { token: r.preview.token, idempotencyKey: `k-${++n}` },
      "claude",
    ) as Promise<Json>;
  const setSetting = async (key: string, value: string) => {
    const r = await f.settings.apply(PRINCIPALS.prodigyAdmin, {
      key,
      unitKey: null,
      value,
      startsOn: istDay(f.now()),
    });
    if (!r.ok) throw new Error(r.message);
  };
  const audits = () =>
    f.db
      .items(f.table)
      .filter((i) => String(i.pk).startsWith("OCTA#AUDIT#"))
      .filter((i) => String(i.action).startsWith("action_mcp.send_"));
  return { f, call, go, setSetting, audits, staffSent, patientSent, state };
}

describe("send_staff_message", () => {
  it("previews, then sends on confirm_write and writes an audit row with ids and statuses only", async () => {
    const s = setup();
    const pv = await s.call("send_staff_message", PRINCIPALS.unitHeadNorth, {
      to: "SLM-B",
      text: "Please call back today's open leads.",
    });
    expect(pv.ok).toBe(true);
    expect(pv.preview.proposed).toMatchObject({
      to: { userId: "SLM-B" },
      replyWindow: "closed",
    });
    expect(s.staffSent).toEqual([]);
    const r = await s.go(pv, PRINCIPALS.unitHeadNorth);
    expect(r).toMatchObject({ ok: true, result: { status: "sent" } });
    expect(s.staffSent).toEqual([
      {
        toUserId: "SLM-B",
        text: "Please call back today's open leads.",
        ref: { kind: "action", id: "-" },
      },
    ]);
    const a = s.audits();
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({
      actor: "u-uh-north",
      action: "action_mcp.send_staff_message",
      detail: { toUserId: "SLM-B", template: null, text: true, status: "sent" },
    });
    expect(JSON.stringify(a[0])).not.toContain("open leads");
  });

  it("finds a person by a unique part of their name, and lists candidates when the name is ambiguous", async () => {
    const s = setup();
    const one = await s.call("send_staff_message", PRINCIPALS.groupCeo, {
      to: "Person SLM-E",
      text: "Hello",
    });
    expect(one.preview.proposed.to.userId).toBe("SLM-E");
    const many = await s.call("send_staff_message", PRINCIPALS.groupCeo, {
      to: "Person SLM",
      text: "Hello",
    });
    expect(many).toMatchObject({ ok: false });
    expect(many.candidates.map((c: Json) => c.userId).sort()).toEqual([
      "SLM-B",
      "SLM-E",
    ]);
  });

  it("refuses a person outside the leader's units", async () => {
    const s = setup();
    const r = await s.call("send_staff_message", PRINCIPALS.unitHeadNorth, {
      to: "SLM-E",
      text: "Hello",
    });
    expect(r).toMatchObject({ ok: false, reason: "out_of_scope" });
  });

  it("is not listed for roles that may not send", async () => {
    const s = setup();
    await expect(
      s.call("send_staff_message", PRINCIPALS.slmB, {
        to: "u-uh-north",
        text: "Hi",
      }),
    ).rejects.toMatchObject({ code: "role_not_allowed" });
  });

  it("checks the template's values against the approved template", async () => {
    const s = setup();
    const bad = await s.call("send_staff_message", PRINCIPALS.unitHeadNorth, {
      to: "SLM-B",
      template: "reminder",
      values: ["Call back"],
    });
    expect(bad).toMatchObject({ ok: false, code: "template_values" });
    const none = await s.call("send_staff_message", PRINCIPALS.unitHeadNorth, {
      to: "SLM-B",
      template: "new_action",
      values: ["a", "b", "c"],
    });
    expect(none).toMatchObject({ ok: false, code: "template_not_sendable" });
    const unknown = await s.call(
      "send_staff_message",
      PRINCIPALS.unitHeadNorth,
      { to: "SLM-B", template: "nope", values: [] },
    );
    expect(unknown).toMatchObject({ ok: false });
    const ok = await s.call("send_staff_message", PRINCIPALS.unitHeadNorth, {
      to: "SLM-B",
      template: "reminder",
      values: ["Call back", "Synthetic North", "8 Dec"],
    });
    expect(ok.ok).toBe(true);
    await s.go(ok, PRINCIPALS.unitHeadNorth);
    expect(s.staffSent[0]).toMatchObject({
      template: "reminder",
      params: ["Call back", "Synthetic North", "8 Dec"],
    });
  });

  it("reports a held send as not sent", async () => {
    const s = setup();
    s.state.staffResult = { status: "held" };
    const pv = await s.call("send_staff_message", PRINCIPALS.unitHeadNorth, {
      to: "SLM-B",
      text: "Hello",
    });
    const r = await s.go(pv, PRINCIPALS.unitHeadNorth);
    expect(r).toMatchObject({ ok: false, code: "held" });
  });
});

describe("send_patient_message", () => {
  it("is off by default, and only for process admins", async () => {
    const s = setup();
    expect(
      await s.call("send_patient_message", PRINCIPALS.prodigyAdmin, {
        patientId: PATIENT,
        template: "appt_reminder",
        values: ["Mon", "10am"],
      }),
    ).toMatchObject({ ok: false, code: "switched_off" });
    await expect(
      s.call("send_patient_message", PRINCIPALS.unitHeadNorth, {
        patientId: PATIENT,
        text: "Hi",
      }),
    ).rejects.toMatchObject({ code: "role_not_allowed" });
  });

  it("with the setting on: previews and sends a template, with no patient identifier in any result or audit row", async () => {
    const s = setup();
    await s.setSetting(WA_PUSH_KEYS.mcpPatientSend, "on");
    const pv = await s.call("send_patient_message", PRINCIPALS.prodigyAdmin, {
      patientId: PATIENT,
      template: "appt_reminder",
      values: ["Mon", "10am"],
    });
    expect(pv.ok).toBe(true);
    expect(findPatientIdentifiers(pv)).toEqual([]);
    const r = await s.go(pv, PRINCIPALS.prodigyAdmin);
    expect(r).toMatchObject({ ok: true, result: { status: "sent" } });
    expect(findPatientIdentifiers(r)).toEqual([]);
    expect(s.patientSent).toHaveLength(1);
    expect(s.patientSent[0]).toMatchObject({
      patientId: PATIENT,
      content: { template: { name: "appt_reminder", params: ["Mon", "10am"] } },
    });
    const a = s.audits();
    expect(a).toHaveLength(1);
    expect(a[0]!.action).toBe("action_mcp.send_patient_message");
    expect(JSON.stringify(a[0])).not.toContain(PATIENT);
  });

  it("refuses text outside the reply window, an opted-out patient, and wrong template values", async () => {
    const s = setup();
    await s.setSetting(WA_PUSH_KEYS.mcpPatientSend, "on");
    const admin = PRINCIPALS.prodigyAdmin;
    expect(
      await s.call("send_patient_message", admin, {
        patientId: PATIENT,
        text: "Hello",
      }),
    ).toMatchObject({ ok: false, code: "window_closed" });
    s.state.patientWindow = true;
    expect(
      (
        await s.call("send_patient_message", admin, {
          patientId: PATIENT,
          text: "Hello",
        })
      ).ok,
    ).toBe(true);
    expect(
      await s.call("send_patient_message", admin, {
        patientId: PATIENT,
        template: "appt_reminder",
        values: ["Mon"],
      }),
    ).toMatchObject({ ok: false, code: "template_values" });
    s.state.optedOut.add(PATIENT);
    expect(
      await s.call("send_patient_message", admin, {
        patientId: PATIENT,
        text: "Hello",
      }),
    ).toMatchObject({ ok: false, code: "opted_out" });
  });

  it("checks opt-out again at confirm", async () => {
    const s = setup();
    await s.setSetting(WA_PUSH_KEYS.mcpPatientSend, "on");
    const pv = await s.call("send_patient_message", PRINCIPALS.prodigyAdmin, {
      patientId: PATIENT,
      template: "appt_reminder",
      values: ["Mon", "10am"],
    });
    s.state.optedOut.add(PATIENT);
    const r = await s.go(pv, PRINCIPALS.prodigyAdmin);
    expect(r).toMatchObject({ ok: false, code: "opted_out" });
    expect(s.patientSent).toEqual([]);
  });

  it("while test patients are set, refuses any other patient with not_a_test_patient", async () => {
    const s = setup();
    await s.setSetting(WA_PUSH_KEYS.mcpPatientSend, "on");
    s.state.route = { channel: "test", testUserId: null };
    expect(
      await s.call("send_patient_message", PRINCIPALS.prodigyAdmin, {
        patientId: PATIENT,
        template: "appt_reminder",
        values: ["Mon", "10am"],
      }),
    ).toMatchObject({ ok: false, code: "not_a_test_patient" });
    s.state.route = { channel: "test", testUserId: "u-admin" };
    const pv = await s.call("send_patient_message", PRINCIPALS.prodigyAdmin, {
      patientId: PATIENT,
      template: "appt_reminder",
      values: ["Mon", "10am"],
    });
    expect(pv.preview.proposed.channel).toContain("UAT test channel");
  });
});

describe("whatsapp.test_patients pairs", () => {
  it("parses patientId=userId pairs and refuses malformed or repeated ones", () => {
    expect(parsePairs("")).toEqual([]);
    expect(parsePairs("SYN000001=u-a, SYN000002=u-b")).toEqual([
      { patientId: "SYN000001", userId: "u-a" },
      { patientId: "SYN000002", userId: "u-b" },
    ]);
    expect(parsePairs("SYN000001")).toBeNull();
    expect(parsePairs("SYN000001=u-a=x")).toBeNull();
    expect(parsePairs("SYN000001=u-a,SYN000001=u-b")).toBeNull();
    expect(checkPairs("k", 1, "a=b,c=d")).toContain("at most 1");
    expect(checkPairs("k", 5, 3)).toContain("pairs");
    expect(checkPairs("k", 5, "a=b")).toBeNull();
  });
});

describe("testPatientChannel (UAT)", () => {
  const version = {
    templateId: "tpl-1",
    version: 1,
    metaName: "appt_reminder",
    fields: ["day", "time"],
    buttons: [
      { type: "quick_reply", text: "Yes" },
      { type: "quick_reply", text: "No" },
    ],
  } as unknown as TemplateVersion;
  function channel(map: TestPatientMap) {
    const templates: SendRequest[] = [];
    const texts: TextSendRequest[] = [];
    const ch = testPatientChannel({
      mapping: async () => map,
      sendTemplate: async (r) => {
        templates.push(r);
        return { status: "sent", messageId: "wamid.1" } as never;
      },
      sendText: async (r) => {
        texts.push(r);
        return { status: "sent", messageId: "wamid.2" } as never;
      },
      templateByName: async (n) => (n === "appt_reminder" ? version : null),
    });
    return { ch, templates, texts };
  }
  const MAP = [{ patientId: "SYN000001", userId: "u-tester" }];

  it("sends a template to the mapped test user, with reply payloads", async () => {
    const c = channel(MAP);
    const r = await c.ch({
      patientId: "SYN000001",
      content: {
        template: { name: "appt_reminder", params: ["Mon", "10am"] },
        buttons: [
          { id: "yes:1", label: "Yes" },
          { id: "no:1", label: "No" },
        ],
      },
      requestKey: "rk-1",
    } as never);
    expect(r).toEqual({ status: "sent", messageId: "wamid.1" });
    expect(c.templates).toEqual([
      expect.objectContaining({
        userId: "u-tester",
        templateId: "tpl-1",
        values: { day: "Mon", time: "10am" },
        quickReplyPayloads: ["yes:1", "no:1"],
        requestKey: "rk-1",
      }),
    ]);
  });

  it("sends text with buttons to the test user", async () => {
    const c = channel(MAP);
    await c.ch({
      patientId: "SYN000001",
      content: { text: "Hello", buttons: [{ id: "b1", label: "OK" }] },
      requestKey: "rk-2",
    } as never);
    expect(c.texts).toEqual([
      expect.objectContaining({
        userId: "u-tester",
        body: "Hello",
        buttons: [{ id: "b1", title: "OK" }],
      }),
    ]);
  });

  it("refuses every other patient, unknown templates and wrong value counts", async () => {
    const c = channel(MAP);
    const base = { requestKey: "rk" };
    expect(
      await c.ch({
        ...base,
        patientId: "SYN000002",
        content: { text: "Hi" },
      } as never),
    ).toEqual({ status: "refused", reasonCode: "not_a_test_patient" });
    expect(
      await c.ch({
        ...base,
        patientId: "SYN000001",
        content: { template: { name: "other", params: [] } },
      } as never),
    ).toEqual({ status: "refused", reasonCode: "template_not_sendable" });
    expect(
      await c.ch({
        ...base,
        patientId: "SYN000001",
        content: { template: { name: "appt_reminder", params: ["Mon"] } },
      } as never),
    ).toEqual({ status: "refused", reasonCode: "template_values_mismatch" });
    expect(c.templates).toEqual([]);
    expect(c.texts).toEqual([]);
  });

  it("chooseChannel uses the test channel only while the map has entries", async () => {
    const calls: string[] = [];
    const test = async () => {
      calls.push("test");
      return { status: "sent" } as never;
    };
    const octa = async () => {
      calls.push("octa");
      return { status: "refused", reasonCode: "not_connected" } as never;
    };
    let map: TestPatientMap = [];
    const ch = chooseChannel(async () => map, test, octa);
    await ch({} as never);
    map = MAP;
    await ch({} as never);
    expect(calls).toEqual(["octa", "test"]);
  });
});

// Owner rule (7 Dec 2026): nothing reaches a patient other than the registered test patients.
describe("production patient channel: test patients only", () => {
  const settingsWith = (value: string | null | Error) => ({
    get: async () => {
      if (value instanceof Error) throw value;
      return value === null ? null : ({ value } as never);
    },
  });
  const msg = (patientId: string) =>
    ({
      patientId,
      content: { text: "hello" },
      requestKey: "k-" + patientId,
    }) as never;

  for (const [label, value] of [
    ["unset", null],
    ["cleared", ""],
    ["unreadable", new Error("settings down")],
  ] as const) {
    it(`refuses every patient when the test-patient map is ${label}`, async () => {
      const { productionPatientChannel } = await import(
        "../../src/action/journeys/engine/runtime.js"
      );
      const ch = productionPatientChannel({
        settings: settingsWith(value) as never,
      });
      expect(await ch(msg("SYN000123"))).toEqual({
        status: "refused",
        reasonCode: "test_patients_only",
      });
    });
  }

  it("refuses a patient who is not on the map while the map has entries", async () => {
    const { productionPatientChannel } = await import(
      "../../src/action/journeys/engine/runtime.js"
    );
    const ch = productionPatientChannel({
      settings: settingsWith("TESTPAT1=ritesh, TESTPAT2=ayush") as never,
    });
    expect(await ch(msg("SYN000123"))).toEqual({
      status: "refused",
      reasonCode: "not_a_test_patient",
    });
  });
});
