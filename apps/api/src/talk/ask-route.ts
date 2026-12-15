import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import express from "express";
import type { OctaContext, OctaPrincipal } from "../octa/context.js";
import { deps } from "../octa/platform/store.js";
import { listUsers } from "../octa/platform/users.js";
import { SUGGESTED_RULES, analysisConfig } from "./analysis.js";
import {
  COMMAND_CENTER_RULES,
  anthropicConverse,
  ask,
  type AskMode,
  type AskTurn,
  type Converse,
} from "./ask.js";
import { internalGet } from "./dispatch.js";
import { inAppAsk } from "./in-app-ask.js";
import { SessionExpired } from "./tools.js";

const WINDOW_MS = 10 * 60_000;
const LIMIT = 60;
const PK = "OCTA#ASK";

/** Analyst permission and each analyst's own rules, in the platform config table. */
export type AskStore = {
  isAnalyst: (userId: string) => Promise<boolean>;
  setAnalyst: (userId: string, on: boolean, by: string) => Promise<void>;
  analysts: () => Promise<Set<string>>;
  getRules: (userId: string) => Promise<string | null>;
  saveRules: (userId: string, rules: string) => Promise<void>;
  deleteRules: (userId: string) => Promise<void>;
  users: () => Promise<{ userId: string; displayName: string; role: string }[]>;
};

export function platformAskStore(): AskStore {
  const table = () => deps.tables.config;
  return {
    async isAnalyst(userId) {
      return !!(await deps.db.get(table(), PK, `ANALYST#${userId}`));
    },
    async setAnalyst(userId, on, by) {
      if (on)
        await deps.db.transact([
          {
            table: table(),
            item: {
              pk: PK,
              sk: `ANALYST#${userId}`,
              grantedBy: by,
              grantedAt: deps.now().toISOString(),
            },
          },
        ]);
      else await deps.db.delete(table(), PK, `ANALYST#${userId}`);
    },
    async analysts() {
      const { items } = await deps.db.query(table(), PK, {
        prefix: "ANALYST#",
      });
      return new Set(items.map((i) => i.sk.slice("ANALYST#".length)));
    },
    async getRules(userId) {
      const item = await deps.db.get(table(), PK, `RULES#${userId}`);
      return typeof item?.rules === "string" && item.rules.trim()
        ? item.rules
        : null;
    },
    async saveRules(userId, rules) {
      await deps.db.transact([
        {
          table: table(),
          item: {
            pk: PK,
            sk: `RULES#${userId}`,
            rules,
            updatedAt: deps.now().toISOString(),
          },
        },
      ]);
    },
    async deleteRules(userId) {
      await deps.db.delete(table(), PK, `RULES#${userId}`);
    },
    async users() {
      return (await listUsers()).map((u) => ({
        userId: u.userId,
        displayName: u.displayName,
        role: u.role,
      }));
    },
  };
}

/**
 * Claude connection, decided by the owner later (organisation key or each user's own key).
 * Today: a server-held key, from ANTHROPIC_API_KEY or the SSM SecureString named in
 * ASK_KEY_PARAMETER. The key never reaches the browser.
 */
export function defaultConverse(env: NodeJS.ProcessEnv): Converse | null {
  if (!env.ANTHROPIC_API_KEY && !env.ASK_KEY_PARAMETER) return null;
  let cached: { key: string | null; at: number } | undefined;
  const getKey = async () => {
    if (env.ANTHROPIC_API_KEY) return env.ANTHROPIC_API_KEY;
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.key;
    const out = await new SSMClient({}).send(
      new GetParameterCommand({
        Name: env.ASK_KEY_PARAMETER,
        WithDecryption: true,
      }),
    );
    cached = { key: out.Parameter?.Value ?? null, at: Date.now() };
    return cached.key;
  };
  return anthropicConverse(getKey, env.ASK_MODEL ?? "claude-sonnet-5-5");
}

const isAdmin = (p: OctaPrincipal) => p.scope.admin;

