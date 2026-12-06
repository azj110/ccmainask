/** Integrator 2026-12-07: one master switch for every Action MCP email, off until the owner starts the pilot. */
import { describe, expect, it } from "vitest";
import { sendOnce } from "../../src/action/notify/email.js";
import { SettingsService } from "../../src/action/settings/service.js";
import { memoryDb } from "../../src/action/ledger/memory-db.js";
import type { Mail } from "../../src/octa/platform/smtp.js";
import { TABLE, setSetting, setup } from "./review-fakes.js";

const MAIL = {
  to: ["owner@example.test"],
  subject: "New action for you",
  text: "Open the action.",
} as unknown as Mail;
const AUDIT = { actor: "system:test", action: "notify.email", detail: {} };
const KEY = { pk: "ACTION#MAIL#2026-12-07", sk: "test#1" };

describe("master email switch", () => {
  it("GIVEN no one has set notify.email_enabled WHEN a mail is due THEN it is held: nothing sent, nothing claimed", async () => {
    const db = memoryDb();
    const sent: Mail[] = [];
    const settings = new SettingsService({
      db,
      table: "t",
      scopeCheck: () => ({ ok: true, unitKeys: [] }),
      notify: async () => ({ delivered: [], failed: [] }),
      processAdmins: async () => [],
      now: () => new Date("2026-12-07T04:30:00Z"),
    });
    const deps = {
      db,
      table: "t",
      settings,
      sendMail: async (m: Mail) => void sent.push(m),
      now: () => new Date("2026-12-07T04:30:00Z"),
    };
    expect(await sendOnce(deps, KEY, MAIL, AUDIT)).toBe("held");
    expect(sent).toEqual([]);
    expect(await db.get("t", KEY.pk, KEY.sk)).toBeFalsy();
  });

  it("GIVEN the switch is turned off WHEN a mail is due THEN it is held, and once it is on the next day the same mail goes out", async () => {
    const s = setup("2026-12-07T04:30:00Z");
    const deps = {
      db: s.db,
      table: TABLE,
      settings: s.settings,
      sendMail: s.mail.sendMail,
      now: s.now,
    };
    await setSetting(s, "notify.email_enabled", "off", "2026-12-07");
    expect(await sendOnce(deps, KEY, MAIL, AUDIT)).toBe("held");
    expect(s.mail.sent).toEqual([]);
    await setSetting(s, "notify.email_enabled", "on", "2026-12-08");
    s.clock.now = new Date("2026-12-08T04:30:00Z");
    expect(await sendOnce(deps, KEY, MAIL, AUDIT)).toBe("sent");
    expect(s.mail.sent).toHaveLength(1);
  });
});
