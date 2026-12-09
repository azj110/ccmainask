import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OctaUserSchema, userUnits } from "../src/octa/platform/users.js";
import { UNIT_GROUPS, withLinkedUnits } from "../src/octa/units.js";

// Owner 2026-12-09: whenever a user is given Banjara Hills they have COPC too, and the same for Vizag's
// two hospitals; Settings does not show either pair as separate units. No live data here.
describe("Banjara Hills and Vizag are each one unit for access", () => {
  it("both pairs are granted together", () => {
    expect(UNIT_GROUPS.filter((g) => g.together).map((g) => g.key)).toEqual([
      "banjara-hills",
      "vizag",
    ]);
  });

  it("either member brings the other, in unit order, and other units are untouched", () => {
    expect(withLinkedUnits(["banjara"])).toEqual(["banjara", "copc"]);
    expect(withLinkedUnits(["copc"])).toEqual(["banjara", "copc"]);
    expect(withLinkedUnits(["hitech", "banjara"])).toEqual([
      "hitech",
      "banjara",
      "copc",
    ]);
    expect(withLinkedUnits(["vizag-ramnagar"])).toEqual([
      "vizag-ramnagar",
      "vizag-healthcity",
    ]);
    expect(withLinkedUnits(["hitech"])).toEqual(["hitech"]);
    expect(withLinkedUnits([])).toEqual([]);
  });

  it("an account saved with Banjara only reads back with COPC, so it gets the sub-filter", async () => {
    const user = OctaUserSchema.parse({
      role: "unit-head",
      displayName: "Banjara unit head",
      unitKeys: ["banjara"],
    });
    expect(user.unitKeys).toEqual(["banjara", "copc"]);
    expect(await userUnits(user)).toEqual(["banjara", "copc"]);
    const vizag = OctaUserSchema.parse({
      role: "unit-head",
      displayName: "Vizag unit head",
      unitKeys: ["vizag-healthcity"],
    });
    expect(vizag.unitKeys).toEqual(["vizag-ramnagar", "vizag-healthcity"]);
  });

  it("Settings offers the pair as one choice and saves both members", () => {
    const src = readFileSync(
      new URL("../../web/public/octa/runtime.js", import.meta.url),
      "utf8",
    );
    expect(src).toContain("function togetherGroup(key)");
    expect(src).toContain(
      "unitEntries.push([pair.key, pair.label, pair.members.map((m) => m.key)]);",
    );
    expect(src).toContain(
      "([key]) => unitEntries.find(([k]) => k === key)?.[2] || [key],",
    );
    expect(src).toContain("(k) => togetherGroup(k)?.label || unitName(k),");
  });
});
