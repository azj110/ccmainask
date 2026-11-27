import express from "express";
import type { OctaContext } from "../octa/context.js";
import {
  analysisConfig,
  ask,
  bedrockConverse,
  type AskMode,
  type AskTurn,
  type Converse,
} from "./ask.js";
import { internalGet } from "./dispatch.js";
import { SessionExpired } from "./tools.js";

const WINDOW_MS = 10 * 60_000;
const LIMIT = 30;

/** POST /api/octa/ask — the Ask panel. Same session, CSRF and scope as every dashboard read. */
export function mountAsk(
  app: express.Express,
  ctx: OctaContext,
  options: {
    allowedHost: string;
    cookieName: string;
    converse?: Converse | null;
    env?: NodeJS.ProcessEnv;
  },
): void {
  const env = options.env ?? process.env;
  const converse =
    options.converse === undefined ? bedrockConverse(env) : options.converse;
  const analysis = analysisConfig(env);
  const recent = new Map<string, number[]>();
  const json = express.json({ limit: "16kb" });

  app.get(
    "/api/octa/ask",
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session) return;
      const p = session.principal;
      res.json({
        available: !!converse,
        modes: [
          "command-center",
          ...(p.scope.admin || p.permissions.includes("ask.analysis")
            ? ["analysis"]
            : []),
        ],
        analysisConnected: !!analysis,
      });
    }),
  );

  app.post(
    "/api/octa/ask",
    json,
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session) return;
      if (!ctx.protectedMutation(req)) {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const question =
        typeof body.question === "string" ? body.question.trim() : "";
      const mode: AskMode =
        body.mode === "analysis" ? "analysis" : "command-center";
      const history: AskTurn[] = (
        Array.isArray(body.history) ? body.history : []
      )
        .slice(-6)
        .flatMap((t: unknown) => {
          const turn = (t ?? {}) as Record<string, unknown>;
          return (turn.role === "user" || turn.role === "assistant") &&
            typeof turn.text === "string"
            ? [{ role: turn.role, text: turn.text.slice(0, 4000) }]
            : [];
        });
      if (!question || question.length > 1000) {
        res.status(400).json({ error: "invalid_question" });
        return;
      }
      const p = session.principal;
      if (
        mode === "analysis" &&
        !(p.scope.admin || p.permissions.includes("ask.analysis"))
      ) {
        res.status(403).json({ error: "analysis_not_allowed" });
        return;
      }
      if (!converse) {
        res.status(503).json({ error: "ask_not_configured" });
        return;
      }
      const now = Date.now();
      const mine = (recent.get(p.userId) ?? []).filter(
        (t) => now - t < WINDOW_MS,
      );
      if (mine.length >= LIMIT) {
        res.status(429).json({ error: "rate_limited" });
        return;
      }
      recent.set(p.userId, [...mine, now]);
      const cookie = req.headers.cookie ?? "";
      const sid = cookie
        .split(";")
        .map((s) => s.trim())
        .find((s) => s.startsWith(`${options.cookieName}=`));
      const read = (path: string) =>
        internalGet(app, path, {
          host: options.allowedHost,
          cookie: sid ?? "",
        });
      const today = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
      }).format(new Date());
      try {
        const result = await ask({
          question,
          mode,
          history,
          read,
          converse,
          analysis,
          today,
        });
        // Audit: who, mode, which tools and SQL; never the question text or any answer figures.
        console.log(
          JSON.stringify({
            event: "octa_ask",
            userId: p.userId,
            roleId: p.roleId,
            mode,
            steps: result.steps.map((s) => ({
              tool: s.tool,
              detail: s.detail.slice(0, 2000),
            })),
          }),
        );
        res.json(result);
      } catch (e) {
        if (e instanceof SessionExpired) {
          res.status(401).json({ error: "unauthenticated" });
          return;
        }
        throw e;
      }
    }),
  );
}
