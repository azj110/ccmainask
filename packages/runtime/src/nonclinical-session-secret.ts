import { requestWait, requestSignal } from "./request-work.js";
import { GetParameterCommand } from "@aws-sdk/client-ssm";
import { DEPLOY_ACCOUNT } from "./deploy-account.js";

export const NONCLINICAL_SESSION_PARAMETER_NAME =
  "/aster/stage1/nonclinical/auth/session-hmac";
export const NONCLINICAL_SESSION_PARAMETER_ARN = `arn:aws:ssm:ap-south-1:${DEPLOY_ACCOUNT}:parameter/aster/stage1/nonclinical/auth/session-hmac`;
export const REST_SESSION_PARAMETER_NAME =
  "/aster/stage1/nonclinical/rest/auth/session-hmac";
export const REST_SESSION_PARAMETER_ARN = `arn:aws:ssm:ap-south-1:${DEPLOY_ACCOUNT}:parameter/aster/stage1/nonclinical/rest/auth/session-hmac`;

const DEFAULT_TIMEOUT_MS = 5_000;
const UNAVAILABLE = "Nonclinical session secret unavailable";

/** A real SSMClient or an injected command recorder; no AWS access is needed in tests. */
export type NonclinicalSessionSecretClient = {
  send(
    command: GetParameterCommand,
    options?: { abortSignal?: AbortSignal },
  ): Promise<unknown>;
};

/**
 * Read the fixed SSM SecureString for the future nonclinical Lambda.
 * The provisioned Value must be exactly 64 lowercase hex characters encoding
 * 32 cryptographically random bytes, generated out of band. The encoded string
 * is returned unchanged for the existing AUTH_SESSION_SECRET scrypt/HMAC contract.
 * A runtime GetParameter response cannot attest randomness, Standard tier or
 * KeyId; human provisioning must separately verify Standard and alias/aws/ssm.
 * Never pass a default or plaintext environment fallback to this loader.
 */
export async function loadNonclinicalSessionSecret(
  client: NonclinicalSessionSecretClient,
  options: { timeoutMs?: number } = {},
  rest = false,
): Promise<string> {
  const name = rest
    ? REST_SESSION_PARAMETER_NAME
    : NONCLINICAL_SESSION_PARAMETER_NAME;
  const arn = rest
    ? REST_SESSION_PARAMETER_ARN
    : NONCLINICAL_SESSION_PARAMETER_ARN;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > DEFAULT_TIMEOUT_MS
  ) {
    throw new Error(UNAVAILABLE);
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(UNAVAILABLE));
      }, timeoutMs);
    });
    const result: unknown = await requestWait(() =>
      Promise.race([
        client.send(
          new GetParameterCommand({
            // Bind the lookup to the account and region, not a same-name local parameter.
            Name: arn,
            WithDecryption: true,
          }),
          { abortSignal: requestSignal(controller.signal) },
        ),
        timeout,
      ]),
    );
    if (
      typeof result !== "object" ||
      result === null ||
      !("Parameter" in result)
    ) {
      throw new Error(UNAVAILABLE);
    }
    const parameter: unknown = result.Parameter;
    if (typeof parameter !== "object" || parameter === null) {
      throw new Error(UNAVAILABLE);
    }
    const value = "Value" in parameter ? parameter.Value : undefined;
    if (
      !("Name" in parameter) ||
      parameter.Name !== name ||
      !("Type" in parameter) ||
      parameter.Type !== "SecureString" ||
      // AWS marks ARN optional in the response schema. Without it, identity
      // cannot be independently checked; reject rather than trust a mock or
      // unexpected service response, even though the request uses the full ARN.
      !("ARN" in parameter) ||
      parameter.ARN !== arn ||
      typeof value !== "string" ||
      !/^[0-9a-f]{64}$/.test(value)
    ) {
      throw new Error(UNAVAILABLE);
    }
    return value;
  } catch {
    // Do not expose SDK exceptions, response metadata, parameter Value, or names.
    throw new Error(UNAVAILABLE);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
