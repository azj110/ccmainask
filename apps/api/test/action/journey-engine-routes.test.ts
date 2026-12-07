/**
 * Lane am-journey-engine: the journey pages' routes, mounted by mountActionRoutes on express with a fake
 * session, and the webhook chain (staff first, then journeys). Synthetic data only; the sender stand-ins
 * are opaque tokens, never numbers.
 */
import type { AddressInfo } from "node:net";
import express from "express";
import { expect } from "vitest";
import { feature, story } from "../../../../tests/action-mcp/gwt.js";
import { findPatientIdentifiers } from "../../../../tests/action-mcp/pii.js";
import type { Principal } from "../../src/action/contracts.js";
import { WS_BASE, mountActionRoutes } from "../../src/action/routes.js";
import { chainPatientInbound } from "../../src/action/journeys/engine/inbound-hook.js";
import type { StaffInboundEvent } from "../../src/octa/whatsapp/webhook.js";
import {
  ANALYST,
  MARKETING,
  OTHER_SLM,
  UH,
  pid,
  refOf,
  setup,
  spec,
  type Setup,
} from "./journey-engine-fixtures.js";

const clean = (v: unknown) => expect(findPatientIdentifiers(v)).toEqual([]);

type Rec = Record<string, unknown>;

/** Mounts the Action routes on a fresh express app; `who` picks the session's principal per request. */
async function serve(s: Setup) {
  let who: Principal | null = UH;
  const app = express();
  mountActionRoutes(app, {
    guarded: (h) => async (req, res, next) => {
      try {
        await h(req, res, next);
      } catch {
        if (!res.headersSent) res.status(503).json({ error: "unavailable" });
      }
    },
    principal: async (_req, res) => {
      if (!who) res.status(401).json({ error: "signed_out" });
      return who;
    },
    protectedMutation: (req) => req.get("x-csrf") === "ok",
    deps: async () => s.f,
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${WS_BASE}`;
  const req = async (
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    csrf = true,
  ) => {
    const r = await fetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(csrf ? { "x-csrf": "ok" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json()) as Rec };
  };
  return {
    as(p: Principal | null) {
      who = p;
    },
    get: (path: string) => req("GET", path),
    post: (path: string, body?: unknown, csrf = true) =>
      req("POST", path, body, csrf),
    close: () => new Promise((r) => server.close(r)),
  };
}

feature("am-journey-engine: journey pages' routes", () => {
  story("US-3.3", "Draft a journey")
    .given(
      "the journey routes mounted with a Unit Head's session",
      async () => {
        const s = setup();
        return { s, http: await serve(s) };
      },
    )
    .when(
      "the page posts a draft and reads the list and the journey",
      async ({ http }) => {
        const d = await http.post("/journeys", { spec: spec() });
        const id = String(d.body.journeyId);
        return {
          id,
          d,
          list: await http.get("/journeys"),
          one: await http.get(`/journeys/${id}`),
          valid: await http.post(`/journeys/${id}/validate`),
        };
      },
    )
    .then(
      "the draft is stored and shown with its flow and status",
      async (r, { http }) => {
        expect(r.d).toMatchObject({
          status: 200,
          body: { ok: true, status: "draft" },
        });
        expect(r.list.body.journeys).toContainEqual(
          expect.objectContaining({ journeyId: r.id, status: "draft" }),
        );
        expect(r.one.body).toMatchObject({
          ok: true,
          journey: { journeyId: r.id, status: "draft" },
        });
        expect(r.valid.body).toMatchObject({
          ok: true,
          validation: { ok: true },
        });
        clean(r);
        await http.close();
      },
    );

  story("US-3.8", "Approval")
    .given("a tested draft, reached through the routes", async () => {
      const s = setup();
      const http = await serve(s);
      const d = await http.post("/journeys", { spec: spec() });
      const id = String(d.body.journeyId);
      const t = await http.post(`/journeys/${id}/preview`, { op: "test" });
      await http.post("/confirm", {
        token: t.body.token,
        idempotencyKey: "route-test-1",
      });
      return { s, http, id };
    })
    .when(
      "marketing previews the approval and confirms it",
      async ({ http, id }) => {
        http.as(MARKETING);
        const p = await http.post(`/journeys/${id}/preview`, {
          op: "approve",
          consent: true,
        });
        const c = await http.post("/confirm", {
          token: p.body.token,
          idempotencyKey: "route-approve-1",
        });
        return { p, c };
      },
    )
    .then(
      "the approval goes through the workspace's confirm",
      async ({ p, c }, { s, http, id }) => {
        expect(p.body).toMatchObject({
          ok: true,
          proposed: { audienceSize: 10, consentConfirmed: true },
        });
        expect(c.body).toMatchObject({ ok: true });
        expect(await s.engine.isApproved(id)).toBe(true);
        await http.close();
      },
    );

  story("US-3.9", "No approval, no launch")
    .given("a draft and the routes", async () => {
      const s = setup();
      const http = await serve(s);
      const d = await http.post("/journeys", { spec: spec() });
      return { s, http, id: String(d.body.journeyId) };
    })
    .when(
      "the page asks to launch it, without CSRF, signed out, and as a role that cannot see journeys",
      async ({ http, id }) => {
        const launch = await http.post(`/journeys/${id}/preview`, {
          op: "launch",
        });
        const noCsrf = await http.post(
          `/journeys/${id}/preview`,
          { op: "launch" },
          false,
        );
        const badBody = await http.post(`/journeys/${id}/preview`, {
          op: "delete",
        });
        http.as(OTHER_SLM);
        const slm = await http.get("/journeys");
        http.as(null);
        const out = await http.get("/journeys");
        return { launch, noCsrf, badBody, slm, out };
      },
    )
    .then("each is refused", async (r, { http }) => {
      expect(r.launch.body).toMatchObject({ ok: false, code: "not_approved" });
      expect(r.noCsrf.status).toBe(403);
      expect(r.badBody.status).toBe(400);
      expect(r.slm.body).toMatchObject({ ok: false, code: "role_not_allowed" });
      expect(r.out.status).toBe(401);
      await http.close();
    });

  story("US-3.24", "Conversation log")
    .given("a live journey whose patient tapped yes", async () => {
      const s = setup();
      const id = await s.live();
      await s.run();
      await s.engine.onInbound({ patientId: pid(1), buttonId: "yes" });
      return { s, id, http: await serve(s) };
    })
    .when(
      "the page reads the conversation by its ref, results and the journey",
      async ({ http, id }) => {
        http.as(ANALYST);
        return {
          conv: await http.get(`/journeys/conversation/${refOf(pid(1))}`),
          badRef: await http.get(`/journeys/conversation/not-a-ref`),
          results: await http.get(`/journeys/${id}/results`),
        };
      },
    )
    .then(
      "the log comes back by ref, with no patient ID or number",
      async (r, { http }) => {
        expect(r.conv.body).toMatchObject({ ok: true });
        expect((r.conv.body.messages as Rec[]).length).toBeGreaterThan(1);
        expect(r.badRef.body).toMatchObject({ ok: false, code: "invalid_ref" });
        expect(r.results.body).toMatchObject({
          ok: true,
          messaged: { patients: 10 },
        });
        clean(r);
        await http.close();
      },
    );
});

feature("am-journey-engine: the webhook chain", () => {
  const event = (o: Partial<StaffInboundEvent>): StaffInboundEvent =>
    ({
      from: "sender-token-a",
      messageId: "m-1",
      at: "2026-12-07T06:00:00.000Z",
      type: "text",
      ...o,
    }) as StaffInboundEvent;

  story("US-3.14", "Free-text reply")
    .given(
      "a staff handler that takes staff replies, and a live journey",
      async () => {
        const s = setup();
        await s.live();
        await s.run();
        const seen: string[] = [];
        const hook = chainPatientInbound(
          async (m) => {
            seen.push(m.from);
            return m.from === "staff-token";
          },
          async (from) => (from === "sender-token-a" ? pid(1) : null),
          (m) => s.engine.onInbound(m),
        );
        return { s, seen, hook };
      },
    )
    .when(
      "a staff reply, an unknown sender and a patient's tap arrive",
      async ({ hook }) => [
        await hook(event({ from: "staff-token", text: "done" })),
        await hook(event({ from: "sender-token-z", text: "hello" })),
        await hook(event({ type: "button", button: "yes" })),
      ],
    )
    .then(
      "staff go first, unknown senders are left alone, and the patient's tap moves their journey",
      async (rs, { s, seen }) => {
        expect(rs).toEqual([true, false, true]);
        expect(seen).toEqual([
          "staff-token",
          "sender-token-z",
          "sender-token-a",
        ]);
        expect(
          s.sentTo(pid(1)).some((x) => x.content.text?.startsWith("Thank you")),
        ).toBe(true);
      },
    );
});
