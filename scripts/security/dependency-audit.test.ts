import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateAudit, runAudits } from "./dependency-audit.mjs";

const policy = JSON.parse(
  readFileSync(
    new URL("./dependency-audit-exception.json", import.meta.url),
    "utf8",
  ),
);
function fixture() {
  const counts = {
    info: 0,
    low: 0,
    moderate: 0,
    high: 0,
    critical: 0,
    total: 0,
  };
  const audit = (
    vulnerabilities: object,
    moderate: number,
    status: number,
  ) => ({
    status,
    signal: null,
    stderr: "",
    stdout: JSON.stringify({
      auditReportVersion: 2,
      vulnerabilities,
      metadata: {
        vulnerabilities: { ...counts, moderate, total: moderate },
        dependencies: {
          prod: 1,
          dev: 0,
          optional: 0,
          peer: 0,
          peerOptional: 0,
          total: 1,
        },
      },
    }),
  });
  return {
    full: audit(structuredClone(policy.vulnerabilities), 2, 1),
    runtime: audit({}, 0, 0),
    lockSha256: policy.lockSha256,
    installed: structuredClone(policy.installed),
    now: new Date("2026-11-04T18:07:58Z"),
  };
}

describe("bounded CDK dependency audit exception", () => {
  it("explicitly reports the exact approved finding as EXCEPTION", () => {
    expect(evaluateAudit(fixture())).toContain("EXCEPTION GHSA-g3hv-75wg-m249");
  });
});

function changeReport(
  input: ReturnType<typeof fixture>,
  scope: "full" | "runtime",
  change: (report: ReturnType<typeof JSON.parse>) => void,
) {
  const report = JSON.parse(input[scope].stdout);
  change(report);
  input[scope].stdout = JSON.stringify(report);
}

