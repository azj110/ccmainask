// The WhatsApp admin gate on the deployed Lambda (seen 7 Dec 2026 on UAT ask): with the production
// guard, each guard's end cancels its request work. The gate used to call the route from inside its
// own guard, so the route's first table read found its work cancelled and every Settings → WhatsApp
// call answered 503 ("Request timeout: deadline exceeded").
import { requestWait, withRequestWork } from "@aster/runtime";
import type express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import type { OctaContext } from "../src/octa/context.js";
import { deps, type Db } from "../src/octa/platform/store.js";
import { as, freshStore, seed, waApp } from "./wa-harness.js";

/** The production guard's shape (nonclinical-app.ts): request work per handler, 503 on a throw. */
const productionGuard: OctaContext["guarded"] =
  (handler: express.RequestHandler) => async (req, res, next) => {
    const controller = new AbortController();
    res.once("close", () => {
      if (!res.writableFinished) controller.abort();
    });
    try {
      await withRequestWork(
        Date.now() + 10_000,
        () => Promise.resolve(handler(req, res, next)),
        controller.signal,
      );
    } catch {
      if (!res.headersSent)
        res.status(503).json({ error: "service_unavailable" });
    }
  };

/** Every read goes through requestWait, as the DynamoDB store does. */
function workAwareDb(inner: Db): Db {
  return {
    ...inner,
    get: (...a) =>
      requestWait(async () => {
        await new Promise((r) => setTimeout(r, 5));
        return inner.get(...a);
      }),
  };
}

const admins = new Set(["boss"]);

beforeEach(async () => {
  freshStore();
  await seed("boss", { role: "admin", displayName: "Boss" });
  deps.db = workAwareDb(deps.db);
});

describe("WhatsApp admin gate with the production guard", () => {
  it("GIVEN an admin WHEN reading the switch and the connection THEN they answer 200, not 503", async () => {
    const app = waApp(admins, { guarded: productionGuard });
    const sw = await request(app)
      .get("/api/octa/whatsapp/switch")
      .set(as("boss"));
    expect(sw.status).toBe(200);
    expect(sw.body).toMatchObject({ value: { enabled: false } });
    const conn = await request(app)
      .get("/api/octa/whatsapp/connection")
      .set(as("boss"));
    expect(conn.status).toBe(200);
  });

  it("GIVEN no session WHEN reading the switch THEN the gate still refuses", async () => {
    const app = waApp(admins, { guarded: productionGuard });
    const r = await request(app).get("/api/octa/whatsapp/switch");
    expect(r.status).toBe(401);
  });
});
