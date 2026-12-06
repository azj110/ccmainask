/** Owner decision 2026-12-07: every time, recipient list and switch in lane am-review is a versioned setting. */
import { expect } from "vitest";
import {
  SETTING_DEFINITIONS,
  checkAllowed,
  definitionFor,
} from "../../src/action/settings/definitions.js";
import {
  REVIEW_KEYS,
  REVIEW_SETTING_DEFINITIONS,
  ROUTED_KINDS,
  settingValue,
} from "../../src/action/review/settings-defs.js";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { principal, setSetting, setup } from "./review-fakes.js";

feature("am-review: settings", () => {
  story("US-1.17", "Settings are versioned")
    .given("the lane's setting definitions", () => REVIEW_SETTING_DEFINITIONS)
    .when("they are looked up in the one settings registry", (defs) =>
      defs.map((d) => definitionFor(d.key)),
    )
    .then(
      "each is registered, unique, and its best practice is allowed",
      (found, defs) => {
        expect(found).toEqual(defs);
        const keys = SETTING_DEFINITIONS.map((d) => d.key);
        expect(new Set(keys).size).toBe(keys.length);
        for (const d of defs) {
          expect(checkAllowed(d, d.bestPractice), d.key).toBeNull();
          expect(d.description.length).toBeGreaterThan(10);
        }
      },
    )
    .then(
      "every notice kind has a timing and an email switch, and the digest, pack day, hour and roles are settings",
      () => {
        for (const kind of ROUTED_KINDS) {
          expect(definitionFor(REVIEW_KEYS.timing(kind))).toBeDefined();
          expect(definitionFor(REVIEW_KEYS.email(kind))).toBeDefined();
        }
        for (const k of [
          REVIEW_KEYS.digestEnabled,
          REVIEW_KEYS.digestHour,
          REVIEW_KEYS.digestDueWithinDays,
          REVIEW_KEYS.packEnabled,
          REVIEW_KEYS.packWeekday,
          REVIEW_KEYS.packHour,
          REVIEW_KEYS.packToReviewOwner,
          REVIEW_KEYS.packToUnitHead,
          REVIEW_KEYS.packToClusterHead,
        ])
          expect(definitionFor(k), k).toBeDefined();
        expect(
          definitionFor(REVIEW_KEYS.timing("action_new"))!.bestPractice,
        ).toBe("now");
        expect(
          definitionFor(REVIEW_KEYS.timing("action_update"))!.bestPractice,
        ).toBe("digest");
        expect(definitionFor(REVIEW_KEYS.packWeekday)!.bestPractice).toBe(
          "monday",
        );
        expect(definitionFor(REVIEW_KEYS.packHour)!.bestPractice).toBe(18);
      },
    );

  story("US-1.17", "Settings are versioned")
    .given("a process admin", () => setup("2026-12-07T04:30:00.000Z"))
    .when("they set an out-of-range pack hour, then a valid one", async (s) => {
      const bad = await s.settings.apply(principal("u-admin"), {
        key: REVIEW_KEYS.packHour,
        unitKey: null,
        value: 24,
        startsOn: "2026-12-07",
      });
      await setSetting(s, REVIEW_KEYS.packHour, 17, "2026-12-07");
      return {
        bad,
        value: await settingValue(s.settings, REVIEW_KEYS.packHour),
      };
    })
    .then("the bad value is refused and the good one is in force", (r) => {
      expect(r.bad.ok).toBe(false);
      expect(r.value).toBe(17);
    });

  story("US-1.17", "Settings are versioned")
    .given("settings that cannot be read", () => ({
      get: async () => {
        throw new Error("table unavailable");
      },
    }))
    .when("a lane setting is read", (settings) =>
      settingValue(settings, REVIEW_KEYS.packWeekday),
    )
    .then("its best practice applies", (v) => {
      expect(v).toBe("monday");
    });
});
