/** am-audit-rules: US-4.19 locked record, on synthetic data (invented ids, synthetic units). */
import { createHash } from "node:crypto";
import { expect, vi } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import { staffFixture } from "../../../../tests/action-mcp/staff-wa-fixture.js";
import type { LockedRecordEntry } from "../../src/action/contracts.js";
import {
  LockedError,
  lockedRecord,
  memoryLockedSink,
  s3LockedSink,
  type S3PutObject,
} from "../../src/action/audit/locked-record.js";
import { staffWhatsApp } from "../../src/action/notify/whatsapp.js";
import type { RaiseInput } from "../../src/action/ledger/types.js";
import { principal } from "./detection-fixtures.js";
import { auditFixture, T0 } from "./audit-fixtures.js";

const PROPOSAL: RaiseInput = {
  type: "process",
  title: "Call back the advised patients still out",
  expectedResult: "Every advised patient still out at day 3 gets a call",
  ownerId: "u-uh-north",
  unitKey: "syn-north",
  target: { kind: "unit", key: "syn-north", label: "syn-north" },
  verification: "raiser",
  dueDate: "2026-12-10",
};

const DAY_MS = 86_400_000;
/** A phone-shaped string built at run time, so no number is ever written in the repository. */
const PHONE = "9".repeat(10);
const PHONE_SPACED = `+${"9".repeat(2)} ${"9".repeat(5)} ${"9".repeat(5)}`;

