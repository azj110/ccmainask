/**
 * The locked record (lane am-audit-rules, US-4.19): every write, send and approval leaves one entry in
 * append-only storage that cannot be edited or deleted before its retention date.
 *
 * `lockedRecord()` implements the contract's `LockedRecord` over an injected `LockedSink`:
 *  - production: an S3 bucket with Object Lock in compliance mode (infra/cdk own-uat-stack.ts, the
 *    `am-audit-rules` block). `s3LockedSink` writes each entry once (If-None-Match) with its own
 *    retain-until date; the bucket's default retention is the floor.
 *  - tests: `memoryLockedSink`, which refuses an overwrite always and a delete before the retain-until
 *    date, as compliance mode does.
 *
 * Entries carry ids, codes and counts only. Digit runs that could be a phone or a patient number are
 * masked before anything is stored, so a careless caller cannot put one in the record.
 */
import { createHash } from "node:crypto";
import type { LockedRecord, LockedRecordEntry } from "../contracts.js";
import type { SettingsReader } from "../detection/settings-reader.js";
import { AUDIT_KEYS } from "./settings-defs.js";

export type LockedObject = {
  key: string;
  body: string;
  /** ISO instant before which the object cannot be changed or removed. */
  retainUntil: string;
  /** Base64 sha256 of the body, checked by the store. */
  sha256: string;
};

/** Write-once storage. "exists" = the same key was written before (a retry of the same entry). */
export interface LockedSink {
  put(o: LockedObject): Promise<"stored" | "exists">;
}

