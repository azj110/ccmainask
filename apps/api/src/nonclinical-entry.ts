import {
  createNonclinicalRuntimeDependencies,
  type NonclinicalRuntimeDependencies,
} from "@aster/runtime";
import {
  createNonclinicalApp,
  validateNonclinicalApiEnv,
} from "./nonclinical-app.js";
import {
  createNonclinicalLambdaHandler,
  type HttpApiV2Event,
  type HttpApiV2Response,
} from "./nonclinical-lambda.js";
import { adaptAlb } from "./nonclinical-alb.js";
import { octaAccountHooks } from "./octa/platform/accounts.js";

const unavailable = (): HttpApiV2Response => ({
  statusCode: 503,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  },
  body: '{"error":"service_unavailable"}',
  isBase64Encoded: false,
});

/** Cold-start only after validated environment and decrypted pinned SSM secret. */
export function createNonclinicalEntry(
  env: NodeJS.ProcessEnv,
  resolveDependencies: (input: {
    env: NodeJS.ProcessEnv;
  }) => Promise<NonclinicalRuntimeDependencies> = createNonclinicalRuntimeDependencies,
): (event: HttpApiV2Event) => Promise<HttpApiV2Response> {
  let initialized:
    | Promise<ReturnType<typeof createNonclinicalLambdaHandler>>
    | undefined;
  return async (event) => {
    try {
      initialized ??= (async () => {
        const config = validateNonclinicalApiEnv(env);
        const dependencies = await resolveDependencies({ env });
        return createNonclinicalLambdaHandler(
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
        );
      })();
      const invoke = await initialized;
      return await invoke(event);
    } catch {
      initialized = undefined;
      return unavailable();
    }
  };
}

/** HTTP API payload v2 entry point. No listener and no clinical app fallback. */
export const handler = createNonclinicalEntry(process.env);

/** ALB Lambda target entry. Not an HTTP API fallback; IAM must restrict invoke to the pinned target group. */
export function createNonclinicalAlbEntry(
  env: NodeJS.ProcessEnv,
  resolveDependencies: (input: {
    env: NodeJS.ProcessEnv;
  }) => Promise<NonclinicalRuntimeDependencies> = createNonclinicalRuntimeDependencies,
) {
  let initialized:
    | Promise<{
        invoke: ReturnType<typeof createNonclinicalLambdaHandler>;
        host: string;
        targetGroupArn: string;
      }>
    | undefined;
  return async (event: unknown) => {
    try {
      initialized ??= (async () => {
        const config = validateNonclinicalApiEnv(env);
        if (
          !config.albOriginHost ||
          !config.albTargetGroupArn ||
          config.apiGatewayHost
        )
          throw new Error("ALB entry requires isolated origin configuration");
        const dependencies = await resolveDependencies({ env });
        return {
          invoke: createNonclinicalLambdaHandler(
            () =>
              createNonclinicalApp(
                config,
                dependencies,
                undefined,
                octaAccountHooks,
              ),
            { allowedHost: config.albOriginHost },
          ),
          host: config.albOriginHost,
          targetGroupArn: config.albTargetGroupArn,
        };
      })();
      const { invoke, host, targetGroupArn } = await initialized;
      return await adaptAlb(event, invoke, { host, targetGroupArn });
    } catch {
      initialized = undefined;
      return {
        statusCode: 503,
        multiValueHeaders: {
          "content-type": ["application/json; charset=utf-8"],
          "cache-control": ["no-store"],
        },
        body: '{"error":"service_unavailable"}',
        isBase64Encoded: false,
      };
    }
  };
}

export const albHandler = createNonclinicalAlbEntry(process.env);
