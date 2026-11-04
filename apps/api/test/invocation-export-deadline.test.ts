import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { REST_NONCLINICAL_TABLES } from "@aster/runtime";
import { createRestEntry } from "../src/nonclinical-rest-entry.js";
import { mountOctaExport } from "../src/octa/platform/export.js";
import {
  exportWork,
  invocationDeadline,
  type OctaPrincipal,
} from "../src/octa/context.js";
const fixture = vi.hoisted(() => ({
  app: undefined as unknown as express.Express,
  source: vi.fn(),
  audit: vi.fn(),
}));
vi.mock("../src/nonclinical-app.js", () => ({
  createNonclinicalApp: () => fixture.app,
}));
vi.mock("../src/octa/data/drill.js", () => ({
  loadExport: fixture.source,
  EXPORT_MAX_ROWS: 10000,
}));
vi.mock("../src/octa/platform-routes.js", () => ({
  audit: fixture.audit,
  octaProfile: async () => ({
    role: "unit-head",
    unitKeys: ["hitech"],
    pages: ["pipeline"],
    exportAndEmail: true,
    patientDetail: false,
  }),
}));
const host = "abcdefghij.execute-api.ap-south-1.amazonaws.com";
const authorization = `Basic ${Buffer.from(`aster-uat:${"A".repeat(43)}`).toString("base64")}`;
const digest = createHash("sha256").update(authorization).digest();
const env = {
  ASTER_RUNTIME_PROFILE: "nonclinical",
  AWS_REGION: "ap-south-1",
  AWS_ACCOUNT_ID: "417675911859",
  ASTER_AUTH_TABLE_NAME: REST_NONCLINICAL_TABLES.auth,
  ASTER_GOVERNANCE_TABLE_NAME: REST_NONCLINICAL_TABLES.governance,
  ASTER_GOVERNANCE_CONFIG_TABLE_NAME: REST_NONCLINICAL_TABLES.config,
  REST_API_ID: "abcdefghij",
  API_GATEWAY_HOST: host,
  ALLOWED_ORIGIN: `https://${host}`,
  APP_RELEASE_ID: "offline-test",
  ADMISSION_PARAMETER_VERSION: "1",
  NODE_ENV: "production",
};
const principal: OctaPrincipal = {
  userId: "viewer",
  displayName: "Fixture",
  roleId: "viewer",
  permissions: ["dashboard.read"],
  scope: {
    authorizedUnits: [],
    admin: false,
    patientDetail: false,
    phiExport: false,
  },
};
let dir: string;
let asset: URL;
let session = vi.fn();
const event = (extra: Record<string, string> = {}) => {
  const headers = {
    host,
    authorization,
    "content-type": "application/json",
    ...extra,
  };
  return {
    httpMethod: "POST",
    path: "/api/octa/actions/export",
    resource: "/{proxy+}",
    requestContext: {
      apiId: env.REST_API_ID,
      stage: "uat",
      domainName: host,
      httpMethod: "POST",
      identity: { sourceIp: "203.0.113.7" },
    },
    headers,
    multiValueHeaders: Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k, [v]]),
    ),
    body: JSON.stringify({
      format: "csv",
      kind: "pipeline",
      unitKey: "hitech",
      from: "2026-01-01",
      to: "2026-01-31",
    }),
    isBase64Encoded: false,
  };
};
const load = vi.fn();
const deps = vi.fn();
const entry = () => createRestEntry(env, deps as never, load as never, asset);
beforeEach(() => {
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), "aster-deadline-"));
  const bytes = Buffer.from("fixture");
  const file = join(dir, "assets.json");
  writeFileSync(
    file,
    JSON.stringify({
      "/index.html": {
        body: bytes.toString("base64"),
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        mime: "text/html; charset=utf-8",
      },
    }),
  );
  asset = pathToFileURL(file);
  load.mockReset().mockResolvedValue([digest, Buffer.alloc(32)]);
  deps.mockReset().mockResolvedValue({});
  fixture.audit.mockReset().mockResolvedValue(undefined);
  fixture.source.mockReset().mockResolvedValue({
    rows: [],

    status: "available",
  });
  session = vi.fn(async () => ({ principal }));
  fixture.app = express();
  mountOctaExport(fixture.app, {
    session,
    protectedMutation: () => true,
    guarded: (h) => h,
  });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});
