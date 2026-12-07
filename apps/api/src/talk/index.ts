import express from "express";
import { internalGet } from "./dispatch.js";
import { sealer, sha256url } from "./seal.js";
import {
  INSTRUCTIONS,
  SessionExpired,
  TOOLS,
  ToolInputError,
  callTool,
} from "./tools.js";
// --- am-admin-gaps --- data_status op run
import { dataStatusRun, isDataStatusRun } from "../action/admin/detect-run.js";
// --- end am-admin-gaps ---
import type { AnalysisConfig } from "./analysis.js";
import type { AskStore } from "./ask-route.js";
import {
  ANALYST_TOOL_NAMES,
  RULES_TOOL,
  callAnalystTool,
} from "./connector-analyst.js";
import { DATA_TOOLS, DATA_TOOL_NAMES, callDataTool } from "./connector-data.js";
import type { Resumer, Runner } from "./cc-ai.js";
import type { MemoryStore } from "./memory.js";
// --- am-feedgate ---
import {
  DATA_STATUS_TOOL,
  FEEDGATE_TOOL_NAMES,
  callDataStatus,
  withFeedWarning,
} from "./tools.js";
import { gateFor } from "../action/feed-gate.js";
import { readFeedGateSettings } from "../action/feed-alarm.js";
// --- end am-feedgate ---
// --- am-scope ---
import type { Principal } from "../action/contracts.js";
import { loadPrincipal } from "../action/scope.js";
import {
  recordToolCall,
  startRecord,
  type StoredToolCallRecord,
} from "../action/tool-record.js";
import {
  classifyToolError,
  ledgerRefusalCode,
  scopeToolCall,
} from "./scope-guard.js";
// --- am-ledger-tools ---
import { LEDGER_TOOL_NAMES, listing, toolsFor } from "../action/tools/defs.js";
import { callLedgerTool } from "../action/tools/dispatch.js";
import type { ToolsDeps } from "../action/tools/deps.js";
import { checkScope } from "../action/scope.js";
// --- end am-ledger-tools ---
// --- end am-scope ---
// --- am-demo-mcp ---
import { DEMO_REFUSED, type DemoTalk } from "../demo/talk.js";
// --- end am-demo-mcp ---

/**
 * Talk to Command Center: an MCP connector (Streamable HTTP, stateless JSON) with its own small
 * OAuth 2.1 server, so a leader adds Command Center to Claude and signs in with their Command
 * Center account. Tokens are sealed, not stored. Every tool reads through the dashboard routes.
 */
export type TalkOptions = {
  allowedOrigin: string;
  allowedHost: string;
  sessionSecret: string;
  sessionMaxAgeSeconds: number;
  cookieName: string;
  /** The same sign-in as /auth/login: name resolution, login limits and lockout included. */
  signIn: (
    typed: string,
    password: string,
  ) => Promise<
    | { status: "authenticated"; sessionToken: string }
    | { status: "invalid_credentials" | "locked" | "unavailable" }
  >;
  guarded: (handler: express.RequestHandler) => express.RequestHandler;
  /** Analyst permission and rules: the same store as the Ask panel. */
  askStore: AskStore;
  analysis: AnalysisConfig | null;
  /** The connector's memory (team notes, personal notes, query log). */
  memory: MemoryStore;
  /**
   * The public address people add in Claude, e.g. https://<cloudfront>/uat, when it differs from
   * allowedOrigin (a copy behind CloudFront on API Gateway stage "uat").
   */
  publicBase?: string;
  /** Open SQL over cc_ai as cc_ai_reader; null until the warehouse is connected. */
  ccAi: {
    /** Analysts: cc_ai_reader on schema cc_ai (real UHIDs). */
    full: { run: Runner; resume: Resumer };
    /** Everyone else: cc_ai_reader_m on schema cc_ai_m (hashed UHIDs). */
    masked: { run: Runner; resume: Resumer };
  } | null;
  // --- am-scope ---
  /** Who is calling, from their Command Center record (tests swap it). Default: action/scope.ts. */
  loadPrincipal?: (
    userId: string,
    opts: { sessionAdmin: boolean; analyst: boolean },
  ) => Promise<Principal | null>;
  /** Where each tool call's record goes (tests swap it). Default: the platform config table. */
  recordToolCall?: (record: StoredToolCallRecord) => Promise<void>;
  // --- end am-scope ---
  // --- am-ledger-tools ---
  /** The ledger tools' dependencies (tests swap it). Default: action/tools/runtime.ts. */
  ledgerTools?: () => Promise<ToolsDeps>;
  // --- end am-ledger-tools ---
  // --- am-demo-mcp ---
  /**
   * Demo mode (docs/action-mcp/05-demo-mcp.md): set only when CC_DEMO_MODE=1 at start-up. Neutral
   * name and texts, cc_demo reads, data tools only. Undefined: the live connector, unchanged.
   */
  demo?: DemoTalk;
  // --- end am-demo-mcp ---
};

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** Kept short on purpose: it rides on every request. Detail is in get_context topics. */
export const CONNECTOR_INSTRUCTIONS =
  "Command Center for CARE Hospitals (OPD to admission, OCTA advice and leads, billing; CARE units only). Every rule is Command Center's own (ccmain); never invent one. " +
  "At the start of a chat call get_context(start) once; load other topics only when a question needs them. " +
  "Call recall before working a question out from scratch. Prefer kpi_summary (any dates, fast), op_to_ip (headline U1), volume_trend, pipeline, doctor_impact, specialty_compare and slm_performance; get_kpis and compare_units are the dashboard's own reads and can be slow. Use query_data (cc_ai views) for anything else and aggregate in SQL. If a tool says 'still running', call get_result with its ticket. " +
  "State only numbers the tools return; say unit, dates and base. " +
  "When the user gives a rule, decision or finding worth keeping, remember it: scope me for them, scope team proposes it for an admin to approve. " +
  `${INSTRUCTIONS.split(". ").slice(-1)[0]}`;