feature("am-audit-rules: the locked record", () => {
  story("US-4.19", "Locked record")
    .given("a server proposal on the ledger", async () => {
      const s = auditFixture();
      const r = await s.ledger.propose("system:detect", PROPOSAL, {
        rule: "admission-gap",
        settingsVersion: 0,
      });
      if (!r.ok) throw new Error(r.message);
      return { s, id: r.action.actionId };
    })
    .when("the Unit Head accepts it", async ({ s, id }) => {
      await s.ledger.accept(principal("u-uh-north"), id);
      return s.sink
        .entries()
        .sort((a, b) => Number(a.detail.seq) - Number(b.detail.seq));
    })
    .then(
      "the proposal is a write and the acceptance an approval, each locked with ids only",
      (entries, { id }) => {
        expect(entries.map((e) => [e.kind, e.detail.event])).toEqual([
          ["write", "created"],
          ["approval", "accepted"],
        ]);
        expect(entries[1]).toMatchObject({
          actor: "u-uh-north",
          ref: `action:${id}`,
          detail: { status: "accepted", unit: "syn-north" },
        });
        expect(findPatientIdentifiers(entries)).toEqual([]);
      },
    );

  story("US-4.19", "Locked record")
    .given("a process admin", () => auditFixture())
    .when("they apply a setting", async (s) => {
      const r = await s.settings.apply(principal("u-admin"), {
        key: "detection.min_base",
        unitKey: null,
        value: 25,
        startsOn: "2026-12-02",
      });
      return { r, entries: s.sink.entries() };
    })
    .then("the stored version is a locked approval", ({ r, entries }) => {
      expect(r.ok).toBe(true);
      expect(entries).toEqual([
        expect.objectContaining({
          kind: "approval",
          actor: "u-admin",
          ref: "setting:detection.min_base",
          detail: expect.objectContaining({
            op: "apply",
            value: 25,
            version: 1,
          }),
        }),
      ]);
    });

  story("US-4.19", "Locked record")
    .given("staff WhatsApp with the locked record", () => {
      const s = staffFixture();
      const sink = memoryLockedSink(s.f.now);
      const wa = staffWhatsApp({
        ...s.deps,
        lockedRecord: lockedRecord({ sink, settings: s.f.settings }),
      });
      return { wa, sink };
    })
    .when("a worklist message is sent to an SLM", ({ wa }) =>
      wa.messenger({
        toUserId: "SLM-B",
        template: "daily_worklist",
        params: ["12", "2026-12-01"],
        text: "Your list for today: 12 leads.",
        ref: { kind: "worklist", id: "2026-12-01" },
      }),
    )
    .then(
      "the send is locked with its outcome, and no phone number",
      (r, { sink }) => {
        expect(r.status).toBe("sent");
        const e = sink.entries();
        expect(e).toEqual([
          expect.objectContaining({
            kind: "send",
            ref: "worklist:2026-12-01",
            detail: expect.objectContaining({
              to: "SLM-B",
              status: "sent",
              template: "daily_worklist",
            }),
          }),
        ]);
        expect(JSON.stringify(e)).not.toMatch(/\+?91\d{8}/);
      },
    );

  story("US-4.19", "Locked record")
    .given("a locked entry", async () => {
      const s = auditFixture();
      await s.record({
        at: T0,
        kind: "write",
        actor: "system:test",
        ref: "action:act-001",
        detail: { n: 1 },
      });
      return s;
    })
    .when(
      "someone tries to edit it or delete it before its retention date",
      async (s) => {
        const key = s.sink.objects()[0]!.key;
        const out: string[] = [];
        for (const attempt of [
          () => s.sink.overwrite(key, "{}"),
          () => s.sink.delete(key),
          () =>
            s.sink.put({
              ...s.sink.objects()[0]!,
              body: "{}",
              sha256: createHash("sha256").update("{}").digest("base64"),
            }),
        ])
          await attempt().then(
            () => out.push("allowed"),
            (e: unknown) =>
              out.push(e instanceof LockedError ? e.code : String(e)),
          );
        return { out, left: s.sink.entries().length };
      },
    )
    .then(
      "every attempt is refused and the entry is still there",
      ({ out, left }) => {
        expect(out).toEqual(["append_only", "retained", "append_only"]);
        expect(left).toBe(1);
      },
    )
    .then(
      "the retention date is audit.retention_days after the entry",
      (_r, s) => {
        const o = s.sink.objects()[0]!;
        expect(Date.parse(o.retainUntil) - Date.parse(T0)).toBe(2555 * DAY_MS);
      },
    );

  story("US-4.19", "Locked record")
    .given("an entry whose retention date has passed", async () => {
      const s = auditFixture();
      await s.settings.apply(principal("u-admin"), {
        key: "audit.retention_days",
        unitKey: null,
        value: 365,
        startsOn: "2026-12-01",
      });
      const key = s.sink.objects()[0]!.key;
      s.clock.ms += 366 * DAY_MS;
      return { s, key };
    })
    .when("it is deleted", async ({ s, key }) => {
      await s.sink.delete(key);
      return s.sink.entries().length;
    })
    .then("only then may it go", (n) => expect(n).toBe(0));

  story("US-4.19", "Locked record")
    .given("a caller that puts a phone number in an entry", () =>
      auditFixture(),
    )
    .when("it is recorded", async (s) => {
      await s.record({
        at: T0,
        kind: "send",
        actor: "system:test",
        ref: `worklist:${PHONE_SPACED}`,
        detail: { note: `call ${PHONE} on 2026-12-03` },
      });
      return s.sink.entries()[0]!;
    })
    .then("the number is masked and the date is kept", (e) => {
      expect(e.ref).toBe("worklist:[number]");
      expect(e.detail.note).toBe("call [number] on 2026-12-03");
      expect(findPatientIdentifiers(e)).toEqual([]);
    });

  story("US-4.19", "Locked record")
    .given("the locked store is down", () => {
      const s = auditFixture();
      s.sink.put = async () => {
        throw new Error("store unavailable");
      };
      return s;
    })
    .when("a server proposal is written", async (s) => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const r = await s.ledger.propose("system:detect", PROPOSAL, {
          rule: "admission-gap",
          settingsVersion: 0,
        });
        return { r, lines: spy.mock.calls.map((c) => String(c[0])) };
      } finally {
        spy.mockRestore();
      }
    })
    .then(
      "the write stands; the failure is an alarm line, never a rollback",
      async ({ r, lines }, s) => {
        expect(r.ok).toBe(true);
        expect(await s.ledger.store.get("act-001")).not.toBeNull();
        expect(lines.map((l) => JSON.parse(l))).toEqual([
          {
            event: "locked_record_failed",
            alarm: true,
            kind: "write",
            ref: "action:act-001",
          },
        ]);
      },
    );

  story("US-4.19", "Locked record")
    .given("the production sink on S3", () => {
      const sent: Parameters<S3PutObject>[0][] = [];
      const sink = s3LockedSink({
        bucket: "aster-stage1-locked-record-test-000000000000",
        putObject: async (r) => {
          sent.push(r);
          if (sent.length > 1)
            throw Object.assign(new Error("precondition"), {
              $metadata: { httpStatusCode: 412 },
            });
        },
      });
      return { sent, sink };
    })
    .when("an entry is stored twice (a retry)", async ({ sink }) => {
      const s = auditFixture();
      const rec = lockedRecord({ sink, settings: s.settings });
      const e: LockedRecordEntry = {
        at: T0,
        kind: "approval",
        actor: "u-admin",
        ref: "setting:x",
        detail: {},
      };
      await rec(e);
      await rec(e);
    })
    .then(
      "each put is write-once and locked in compliance mode until the retention date",
      (_r, { sent }) => {
        expect(sent).toHaveLength(2);
        expect(sent[0]).toMatchObject({
          IfNoneMatch: "*",
          ObjectLockMode: "COMPLIANCE",
          ContentType: "application/json",
        });
        expect(sent[0]!.ObjectLockRetainUntilDate.getTime()).toBe(
          Date.parse(T0) + 2555 * DAY_MS,
        );
        expect(sent[1]!.Key).toBe(sent[0]!.Key);
      },
    );
});
