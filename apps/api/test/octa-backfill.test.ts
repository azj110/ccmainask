import { createHash, createHmac } from "node:crypto";
import { SignatureV4 } from "@smithy/signature-v4";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backfillDeps,
  requestBackfill,
  type BackfillTask,
} from "../src/octa/data/backfill.js";
import { runBackfill } from "../src/octa/data/figure-warm.js";
import { createScheduledEntry } from "../src/octa/platform/scheduled-entry.js";

// Review 2026-12-03: a page read that ran out of its 12 s is handed to the backfill function, so the
// page's next ask finds it cached. Synthetic credentials only; nothing here reaches AWS or Redshift.
const env = {
  OCTA_BACKFILL_FUNCTION: "aster-stage1-octa-backfill",
  AWS_REGION: "ap-south-1",
  AWS_ACCESS_KEY_ID: "AKIDSYNTHETIC",
  AWS_SECRET_ACCESS_KEY: "synthetic-secret",
  AWS_SESSION_TOKEN: "synthetic-token",
};
const at = new Date("2026-12-03T10:45:00.000Z");
const task = (from: string): BackfillTask => ({
  filter: {
    from,
    to: "2026-11-30",
    unitKeys: ["hitech"],
    payor: "All",
    casemix: "All",
    base: "op",
  } as BackfillTask["filter"],
  metrics: { periods: false, part: "core" },
});
const original = { ...backfillDeps };
afterEach(() => {
  Object.assign(backfillDeps, original);
  vi.restoreAllMocks();
});
function capture(status = 202) {
  const sent: { url: string; init: RequestInit }[] = [];
  backfillDeps.env = { ...env };
  backfillDeps.now = () => at;
  backfillDeps.send = async (url, init) => {
    sent.push({ url, init });
    return new Response(null, { status });
  };
  return sent;
}

class NodeSha256 {
  private hash;
  constructor(secret?: Uint8Array | string) {
    this.hash = secret
      ? createHmac("sha256", Buffer.from(secret as Uint8Array))
      : createHash("sha256");
  }
  update(data: Uint8Array | string) {
    this.hash.update(data);
  }
  async digest() {
    return new Uint8Array(this.hash.digest());
  }
}

describe("handing a read over", () => {
  it("asks Lambda to run it in the background, signed as AWS's own signer would", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const sent = capture();
    await requestBackfill(task("2026-11-01"));
    expect(sent).toHaveLength(1);
    const { url, init } = sent[0]!;
    expect(url).toBe(
      "https://lambda.ap-south-1.amazonaws.com/2015-03-31/functions/aster-stage1-octa-backfill/invocations",
    );
    const headers = init.headers as Record<string, string>;
    expect(headers["x-amz-invocation-type"]).toBe("Event");
    expect(JSON.parse(String(init.body))).toEqual({
      octaScheduled: true,
      job: "backfill",
      task: task("2026-11-01"),
    });
    const signer = new SignatureV4({
      credentials: {
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        sessionToken: env.AWS_SESSION_TOKEN,
      },
      region: "ap-south-1",
      service: "lambda",
      sha256: NodeSha256 as never,
      applyChecksum: false,
    });
    const { authorization, ...rest } = headers;
    const signed = await signer.sign(
      {
        method: "POST",
        protocol: "https:",
        hostname: "lambda.ap-south-1.amazonaws.com",
        path: "/2015-03-31/functions/aster-stage1-octa-backfill/invocations",
        headers: { ...rest, host: "lambda.ap-south-1.amazonaws.com" },
        body: String(init.body),
      } as never,
      { signingDate: at },
    );
    expect(authorization).toBe(
      (signed as { headers: Record<string, string> }).headers.authorization,
    );
  });
  it("hands the same read over once, not on every ask, and never without a function", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const sent = capture();
    await requestBackfill(task("2026-10-01"));
    await requestBackfill(task("2026-10-01"));
    expect(sent).toHaveLength(1);
    backfillDeps.env = { ...env, OCTA_BACKFILL_FUNCTION: "" };
    await requestBackfill(task("2026-09-01"));
    expect(sent).toHaveLength(1);
  });
  it("never throws when the hand-over fails, and tries again next time", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const sent = capture(403);
    await expect(requestBackfill(task("2026-08-01"))).resolves.toBeUndefined();
    await requestBackfill(task("2026-08-01"));
    expect(sent).toHaveLength(2);
    expect(errors.mock.calls[0]![0]).toContain("octa_backfill_request_failed");
  });
});

describe("the backfill job", () => {
  it("refuses anything that is not a read the app makes", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect((await runBackfill(null)).outcome).toBe("refused");
    expect(
      (await runBackfill({ filter: task("2026-11-01").filter })).outcome,
    ).toBe("refused");
    expect(
      (
        await runBackfill({
          filter: task("2026-11-01").filter,
          section: "nonsense",
        })
      ).outcome,
    ).toBe("refused");
    expect(
      (
        await runBackfill({
          ...task("2026-11-01"),
          filter: { ...task("2026-11-01").filter, unitKeys: ["nowhere"] },
        })
      ).outcome,
    ).toBe("refused");
  });
  it("is a job of the scheduled entry, never an HTTP route", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const entry = createScheduledEntry({
      ASTER_GOVERNANCE_CONFIG_TABLE_NAME: "synthetic",
    });
    await expect(
      entry({ octaScheduled: true, job: "backfill", task: null }),
    ).resolves.toMatchObject({ job: "backfill", outcome: "refused" });
    await expect(entry({ job: "backfill" })).rejects.toThrow(/refused/);
  });
});
