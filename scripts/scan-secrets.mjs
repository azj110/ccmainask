import { scanWorkspace } from "./security/secret-scan.mjs";

const findings = scanWorkspace();

if (findings.length > 0) {
  for (const finding of findings) {
    console.error(`${finding.ruleId}: ${finding.filePath}:${finding.line}`);
  }

  console.error(`secret scan failed with ${findings.length} finding(s)`);
  process.exit(1);
}

console.log("secret scan passed: 0 findings");
