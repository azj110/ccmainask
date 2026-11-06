import { createHash } from "node:crypto";
import { createNonclinicalLambdaHandler } from "../src/nonclinical-lambda.js";
import { adaptRest } from "../src/nonclinical-rest.js";
import pg from "pg";
import express from "express";
import request from "supertest";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { mountOctaPlatform } from "../src/octa/platform-routes.js";
import { deps, type Item } from "../src/octa/platform/store.js";
import type { OctaContext, OctaPrincipal } from "../src/octa/context.js";
import { loadExport } from "../src/octa/data/drill.js";
vi.mock("../src/octa/data/drill.js", () => ({
  loadExport: vi.fn(),
  EXPORT_MAX_ROWS: 10000,
}));
const source = vi.mocked(loadExport);
const original = deps.db;
let record: Item;
let events: Item[];
let principal: OctaPrincipal;
let failAudit: string | undefined;
const input = {
  format: "csv",
  kind: "pipeline",
  unitKey: "hitech",
  from: "2026-01-01",
  to: "2026-01-31",
};
const row = {
  date: "2026-01-01",
  unit: "hitech",
  doctor: "Synthetic doctor",
  uhid: "synthetic-id",
  name: "=formula",
  reason: "private free text",
};
function app() {
  const a = express();
  const ctx: OctaContext = {
    session: async (req, res) =>
      req.headers["x-user"]
        ? { principal }
        : (res.status(401).json({ error: "unauthenticated" }), null),
    protectedMutation: (req) => req.headers["x-csrf"] === "yes",
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch {
        if (!res.headersSent)
          res.status(503).json({ error: "service_unavailable" });
      }
    },
  };
  mountOctaPlatform(a, ctx);
  return a;
}
const send = (body = input) =>
  request(app())
    .post("/api/octa/actions/export")
    .set({ "x-user": "viewer", "x-csrf": "yes" })
    .send(body);
