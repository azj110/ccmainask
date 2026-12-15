/**
 * Evidence files on an action (lane am-actions-ux, PRD US-1.10). An owner uploads a small PDF, PNG or
 * JPEG; the bytes go to the stack's evidence bucket (EVIDENCE_FILES_BUCKET) and the thread keeps only the
 * object key (contracts ActionEvent.attachmentKey), written by the ledger's own evidence step after the
 * upload. Without a bucket (local, tests) a small file is kept in the config table instead.
 *
 * A download is served only to someone who may see the action, and only for a key its thread names, so
 * an upload no one confirmed is never served. Files are named by a random id: the person's own file
 * name is never stored or logged.
 */
import { randomUUID } from "node:crypto";
import type { Principal } from "./contracts.js";
import type { Db } from "../octa/platform/store.js";
import type { FileStore, ToolsDeps } from "./tools/deps.js";
import { Viewer, visible } from "./tools/access.js";
import { settingNumber } from "./tools/settings-read.js";
import { ACTIONS_UX_KEYS } from "./tools/actions-ux-defs.js";

export const FILE_TYPES: Record<string, { ext: string; magic: number[] }> = {
  "application/pdf": { ext: "pdf", magic: [0x25, 0x50, 0x44, 0x46] }, // %PDF
  "image/png": { ext: "png", magic: [0x89, 0x50, 0x4e, 0x47] },
  "image/jpeg": { ext: "jpg", magic: [0xff, 0xd8, 0xff] },
};
const EXT_TYPE: Record<string, string> = Object.fromEntries(
  Object.entries(FILE_TYPES).map(([t, v]) => [v.ext, t]),
);

/** actions/<actionId>/<uuid>.<ext>: inside attachmentKeySchema's characters. */
export const fileKey = (actionId: string, fileId: string) =>
  `actions/${actionId}/${fileId}`;
const FILE_ID = /^[0-9a-f-]{36}\.(pdf|png|jpg)$/;

/** Small files in the config table, for hosts without a bucket. */
export function dbFileStore(
  db: Db,
  table: string,
  maxBytes = 256 * 1024,
): FileStore {
  return {
    maxBytes,
    async put(key, body, contentType) {
      const ok = await db.transact([
        {
          table,
          item: {
            pk: `ACTIONFILE#${key}`,
            sk: "F",
            entity: "action_file",
            contentType,
            data: Buffer.from(body).toString("base64"),
          },
          ifNew: true,
        },
      ]);
      if (!ok) throw new Error("file key already used");
    },
    async get(key) {
      const item = await db.get(table, `ACTIONFILE#${key}`, "F");
      return item
        ? {
            body: new Uint8Array(Buffer.from(String(item.data), "base64")),
            contentType: String(item.contentType),
          }
        : null;
    },
  };
}

/** The stack's evidence bucket. The S3 client loads only on first use. */
export function s3FileStore(bucket: string): FileStore {
  let client: import("@aws-sdk/client-s3").S3Client | undefined;
  const s3 = async () => {
    const m = await import("@aws-sdk/client-s3");
    client ??= new m.S3Client({});
    return { m, client };
  };
  return {
    maxBytes: 4 * 1024 * 1024,
    async put(key, body, contentType) {
      const { m, client: c } = await s3();
      await c.send(
        new m.PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          IfNoneMatch: "*",
          ServerSideEncryption: "AES256",
        }),
      );
    },
    async get(key) {
      const { m, client: c } = await s3();
      try {
        const r = await c.send(
          new m.GetObjectCommand({ Bucket: bucket, Key: key }),
        );
        const bytes = await r.Body?.transformToByteArray();
        return bytes
          ? {
              body: bytes,
              contentType: r.ContentType ?? "application/octet-stream",
            }
          : null;
      } catch (e) {
        if ((e as { name?: string }).name === "NoSuchKey") return null;
        throw e;
      }
    },
  };
}

type Refusal = {
  ok: false;
  reason: "refused" | "not_found" | "unavailable";
  code: string;
  message: string;
};
const no = (
  reason: Refusal["reason"],
  code: string,
  message: string,
): Refusal => ({
  ok: false,
  reason,
  code,
  message,
});

/** Stores one file for an action's owner. The thread entry is the evidence step that follows. */
export async function uploadEvidenceFile(
  d: ToolsDeps,
  p: Principal,
  actionId: string,
  input: { contentType: string; data: string },
): Promise<
  | { ok: true; attachmentKey: string; size: number; contentType: string }
  | Refusal
> {
  if (!d.files)
    return no(
      "unavailable",
      "no_storage",
      "File storage is not set up on this site yet.",
    );
  const a = await d.ledger.store.get(actionId);
  if (!a || !visible(p, a))
    return no(
      "not_found",
      "not_found_or_out_of_scope",
      "This action does not exist or is outside your units.",
    );
  const view = await new Viewer(d, p).view(a);
  if (!view.allowed.includes("evidence"))
    return no(
      "refused",
      "not_allowed",
      "Only the owner adds evidence, while the action is open.",
    );
  const type = FILE_TYPES[input.contentType];
  if (!type)
    return no("refused", "file_type", "Attach a PDF, PNG or JPEG file.");
  const body = new Uint8Array(Buffer.from(input.data, "base64"));
  const maxKb = Math.min(
    await settingNumber(d, ACTIONS_UX_KEYS.fileMaxKb),
    Math.floor(d.files.maxBytes / 1024),
  );
  if (!body.length) return no("refused", "file_empty", "The file is empty.");
  if (body.length > maxKb * 1024)
    return no(
      "refused",
      "file_too_large",
      `Files up to ${maxKb >= 1024 ? `${Math.round(maxKb / 1024)} MB` : `${maxKb} KB`}. Make it smaller (a photo of one page is enough).`,
    );
  if (!type.magic.every((b, i) => body[i] === b))
    return no(
      "refused",
      "file_type",
      "That file is not the PDF, PNG or JPEG it says it is.",
    );
  const thread = await d.ledger.store.thread(actionId);
  const max = await settingNumber(d, ACTIONS_UX_KEYS.filesPerAction);
  if (thread.filter((e) => e.attachmentKey).length >= max)
    return no(
      "refused",
      "too_many_files",
      `An action holds at most ${max} files.`,
    );
  const key = fileKey(actionId, `${randomUUID()}.${type.ext}`);
  await d.files.put(key, body, input.contentType);
  return {
    ok: true,
    attachmentKey: key,
    size: body.length,
    contentType: input.contentType,
  };
}

/** One file of an action, for someone who may see the action, only if its thread names the key. */
export async function readEvidenceFile(
  d: ToolsDeps,
  p: Principal,
  actionId: string,
  fileId: string,
): Promise<{ body: Uint8Array; contentType: string; name: string } | null> {
  if (!d.files || !FILE_ID.test(fileId)) return null;
  const found = await d.ledger.get(actionId);
  if (!found || !visible(p, found.action)) return null;
  const key = fileKey(actionId, fileId);
  if (!found.thread.some((e) => e.attachmentKey === key)) return null;
  const f = await d.files.get(key);
  if (!f) return null;
  const ext = fileId.split(".").pop()!;
  return {
    body: f.body,
    contentType: EXT_TYPE[ext] ?? "application/octet-stream",
    name: `${actionId}-evidence.${ext}`,
  };
}