export function mountAsk(
  app: express.Express,
  ctx: OctaContext,
  options: {
    allowedHost: string;
    cookieName: string;
    converse?: Converse | null;
    store?: AskStore;
    env?: NodeJS.ProcessEnv;
  },
): void {
  const env = options.env ?? process.env;
  const converse =
    options.converse === undefined ? defaultConverse(env) : options.converse;
  const analysis = analysisConfig(env);
  const store = options.store ?? platformAskStore();
  const recent = new Map<string, number[]>();
  const json = express.json({ limit: "32kb" });
  const analyst = async (p: OctaPrincipal) =>
    isAdmin(p) || (await store.isAnalyst(p.userId));
  const mutation = (req: express.Request, res: express.Response) => {
    if (ctx.protectedMutation(req)) return true;
    res.status(403).json({ error: "forbidden" });
    return false;
  };

  app.get(
    "/api/octa/ask",
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session) return;
      const p = session.principal;
      res.json({
        available: !!converse && (await inAppAsk.enabled()),
        modes: ["command-center", ...((await analyst(p)) ? ["analyst"] : [])],
        warehouseConnected: !!analysis,
        canManageAnalysts: isAdmin(p),
      });
    }),
  );

  // Rules: Command Center's are read-only for everyone; an analyst's are their own to edit.
  app.get(
    "/api/octa/ask/rules",
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session) return;
      const p = session.principal;
      if (req.query.mode === "analyst") {
        if (!(await analyst(p))) {
          res.status(403).json({ error: "analyst_not_allowed" });
          return;
        }
        res.json({
          mode: "analyst",
          rules: await store.getRules(p.userId),
          suggested: SUGGESTED_RULES,
          editable: true,
        });
        return;
      }
      res.json({
        mode: "command-center",
        rules: COMMAND_CENTER_RULES,
        editable: false,
      });
    }),
  );
  app.put(
    "/api/octa/ask/rules",
    json,
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session || !mutation(req, res)) return;
      if (!(await analyst(session.principal))) {
        res.status(403).json({ error: "analyst_not_allowed" });
        return;
      }
      const rules =
        typeof req.body?.rules === "string" ? req.body.rules.trim() : "";
      if (!rules || rules.length > 8000) {
        res.status(400).json({ error: "invalid_rules" });
        return;
      }
      await store.saveRules(session.principal.userId, rules);
      res.json({ rules });
    }),
  );
  app.delete(
    "/api/octa/ask/rules",
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session || !mutation(req, res)) return;
      if (!(await analyst(session.principal))) {
        res.status(403).json({ error: "analyst_not_allowed" });
        return;
      }
      await store.deleteRules(session.principal.userId);
      res.status(204).end();
    }),
  );

  // Analyst permission, per user, granted by an admin.
  app.get(
    "/api/octa/ask/analysts",
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session) return;
      if (!isAdmin(session.principal)) {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      const [users, granted] = await Promise.all([
        store.users(),
        store.analysts(),
      ]);
      res.json({
        users: users.map((u) => ({
          ...u,
          analyst: u.role === "admin" || granted.has(u.userId),
          fixed: u.role === "admin",
        })),
      });
    }),
  );
  app.put(
    "/api/octa/ask/analysts/:userId",
    json,
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session || !mutation(req, res)) return;
      if (!isAdmin(session.principal)) {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      const userId = String(req.params.userId ?? "");
      if (
        !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(userId) ||
        typeof req.body?.analyst !== "boolean"
      ) {
        res.status(400).json({ error: "invalid_request" });
        return;
      }
      await store.setAnalyst(
        userId,
        req.body.analyst,
        session.principal.userId,
      );
      console.log(
        JSON.stringify({
          event: "octa_ask_analyst_permission",
          by: session.principal.userId,
          userId,
          analyst: req.body.analyst,
        }),
      );
      res.json({ userId, analyst: req.body.analyst });
    }),
  );

  app.post(
    "/api/octa/ask",
    json,
    ctx.guarded(async (req, res) => {
      const session = await ctx.session(req, res);
      if (!session || !mutation(req, res)) return;
      if (!(await inAppAsk.enabled()))
        return void res.status(403).json({
          error: "ask_off",
          message:
            "Ask is turned off in the website. Use Claude through the Command Center connector.",
        });
      const body = (req.body ?? {}) as Record<string, unknown>;
      const question =
        typeof body.question === "string" ? body.question.trim() : "";
      const mode: AskMode =
        body.mode === "analyst" ? "analyst" : "command-center";
      const history: AskTurn[] = (
        Array.isArray(body.history) ? body.history : []
      )
        .slice(-6)
        .flatMap((t: unknown) => {
          const turn = (t ?? {}) as Record<string, unknown>;
          return (turn.role === "user" || turn.role === "assistant") &&
            typeof turn.text === "string"
            ? [{ role: turn.role, text: turn.text.slice(0, 8000) }]
            : [];
        });
      if (!question || question.length > 2000) {
        res.status(400).json({ error: "invalid_question" });
        return;
      }
      const p = session.principal;
      if (mode === "analyst" && !(await analyst(p))) {
        res.status(403).json({ error: "analyst_not_allowed" });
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
      const sid = (req.headers.cookie ?? "")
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
          rules: {
            get: () => store.getRules(p.userId),
            save: (r) => store.saveRules(p.userId, r),
            remove: () => store.deleteRules(p.userId),
          },
        });
        // Audit: who, mode, tools and SQL; not the question text or the figures returned.
        console.log(
          JSON.stringify({
            event: "octa_ask",
            userId: p.userId,
            roleId: p.roleId,
            mode,
            steps: result.steps.map((s) => ({
              tool: s.tool,
              detail: s.detail.slice(0, 4000),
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
