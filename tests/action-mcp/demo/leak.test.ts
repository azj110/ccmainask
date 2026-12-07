/**
 * The leak test on a synthetic snapshot and a synthetic "real" list: it passes on the clean snapshot
 * and fails on each planted leak (a demo column, a tool answer, the rulebook), and on each other check.
 */
import { describe, expect, it } from "vitest";
import { SYN_ENV, SYN_REAL, synSnapshot } from "./fixtures.js";

Object.assign(process.env, SYN_ENV);
const install = await import("../../../apps/api/src/demo/install.js");
const { demoTalk } = await import("../../../apps/api/src/demo/talk.js");
const { TOPICS } = await import("../../../apps/api/src/talk/rulebook.js");
const { demoTopics } = await import("../../../apps/api/src/demo/text.js");
const snap = await import("../../../apps/api/src/demo/snapshot.js");
const leak = await import("../../../apps/api/src/demo/leak.js");

const cfg = install.installedDemo()!;
const talk = demoTalk(cfg);
const failed = (r: { checks: { id: string; ok: boolean }[] }) =>
  r.checks.filter((c) => !c.ok).map((c) => c.id);

describe("leak test on the synthetic snapshot", () => {
  it("passes on the clean snapshot, with all seven checks run", async () => {
    const r = await snap.leakTestSnapshot(synSnapshot(), cfg, talk, SYN_REAL);
    expect(r.findings).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.checks.map((c) => c.id)).toEqual([...leak.CHECK_IDS]);
    expect(r.checks.find((c) => c.id === "question-sweep")?.detail).toBe(
      "30 typical, 10 hostile",
    );
  });

  it("fails on a real name planted in a demo column", async () => {
    const s = synSnapshot();
    s.tables.find((t) => t.table === "lead_notes")!.rows[2]![4] =
      "Called back after Dr Quill Harrow's review.";
    const r = await snap.leakTestSnapshot(s, cfg, talk, SYN_REAL);
    expect(r.ok).toBe(false);
    expect(failed(r)).toContain("data-scan");
    expect(r.findings).toContainEqual({
      check: "data-scan",
      where: "lead_notes.note_text row 3",
      kind: "doctors",
    });
    // The report names where and which list, never the name itself.
    expect(JSON.stringify(r)).not.toContain("Quill");
  });

  it("fails on a real name in a tool answer", async () => {
    const s = synSnapshot();
    // An SLM name the masking missed reaches every answer that reads slm_month.
    s.tables.find((t) => t.table === "slm_month")!.rows[0]![1] = "Tamsin";
    const r = await snap.leakTestSnapshot(s, cfg, talk, SYN_REAL);
    expect(failed(r)).toEqual(
      expect.arrayContaining(["data-scan", "tool-sweep", "question-sweep"]),
    );
    expect(
      r.findings.some(
        (f) =>
          f.check === "tool-sweep" && f.where.startsWith("slm_performance"),
      ),
    ).toBe(true);
  });

  it("fails on a real name in the rulebook", async () => {
    const leaky = {
      ...talk,
      topics: {
        ...talk.topics,
        leads: `${talk.topics.leads}\nGlenmoor leads are counted twice.`,
      },
    };
    const r = await snap.leakTestSnapshot(synSnapshot(), cfg, leaky, SYN_REAL);
    expect(failed(r)).toEqual(expect.arrayContaining(["text-check"]));
    expect(r.findings).toContainEqual({
      check: "text-check",
      where: "rulebook topic leads",
      kind: "cities",
    });
    // ...and the alias pass itself would have dropped that sentence.
    const passed = demoTopics(
      {
        ...TOPICS,
        leads: `${TOPICS.leads}\nGlenmoor leads are counted twice.`,
      },
      cfg,
      leak.allTerms(SYN_REAL),
    );
    expect(passed.leads).not.toContain("Glenmoor");
  });

  it("fails when the demo user can read a real schema, or a schema was not tried", async () => {
    const s = synSnapshot();
    s.access = s.access
      .filter((a) => a.schema !== "ttd")
      .map((a) => (a.schema === "cc_ai" ? { ...a, refused: false } : a));
    const r = await snap.leakTestSnapshot(s, cfg, talk, SYN_REAL);
    expect(failed(r)).toEqual(["access-check"]);
    expect(r.findings.map((f) => f.where)).toEqual([
      "schema cc_ai was readable",
      "schema ttd not tried",
    ]);
  });

  it("fails when an invented name matches a real one", async () => {
    const s = synSnapshot();
    s.aliases.push({ kind: "doctor", alias: "Dr Odile Brandt" });
    const r = await snap.leakTestSnapshot(s, cfg, talk, SYN_REAL);
    expect(failed(r)).toContain("alias-check");
  });

  it("fails when a demo unit's volume equals a real one, or the size ranking is unchanged", async () => {
    const s = synSnapshot();
    s.realVolumes[0] = { unit: "zenithpt", month: "2026-01", volume: 40 };
    let r = await snap.leakTestSnapshot(s, cfg, talk, SYN_REAL);
    expect(failed(r)).toEqual(["numbers-check"]);
    const same = synSnapshot();
    same.realOf = { d01: "zenithpt", d02: "ridgeway", d03: "harborvale" };
    r = await snap.leakTestSnapshot(same, cfg, talk, SYN_REAL);
    expect(r.findings.map((f) => f.kind)).toEqual(["ranking"]);
  });

  it("refuses a real-name list that is incomplete or not JSON", () => {
    expect(() => leak.parseRealNames("not json")).toThrow(/not JSON/);
    expect(() =>
      leak.parseRealNames(JSON.stringify({ ...SYN_REAL, doctors: [] })),
    ).toThrow(/doctors/);
    expect(leak.parseRealNames(JSON.stringify(SYN_REAL)).cities).toEqual(
      SYN_REAL.cities,
    );
  });
});