it("rejects exhausted platform time before initialization or source, ignoring spoofed deadlines", async () => {
  const r = await entry()(
    {
      ...event({
        "x-lambda-remaining-time": "900000",
        "x-export-deadline": "9999999999999",
      }),
      getRemainingTimeInMillis: () => 900000,
    },
    { getRemainingTimeInMillis: () => 500 },
  );
  expect(r.statusCode).toBe(504);
  expect(load).not.toHaveBeenCalled();
  expect(session).not.toHaveBeenCalled();
  expect(fixture.source).not.toHaveBeenCalled();
});
it.each(["load", "deps"])(
  "bounds stalled %s initialization and never dispatches a late result",
  async (phase) => {
    let resolve!: (value: unknown) => void;
    (phase === "load" ? load : deps).mockImplementation(
      () =>
        new Promise((ok) => {
          resolve = ok;
        }),
    );
    const promise = entry()(event(), { getRemainingTimeInMillis: () => 1500 });
    await vi.advanceTimersByTimeAsync(500);
    expect((await promise).statusCode).toBe(504);
    resolve(phase === "load" ? [digest, Buffer.alloc(32)] : {});
    await vi.advanceTimersByTimeAsync(0);
    expect(session).not.toHaveBeenCalled();
    expect(fixture.source).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  },
);
it("subtracts cold initialization and response margin across real REST and Express adapters", async () => {
  const started = Date.now();
  load.mockImplementation(
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve([digest, Buffer.alloc(32)]), 12000),
      ),
  );
  let signal!: AbortSignal;
  fixture.source.mockImplementation(() => {
    const work = exportWork.getStore()!;
    expect(work.deadline).toBe(started + 14000);
    expect(work.deadline - Date.now()).toBe(2000);
    signal = work.signal;
    return new Promise(() => {});
  });
  const promise = entry()(event({ "x-export-deadline": "0" }), {
    getRemainingTimeInMillis: () => 15000,
  });
  await vi.advanceTimersByTimeAsync(13999);
  expect(signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const r = await promise;
  expect(r.statusCode).toBe(504);
  expect(JSON.parse(r.body).error).toBe("export_timeout");
  expect(signal.aborted).toBe(true);
  expect(
    fixture.audit.mock.calls.some(([v]) => v.action === "octa.export.release"),
  ).toBe(false);
  expect(r.multiValueHeaders["content-disposition"]).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});
it("caps warm export at 10s and ignores user supplied time", async () => {
  fixture.source.mockImplementation(async () => {
    expect(exportWork.getStore()!.deadline - Date.now()).toBe(10000);
    return {
      rows: [],

      status: "available",
    };
  });
  const handler = entry();
  for (const spoof of ["0", "9999999999999"]) {
    const r = await handler(event({ "x-export-deadline": spoof }), {
      getRemainingTimeInMillis: () => 15000,
    });
    expect(r.statusCode).toBe(200);
  }
  expect(load).toHaveBeenCalledTimes(1);
  expect(invocationDeadline.getStore()).toBeUndefined();
  expect(exportWork.getStore()).toBeUndefined();
});
it("does not release or page again when the source resolves after timeout", async () => {
  let resolve!: (value: unknown) => void;
  fixture.source.mockImplementation(
    () =>
      new Promise((ok) => {
        resolve = ok;
      }),
  );
  const promise = entry()(event(), { getRemainingTimeInMillis: () => 1100 });
  await vi.advanceTimersByTimeAsync(100);
  const response = await promise;
  expect(response.statusCode).toBe(504);
  resolve({
    rows: [],

    status: "available",
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(fixture.source).toHaveBeenCalledTimes(1);
  expect(
    fixture.audit.mock.calls.some(([v]) => v.action === "octa.export.release"),
  ).toBe(false);
  expect(response.statusCode).toBe(504);
});
it("fails before source when authorization consumes the remaining invocation", async () => {
  session.mockImplementation(async () => {
    vi.setSystemTime(Date.now() + 200);
    return { principal };
  });
  const r = await entry()(event(), { getRemainingTimeInMillis: () => 1100 });
  expect(r.statusCode).toBe(504);
  expect(fixture.source).not.toHaveBeenCalled();
});