beforeEach(() => {
  events = [];
  failAudit = undefined;
  record = {
    pk: "OCTA#USERS",
    sk: "USER#viewer",
    user: {
      role: "unit-head",
      displayName: "Synthetic viewer",
      unitKeys: ["hitech"],
      pages: ["pipeline", "conversion"],
    },
  };
  principal = {
    userId: "viewer",
    displayName: "Synthetic viewer",
    roleId: "viewer",
    permissions: ["dashboard.read"],
    scope: {
      admin: false,
      authorizedUnits: [],
      patientDetail: false,
      phiExport: false,
    },
  };
  deps.db = {
    ...original,
    get: async (_table, pk) => (pk === "OCTA#USERS" ? record : undefined),
    transact: async (puts) => {
      if (puts.some((p) => p.item.action === failAudit))
        throw Error("audit unavailable");
      events.push(...puts.map((p) => p.item));
      return true;
    },
  };
  source.mockReset().mockImplementation(async () => ({
    rows: [row],

    status: "available",
  }));
});
afterEach(() => {
  deps.db = original;
  vi.useRealTimers();
});
describe("server source CSV HTTP export", () => {
  it.each([false, true])(
    "denies missing, malformed and disabled export assignments (admin=%s)",
    async (admin) => {
      principal.scope.admin = admin;
      principal.roleId = admin ? "nonclinical-admin" : "nonclinical-viewer";
      for (const user of [
        undefined,
        { role: "bogus" },
        { role: "admin", displayName: "Synthetic admin", disabled: true },
      ]) {
        deps.db.get = async () =>
          user === undefined ? undefined : { ...record, user };
        await send().expect(403);
      }
      expect(source).not.toHaveBeenCalled();
      expect(
        events.every((event) => event.action === "octa.export.denied"),
      ).toBe(true);
    },
  );

  it("lets an assigned admin choose masked or unmasked, and denies a deleted assignment", async () => {
    principal.scope.admin = true;
    principal.roleId = "nonclinical-admin";
    record.user = { role: "admin", displayName: "Synthetic admin" };
    const unmasked = await send({
      ...input,
      patientDetail: true,
    } as typeof input).expect(200);
    expect(unmasked.text).toContain("synthetic-id");
    const masked = await send().expect(200);
    expect(masked.text).not.toContain("synthetic-id");
    expect(masked.text).not.toContain("private free text");
    source.mockImplementationOnce(async () => {
      deps.db.get = async () => undefined;
      return { rows: [row], status: "available" };
    });
    await send().expect(403);
    expect(events.at(-1)?.action).toBe("octa.export.denied");
  });

  it("captures one result, preserves duplicate rows, masks PHI and audits exact count before release", async () => {
    source.mockImplementation(async (filter, kind, phi) => {
      expect(filter.unitKeys).toEqual(["hitech"]);
      expect(kind).toBe("pipeline");
      expect(phi).toBe(false);
      return {
        rows: Array.from({ length: 503 }, () => row),

        status: "available",
      };
    });
    const r = await send().expect(200);
    expect(source).toHaveBeenCalledTimes(1);
    expect(r.headers["x-export-row-count"]).toBe("503");
    expect(r.headers["content-disposition"]).toContain(".csv");
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.text).not.toContain("synthetic-id");
    expect(r.text).not.toContain("private free text");
    expect(events.at(-1)).toMatchObject({
      action: "octa.export.release",
      detail: { rowCount: 503, pagination: "complete" },
    });
  });
  it("lets the role profile decide patient detail, and neutralizes formulas, quotes and newlines", async () => {
    // The nonclinical principal cannot carry these flags, so they must not matter.
    expect(principal.scope.patientDetail).toBe(false);
    expect(principal.scope.phiExport).toBe(false);
    source.mockResolvedValue({
      rows: [{ ...row, name: "\t=1+1", slm: 'a,"b\n' }],

      status: "partial",
    });
    const r = await send({
      ...input,
      patientDetail: true,
    } as typeof input).expect(200);
    expect(r.text).toContain("'\t=1+1");
    expect(r.text).toContain('a,""b\n');
    expect(r.text).toContain("synthetic-id");
    expect(r.headers["x-export-source-status"]).toBe("partial");
  });
  it("rejects fabricated rows/count, unsupported format and invalid dates", async () => {
    for (const extra of [
      { rows: [row] },
      { rowCount: 1 },
      { format: "docx" },
      { from: "2026-02-30" },
    ])
      await send({ ...input, ...extra }).expect(400);
    expect(source).not.toHaveBeenCalled();
  });
  it("audits unit/page/role/CSRF denials without touching source", async () => {
    await send({ ...input, unitKey: "banjara" }).expect(403);
    record.user = { ...(record.user as object), pages: [] };
    await send().expect(403);
    record.user = {
      role: "doctor",
      displayName: "Synthetic",
      unitKeys: ["hitech"],
      doctorName: "Synthetic doctor",
    };
    await send().expect(403);
    await request(app())
      .post("/api/octa/actions/export")
      .set("x-user", "viewer")
      .send(input)
      .expect(403);
    await request(app())
      .post("/api/octa/actions/export")
      .send(input)
      .expect(401);
    expect(events).toHaveLength(4);
    expect(source).not.toHaveBeenCalled();
  });
  it("rechecks page revocation before releasing and checks source unit/doctor", async () => {
    source.mockImplementationOnce(async () => {
      record.user = { ...(record.user as object), pages: [] };
      return {
        rows: [row],

        status: "available",
      };
    });
    await send().expect(403);
    expect(events.at(-1)?.action).toBe("octa.export.denied");
    record.user = { ...(record.user as object), pages: ["pipeline"] };
    source.mockResolvedValueOnce({
      rows: [{ ...row, unit: "banjaraip" }],

      status: "available",
    });
    await send().expect(403);
    await send({ ...input, doctor: "Other synthetic" } as typeof input).expect(
      403,
    );
  });
  it("fails closed for null/unavailable/malformed results and a broken release audit", async () => {
    for (const result of [
      null,
      { rows: [], status: "unavailable" },
      { rows: null, status: "available" },
    ]) {
      source.mockResolvedValueOnce(result as never);
      await send().expect(503);
    }
    failAudit = "octa.export.release";
    const r = await send().expect(503);
    expect(r.headers["content-disposition"]).toBeUndefined();
    expect(r.text).not.toContain("synthetic-id");
  });
  it("reports genuine empty source and refuses row bound without truncation", async () => {
    source.mockResolvedValueOnce({
      rows: [],

      status: "available",
    });
    expect((await send().expect(200)).headers["x-export-row-count"]).toBe("0");
    source.mockImplementation(async () => ({
      rows: Array.from({ length: 10001 }, () => row),

      status: "available",
    }));
    const r = await send().expect(413);
    expect(r.body.error).toBe("export_limit_exceeded");
    expect(r.headers["content-disposition"]).toBeUndefined();
  });
});

