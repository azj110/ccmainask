import { requestWait, requestSignal } from "./request-work.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { DEPLOY_ACCOUNT, REST_PARAMETER_PATH } from "./deploy-account.js";

export const ADMISSION_ARN = `arn:aws:ssm:ap-south-1:${DEPLOY_ACCOUNT}:parameter/aster/stage1/nonclinical/auth/basic-digests`;
const REST_ADMISSION_NAME = `${REST_PARAMETER_PATH}/auth/basic-digests`;
export const REST_ADMISSION_ARN = `arn:aws:ssm:ap-south-1:${DEPLOY_ACCOUNT}:parameter${REST_ADMISSION_NAME}`;
const unavailable = () => new Error("Admission configuration unavailable");

/** Only a separately provisioned, pinned SecureString is accepted; never return its value to callers. */
export async function loadAdmissionDigests(
  client: Pick<SSMClient, "send">,
  version: number,
  arn = ADMISSION_ARN,
): Promise<readonly [Buffer, Buffer]> {
  if (
    !Number.isSafeInteger(version) ||
    version < 1 ||
    (arn !== ADMISSION_ARN && arn !== REST_ADMISSION_ARN)
  )
    throw unavailable();
  try {
    const read = await requestWait(() =>
      client.send(
        new GetParameterCommand({
          Name: `${arn}:${version}`,
          WithDecryption: true,
        }),
        { abortSignal: requestSignal(AbortSignal.timeout(5000)) },
      ),
    );
    const p = read.Parameter;
    if (
      p?.Name !==
        (arn === REST_ADMISSION_ARN
          ? REST_ADMISSION_NAME
          : "/aster/stage1/nonclinical/auth/basic-digests") ||
      p.ARN !== arn ||
      p.Type !== "SecureString" ||
      p.Version !== version
    )
      throw unavailable();
    const value: unknown = JSON.parse(p.Value ?? "");
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.keys(value).sort().join(",") !== "active,previous"
    )
      throw unavailable();
    const { active, previous } = value as Record<string, unknown>;
    if (
      typeof active !== "string" ||
      typeof previous !== "string" ||
      !/^[a-f0-9]{64}$/.test(active) ||
      !/^[a-f0-9]{64}$/.test(previous) ||
      active === previous
    )
      throw unavailable();
    return [Buffer.from(active, "hex"), Buffer.from(previous, "hex")];
  } catch {
    throw unavailable();
  }
}

export function admitted(
  header: string | undefined,
  digests: readonly [Buffer, Buffer],
): boolean {
  if (
    !header ||
    header.length > 128 ||
    !/^Basic [A-Za-z0-9+/]+={0,2}$/.test(header) ||
    digests.some((d) => d.length !== 32)
  )
    return false;
  const encoded = header.slice(6);
  const plain = Buffer.from(encoded, "base64");
  if (
    plain.toString("base64") !== encoded ||
    !/^aster-uat:[A-Za-z0-9_-]{43}$/.test(plain.toString("ascii"))
  )
    return false;
  const digest = createHash("sha256").update(header).digest();
  const active = timingSafeEqual(digest, digests[0]);
  const previous = timingSafeEqual(digest, digests[1]);
  return active || previous;
}
