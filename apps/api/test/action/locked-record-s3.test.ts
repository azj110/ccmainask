/**
 * Integrator (7 Dec): the production locked record writes to the stack's Object Lock bucket. The S3 client
 * is faked here, so no bucket is touched.
 */
import { describe, expect, it, vi } from "vitest";

const sent: Record<string, unknown>[] = [];
vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send(c: { input: Record<string, unknown> }) {
      sent.push(c.input);
      return Promise.resolve({});
    }
  },
  PutObjectCommand: class {
    constructor(readonly input: Record<string, unknown>) {}
  },
}));

const { productionLockedRecord } = await import(
  "../../src/action/audit/s3-runtime.js"
);

const settings = {
  get: async (key: string) => ({
    value: key === "audit.retention_days" ? 2555 : 3,
    source: "best_practice" as const,
    version: null,
  }),
};

describe("the production locked record", () => {
  it("GIVEN no bucket in the environment THEN there is no locked record", () => {
    expect(productionLockedRecord(settings, {})).toBeUndefined();
  });

  it("GIVEN the stack's bucket WHEN an entry is recorded THEN it is one write-once, compliance-locked object under locked/", async () => {
    const record = productionLockedRecord(settings, {
      LOCKED_RECORD_BUCKET: "locked-bucket-test",
    })!;
    await record({
      at: "2026-12-07T06:00:00.000Z",
      kind: "approval",
      actor: "u-mkt",
      ref: "J-0001",
      detail: { version: 1 },
    });
    expect(sent).toHaveLength(1);
    const p = sent[0]!;
    expect(p.Bucket).toBe("locked-bucket-test");
    expect(String(p.Key)).toMatch(/^locked\//);
    expect(p.ObjectLockMode).toBe("COMPLIANCE");
    expect(p.IfNoneMatch).toBe("*");
    expect((p.ObjectLockRetainUntilDate as Date).toISOString()).toBe(
      new Date(
        Date.parse("2026-12-07T06:00:00.000Z") + 2555 * 86_400_000,
      ).toISOString(),
    );
  });
});
