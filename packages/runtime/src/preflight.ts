import { assertProductionRuntimePreflight } from "./index.js";

try {
  await assertProductionRuntimePreflight(process.env);
  process.stdout.write("runtime config preflight passed\n");
} catch (error) {
  const message =
    error instanceof Error ? error.message : "invalid runtime config";
  process.stderr.write(`runtime config preflight failed: ${message}\n`);
  process.exitCode = 1;
}
