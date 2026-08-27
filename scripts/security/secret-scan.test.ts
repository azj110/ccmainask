import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { scanGitHistoryPatchContent } from "./history-secret-scan.mjs";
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
      redacted: "<redacted>",
    });
  });

  it("collects and redacts common provider tokens and unquoted dotenv assignments", () => {
    const root = mkdtempSync(join(tmpdir(), "aster-secret-scan-"));
    tempRoots.push(root);

    const fixturePath = join(root, ".env");
    const openAiToken = `sk-proj-${"a".repeat(48)}`;
    const githubToken = `ghp_${"b".repeat(36)}`;
    const stripeToken = `sk_live_${"c".repeat(32)}`;
    writeFileSync(
      fixturePath,
      [
        `OPENAI_${"API_KEY"}=${openAiToken}`,
        `GITHUB_${"TOKEN"}="${githubToken}"`,
        `STRIPE_${"SECRET_KEY"}='${stripeToken}'`,
      ].join("\n"),
    );

    const findings = scanPaths([fixturePath]);

    expect(findings.map((finding) => finding.ruleId)).toEqual([
      "credential-assignment-like",
      "provider-token-like",
      "credential-assignment-like",
      "provider-token-like",
      "credential-assignment-like",
      "provider-token-like",
    ]);
    expect(JSON.stringify(findings)).not.toContain(openAiToken);
    expect(JSON.stringify(findings)).not.toContain(githubToken);
    expect(JSON.stringify(findings)).not.toContain(stripeToken);
    expect(findings.every((finding) => finding.redacted)).toBe(true);
  });

  it("keeps documented placeholders and example values allowlisted", () => {
    const root = mkdtempSync(join(tmpdir(), "aster-secret-scan-"));
    tempRoots.push(root);

    const fixturePath = join(root, ".env.example");
    writeFileSync(
      fixturePath,
      [
        `OPENAI_${"API_KEY"}=replace-with-your-key`,
        `GITHUB_${"TOKEN"}=example-token`,
        `PRIVATE_${"KEY"}=placeholder-test-material`,
      ].join("\n"),
    );

    expect(scanPaths([fixturePath])).toEqual([]);
  });

  it("flags live-looking values that contain placeholder words", () => {
    const root = mkdtempSync(join(tmpdir(), "aster-secret-scan-"));
    tempRoots.push(root);

    const fixturePath = join(root, ".env");
    const unquotedToken = `sk-proj-placeholder${"a".repeat(40)}`;
    const quotedSecret = `live-example-dummy-your-key-replace-with-${"b".repeat(24)}`;
    writeFileSync(
      fixturePath,
      [
        `OPENAI_${"API_KEY"}=${unquotedToken}`,
        `CLIENT_${"SECRET"}="${quotedSecret}"`,
      ].join("\n"),
    );

    const findings = scanPaths([fixturePath]);

    expect(findings.map((finding) => finding.ruleId)).toEqual([
      "credential-assignment-like",
      "provider-token-like",
      "credential-assignment-like",
    ]);
    expect(JSON.stringify(findings)).not.toContain(unquotedToken);
    expect(JSON.stringify(findings)).not.toContain(quotedSecret);
    expect(findings.every((finding) => finding.redacted)).toBe(true);
  });

  it("flags credential-looking values that only share a deterministic fixture prefix", () => {
    const root = mkdtempSync(join(tmpdir(), "aster-secret-scan-"));
    tempRoots.push(root);

    const fixturePath = join(root, ".env");
    const deterministicFixture = "0123456789abcdef0123456789abcdef";
    const liveLookingSecret = `${deterministicFixture}feedface`;
    writeFileSync(
      fixturePath,
      [
        `AUTH_${"SESSION_SECRET"}=${deterministicFixture}`,
        `AUTH_${"SESSION_SECRET"}=${liveLookingSecret}`,
      ].join("\n"),
    );

    const findings = scanPaths([fixturePath]);

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      filePath: fixturePath,
      ruleId: "credential-assignment-like",
      redacted: "AUTH_SESSION_SECRET=<redacted>",
    });
    expect(JSON.stringify(findings)).not.toContain(liveLookingSecret);
  });

  it("applies expanded rules to history patches without reporting values", () => {
    const report = scanGitHistoryPatchContent({
      patch: [
        `+OPENAI_${"API_KEY"}=sk-proj-${"a".repeat(48)}`,
        `+GITHUB_${"TOKEN"}=example-token`,
      ].join("\n"),
    });

    expect(report.status).toBe("failed");
    expect(report.findingCount).toBe(2);
    expect(report.countsByRule).toEqual({
      "credential-assignment-like": 1,
      "provider-token-like": 1,
    });
    expect(JSON.stringify(report)).not.toMatch(/sk-proj|example-token/);
  });

  it("does not raise findings for the current root package manifest", () => {
    expect(scanPaths([join(process.cwd(), "package.json")])).toHaveLength(0);
  });
});
