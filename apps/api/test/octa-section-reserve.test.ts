import { beforeEach, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ options: undefined as unknown }));
vi.mock("../src/redshift-source.js", () => ({
  withRedshift: async (
    run: (query: () => Promise<never>) => Promise<unknown>,
    _load: unknown,
    options: unknown,
  ) => {
    seen.options = options;
    // Every statement runs out of time, as it does at the deadline.
    return run(async () => {
      throw new Error("Metric budget exhausted");
    });
  },
}));
import { loadSection } from "../src/octa/data/sections.js";

beforeEach(() => {
  seen.options = undefined;
});

it("keeps back a reserve, so a deadline fails a statement and not the finished tables", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const result = await loadSection("compliance", {
    from: "2026-03-01",
    to: "2026-03-31",
    unitKeys: ["hitech"],
    base: "op",
    payor: "All",
    casemix: "All",
  });
  expect(seen.options).toEqual({ reserveMs: 1000 });
  expect(result.status).toBe("source_unavailable");
  expect(Object.keys(result.unavailable).length).toBeGreaterThan(0);
});
