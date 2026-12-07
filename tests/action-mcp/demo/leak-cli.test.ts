/**
 * The owner's leak-test command, on the synthetic snapshot and the invented "real" list. It reads
 * files through the io it is given, so nothing here touches disk or a database.
 */
import { describe, expect, it } from "vitest";
import { SYN_ENV, SYN_REAL, synSnapshot } from "./fixtures.js";

Object.assign(process.env, SYN_ENV);
const { leakTestCli, insideRepo } = await import(
  "../../../scripts/demo/leak-test.js"
);
const { assertLeakReport } = await import(
  "../../../infra/cdk/src/demo-gate.js"
);

const ROOT = "/repo";
function io(files: Record<string, string>) {
  const written: Record<string, string> = {};
  const lines: string[] = [];
  return {
    written,
    lines,
    io: {
      env: { ...SYN_ENV },
      read: (p: string) => {
        if (!(p in files)) throw new Error(`no file ${p}`);
        return files[p]!;
      },
      write: (p: string, t: string) => {
        written[p] = t;
      },
      log: (l: string) => lines.push(l),
      repoRoot: ROOT,
    },
  };
}
const ARGS = [
  "--names",
  "/outside/real.json",
  "--snapshot",
  "/outside/snap.json",
  "--out",
  "/outside/report.json",
];

describe("scripts/demo/leak-test.ts", () => {
  it("passes on the clean snapshot and writes a report the demo synth accepts", async () => {
    const t = io({
      "/outside/real.json": JSON.stringify(SYN_REAL),
      "/outside/snap.json": JSON.stringify(synSnapshot()),
    });
    expect(await leakTestCli(ARGS, t.io)).toBe(0);
    const report = t.written["/outside/report.json"]!;
    expect(() => assertLeakReport(report)).not.toThrow();
    expect(t.lines.filter((l) => l.startsWith("PASS"))).toHaveLength(7);
  });

  it("fails (exit 1) on a planted leak, and the report blocks the demo synth", async () => {
    const s = synSnapshot();
    s.tables.find((x) => x.table === "lead_notes")!.rows[0]![4] =
      "Seen at Glenmoor first.";
    const t = io({
      "/outside/real.json": JSON.stringify(SYN_REAL),
      "/outside/snap.json": JSON.stringify(s),
    });
    expect(await leakTestCli(ARGS, t.io)).toBe(1);
    const report = t.written["/outside/report.json"]!;
    expect(report).not.toContain("Glenmoor");
    expect(t.lines.join("\n")).not.toContain("Glenmoor");
    expect(() => assertLeakReport(report)).toThrow(/cannot deploy/);
  });

  it("refuses a real-name list inside the repository, a missing argument, or demo mode off", async () => {
    const files = {
      "/repo/real.json": JSON.stringify(SYN_REAL),
      "/outside/snap.json": JSON.stringify(synSnapshot()),
    };
    let t = io(files);
    expect(
      await leakTestCli(["--names", "/repo/real.json", ...ARGS.slice(2)], t.io),
    ).toBe(2);
    expect(t.lines.join(" ")).toMatch(/outside the repository/);
    t = io(files);
    expect(await leakTestCli(ARGS.slice(0, 4), t.io)).toBe(2);
    t = io(files);
    t.io.env = {};
    expect(await leakTestCli(ARGS, t.io)).toBe(2);
    expect(insideRepo("/repo/a/b.json", ROOT)).toBe(true);
    expect(insideRepo("/repository-copy/b.json", ROOT)).toBe(false);
  });
});
