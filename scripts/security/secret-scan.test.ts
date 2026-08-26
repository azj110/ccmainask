import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { scanPaths } from "./secret-scan.mjs";

const tempRoots: string[] = [];

afterEach(() => {
  for (const tempRoot of tempRoots.splice(0)) {
    rmSync(tempRoot, { force: true, recursive: true });
  }
});

describe("native secret scan", () => {
  it("flags blocked credential material without storing live secrets in fixtures", () => {
    const root = mkdtempSync(join(tmpdir(), "aster-secret-scan-"));
    tempRoots.push(root);

    const fixturePath = join(root, "private-key.txt");
    const privateKeyHeader = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
    const privateKeyFooter = ["-----END", "PRIVATE KEY-----"].join(" ");
    writeFileSync(
      fixturePath,
      [privateKeyHeader, "placeholder-test-material", privateKeyFooter].join(
        "\n",
      ),
    );

    const findings = scanPaths([fixturePath]);

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      filePath: fixturePath,
      ruleId: "private-key-block",
    });
  });

  it("does not raise findings for the current root package manifest", () => {
    expect(scanPaths([join(process.cwd(), "package.json")])).toHaveLength(0);
  });
});