/** Thrown by the memory sink when a locked object would be changed or removed. */
export class LockedError extends Error {
  constructor(
    readonly code: "append_only" | "retained",
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------------------------------------
// Cleaning: ids and codes only
// ---------------------------------------------------------------------------------------------

/** Ten or more digits in a row, spaces and dashes allowed (a phone, as worklist/reply.ts masks it). */
const LONG_DIGITS = /\+?\d[\d -]{8,}\d/g;
const mask = (s: string) => s.replace(LONG_DIGITS, "[number]");

/** Keeps ISO days and times (they are dates, not numbers about a person); masks every other long digit run. */
export function cleanText(s: string, max = 200): string {
  const dates: string[] = [];
  // Each date is held as one private-use character (no digits), so it never joins a digit run.
  const held = s.replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/g, (m) =>
    String.fromCharCode(0xe000 + dates.push(m) - 1),
  );
  return mask(held)
    .replace(/[-]/g, (c) => dates[c.charCodeAt(0) - 0xe000] ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function cleanEntry(e: LockedRecordEntry): LockedRecordEntry {
  const detail: LockedRecordEntry["detail"] = {};
  for (const [k, v] of Object.entries(e.detail).slice(0, 30))
    detail[cleanText(k, 60)] = typeof v === "string" ? cleanText(v) : v;
  return {
    at: e.at,
    kind: e.kind,
    actor: cleanText(e.actor, 120),
    ref: cleanText(e.ref, 200),
    detail,
  };
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("base64");
const hex = (s: string) =>
  createHash("sha256").update(s).digest("hex").slice(0, 32);

/** The object key: by IST-free UTC day, then time, kind and a hash of the entry (same entry, same key). */
export const entryKey = (e: LockedRecordEntry, body: string) =>
  `locked/${e.at.slice(0, 4)}/${e.at.slice(5, 7)}/${e.at.slice(8, 10)}/${e.at}-${e.kind}-${hex(body)}.json`;

// ---------------------------------------------------------------------------------------------
// The record
// ---------------------------------------------------------------------------------------------

export type LockedRecordDeps = {
  sink: LockedSink;
  settings: SettingsReader;
  log?: (e: Record<string, unknown>) => void;
};

const num = async (s: SettingsReader, key: string) => {
  const r = await s.get(key, null);
  const v = Number(r?.value);
  if (!Number.isFinite(v)) throw new Error(`setting ${key} is not a number`);
  return v;
};

/**
 * The contract's LockedRecord. Retries up to audit.write_attempts, then throws: a caller that must not
 * fail (a send already made) wraps it in `recordSafely`.
 */
export function lockedRecord(d: LockedRecordDeps): LockedRecord {
  return async (raw) => {
    if (!["write", "send", "approval"].includes(raw.kind))
      throw new Error("unknown locked-record kind");
    if (Number.isNaN(Date.parse(raw.at)))
      throw new Error("locked-record entry needs an ISO time");
    const e = cleanEntry(raw);
    const body = JSON.stringify(e);
    const days = await num(d.settings, AUDIT_KEYS.retentionDays);
    const attempts = Math.max(
      1,
      await num(d.settings, AUDIT_KEYS.writeAttempts),
    );
    const o: LockedObject = {
      key: entryKey(e, body),
      body,
      retainUntil: new Date(Date.parse(e.at) + days * 86_400_000).toISOString(),
      sha256: sha256(body),
    };
    let last: unknown;
    for (let i = 0; i < attempts; i += 1) {
      try {
        await d.sink.put(o);
        return;
      } catch (err) {
        last = err;
      }
    }
    throw last instanceof Error ? last : new Error("locked record failed");
  };
}

/**
 * For hooks on paths that are already committed (a ledger write, a send): a failed entry is logged as
 * an alarm line (kind and ref only) and never undoes the change.
 */
export function recordSafely(
  record: LockedRecord | undefined,
  log: (e: Record<string, unknown>) => void = (e) =>
    console.error(JSON.stringify(e)),
): (e: LockedRecordEntry) => Promise<boolean> {
  return async (e) => {
    if (!record) return false;
    try {
      await record(e);
      return true;
    } catch {
      log({
        event: "locked_record_failed",
        alarm: true,
        kind: e.kind,
        ref: cleanText(e.ref, 200),
      });
      return false;
    }
  };
}

// ---------------------------------------------------------------------------------------------
// Sinks
// ---------------------------------------------------------------------------------------------

/** In-memory, append-only, locked until each object's retain-until date (tests and dev runs only). */
export function memoryLockedSink(now: () => Date = () => new Date()) {
  const objects = new Map<string, LockedObject>();
  const sink = {
    async put(o: LockedObject): Promise<"stored" | "exists"> {
      if (sha256(o.body) !== o.sha256)
        throw new Error("checksum does not match the body");
      const prior = objects.get(o.key);
      if (prior) {
        if (prior.body !== o.body)
          throw new LockedError(
            "append_only",
            "An entry with this key exists; it cannot be replaced.",
          );
        return "exists";
      }
      objects.set(o.key, structuredClone(o));
      return "stored";
    },
    /** Replacing an entry is never allowed. */
    async overwrite(key: string, body: string): Promise<never> {
      void body;
      throw new LockedError(
        "append_only",
        objects.has(key)
          ? "The locked record is append-only; an entry cannot be edited."
          : "No such entry.",
      );
    },
    /** Removing an entry is refused before its retain-until date. */
    async delete(key: string): Promise<void> {
      const o = objects.get(key);
      if (!o) return;
      if (now().getTime() < Date.parse(o.retainUntil))
        throw new LockedError(
          "retained",
          `The entry is locked until ${o.retainUntil}.`,
        );
      objects.delete(key);
    },
    entries(): LockedRecordEntry[] {
      return [...objects.values()]
        .sort((a, b) => (a.key < b.key ? -1 : 1))
        .map((o) => JSON.parse(o.body) as LockedRecordEntry);
    },
    objects(): LockedObject[] {
      return [...objects.values()].map((o) => structuredClone(o));
    },
  };
  return sink;
}
export type MemoryLockedSink = ReturnType<typeof memoryLockedSink>;

/** The fields of S3 PutObject this sink sets (the caller passes its S3 client's send). */
export type S3PutObject = (r: {
  Bucket: string;
  Key: string;
  Body: string;
  ContentType: "application/json";
  ChecksumSHA256: string;
  ObjectLockMode: "COMPLIANCE";
  ObjectLockRetainUntilDate: Date;
  IfNoneMatch: "*";
}) => Promise<unknown>;

/**
 * The production sink: one PutObject per entry, write-once (If-None-Match: *) and locked in compliance
 * mode until the entry's retain-until date. A 412 (the same key exists) is a retry of the same entry.
 */
export function s3LockedSink(o: {
  bucket: string;
  putObject: S3PutObject;
}): LockedSink {
  return {
    async put(x) {
      try {
        await o.putObject({
          Bucket: o.bucket,
          Key: x.key,
          Body: x.body,
          ContentType: "application/json",
          ChecksumSHA256: x.sha256,
          ObjectLockMode: "COMPLIANCE",
          ObjectLockRetainUntilDate: new Date(x.retainUntil),
          IfNoneMatch: "*",
        });
        return "stored";
      } catch (err) {
        const status = (err as { $metadata?: { httpStatusCode?: number } })
          ?.$metadata?.httpStatusCode;
        if (status === 412) return "exists";
        throw err;
      }
    },
  };
}
