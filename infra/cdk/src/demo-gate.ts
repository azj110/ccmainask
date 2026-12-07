/**
 * The demo release gate on the stack side: a demo template is built only from a leak report that
 * passed (scripts/demo/leak-test.ts). One finding, a failed check or a missing report stops synth.
 */
export type LeakReport = {
  ok: boolean;
  findings: unknown[];
  checks: { id: string; ok: boolean }[];
};

export const LEAK_CHECK_IDS = [
  "data-scan",
  "tool-sweep",
  "question-sweep",
  "access-check",
  "text-check",
  "alias-check",
  "numbers-check",
] as const;

export function assertLeakReport(text: string): LeakReport {
  let report: LeakReport;
  try {
    report = JSON.parse(text) as LeakReport;
  } catch {
    throw Error("Demo leak report unreadable: the demo cannot deploy");
  }
  const ran = new Map(
    (Array.isArray(report?.checks) ? report.checks : []).map((c) => [
      c.id,
      c.ok,
    ]),
  );
  const missing = LEAK_CHECK_IDS.filter((id) => ran.get(id) !== true);
  if (
    report?.ok !== true ||
    !Array.isArray(report.findings) ||
    report.findings.length ||
    missing.length
  )
    throw Error(
      `Demo leak test did not pass (${missing.length ? `checks not passed: ${missing.join(", ")}` : `${report?.findings?.length ?? "?"} findings`}): the demo cannot deploy`,
    );
  return report;
}