it("times out a stalled source without releasing an artifact", async () => {
  source.mockImplementation(() => new Promise(() => {}));
  const start = performance.now();
  const r = await send().expect(504);
  expect(performance.now() - start).toBeLessThan(12000);
  expect(r.body.timeoutMs).toBe(10000);
  expect(r.body.error).toBe("export_timeout");
  expect(r.headers["content-disposition"]).toBeUndefined();
  expect(source).toHaveBeenCalledTimes(1);
}, 13000);

it("rejects byte overflow without truncation", async () => {
  source.mockResolvedValueOnce({
    rows: [{ ...row, department: "x".repeat(10000001) }],

    status: "available",
  });
  const r = await send().expect(413);
  expect(r.body.error).toBe("export_limit_exceeded");
});

it("bounds JSON-escaped CSV, not only raw UTF-8 bytes", async () => {
  source.mockResolvedValueOnce({
    rows: [{ ...row, department: "\u0000".repeat(1_000_000) }],

    status: "available",
  });
  const r = await send().expect(413);
  expect(r.body.error).toBe("export_limit_exceeded");
  expect(events.some((e) => e.action === "octa.export.release")).toBe(false);
});

it("bounds initial profile storage by the request deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  deps.db.get = async () => {
    await vi.advanceTimersByTimeAsync(10_001);
    return await new Promise(() => {});
  };
  const r = await send().expect(504);
  expect(r.body).toMatchObject({ error: "export_timeout", timeoutMs: 10000 });
  expect(source).not.toHaveBeenCalled();
}, 1000);

it.each(["octa.export.attempt", "octa.export.release", "octa.export.failed"])(
  "bounds stalled %s audit without releasing CSV",
  async (action) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const transact = deps.db.transact;
    deps.db.transact = async (puts) => {
      if (puts.some((p) => p.item.action === action)) {
        await vi.advanceTimersByTimeAsync(10_001);
        return await new Promise(() => {});
      }
      return transact(puts);
    };
    if (action === "octa.export.failed")
      source.mockRejectedValueOnce(Error("synthetic failure"));
    const r = await send();
    expect([503, 504]).toContain(r.status);
    expect(r.headers["content-disposition"]).toBeUndefined();
    expect(r.body.timeoutMs).toBe(10000);
  },
  1000,
);

it("keeps the deadline while auditing a CSRF denial", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  deps.db.transact = async () => {
    await vi.advanceTimersByTimeAsync(10_001);
    return await new Promise(() => {});
  };
  const r = await request(app())
    .post("/api/octa/actions/export")
    .set("x-user", "viewer")
    .send(input)
    .expect(504);
  expect(r.body.error).toBe("export_timeout");
  expect(source).not.toHaveBeenCalled();
}, 1000);

it("serializes the actual pg DATE parser calendar value", async () => {
  source.mockResolvedValueOnce({
    rows: [{ ...row, date: pg.types.getTypeParser(1082)("2026-01-01") }],

    status: "available",
  });
  const r = await send().expect(200);
  expect(r.text).toContain('"2026-01-01"');
});

it("masks untrusted bucket free text without PHI permission", async () => {
  source.mockResolvedValueOnce({
    rows: [{ ...row, bucket: "private free text" }],

    status: "available",
  });
  expect((await send().expect(200)).text).not.toContain("private free text");
});

it.each(["ascii", "escaped", "multibyte", "quotes"])(
  "fits accepted %s CSV through the actual REST/Lambda adapters",
  async (kind) => {
    const department =
      kind === "ascii"
        ? "x".repeat(3_900_000)
        : kind === "escaped"
          ? "\u0000".repeat(900_000)
          : kind === "multibyte"
            ? "क".repeat(1_300_000)
            : '"'.repeat(1_300_000);
    source.mockResolvedValueOnce({
      rows: [{ ...row, department }],

      status: "available",
    });
    const host = "abcdefghij.execute-api.ap-south-1.amazonaws.com";
    const authorization = `Basic ${Buffer.from(`aster-uat:${"A".repeat(43)}`).toString("base64")}`;
    const headers = {
      host,
      authorization,
      "content-type": "application/json",
      "x-user": "viewer",
      "x-csrf": "yes",
    };
    const r = await adaptRest(
      {
        httpMethod: "POST",
        path: "/api/octa/actions/export",
        resource: "/{proxy+}",
        requestContext: {
          apiId: "abcdefghij",
          stage: "uat",
          domainName: host,
          httpMethod: "POST",
          identity: { sourceIp: "203.0.113.7" },
        },
        headers,
        multiValueHeaders: Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [k, [v]]),
        ),
        body: JSON.stringify(input),
        isBase64Encoded: false,
      },
      createNonclinicalLambdaHandler(app, { allowedHost: host }),
      {
        apiId: "abcdefghij",
        digests: [
          createHash("sha256").update(authorization).digest(),
          Buffer.alloc(32),
        ],
        assets: new Map(),
      },
    );
    expect(r.statusCode).toBe(200);
    expect(r.isBase64Encoded).toBe(false);
    expect(Buffer.byteLength(r.body)).toBeLessThanOrEqual(4_000_000);
    expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(6_000_000);
    // Also safe if a future bridge chooses base64 for CSV.
    expect(
      Buffer.byteLength(
        JSON.stringify({
          ...r,
          body: Buffer.from(r.body).toString("base64"),
          isBase64Encoded: true,
        }),
      ),
    ).toBeLessThan(6_000_000);
    expect(r.multiValueHeaders["x-export-consistency"]).toEqual([
      "single-query-source-snapshot-unverified",
    ]);
    expect(events.at(-1)?.action).toBe("octa.export.release");
  },
);

