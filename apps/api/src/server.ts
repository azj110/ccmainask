import { createApp, validateEnv } from "./app.js";
import { createProductionRuntimeDependencies } from "@aster/runtime";
import { pathToFileURL } from "node:url";

export const APP_SHUTDOWN_FORCE_TIMEOUT_MS = 65_000;

export async function startServer(env: NodeJS.ProcessEnv = process.env) {
  const config = validateEnv(env);
  const dependencies =
    config.env === "production"
      ? await createProductionRuntimeDependencies({
          env,
          sessionSecret: config.authSessionSecret ?? "",
        })
      : undefined;
  const app = createApp(config, dependencies);
  const server = app.listen(config.port, () => {
    console.log(`aster-command-center-api listening on ${config.port}`);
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
