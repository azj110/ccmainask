/**
 * The journey pages' routes (lane am-journey-engine), mounted by action/routes.ts in its marked block with its
 * own helpers (session, CSRF, 400 on a malformed body). Same handlers as the `journey` and
 * `conversation_history` tools, with the same role and scope checks; confirm is the workspace's POST /confirm.
 *
 *   GET  /journeys?unit=                 list
 *   GET  /journeys/:id                   status: flow, counts per step, status per patient, hand-offs, versions
 *   GET  /journeys/:id/results           results per group (messaged, holdout)
 *   GET  /journeys/conversation/:ref     one patient's conversation (hashed ref)
 *   POST /journeys                       draft { spec }
 *   POST /journeys/:id/validate          validation and flow
 *   POST /journeys/:id/preview           { op: test|approve|launch|pause|resume|edit|stop, spec?, consent? } -> token
 */
import type express from "express";
import { z } from "zod";
import type { Principal } from "../../contracts.js";
import { checkScope } from "../../scope.js";
import type { ToolsDeps } from "../../tools/deps.js";
import {
  CONVERSATION_ROLES,
  JOURNEY_ROLES,
  conversationHistory,
  journeyOp,
  type JourneyArgs,
} from "./tools.js";

type Handler = (
  d: ToolsDeps,
  p: Principal,
  req: express.Request,
  res: express.Response,
) => Promise<unknown>;

export interface RouteKit {
  get: (path: string, h: Handler) => unknown;
  post: (path: string, h: Handler) => unknown;
  parse: <T>(
    schema: z.ZodType<T>,
    value: unknown,
    res: express.Response,
  ) => T | undefined;
  param: (req: express.Request, name: string) => string;
}

const denied = {
  ok: false,
  reason: "refused",
  code: "role_not_allowed",
  message: "Your role cannot see journeys.",
};
const outside = {
  ok: false,
  reason: "out_of_scope",
  code: "out_of_scope",
  message: "That is outside your units.",
};

/** Role and scope as the tool host checks them, then the operation. */
async function op(
  d: ToolsDeps,
  p: Principal,
  args: JourneyArgs,
  requested: readonly string[] | "all",
) {
  if (!JOURNEY_ROLES.includes(p.role)) return denied;
  const s = checkScope(p, requested);
  if (!s.ok) return outside;
  return journeyOp(d, p, s.unitKeys, args);
}

export function journeyRoutes(k: RouteKit): void {
  const unitQuery = z
    .object({ unit: z.string().min(1).max(64).optional() })
    .strict();
  k.get("/journeys", async (d, p, req, res) => {
    const q = k.parse(unitQuery, req.query, res);
    return q && op(d, p, { op: "list" }, q.unit ? [q.unit] : "all");
  });
  k.get("/journeys/conversation/:ref", async (d, p, req) => {
    const ref = k.param(req, "ref");
    if (!/^[a-f0-9]{40}$/.test(ref))
      return {
        ok: false,
        reason: "refused",
        code: "invalid_ref",
        message: "Not a patient ref.",
      };
    if (!CONVERSATION_ROLES.includes(p.role)) return denied;
    const s = checkScope(p, "all");
    if (!s.ok) return outside;
    return conversationHistory(d, p, s.unitKeys, ref);
  });
  k.get("/journeys/:id", async (d, p, req) =>
    op(d, p, { op: "status", journeyId: k.param(req, "id") }, "all"),
  );
  k.get("/journeys/:id/results", async (d, p, req) =>
    op(d, p, { op: "results", journeyId: k.param(req, "id") }, "all"),
  );
  k.post("/journeys", async (d, p, req, res) => {
    const b = k.parse(
      z.object({ spec: z.record(z.string(), z.unknown()) }).strict(),
      req.body,
      res,
    );
    if (!b) return undefined;
    const u = b.spec.unitKeys;
    return op(
      d,
      p,
      { op: "draft", spec: b.spec },
      Array.isArray(u) && u.every((x) => typeof x === "string") ? u : "all",
    );
  });
  k.post("/journeys/:id/validate", async (d, p, req) =>
    op(d, p, { op: "validate", journeyId: k.param(req, "id") }, "all"),
  );
  k.post("/journeys/:id/preview", async (d, p, req, res) => {
    const b = k.parse(
      z
        .object({
          op: z.enum([
            "test",
            "approve",
            "launch",
            "pause",
            "resume",
            "edit",
            "stop",
          ]),
          spec: z.record(z.string(), z.unknown()).optional(),
          consent: z.boolean().optional(),
        })
        .strict(),
      req.body,
      res,
    );
    if (!b) return undefined;
    return op(
      d,
      p,
      {
        op: b.op,
        journeyId: k.param(req, "id"),
        ...(b.spec ? { spec: b.spec } : {}),
        ...(b.consent !== undefined ? { consent: b.consent } : {}),
      },
      "all",
    );
  });
}
