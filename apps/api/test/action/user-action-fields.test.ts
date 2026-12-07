/**
 * Lane am-actions-ux: the staff editor's reportsTo and channel checks (users.ts actionFieldsProblem),
 * which POST and PUT /api/octa/users run before saving. Invented user ids only.
 */
import { describe, expect, it } from "vitest";
import { actionFieldsProblem } from "../../src/octa/platform/users.js";

const directory = [
  { userId: "u-ceo" },
  { userId: "u-ch", reportsTo: "u-ceo" },
  { userId: "u-uh", reportsTo: "u-ch" },
  { userId: "u-gone", disabled: true },
];

describe("actionFieldsProblem", () => {
  it("accepts no reporting line, and a manager up an existing line", () => {
    expect(actionFieldsProblem("u-new", {}, directory)).toBeNull();
    expect(
      actionFieldsProblem(
        "u-new",
        { reportsTo: "u-uh", channel: "email" },
        directory,
      ),
    ).toBeNull();
  });

  it("needs a phone for WhatsApp or both", () => {
    expect(
      actionFieldsProblem("u-uh", { channel: "whatsapp" }, directory),
    ).toBe("whatsapp_needs_phone");
    expect(actionFieldsProblem("u-uh", { channel: "both" }, directory)).toBe(
      "whatsapp_needs_phone",
    );
    expect(
      actionFieldsProblem(
        "u-uh",
        { channel: "both", phone: "9800000000" },
        directory,
      ),
    ).toBeNull();
  });

  it("refuses self, unknown or disabled managers, and loops", () => {
    expect(actionFieldsProblem("u-uh", { reportsTo: "u-uh" }, directory)).toBe(
      "reports_to_self",
    );
    expect(
      actionFieldsProblem("u-uh", { reportsTo: "u-nobody" }, directory),
    ).toBe("reports_to_unknown");
    expect(
      actionFieldsProblem("u-uh", { reportsTo: "u-gone" }, directory),
    ).toBe("reports_to_unknown");
    // u-ceo reporting to u-uh would close u-uh → u-ch → u-ceo → u-uh
    expect(actionFieldsProblem("u-ceo", { reportsTo: "u-uh" }, directory)).toBe(
      "reports_to_loop",
    );
  });
});