const CODE_SECONDS = 300;
const REQUEST_SECONDS = 600;

/** Claude's hosted callback, and loopback for Claude Desktop / Claude Code. */
function allowedRedirect(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 500) return false;
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    if (u.protocol === "https:")
      return ["claude.ai", "claude.com"].includes(u.hostname);
    return (
      u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)
    );
  } catch {
    return false;
  }
}

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

function liveLoginPage( // am-demo-mcp: renamed; mountTalk picks the demo page in demo mode
  action: string,
  request: string,
  clientName: string,
  error?: string,
) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect to Command Center</title>
<style>body{font-family:system-ui,sans-serif;background:#f5f6f8;color:#1c2330;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;padding:28px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);width:min(360px,calc(100vw - 32px))}
h1{font-size:18px;margin:0 0 6px}p{font-size:13px;color:#5b6475;margin:0 0 18px;line-height:1.45}
label{display:block;font-size:13px;margin:12px 0 4px}input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #c9ced8;border-radius:8px;font-size:14px}
button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:8px;background:#1f4fd1;color:#fff;font-size:14px;cursor:pointer}
.err{color:#b42318;font-size:13px;margin-top:10px}</style></head><body><main>
<h1>Connect ${esc(clientName)} to Command Center</h1>
<p>Sign in with your Command Center account. The assistant can read CARE Hospitals' Command Center data and analyse it (UHIDs included; never names, phone numbers, ages or addresses).</p>
<form method="post" action="${esc(action)}">
<input type="hidden" name="request" value="${esc(request)}">
<label for="u">User ID, email or phone</label><input id="u" name="username" autocomplete="username" required>
<label for="p">Password</label><input id="p" name="password" type="password" autocomplete="current-password" required>
${error ? `<div class="err">${esc(error)}</div>` : ""}
<button type="submit">Sign in and connect</button></form></main></body></html>`;
}

type Client = { r: string[]; n: string; t: number };
type AuthRequest = {
  c: string;
  r: string;
  ch: string;
  s: string | null;
  n: string;
  exp: number;
};
type Code = { sid: string; c: string; r: string; ch: string; exp: number };
type Access = { sid: string; exp: number };

export function mountTalk(app: express.Express, options: TalkOptions): void {
  const base = (options.publicBase || options.allowedOrigin).replace(/\/$/, "");
  const clients = sealer(options.sessionSecret, "client");
  const requests = sealer(options.sessionSecret, "request");
  const codes = sealer(options.sessionSecret, "code");
  const access = sealer(options.sessionSecret, "access");
  const now = () => Math.floor(Date.now() / 1000);
  const form = express.urlencoded({ extended: false, limit: "8kb" });
  const json = express.json({ limit: "16kb" });
  const resourceMetadata = `${base}/.well-known/oauth-protected-resource`;
  // --- am-demo-mcp ---
  const demo = options.demo;
  const loginPage = demo ? demo.loginPage : liveLoginPage;
  // --- end am-demo-mcp ---

  const protectedResource: express.RequestHandler = (_q, res) => {
    res.json({
      resource: `${base}/mcp`,
      authorization_servers: [base],
      bearer_methods_supported: ["header"],
      scopes_supported: ["command-center"],
      resource_name: demo ? demo.name : "Command Center", // am-demo-mcp
    });
  };
  // RFC 9728 / 8414 put a path-bearing resource's or issuer's path after the well-known name
  // (…/oauth-protected-resource/uat/mcp), so every suffix answers the same.
  app.get(
    /^\/\.well-known\/oauth-protected-resource(\/[A-Za-z0-9_-]+)*$/,
    protectedResource,
  );
  app.get(
    /^\/\.well-known\/oauth-authorization-server(\/[A-Za-z0-9_-]+)*$/,
    (_q, res) => {
      res.json({
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        scopes_supported: ["command-center"],
      });
    },
  );

  // Dynamic client registration (RFC 7591): the client id is the sealed registration itself.
  app.post("/oauth/register", json, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
    if (!uris.length || uris.length > 5 || !uris.every(allowedRedirect)) {
      res.status(400).json({
        error: "invalid_redirect_uri",
        error_description:
          "Only Claude's callback and loopback addresses are allowed.",
      });
      return;
    }
    const name =
      typeof body.client_name === "string"
        ? body.client_name.slice(0, 60)
        : "Claude";
    const issued = now();
    res.status(201).json({
      client_id: clients.seal({ r: uris, n: name, t: issued } satisfies Client),
      client_id_issued_at: issued,
      client_name: name,
      redirect_uris: uris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code"],
      response_types: ["code"],
    });
  });

  app.get("/oauth/authorize", (req, res) => {
    const q = req.query as Record<string, unknown>;
    const client =
      typeof q.client_id === "string"
        ? clients.open<Client>(q.client_id)
        : null;
    const redirect = q.redirect_uri;
    // Before the redirect is trusted, errors show here and never redirect.
    if (
      !client ||
      typeof redirect !== "string" ||
      !client.r.includes(redirect) ||
      !allowedRedirect(redirect)
    ) {
      res
        .status(400)
        .type("text/plain")
        .send("Unknown client or redirect address.");
      return;
    }
    const fail = (error: string) => {
      const u = new URL(redirect);
      u.searchParams.set("error", error);
      if (typeof q.state === "string") u.searchParams.set("state", q.state);
      res.redirect(302, u.toString());
    };
    if (q.response_type !== "code") return fail("unsupported_response_type");
    if (
      q.code_challenge_method !== "S256" ||
      typeof q.code_challenge !== "string" ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)
    )
      return fail("invalid_request");
    const request = requests.seal({
      c: sha256url(String(q.client_id)),
      r: redirect,
      ch: q.code_challenge,
      s: typeof q.state === "string" ? q.state.slice(0, 500) : null,
      n: client.n,
      exp: now() + REQUEST_SECONDS,
    } satisfies AuthRequest);
    res
      .type("html")
      .send(loginPage(`${base}/oauth/authorize`, request, client.n));
  });

  app.post(
    "/oauth/authorize",
    form,
    options.guarded(async (req, res) => {
      if (req.headers.origin && req.headers.origin !== options.allowedOrigin) {
        res.status(403).type("text/plain").send("Forbidden");
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const token = typeof body.request === "string" ? body.request : "";
      const pending = requests.open<AuthRequest>(token);
      if (!pending || pending.exp < now()) {
        res
          .status(400)
          .type("text/plain")
          .send("This sign-in link has expired. Start again from Claude.");
        return;
      }
      const username =
        typeof body.username === "string" ? body.username.slice(0, 200) : "";
      const password =
        typeof body.password === "string" ? body.password.slice(0, 500) : "";
      if (!username || !password) {
        res
          .status(400)
          .type("html")
          .send(
            loginPage(
              `${base}/oauth/authorize`,
              token,
              pending.n,
              "Enter your user ID and password.",
            ),
          );
        return;
      }
      const result = await options.signIn(username, password);
      if (result.status !== "authenticated") {
        const message =
          result.status === "invalid_credentials"
            ? "User ID or password is wrong."
            : result.status === "locked"
              ? "Sign-in is unavailable for this account right now. Try later."
              : "Command Center is unavailable. Try again shortly.";
        res
          .status(401)
          .type("html")
          .send(
            loginPage(`${base}/oauth/authorize`, token, pending.n, message),
          );
        return;
      }
      const code = codes.seal({
        sid: result.sessionToken,
        c: pending.c,
        r: pending.r,
        ch: pending.ch,
        exp: now() + CODE_SECONDS,
      } satisfies Code);
      const u = new URL(pending.r);
      u.searchParams.set("code", code);
      if (pending.s !== null) u.searchParams.set("state", pending.s);
      res.redirect(302, u.toString());
    }),
  );

  app.post("/oauth/token", form, json, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const bad = (error: string) => res.status(400).json({ error });
    if (body.grant_type !== "authorization_code")
      return void bad("unsupported_grant_type");
    const code =
      typeof body.code === "string" ? codes.open<Code>(body.code) : null;
    if (
      !code ||
      code.exp < now() ||
      body.redirect_uri !== code.r ||
      typeof body.client_id !== "string" ||
      sha256url(body.client_id) !== code.c ||
      typeof body.code_verifier !== "string" ||
      sha256url(body.code_verifier) !== code.ch
    )
      return void bad("invalid_grant");
    const expiresIn = options.sessionMaxAgeSeconds;
    res.json({
      access_token: access.seal({
        sid: code.sid,
        exp: now() + expiresIn,
      } satisfies Access),
      token_type: "Bearer",
      expires_in: expiresIn,
      scope: "command-center",
    });
  });

  const unauthorized = (res: express.Response) =>
    res
      .status(401)
      .set("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadata}"`)
      .json({ error: "unauthenticated" });

  app.get("/mcp", (_q, res) => {
    res.status(405).set("Allow", "POST").json({ error: "method_not_allowed" });
  });
  app.delete("/mcp", (_q, res) => {
    res.status(405).set("Allow", "POST").json({ error: "method_not_allowed" });
  });
  app.post(
    "/mcp",
    json,
    options.guarded(async (req, res) => {
      const header = req.headers.authorization ?? "";
      const bearer = /^Bearer ([A-Za-z0-9_-]+)$/.exec(header)?.[1];
      const grant = bearer ? access.open<Access>(bearer) : null;
      if (!grant || grant.exp < now()) return void unauthorized(res);
      const readAs = (path: string) =>
        internalGet(app, path, {
          host: options.allowedHost,
          cookie: `${options.cookieName}=${grant.sid}`,
        });
      // Who is calling, and whether they may use Analyst mode (admin, or ticked by an admin).
      let who: {
        userId: string;
        displayName?: string;
        analyst: boolean;
        admin: boolean;
        principal: Principal | null; // am-scope
      } | null = null;
      const identify = async () => {
        if (who) return who;
        const s = await readAs("/auth/session");
        if (s.status === 401) throw new SessionExpired();
        const p = (
          s.body as {
            principal?: {
              userId: string;
              displayName?: string;
              scope?: { admin?: boolean };
            };
          }
        )?.principal;
        if (!p) throw new Error("session unavailable");
        const admin = !!p.scope?.admin;
        const analyst = admin || (await options.askStore.isAnalyst(p.userId));
        who = {
          userId: p.userId,
          displayName: p.displayName,
          admin,
          analyst,
          // am-scope: role and units from the user record, once per request; never from Claude.
          // am-ledger-tools: the default reads the combined-units policy from settings.
          principal: await (
            options.loadPrincipal ??
            (async (id, o) =>
              loadPrincipal(
                id,
                o,
                await (
                  await import("../action/tools/runtime.js")
                ).productionScopePolicy(),
              ))
          )(p.userId, {
            sessionAdmin: admin,
            analyst,
          }),
        };
        return who;
      };
      const messages = Array.isArray(req.body) ? req.body : [req.body];
      const replies: unknown[] = [];
      for (const raw of messages) {
        const m = (raw ?? {}) as Record<string, unknown>;
        const id = m.id;
        const hasId = id !== undefined && id !== null;
        const reply = (result: unknown) =>
          replies.push({ jsonrpc: "2.0", id, result });
        const error = (code: number, message: string) =>
          replies.push({
            jsonrpc: "2.0",
            id: hasId ? id : null,
            error: { code, message },
          });
        if (m.jsonrpc !== "2.0" || typeof m.method !== "string") {
          error(-32600, "Invalid request");
          continue;
        }
        if (!hasId) continue; // notifications need no reply
        const params = (m.params ?? {}) as Record<string, unknown>;
        switch (m.method) {
          case "initialize": {
            const asked = String(params.protocolVersion ?? "");
            reply({
              protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
              capabilities: { tools: { listChanged: false } },
              // --- am-demo-mcp ---
              serverInfo: {
                name: demo ? demo.serverName : "command-center",
                version: "0.2.0",
              },
              instructions: demo ? demo.instructions : CONNECTOR_INSTRUCTIONS,
              // --- end am-demo-mcp ---
            });
            break;
          }
          case "ping":
            reply({});
            break;
          case "tools/list": {
            let me;
            try {
              me = await identify();
            } catch (e) {
              if (e instanceof SessionExpired) return void unauthorized(res);
              throw e;
            }
            // --- am-demo-mcp --- data tools only; Action read tools only when shown, never writes
            if (demo) {
              reply({
                tools: [
                  ...demo.tools.filter(
                    (t) => t.name !== "review_notes" || me.admin,
                  ),
                  ...(demo.showActions && me.principal
                    ? toolsFor(me.principal.role)
                        .filter((t) => t.kind !== "write")
                        .map(listing)
                    : []),
                ],
              });
              break;
            }
            // --- end am-demo-mcp ---
            reply({
              tools: [
                ...DATA_TOOLS.filter(
                  (t) => t.name !== "review_notes" || me.admin,
                ),
                ...TOOLS,
                RULES_TOOL,
                // --- am-feedgate --- listed where cc_ai is configured
                ...(options.ccAi?.masked ? [DATA_STATUS_TOOL] : []),
                // --- am-ledger-tools --- the Action tools of the caller's role; none without a record
                ...(me.principal
                  ? toolsFor(me.principal.role).map(listing)
                  : []),
              ],
            });
            break;
          }
          case "tools/call": {
            let record: ReturnType<typeof startRecord> | null = null; // am-scope
            try {
              const name = String(params.name ?? "");
              // --- am-scope --- scope check and one tool-call record per call (US-0.1, US-0.10).
              const caller = await identify();
              record = startRecord(
                {
                  userId: caller.userId,
                  role: caller.principal?.role ?? "none",
                  tool: name,
                },
                options.recordToolCall ?? recordToolCall,
              );
              const scoped = scopeToolCall(
                name,
                params.arguments,
                caller.principal,
              );
              record.setScope(scoped.scope);
              const args = scoped.args;
              // --- end am-scope ---
              // --- am-demo-mcp --- anything not listed in the demo is refused (and recorded)
              if (
                demo &&
                !demo.allowed.has(name) &&
                !(
                  demo.showActions &&
                  caller.principal &&
                  toolsFor(caller.principal.role).some(
                    (t) => t.name === name && t.kind !== "write",
                  )
                )
              )
                throw new ToolInputError(DEMO_REFUSED);
              // --- end am-demo-mcp ---
              // --- am-feedgate --- data_status, and one feed gate (masked copy: counts only) for every call
              const feedRun = demo ? undefined : options.ccAi?.masked?.run; // am-demo-mcp: no live feed gate
              const feedCtx = async () => ({
                readFn: readAs,
                userId: caller.userId, // integrator: one identify per call
                gate: feedRun
                  ? gateFor(feedRun, "cc_ai_m", readFeedGateSettings)
                  : null,
              });
              // --- am-admin-gaps --- data_status op run: a leader's "Run detection now" preview (confirm_write runs it)
              if (FEEDGATE_TOOL_NAMES.has(name) && isDataStatusRun(args)) {
                const deps = await (
                  options.ledgerTools ??
                  (async () =>
                    (
                      await import("../action/tools/runtime.js")
                    ).productionToolsDeps())
                )();
                const out = await dataStatusRun(deps, caller.principal, args);
                const refused = ledgerRefusalCode(out);
                if (refused)
                  await record.fail(out, () => ({
                    outcome: "refused",
                    reason: refused,
                  }));
                else await record.ok();
                reply({
                  content: [{ type: "text", text: JSON.stringify(out) }],
                });
                break;
              }
              // --- end am-admin-gaps ---
              if (FEEDGATE_TOOL_NAMES.has(name)) {
                const status = await callDataStatus(args, await feedCtx());
                await record.ok(); // am-scope
                reply({
                  content: [{ type: "text", text: JSON.stringify(status) }],
                });
                break;
              }
              // --- end am-feedgate ---
              // --- am-ledger-tools --- Action tools: role, input and ScopeCheck, then the shared handler
              if (LEDGER_TOOL_NAMES.has(name)) {
                const deps = await (
                  options.ledgerTools ??
                  (async () =>
                    (
                      await import("../action/tools/runtime.js")
                    ).productionToolsDeps())
                )();
                const done = await callLedgerTool(
                  name,
                  params.arguments,
                  caller.principal,
                  deps,
                  checkScope,
                );
                record.setScope(done.scope);
                const refused = ledgerRefusalCode(done.result);
                if (refused)
                  await record.fail(done.result, () => ({
                    outcome: "refused",
                    reason: refused,
                  }));
                else await record.ok();
                reply({
                  content: [
                    { type: "text", text: JSON.stringify(done.result) },
                  ],
                });
                break;
              }
              // --- end am-ledger-tools ---
              const out = DATA_TOOL_NAMES.has(name)
                ? await (async () => {
                    const me = await identify();
                    const result = await callDataTool(name, args, {
                      userId: me.userId,
                      displayName: me.displayName,
                      memory: options.memory,
                      admin: me.admin,
                      run:
                        (me.analyst ? options.ccAi?.full : options.ccAi?.masked)
                          ?.run ?? null,
                      resume: (me.analyst
                        ? options.ccAi?.full
                        : options.ccAi?.masked
                      )?.resume,
                      // --- am-demo-mcp ---
                      schema: demo
                        ? "cc_demo"
                        : me.analyst
                          ? "cc_ai"
                          : "cc_ai_m",
                      ...(demo ? { topics: demo.topics } : {}),
                      // --- end am-demo-mcp ---
                      principal: me.principal, // am-scope
                    });
                    console.log(
                      JSON.stringify({
                        event: "octa_connector_tool",
                        userId: me.userId,
                        tool: name,
                        chars: result.length,
                        ...(name === "query_data"
                          ? {
                              sql: String(
                                (params.arguments as { sql?: unknown })?.sql ??
                                  "",
                              ).slice(0, 4000),
                            }
                          : {}),
                      }),
                    );
                    return result;
                  })()
                : ANALYST_TOOL_NAMES.has(name)
                  ? await (async () => {
                      const me = await identify();
                      const result = await callAnalystTool(name, args, {
                        ...me,
                        store: options.askStore,
                        analysis: options.analysis,
                      });
                      if (name !== "get_rules")
                        console.log(
                          JSON.stringify({
                            event: "octa_ask_connector",
                            userId: me.userId,
                            tool: name,
                            ...(name === "query_data"
                              ? {
                                  sql: String(
                                    (params.arguments as { sql?: unknown })
                                      ?.sql ?? "",
                                  ).slice(0, 4000),
                                }
                              : {}),
                          }),
                        );
                      return result;
                    })()
                  : await callTool(name, args, readAs);
              // --- am-feedgate --- US-0.5: one warning line when the dates cover an incomplete unit-day
              const shown = feedRun
                ? await withFeedWarning(name, args, out, await feedCtx())
                : out;
              // --- end am-feedgate ---
              await record.ok(); // am-scope: no record, no answer (fails closed)
              reply({
                content: [
                  {
                    type: "text",
                    text:
                      typeof shown === "string" ? shown : JSON.stringify(shown),
                  },
                ],
              });
            } catch (e) {
              await record?.fail(e, classifyToolError); // am-scope
              if (e instanceof SessionExpired) return void unauthorized(res);
              reply({
                isError: true,
                content: [
                  {
                    type: "text",
                    text:
                      e instanceof ToolInputError
                        ? e.message
                        : `${demo ? demo.name : "Command Center"} could not answer right now. Try again shortly.`, // am-demo-mcp
                  },
                ],
              });
            }
            break;
          }
          default:
            error(-32601, "Method not found");
        }
      }
      if (!replies.length) return void res.status(202).end();
      res.json(Array.isArray(req.body) ? replies : replies[0]);
    }),
  );
}
