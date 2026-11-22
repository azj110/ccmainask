import { createApp, validateEnv } from "./app.js";
import {
  createNonclinicalRuntimeDependencies,
  createProductionRuntimeDependencies,
} from "@aster/runtime";
import {
  createNonclinicalApp,
  validateNonclinicalApiEnv,
} from "./nonclinical-app.js";
import { pathToFileURL } from "node:url";
import { octaAccountHooks } from "./octa/platform/accounts.js";

export const APP_SHUTDOWN_FORCE_TIMEOUT_MS = 65_000;

export async function startServer(env: NodeJS.ProcessEnv = process.env) {
  if (
    env.ASTER_RUNTIME_PROFILE !== undefined &&
    env.ASTER_RUNTIME_PROFILE !== "nonclinical" &&
    env.ASTER_RUNTIME_PROFILE !== "clinical"
  )
    throw new Error("Unsupported runtime profile");
  let app: ReturnType<typeof createApp>;
  let port: number;
  if (env.ASTER_RUNTIME_PROFILE === "nonclinical") {
    const config = validateNonclinicalApiEnv(env);
    const dependencies = await createNonclinicalRuntimeDependencies({ env });
    app = createNonclinicalApp(
      config,
      dependencies,
      undefined,
      octaAccountHooks,
    );
    port = config.port;
  } else {
    const config = validateEnv(env);
    const dependencies =
      config.env === "production"
        ? await createProductionRuntimeDependencies({
            env,
            sessionSecret: config.authSessionSecret ?? "",
          })
        : undefined;
    app = createApp(config, dependencies);
    port = config.port;
  }
  const server = app.listen(port, () => {
    console.log(`aster-command-center-api listening on ${port}`);
  });

  let closing = false;
  const close = (signal: NodeJS.Signals) => {
    if (closing) {
      return;
    }
    closing = true;
    console.log(`aster-command-center-api received ${signal}; closing`);
    const forceExit = setTimeout(() => {
      console.error("aster-command-center-api forced shutdown after timeout");
      process.exit(1);
    }, APP_SHUTDOWN_FORCE_TIMEOUT_MS);
    forceExit.unref();
    server.close((error) => {
      clearTimeout(forceExit);
      if (error) {
        console.error("aster-command-center-api shutdown failed");
        process.exit(1);
      }
      process.exit(0);
    });
  };

  process.once("SIGTERM", close);
  process.once("SIGINT", close);
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  startServer().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "API startup failed",
    );
    process.exit(1);
  });
}