it("rejects ordinary raw bytes below the former 10MB bound", async () => {
  source.mockResolvedValueOnce({
    rows: [{ ...row, department: "x".repeat(4_000_000) }],

    status: "available",
  });
  const r = await send().expect(413);
  expect(r.body).toMatchObject({
    maxBytes: 4_000_000,
    maxEncodedBytes: 5_500_000,
  });
  expect(events.some((e) => e.action === "octa.export.release")).toBe(false);
});

it("does not fetch later pages when a source settles after timeout", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let complete!: (value: Awaited<ReturnType<typeof loadExport>>) => void;
  source.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
        void vi.advanceTimersByTimeAsync(10_001);
      }),
  );
  await send().expect(504);
  complete({
    rows: Array.from({ length: 10001 }, () => row),

    status: "available",
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(source).toHaveBeenCalledTimes(1);
  expect(events.some((e) => e.action === "octa.export.release")).toBe(false);
});

it("rechecks role revocation after release-audit persistence", async () => {
  const transact = deps.db.transact;
  deps.db.transact = async (puts) => {
    const ok = await transact(puts);
    if (puts.some((p) => p.item.action === "octa.export.release"))
      record = {
        ...record,
        user: { ...(record.user as object), disabled: true },
      };
    return ok;
  };
  const r = await send({
    ...input,
    patientDetail: true,
  } as typeof input).expect(403);
  expect(r.headers["content-disposition"]).toBeUndefined();
  expect(r.text).not.toContain("synthetic-id");
});

it("rejects filename injection before querying source", async () => {
  for (const unitKey of [
    'hitech".csv',
    "hitech\r\nX-Injected: yes",
    "../hitech",
  ]) {
    const r = await send({ ...input, unitKey }).expect(403);
    expect(r.headers["content-disposition"]).toBeUndefined();
  }
  expect(source).not.toHaveBeenCalled();
});

it("neutralizes every formula prefix in CSV fields", async () => {
  const values = [
    "=1",
    "+1",
    "-1",
    "@SUM(1)",
    " \u0000=1",
    "\tplain",
    "\rplain",
    "\nplain",
    "\uFEFF=1",
  ];
  source.mockResolvedValueOnce({
    rows: values.map((department) => ({ ...row, department })),

    status: "available",
  });
  const r = await send().expect(200);
  for (const value of values) expect(r.text).toContain(`"'${value}"`);
});

it("accepts exactly 10000 rows from one read and rejects 10001 before release", async () => {
  for (const count of [10000, 10001]) {
    source.mockClear().mockResolvedValueOnce({
      rows: Array.from({ length: count }, () => row),
      status: "available",
    });
    events = [];
    const r = await send().expect(count === 10000 ? 200 : 413);
    expect(source).toHaveBeenCalledTimes(1);
    if (count === 10000) {
      expect(r.headers["x-export-row-count"]).toBe("10000");
      expect(r.headers["x-export-consistency"]).toBe(
        "single-query-source-snapshot-unverified",
      );
      expect(r.text.split("\r\n")).toHaveLength(10002);
    } else {
      expect(r.headers["content-disposition"]).toBeUndefined();
      expect(events.some((e) => e.action === "octa.export.release")).toBe(
        false,
      );
    }
  }
});
it.each(["octa.export.attempt", "octa.export.release"])(
  "rejects failed required %s audit",
  async (action) => {
    failAudit = action;
    const r = await send().expect(503);
    expect(r.headers["content-disposition"]).toBeUndefined();
    expect(source).toHaveBeenCalledTimes(
      action === "octa.export.attempt" ? 0 : 1,
    );
  },
);