describe("fail closed", () => {
  const cases: [string, (input: ReturnType<typeof fixture>) => void][] = [
    [
      "extra finding even with unchanged totals",
      (f) =>
        changeReport(f, "full", (r) => {
          r.vulnerabilities.extra = r.vulnerabilities.minimatch;
        }),
    ],
    [
      "extra advisory",
      (f) =>
        changeReport(f, "full", (r) => {
          r.vulnerabilities.minimatch.via.push({ url: "different-advisory" });
        }),
    ],
    [
      "changed advisory",
      (f) =>
        changeReport(f, "full", (r) => {
          r.vulnerabilities.minimatch.via[0].url = "different-advisory";
        }),
    ],
    [
      "changed advisory range",
      (f) =>
        changeReport(f, "full", (r) => {
          r.vulnerabilities.minimatch.via[0].range = "<11.0.1";
        }),
    ],
    [
      "changed severity",
      (f) =>
        changeReport(f, "full", (r) => {
          r.vulnerabilities.minimatch.severity = "high";
        }),
    ],
    [
      "changed finding path",
      (f) =>
        changeReport(f, "full", (r) => {
          r.vulnerabilities.minimatch.nodes = ["node_modules/minimatch"];
        }),
    ],
    [
      "extra installed path",
      (f) => {
        f.installed["node_modules/minimatch"] = "10.2.5";
      },
    ],
    [
      "changed CDK version",
      (f) => {
        f.installed["node_modules/aws-cdk-lib"] = "2.275.0";
      },
    ],
    [
      "changed bundled version",
      (f) => {
        f.installed["node_modules/aws-cdk-lib/node_modules/minimatch"] =
          "10.2.6";
      },
    ],
    [
      "changed lock",
      (f) => {
        f.lockSha256 = "changed";
      },
    ],
    [
      "expiry boundary",
      (f) => {
        f.now = new Date("2026-11-11T18:07:58Z");
      },
    ],
    [
      "expired",
      (f) => {
        f.now = new Date("2026-11-11T18:07:59Z");
      },
    ],
    [
      "invalid clock",
      (f) => {
        f.now = new Date("invalid");
      },
    ],
    [
      "malformed JSON",
      (f) => {
        f.full.stdout = "{";
      },
    ],
    [
      "null JSON",
      (f) => {
        f.full.stdout = "null";
      },
    ],
    [
      "missing vulnerabilities",
      (f) =>
        changeReport(f, "full", (r) => {
          delete r.vulnerabilities;
        }),
    ],
    [
      "array vulnerabilities",
      (f) =>
        changeReport(f, "runtime", (r) => {
          r.vulnerabilities = [];
        }),
    ],
    [
      "unknown audit schema",
      (f) =>
        changeReport(f, "full", (r) => {
          r.auditReportVersion = 3;
        }),
    ],
    [
      "missing metadata",
      (f) =>
        changeReport(f, "full", (r) => {
          delete r.metadata;
        }),
    ],
    [
      "false zero totals",
      (f) =>
        changeReport(f, "full", (r) => {
          r.metadata.vulnerabilities.total = 0;
        }),
    ],
    [
      "nonzero tool error",
      (f) => {
        f.full.status = 2;
      },
    ],
    [
      "tool error with findings",
      (f) =>
        changeReport(f, "full", (r) => {
          r.error = { code: "EAUDITNOLOCK" };
        }),
    ],
    [
      "spawn error",
      (f) => {
        Object.assign(f.full, { error: new Error("spawn failed") });
      },
    ],
    [
      "signal",
      (f) => {
        Object.assign(f.full, { status: null, signal: "SIGTERM" });
      },
    ],
    [
      "stderr error",
      (f) => {
        f.full.stderr = "npm error network unavailable";
      },
    ],
    [
      "findings with zero exit",
      (f) => {
        f.full.status = 0;
      },
    ],
    [
      "runtime tool error",
      (f) => {
        f.runtime.status = 1;
      },
    ],
    [
      "runtime finding despite zero totals",
      (f) =>
        changeReport(f, "runtime", (r) => {
          r.vulnerabilities = structuredClone(policy.vulnerabilities);
        }),
    ],
    [
      "runtime finding",
      (f) => {
        f.runtime = structuredClone(f.full);
      },
    ],
    [
      "runtime malformed output",
      (f) => {
        f.runtime.stdout = "{}";
      },
    ],
  ];
  it.each(cases)("rejects %s", (_name, change) => {
    const input = fixture();
    change(input);
    expect(() => evaluateAudit(input)).toThrow();
  });
  it("allows only until one millisecond before fixed expiry", () => {
    const input = fixture();
    input.now = new Date("2026-11-11T18:07:57.999Z");
    expect(evaluateAudit(input)).toContain("EXCEPTION");
  });
  it("reports genuinely clean full and runtime audits without claiming an exception", () => {
    const input = fixture();
    input.full = structuredClone(input.runtime);
    input.now = new Date("2026-11-12T00:00:00Z");
    expect(evaluateAudit(input)).toBe(
      "PASS: full and API-runtime audits have zero findings",
    );
  });
});

describe("entry points", () => {
  it("routes both CI audit gates and local CI through the bounded wrapper", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
    const workflow = readFileSync(
      new URL("../../.github/workflows/ci.yml", import.meta.url),
      "utf8",
    );
    expect(pkg.scripts["audit:deps"]).toBe(
      "node scripts/security/dependency-audit.mjs",
    );
    expect(pkg.scripts.ci).toContain("npm run audit:deps");
    expect(workflow.match(/run: npm run audit:deps/g)).toHaveLength(2);
    expect(workflow).not.toContain("run: npm audit");
    expect(policy.expiresAt).toBe("2026-11-11T18:07:58Z");
  });
});

describe("raw audit runner", () => {
  it("runs independent runtime audit and preserves raw full output even on tool failure", () => {
    const input = fixture();
    const calls: string[][] = [];
    const output: string[] = [];
    const reports = runAudits(
      (_command: string, args: string[]) => {
        calls.push(args);
        return calls.length === 1
          ? { ...input.full, status: 2 }
          : input.runtime;
      },
      (text: string) => output.push(text),
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("--include=dev");
    expect(calls[1]).toEqual(
      expect.arrayContaining([
        "--workspace=apps/api",
        "--omit=dev",
        "--include-workspace-root=false",
      ]),
    );
    expect(output).toContain(input.full.stdout);
    expect(output).toContain(input.runtime.stdout);
    expect(() => evaluateAudit({ ...input, ...reports })).toThrow();
  });
  it("rejects unknown error envelopes rather than trusting known totals", () => {
    const input = fixture();
    changeReport(input, "full", (r) => {
      r.errors = ["registry unavailable"];
    });
    expect(() => evaluateAudit(input)).toThrow();
  });
});
