/**
 * Production locked record (integrator, 7 Dec): entries go to the Object Lock bucket the stack names in
 * LOCKED_RECORD_BUCKET, each write-once and locked in compliance mode until its own retain-until date
 * (setting audit.retention_days). With no bucket (local, the plain copy) there is no locked record and
 * callers fall back as before. The S3 client loads only on the first entry.
 */
import type { LockedRecord } from "../contracts.js";
import type { SettingsReader } from "../detection/settings-reader.js";
import {
  lockedRecord,
  s3LockedSink,
  type S3PutObject,
} from "./locked-record.js";

export function productionLockedRecord(
  settings: SettingsReader,
  env: Record<string, string | undefined> = process.env,
): LockedRecord | undefined {
  const bucket = (env.LOCKED_RECORD_BUCKET ?? "").trim();
  if (!bucket) return undefined;
  let client: import("@aws-sdk/client-s3").S3Client | undefined;
  const putObject: S3PutObject = async (r) => {
    const s3 = await import("@aws-sdk/client-s3");
    client ??= new s3.S3Client({});
    return client.send(new s3.PutObjectCommand(r));
  };
  return lockedRecord({
    sink: s3LockedSink({ bucket, putObject }),
    settings,
    log: (e) => console.log(JSON.stringify({ event: "locked_record", ...e })),
  });
}
