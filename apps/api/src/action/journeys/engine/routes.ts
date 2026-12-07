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
 *   POST /journeys/:id/preview           { op: test|approve|launch|pause|resume|edit|stop|review, spec?, consent? } -> token
 *
 * Lane am-journey-gaps:
 *   GET  /journeys/weekly?unit=          the weekly review over the journeys in scope
 *   GET  /journeys/templates?unit=       patient templates with status, quality and the journeys using each; the library
 *   GET  /journeys/opt-outs?ref=         register counts, or one patient's yes/no by ref (never a number)
 *   POST /journeys/opt-outs/preview      { ref } an opt-out given on a call -> token
 *   POST /journeys/library               { id, unit, unitLabel, date?, specialties? } draft from a ready-made journey
 *   GET  /journeys/:id/non-responders    messaged, never replied: by step and ending
 *   GET  /journeys/:id/choices           taps per choice and replies by intent
 */
import type express from "express";
import { z } from "zod";
import type { Principal } from "../../contracts.js";
import { checkScope } from "../../scope.js";
import type { ToolsDeps } from "../../tools/deps.js";
import {
  CONVERSATION_ROLES,
  JOURNEY_TOOL_ROLES,
  conversationHistory,
  journeyOp,
  type JourneyArgs,
} from "./tools.js";
// --- am-journey-gaps ---
import { specFromLibrary } from "./library.js";
import { journeysFor } from "./tools.js";
// --- end am-journey-gaps ---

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
  // am-journey-gaps: the tool's roles; journeyOp refuses each op a role may not use
  if (!JOURNEY_TOOL_ROLES.includes(p.role)) return denied;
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
  // --- am-journey-gaps --- before /journeys/:id, so these words are never read as a journey id
  const refQuery = z
    .object({
      ref: z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .optional(),
    })
    .strict();
  k.get("/journeys/weekly", async (d, p, req, res) => {
    const q = k.parse(unitQuery, req.query, res);
    return q && op(d, p, { op: "weekly" }, q.unit ? [q.unit] : "all");
  });
  k.get("/journeys/templates", async (d, p, req, res) => {
    const q = k.parse(unitQuery, req.query, res);
    if (!q) return undefined;
    const [templates, library] = await Promise.all([
      op(d, p, { op: "template_status" }, "all"),
      op(d, p, { op: "library", ...(q.unit ? { unit: q.unit } : {}) }, "all"),
    ]);
    return {
      ...(templates as object),
      library: (library as { library?: unknown }).library ?? null,
    };
  });
  k.get("/journeys/opt-outs", async (d, p, req, res) => {
    const q = k.parse(refQuery, req.query, res);
    return (
      q &&
      op(
        d,
        p,
        { op: "opt_out_status", ...(q.ref ? { patientRef: q.ref } : {}) },
        "all",
      )
    );
  });
  k.post("/journeys/opt-outs/preview", async (d, p, req, res) => {
    const b = k.parse(
      z.object({ ref: z.string().regex(/^[a-f0-9]{40}$/) }).strict(),
      req.body,
      res,
    );
    return b && op(d, p, { op: "call_opt_out", patientRef: b.ref }, "all");
  });
  k.post("/journeys/library", async (d, p, req, res) => {
    const b = k.parse(
      z
        .object({
          id: z.string().regex(/^[a-z0-9-]{1,40}$/),
          unit: z.string().min(1).max(64),
          unitLabel: z.string().trim().min(2).max(60),
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          specialties: z
            .array(z.string().trim().min(1).max(80))
            .max(10)
            .optional(),
        })
        .strict(),
      req.body,
      res,
    );
    if (!b) return undefined;
    const e = await journeysFor(d);
    const r = specFromLibrary(
      b.id,
      {
        unitKey: b.unit,
        unitLabel: b.unitLabel,
        ...(b.date ? { date: b.date } : {}),
        ...(b.specialties?.length ? { specialties: b.specialties } : {}),
      },
      await e.templates(),
    );
    if (!r.ok)
      return {
        ok: false,
        reason: r.code === "not_found" ? "not_found" : "refused",
        code: r.code,
        message: r.message,
      };
    const out = (await op(d, p, { op: "draft", spec: r.spec }, [
      b.unit,
    ])) as Record<string, unknown>;
    return out && out.ok ? { ...out, notes: r.notes } : out;
  });
  k.get("/journeys/:id/non-responders", async (d, p, req) =>
    op(d, p, { op: "non_responders", journeyId: k.param(req, "id") }, "all"),
  );
  k.get("/journeys/:id/choices", async (d, p, req) =>
    op(d, p, { op: "choices", journeyId: k.param(req, "id") }, "all"),
  );
  // --- end am-journey-gaps ---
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
            // am-journey-gaps: the clinical lead's one-time wording review
            "review",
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
