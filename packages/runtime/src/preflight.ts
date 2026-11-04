import {
  assertProductionRuntimePreflight,
  validateNonclinicalApiEnv,
} from "./index.js";

try {
  if (process.env.ASTER_RUNTIME_PROFILE === "nonclinical") {
    validateNonclinicalApiEnv(process.env);
  } else if (
    process.env.ASTER_RUNTIME_PROFILE &&
    process.env.ASTER_RUNTIME_PROFILE !== "clinical"
  ) {
    throw new Error("Invalid runtime profile");
  } else {
    await assertProductionRuntimePreflight(process.env);
  }
  process.stdout.write("runtime config preflight passed\n");
} catch (error) {
  const message =
    error instanceof Error ? error.message : "invalid runtime config";
  process.stderr.write(`runtime config preflight failed: ${message}\n`);
  process.exitCode = 1;
}
