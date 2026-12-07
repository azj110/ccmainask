import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { requestSignal, requestWait } from "@aster/runtime";

/**
 * WhatsApp secrets (PRD W1.1): SecureString JSON {"accessToken","appSecret","verifyToken"},
 * created outside code. Never typed into the app, never logged, never sent to the browser:
 * the screen sees only which of the three are present.
 */
export const WA_PARAMETER_NAME = "/aster/stage1/nonclinical/rest/whatsapp";

/**
 * Integrator (7 Dec): a second copy (ASTER_DEPLOY_SUFFIX, e.g. the Ask UAT "ask") reads its own
 * parameter under its own path, so a test WhatsApp number never shares the live app's secret. The
 * copy's Lambda role already reads `/aster/stage1/nonclinical/rest-<suffix>/*`.
 */
export function waParameterName(
  env: Record<string, string | undefined> = process.env,
): string {
  const suffix = (env.ASTER_DEPLOY_SUFFIX ?? "").trim();
  return /^[a-z0-9]{1,16}$/.test(suffix)
    ? `/aster/stage1/nonclinical/rest-${suffix}/whatsapp`
    : WA_PARAMETER_NAME;
}

export type WaSecrets = {
  accessToken?: string;
  appSecret?: string;
  verifyToken?: string;
};

const NAMES = ["accessToken", "appSecret", "verifyToken"] as const;

/** Keeps only well-formed strings; anything else reads as missing. */
export function checkedSecrets(value: unknown): WaSecrets {
  const record = (
    value && typeof value === "object" && !Array.isArray(value) ? value : {}
  ) as Record<string, unknown>;
  const out: WaSecrets = {};
  for (const name of NAMES) {
    const v = record[name];
    if (
      typeof v === "string" &&
      v.length > 0 &&
      v.length <= 4096 &&
      !/\s/.test(v)
    )
      out[name] = v;
  }
  return out;
}

type ParameterClient =
  | Pick<SSMClient, "send">
  | { send: (...args: never[]) => unknown };

export async function loadWaSecretsFromSsm(
  client: ParameterClient = new SSMClient({ region: "ap-south-1" }),
): Promise<WaSecrets> {
  const result = (await requestWait(async () =>
    (client as SSMClient).send(
      new GetParameterCommand({
        Name: waParameterName(),
        WithDecryption: true,
      }),
      { abortSignal: requestSignal() },
    ),
  )) as { Parameter?: { Value?: string } };
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.Parameter?.Value ?? "null");
  } catch {
    // The syntax error would quote the secret value.
    throw new Error("WhatsApp secrets unavailable");
  }
  return checkedSecrets(parsed);
}

/**
 * Outside Lambda nothing is read: local runs and tests have no secrets unless a test injects a
 * loader with `setWaSecretsLoader`. Never calls AWS from a test.
 */
const defaultLoader = async (): Promise<WaSecrets> =>
  process.env.AWS_LAMBDA_FUNCTION_NAME ? loadWaSecretsFromSsm() : {};

let loader: () => Promise<WaSecrets> = defaultLoader;
let cached: WaSecrets | undefined;
/**
 * An empty or failed read is remembered for a minute: the webhook is open to anyone, so without
 * this every unauthenticated call would cost an SSM read while the parameter is missing.
 */
const MISS_MS = 60_000;
let missUntil = 0;

/** Cached like the SMTP login: only a completed read is reused. Unreadable = nothing present. */
export async function waSecrets(): Promise<WaSecrets> {
  if (cached) return cached;
  if (Date.now() < missUntil) return {};
  try {
    const value = checkedSecrets(await loader());
    // An empty read is kept only briefly, so a parameter created later is picked up.
    if (Object.keys(value).length) cached = value;
    else missUntil = Date.now() + MISS_MS;
    return value;
  } catch {
    missUntil = Date.now() + MISS_MS;
    console.warn(
      JSON.stringify({ event: "octa_whatsapp", reason: "secrets_unavailable" }),
    );
    return {};
  }
}

/** Force a fresh read next time, for example after Meta rejected the token (rotation). */
export function forgetWaSecrets(): void {
  cached = undefined;
  missUntil = 0;
}

/** Tests only: replace the loader (and drop the cache). `undefined` restores the default. */
export function setWaSecretsLoader(next?: () => Promise<WaSecrets>): void {
  loader = next ?? defaultLoader;
  cached = undefined;
  missUntil = 0;
}

/** What the screen may know: presence only. */
export async function secretsPresent(): Promise<
  Record<(typeof NAMES)[number], boolean>
> {
  const s = await waSecrets();
  return {
    accessToken: !!s.accessToken,
    appSecret: !!s.appSecret,
    verifyToken: !!s.verifyToken,
  };
}
