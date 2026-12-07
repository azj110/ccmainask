// --- am-demo-mcp --- first import: swaps in the demo unit catalogue when CC_DEMO_MODE=1, else does nothing
import "./demo/install.js";
// --- end am-demo-mcp ---
import { readFileSync } from "node:fs";
import { SSMClient } from "@aws-sdk/client-ssm";
import {
  createNonclinicalRuntimeDependencies,
  loadAdmissionDigests,
  REST_ADMISSION_ARN,
  validateNonclinicalApiEnv,
  withRequestWork,
  requestWait,
  RequestDeadlineError,
} from "@aster/runtime";
import { createNonclinicalApp } from "./nonclinical-app.js";
import { createNonclinicalLambdaHandler } from "./nonclinical-lambda.js";
import { adaptRest, checkedAssets } from "./nonclinical-rest.js";
import { invocationDeadline } from "./octa/context.js";
import { octaAccountHooks } from "./octa/platform/accounts.js";

// Leave time for source teardown and serialization in the configured 15s runtime.
const RESPONSE_MARGIN_MS = 1000;

/** Dedicated REST v1 entry; an unresolved host, digest, artifact, or runtime never reaches protected content. */
export function createRestEntry(
  env: NodeJS.ProcessEnv,
  deps: typeof createNonclinicalRuntimeDependencies = createNonclinicalRuntimeDependencies,
  load: typeof loadAdmissionDigests = loadAdmissionDigests,
  assetFile = new URL("./web-assets.json", import.meta.url),
) {
  let initialized:
    | {
        invoke: ReturnType<typeof createNonclinicalLambdaHandler>;
        assets: ReturnType<typeof checkedAssets>;
        digests: readonly [Buffer, Buffer];
        apiId: string;
      }
    | undefined;
  return async (
    event: unknown,
    context?: { getRemainingTimeInMillis(): number },
  ) => {
    // Only the platform's separate context argument is trusted. Event/header lookalikes are ignored.
    const remaining = context ? context.getRemainingTimeInMillis() : Infinity;
    const deadline =
      remaining === Infinity && !context
        ? Infinity
        : Date.now() +
          (Number.isFinite(remaining)
            ? Math.max(0, remaining - RESPONSE_MARGIN_MS)
            : 0);
    return invocationDeadline.run(deadline, async () => {
      // Reserve teardown/serialization headroom inside (not instead of) the 1000ms response margin.
      const stopAt =
        deadline - Math.min(100, Math.max(0, deadline - Date.now()) / 2);
      const expired = () => Date.now() >= stopAt;
      const check = () => {
        if (expired()) throw new Error("Invocation deadline");
      };
      try {
        check();
        return await withRequestWork(stopAt, async () => {
          if (!initialized) {
            const config = validateNonclinicalApiEnv(env);
            const apiId = env.REST_API_ID;
            if (
              !apiId ||
              !/^[a-z0-9]{10}$/.test(apiId) ||
              config.apiGatewayHost !==
                `${apiId}.execute-api.ap-south-1.amazonaws.com` ||
              config.allowedOrigin !== `https://${config.apiGatewayHost}` ||
              !/^[1-9][0-9]*$/.test(env.ADMISSION_PARAMETER_VERSION ?? "")
            )
              throw new Error("REST configuration unavailable");
            const digests = await requestWait(() =>
              load(
                new SSMClient({ region: "ap-south-1" }),
                Number(env.ADMISSION_PARAMETER_VERSION),
                REST_ADMISSION_ARN,
              ),
            );
            check();
            const assets = checkedAssets(
              JSON.parse(readFileSync(assetFile, "utf8")),
            );
            const dependencies = await requestWait(() => deps({ env }));
            check();
            initialized = {
              invoke: createNonclinicalLambdaHandler(
                () =>
                  createNonclinicalApp(
                    config,
                    dependencies,
                    undefined,
                    octaAccountHooks,
                  ),
                {
                  allowedHost: config.allowedHost,
                  apiGatewayHost: config.apiGatewayHost,
                },
              ),
              assets,
              digests,
              apiId,
            };
          }
          const ready = initialized;
          return requestWait(() => adaptRest(event, ready.invoke, ready));
        });
      } catch (error) {
        const timeout = error instanceof RequestDeadlineError || expired();
        return {
          statusCode: timeout ? 504 : 403,
          multiValueHeaders: {
            "content-type": ["application/json; charset=utf-8"],
            "cache-control": ["no-store"],
          },
          body: JSON.stringify({
            error: timeout ? "invocation_timeout" : "forbidden",
          }),
          isBase64Encoded: false,
        };
      }
    });
  };
}
export const restHandler = createRestEntry(process.env);
